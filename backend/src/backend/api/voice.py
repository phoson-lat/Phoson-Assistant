"""Voice in the web app: dictating a message and hearing a reply.

Also where the user chooses the voices, speed and services, for here and Telegram.
"""
from __future__ import annotations

import logging
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from backend.api.attachments import MAX_ATTACHMENT_BYTES
from backend.api.auth import current_user
from backend.github.app import encrypt
from backend.infrastructure.database.session import SessionLocal
from backend.models.voice import VoiceSettings
from backend.schemas.auth import CurrentUser
from backend.schemas.voice import SpeechModelView, VoiceUpdate, VoiceView
from backend.telegram import files, remote, speech, voice
from backend.telegram.voice_settings import settings_of, settings_to_change

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/voice", tags=["voice"])


class Transcription(BaseModel):
    text: str
    language: str = ""


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=20_000)
    part: int = Field(default=0, ge=0)


def _service(session: Session, settings: VoiceSettings, choice: str) -> remote.Service | None:
    """The outside service for `choice`: "transcriber" or "speaker"."""
    if choice == "speaker":
        return remote.speaker_of(session, settings)
    return remote.service_for(session, settings, settings.transcriber, settings.transcription_model)


def _view(session: Session, settings: VoiceSettings) -> VoiceView:
    return VoiceView(input=settings.voice_input, replies=settings.voice_replies, voice_es=settings.voice_es,
                     voice_en=settings.voice_en, speed=settings.voice_speed, transcriber=settings.transcriber,
                     speaker=settings.speaker, openrouter=remote.openrouter_connection(session, settings.user_id) is not None,
                     groq_key=bool(settings.groq_key_encrypted), transcription_model=settings.transcription_model,
                     speech_model=settings.speech_model, speech_voice_es=settings.speech_voice_es,
                     speech_voice_en=settings.speech_voice_en)


def _check_groq_key(key: str) -> None:
    try:
        works = remote.key_works(remote.Service("groq", key))
    except (httpx.HTTPError, UnicodeError, ValueError):
        raise HTTPException(status_code=502, detail="Could not reach Groq to check the key. Try again.") from None
    if not works:
        raise HTTPException(status_code=400, detail="Groq rejected this key.")


def _speech_models(user_id: int) -> dict[str, remote.SpeechModel]:
    with SessionLocal() as session:
        service = remote.service_for(session, settings_of(session, user_id), "openrouter")
    if service is None:
        raise HTTPException(status_code=400, detail="Add an OpenRouter connection in Models first.")
    try:
        return remote.speech_models(service)
    except (httpx.HTTPError, KeyError, TypeError, ValueError, AttributeError):
        raise HTTPException(status_code=502, detail="Could not list the models. Try again.") from None


def _choose_speech(settings: VoiceSettings, payload: VoiceUpdate, models: dict[str, remote.SpeechModel]) -> None:
    """Keep the speech model and its voices consistent with each other."""
    if payload.speech_model is not None and payload.speech_model != settings.speech_model:
        if payload.speech_model and payload.speech_model not in models:
            raise HTTPException(status_code=400, detail="That speech model is not available.")
        settings.speech_model = payload.speech_model
        voices = models[settings.speech_model].voices if settings.speech_model else ()
        for language in speech.LANGUAGES:
            setattr(settings, f"speech_voice_{language}", remote.default_voice(voices, language) if voices else "")
    for language in speech.LANGUAGES:
        chosen = getattr(payload, f"speech_voice_{language}")
        if chosen is None:
            continue
        model = models.get(settings.speech_model)
        if model is None or chosen not in model.voices:
            raise HTTPException(status_code=400, detail="That voice is not one of the model's.")
        setattr(settings, f"speech_voice_{language}", chosen)


