"""Transcription and speech by an outside service, for servers too slow to do them.

Both are opt-in per user: audio and reply text leave this server. OpenRouter uses the
user's model provider connection; Groq, which only transcribes here (it has no Spanish
voice), uses a key saved with the voice settings. Callers fall back to the local models on failure.
"""
from __future__ import annotations

import io
import logging
import re
import time
from dataclasses import dataclass, field, replace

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
# Formats the server can decode without knowing anything else about the audio.
SPEECH_FORMATS = ("mp3", "wav")
# How long the list of speech models is kept, in seconds.
CATALOG_SECONDS = 3600
_catalog: tuple[float, dict] | None = None


@dataclass(frozen=True)
class SpeechModel:
    id: str
    voices: tuple[str, ...]
    format: str
    # The slowest and fastest it can speak; None when it has its own pace.
    speed: tuple[float, float] | None = None


@dataclass(frozen=True)
class Service:
    name: str
    key: str = field(repr=False)
    # The model chosen; empty for the default.
    model: str = ""
    # For a chosen speech model: the voice by language.
    voices: dict[str, str] = field(default_factory=dict)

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


def speaker_of(session, settings: VoiceSettings) -> Service | None:
    """The outside service that reads replies aloud, with the model and voices chosen."""
    service = service_for(session, settings, settings.speaker, settings.speech_model)
    if service is None:
        return None
    return replace(service, voices={"es": settings.speech_voice_es, "en": settings.speech_voice_en})


def speech_models(service: Service) -> dict[str, SpeechModel]:
    """The models that can read aloud here: they list their voices and give audio we can decode."""
    global _catalog
    if _catalog and time.monotonic() - _catalog[0] < CATALOG_SECONDS:
        return _catalog[1]
    response = httpx.get(f"{service.url}/audio/speech/models", headers=service.headers(), timeout=15)
    response.raise_for_status()
    models = {}
    for item in response.json()["data"]:
        parameters = next((output.get("supported_parameters") or {} for output in item.get("output_modalities") or []
                           if isinstance(output, dict) and output.get("type") == "speech"), {})
        voices = tuple((parameters.get("voice") or {}).get("values") or ())
        formats = (parameters.get("response_format") or {}).get("values") or ()
        chosen = next((name for name in SPEECH_FORMATS if name in formats), None)
        if not voices or not chosen:
            continue
        speed = parameters.get("speed") or {}
        limits = (float(speed["min"]), float(speed["max"])) if "min" in speed and "max" in speed else None
        models[str(item["id"])] = SpeechModel(str(item["id"]), voices, chosen, limits)
    _catalog = (time.monotonic(), models)
    return models


def default_voice(voices: tuple[str, ...], language: str) -> str:
    """A voice made for the language when the names say so, else the first one."""
    # "es-MX-Valeria" and "aura-2-agustina-es"; Kokoro starts them "ef_", "af_", "bm_".
    named = rf"(^|[-_]){language}([-_:]|$)|^{ {'es': 'e', 'en': '[ab]'}[language] }[fm]_"
    return next((voice for voice in voices if re.search(named, voice)), voices[0])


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
    """(samples, sample rate) of the text read aloud at the speed asked."""
    from faster_whisper.audio import decode_audio

    body = {"model": SPEECH_MODEL, "input": text, "voice": voice, "speed": speed, "response_format": "mp3"}
    tempo = 1.0  # What is left to speed up here.
    if service.model:
        model = speech_models(service)[service.model]
        body |= {"model": model.id, "response_format": model.format}
        if model.speed:
            body["speed"] = min(max(speed, model.speed[0]), model.speed[1])
            tempo = speed / body["speed"]
        else:
            del body["speed"]
            tempo = speed
    response = httpx.post(f"{service.url}/audio/speech", headers=service.headers(), timeout=TIMEOUT, json=body)
    response.raise_for_status()
    samples = decode_audio(io.BytesIO(response.content), sampling_rate=SPEECH_RATE)
    return _at_tempo(samples, SPEECH_RATE, tempo), SPEECH_RATE


def _at_tempo(samples, rate: int, tempo: float):
    """The samples played faster or slower without changing the pitch."""
    if tempo == 1.0:
        return samples
    import av
    import numpy

    graph = av.filter.Graph()
    source = graph.add_abuffer(format="flt", sample_rate=rate, layout="mono")
    change = graph.add("atempo", str(tempo))
    sink = graph.add("abuffersink")
    source.link_to(change)
    change.link_to(sink)
    graph.configure()
    frame = av.AudioFrame.from_ndarray(samples.astype(numpy.float32).reshape(1, -1), format="flt", layout="mono")
    frame.sample_rate = rate
    source.push(frame)
    source.push(None)
    out = []
    while True:
        try:
            out.append(sink.pull().to_ndarray().reshape(-1))
        except (av.BlockingIOError, av.EOFError):
            break
    return numpy.concatenate(out) if out else samples
