"""Transcription and speech by an outside service, for servers too slow to do them.

Both are opt-in per user: audio and reply text leave this server. OpenRouter uses the
user's model provider connection; Groq, which only transcribes here (it has no Spanish
voice), uses a key saved with the voice settings. Callers fall back to the local models on failure.
"""
from __future__ import annotations

import io
import logging
from dataclasses import dataclass, field

import httpx
from sqlalchemy import select

from backend.github.app import decrypt
from backend.models.provider_connection import ProviderConnection
from backend.models.voice import VoiceSettings

logger = logging.getLogger(__name__)

URLS = {"openrouter": "https://openrouter.ai/api/v1", "groq": "https://api.groq.com/openai/v1"}
TRANSCRIPTION_MODELS = {"openrouter": "openai/whisper-large-v3-turbo", "groq": "whisper-large-v3-turbo"}
SPEECH_MODEL = "hexgrad/kokoro-82m"
# Services name the language by its code or in full.
LANGUAGE_NAMES = {"spanish": "es", "english": "en"}
TIMEOUT = 60
SPEECH_RATE = 24000


@dataclass(frozen=True)
class Service:
    name: str
    key: str = field(repr=False)
    # The transcription model chosen; empty for the default.
    model: str = ""

    @property
    def url(self) -> str:
        return URLS[self.name]

    def headers(self) -> dict[str, str]:
        headers = {"Authorization": f"Bearer {self.key}"}
        if self.name == "openrouter":
            headers |= {"X-Title": "phoson-assistant", "HTTP-Referer": "https://phoson.lat/assistant"}
        return headers


def openrouter_connection(session, user_id: int) -> ProviderConnection | None:
    return session.scalar(select(ProviderConnection).where(
        ProviderConnection.user_id == user_id, ProviderConnection.provider == "openrouter",
        ProviderConnection.encrypted_api_key.is_not(None)).order_by(ProviderConnection.updated_at.desc()).limit(1))


def service_for(session, settings: VoiceSettings, name: str, model: str = "") -> Service | None:
    """The chosen service with its key; None means this server does the work."""
    if name == "local":
        return None
    if name == "groq":
        encrypted = settings.groq_key_encrypted
    else:
        connection = openrouter_connection(session, settings.user_id)
        encrypted = connection.encrypted_api_key if connection else None
    if not encrypted:
        logger.warning("No %s key for user %s; using the local model", name, settings.user_id)
        return None
    try:
        return Service(name, decrypt(encrypted), model)
    except Exception:  # noqa: BLE001 - a key that cannot be read must not stop the bot
        logger.warning("The %s key of user %s could not be decrypted; using the local model", name, settings.user_id)
        return None


def key_works(service: Service) -> bool:
    """False when the service refuses the key; raises when it cannot be asked."""
    response = httpx.get(f"{service.url}/models", headers=service.headers(), timeout=15)
    if response.status_code in (401, 403):
        return False
    response.raise_for_status()
    return True


def transcription_models(service: Service) -> list[str]:
    """The models the service offers for turning audio into text."""
    path = "/audio/transcriptions/models" if service.name == "openrouter" else "/models"
    response = httpx.get(f"{service.url}{path}", headers=service.headers(), timeout=15)
    response.raise_for_status()
    names = [str(item["id"]) for item in response.json()["data"]]
    return sorted(name for name in names if service.name == "openrouter" or "whisper" in name)


def transcribe(service: Service, data: bytes, filename: str = "voice.ogg", mime: str = "audio/ogg") -> tuple[str, str]:
    """(what was said, its language code, empty if the service did not say)."""
    def ask(response_format: str) -> httpx.Response:
        return httpx.post(
            f"{service.url}/audio/transcriptions", headers=service.headers(), timeout=TIMEOUT,
            data={"model": service.model or TRANSCRIPTION_MODELS[service.name], "response_format": response_format},
            files={"file": (filename, data, mime)})

    response = ask("verbose_json")
    if response.status_code == 400:
        response = ask("json")  # Some models cannot say which language they heard.
    response.raise_for_status()
    body = response.json()
    if not isinstance(body.get("text"), str):
        raise ValueError("The reply carries no transcript")
    language = str(body.get("language") or "").lower()
    return body["text"].strip(), LANGUAGE_NAMES.get(language, language)


def speak(service: Service, text: str, voice: str, speed: float):
    """(samples, sample rate) of the text read aloud."""
    from faster_whisper.audio import decode_audio

    response = httpx.post(
        f"{service.url}/audio/speech", headers=service.headers(), timeout=TIMEOUT,
        json={"model": SPEECH_MODEL, "input": text, "voice": voice, "speed": speed, "response_format": "mp3"})
    response.raise_for_status()
    return decode_audio(io.BytesIO(response.content), sampling_rate=SPEECH_RATE), SPEECH_RATE