@router.get("/settings", response_model=VoiceView)
def get_settings(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return _view(session, settings_of(session, user.id))


@router.patch("/settings", response_model=VoiceView)
def set_settings(payload: VoiceUpdate, user: CurrentUser = Depends(current_user)):
    key = (payload.groq_key or "").strip()
    if key:
        _check_groq_key(key)
    speech_choice = {"speech_model", "speech_voice_es", "speech_voice_en"}
    # Asked before the row is locked: it is a call to the service.
    needs_models = payload.speech_model or payload.speech_voice_es is not None or payload.speech_voice_en is not None
    models = _speech_models(user.id) if needs_models else {}
    columns = {"input": "voice_input", "replies": "voice_replies", "speed": "voice_speed"}
    with SessionLocal.begin() as session:
        settings = settings_to_change(session, user.id)
        if payload.groq_key is not None:
            settings.groq_key_encrypted = encrypt(key) if key else None
            if not key and settings.transcriber == "groq":
                settings.transcriber = "local"
                settings.transcription_model = ""
        if payload.transcriber == "groq" and not settings.groq_key_encrypted:
            raise HTTPException(status_code=400, detail="Add a Groq API key first.")
        if "openrouter" in (payload.transcriber, payload.speaker) and remote.openrouter_connection(session, user.id) is None:
            raise HTTPException(status_code=400, detail="Add an OpenRouter connection in Models first.")
        if payload.transcriber is not None and payload.transcriber != settings.transcriber:
            settings.transcription_model = ""  # Each service has its own models.
        _choose_speech(settings, payload, models)
        for name, value in payload.model_dump(exclude_none=True, exclude={"groq_key", *speech_choice}).items():
            setattr(settings, columns.get(name, name), value)
        session.flush()
        return _view(session, settings)


@router.get("/models", response_model=list[str])
def transcription_models(provider: Literal["openrouter", "groq"], user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        service = remote.service_for(session, settings_of(session, user.id), provider)
    if service is None:
        raise HTTPException(status_code=404, detail="Set up that service first.")
    try:
        return remote.transcription_models(service)
    except (httpx.HTTPError, KeyError, TypeError, ValueError):
        raise HTTPException(status_code=502, detail="Could not list the models. Try again.") from None


@router.get("/speech-models", response_model=list[SpeechModelView])
def speech_models(user: CurrentUser = Depends(current_user)):
    models = _speech_models(user.id)
    return [SpeechModelView(id=model.id, voices=list(model.voices))
            for name, model in sorted(models.items()) if name != remote.SPEECH_MODEL]


@router.post("/transcribe", response_model=Transcription)
def transcribe(file: UploadFile, user: CurrentUser = Depends(current_user)):
    data = file.file.read(MAX_ATTACHMENT_BYTES + 1)
    if len(data) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(status_code=413, detail="That recording is too large.")
    if not data:
        raise HTTPException(status_code=400, detail="The recording is empty.")
    with SessionLocal() as session:
        service = _service(session, settings_of(session, user.id), "transcriber")
    try:
        text, language, _ = files.transcribe_audio(data, service, file.filename or "voice.webm",
                                                   file.content_type or "audio/webm")
    except voice.TooLong:
        raise HTTPException(status_code=413, detail=f"Recordings can be {voice.MAX_SECONDS // 60} minutes at most.") from None
    except Exception:  # noqa: BLE001 - a missing model or bad audio
        logger.exception("Could not transcribe a recording")
        raise HTTPException(status_code=422, detail="Could not transcribe that recording.") from None
    return Transcription(text=text, language=language)


@router.post("/speak")
def speak(payload: SpeakRequest, user: CurrentUser = Depends(current_user)):
    """One part of a reply read aloud; X-Voice-Parts says how many there are."""
    parts = speech.parts(payload.text)
    language = speech.language_of(payload.text)
    if not parts or payload.part >= len(parts):
        return Response(status_code=204, headers={"X-Voice-Parts": str(len(parts))})
    if not speech.speaks(language):
        raise HTTPException(status_code=404, detail="Speech is turned off on this server.")
    with SessionLocal() as session:
        settings = settings_of(session, user.id)
        service = _service(session, settings, "speaker")
    try:
        audio = speech.render(parts[payload.part], language, getattr(settings, f"voice_{language}"), settings.voice_speed, service)
    except Exception:  # noqa: BLE001 - a missing model
        logger.exception("Could not read a reply aloud")
        raise HTTPException(status_code=503, detail="Could not read that aloud.") from None
    return Response(audio, media_type="audio/ogg", headers={"X-Voice-Parts": str(len(parts))})
