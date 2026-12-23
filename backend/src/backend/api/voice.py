"""Voice in the web app: dictating a message and hearing a reply.

The same voices, speed and services as on Telegram are used when the user has a bot
there; otherwise this server's defaults.
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import select

from backend.api.attachments import MAX_ATTACHMENT_BYTES
from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.telegram import TelegramBot
from backend.schemas.auth import CurrentUser
from backend.telegram import files, remote, speech, voice
from backend.telegram.voice_settings import DEFAULT_SPEED, VOICES

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/voice", tags=["voice"])


class Transcription(BaseModel):
    text: str
    language: str = ""


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=20_000)
    part: int = Field(default=0, ge=0)


def _settings(user_id: int, choice: str):
    """(the user's bot or None, the outside service for `choice`: "transcriber" or "speaker")."""
    with SessionLocal() as session:
        bot = session.scalar(select(TelegramBot).where(TelegramBot.user_id == user_id))
        service = remote.service_for(session, bot, getattr(bot, choice)) if bot else None
        return bot, service


@router.post("/transcribe", response_model=Transcription)
def transcribe(file: UploadFile, user: CurrentUser = Depends(current_user)):
    data = file.file.read(MAX_ATTACHMENT_BYTES + 1)
    if len(data) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(status_code=413, detail="That recording is too large.")
    if not data:
        raise HTTPException(status_code=400, detail="The recording is empty.")
    _, service = _settings(user.id, "transcriber")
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
    bot, service = _settings(user.id, "speaker")
    voice_name = getattr(bot, f"voice_{language}") if bot else VOICES[language][0]
    try:
        audio = speech.render(parts[payload.part], language, voice_name, bot.voice_speed if bot else DEFAULT_SPEED, service)
    except Exception:  # noqa: BLE001 - a missing model
        logger.exception("Could not read a reply aloud")
        raise HTTPException(status_code=503, detail="Could not read that aloud.") from None
    return Response(audio, media_type="audio/ogg", headers={"X-Voice-Parts": str(len(parts))})
