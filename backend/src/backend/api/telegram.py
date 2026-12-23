"""Connecting the user's Telegram bot and linking their private chat to it."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.api.auth import current_user
from backend.github.app import encrypt
from backend.infrastructure.database.session import SessionLocal
from backend.models.telegram import TelegramBot
from backend.schemas.auth import CurrentUser
from backend.telegram import remote
from backend.schemas.telegram import TelegramBotUpdate, TelegramBotView, TelegramChatView, TelegramLinkView, TelegramStatus, TelegramVoice, TelegramVoiceUpdate
from backend.telegram.client import BotApi, TelegramError, valid_token
from backend.telegram.linking import link_url, new_link_code

router = APIRouter(prefix="/telegram", tags=["telegram"])

# The listener long-polls for 25 seconds at a time; older than this, it is not running.
LISTENING_WINDOW = timedelta(seconds=90)

bot_api = BotApi  # Replaced in tests.


def _owned(session: Session, user_id: int, *, for_update: bool = False) -> TelegramBot | None:
    query = select(TelegramBot).where(TelegramBot.user_id == user_id)
    return session.scalar(query.with_for_update() if for_update else query)


def _status(session: Session, bot: TelegramBot | None) -> TelegramStatus:
    if bot is None:
        return TelegramStatus(bot=None, chat=None, listening=False)
    return TelegramStatus(
        bot=TelegramBotView(username=bot.username, name=bot.name, url=f"https://t.me/{bot.username}"),
        chat=TelegramChatView(name=bot.chat_name or "", linked_at=bot.linked_at)
        if bot.chat_id is not None and bot.linked_at is not None else None,
        listening=bot.polled_at is not None and datetime.now(UTC) - bot.polled_at < LISTENING_WINDOW,
        voice=TelegramVoice(input=bot.voice_input, replies=bot.voice_replies, voice_es=bot.voice_es,
                            voice_en=bot.voice_en, speed=bot.voice_speed, transcriber=bot.transcriber, speaker=bot.speaker,
                            openrouter=remote.openrouter_connection(session, bot.user_id) is not None,
                            groq_key=bool(bot.groq_key_encrypted), transcription_model=bot.transcription_model),
    )


@router.get("", response_model=TelegramStatus)
def get_status(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return _status(session, _owned(session, user.id))


@router.put("/bot", response_model=TelegramStatus)
def connect_bot(payload: TelegramBotUpdate, user: CurrentUser = Depends(current_user)):
    if not valid_token(payload.token):
        raise HTTPException(status_code=422, detail="That does not look like a bot token from BotFather.")
    try:
        with bot_api(payload.token) as api:
            me = api.get_me()
            api.delete_webhook()
    except TelegramError as exc:
        if exc.status in (401, 404):
            raise HTTPException(status_code=400, detail="Telegram rejected this token.") from None
        raise HTTPException(status_code=502, detail="Could not reach Telegram. Try again.") from None
    if not isinstance(me, dict) or not me.get("is_bot") or not isinstance(me.get("id"), int) or not me.get("username"):
        raise HTTPException(status_code=502, detail="Telegram returned an unexpected answer.")
    with SessionLocal.begin() as session:
        taken = session.scalar(select(TelegramBot).where(TelegramBot.bot_id == me["id"], TelegramBot.user_id != user.id))
        if taken is not None:
            raise HTTPException(status_code=409, detail="This bot is already connected to another account.")
        bot = _owned(session, user.id, for_update=True)
        if bot is not None and bot.bot_id != me["id"]:
            # Another bot: the old chat link and offset belong to the old one.
            session.delete(bot)
            session.flush()
            bot = None
        if bot is None:
            bot = TelegramBot(user_id=user.id, bot_id=me["id"], username="", name="", token_encrypted="")
            session.add(bot)
        bot.username = str(me["username"])[:64]
        bot.name = str(me.get("first_name") or me["username"])[:200]
        bot.token_encrypted = encrypt(payload.token)
        session.flush()
        return _status(session, bot)


def _check_groq_key(key: str) -> None:
    try:
        works = remote.key_works(remote.Service("groq", key))
    except (httpx.HTTPError, UnicodeError, ValueError):
        raise HTTPException(status_code=502, detail="Could not reach Groq to check the key. Try again.") from None
    if not works:
        raise HTTPException(status_code=400, detail="Groq rejected this key.")


@router.get("/voice/models", response_model=list[str])
def transcription_models(provider: Literal["openrouter", "groq"], user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        bot = _owned(session, user.id)
        service = remote.service_for(session, bot, provider) if bot else None
    if service is None:
        raise HTTPException(status_code=404, detail="Set up that service first.")
    try:
        return remote.transcription_models(service)
    except (httpx.HTTPError, KeyError, TypeError, ValueError):
        raise HTTPException(status_code=502, detail="Could not list the models. Try again.") from None


@router.patch("/voice", response_model=TelegramStatus)
def set_voice(payload: TelegramVoiceUpdate, user: CurrentUser = Depends(current_user)):
    key = (payload.groq_key or "").strip()
    if key:
        _check_groq_key(key)
    with SessionLocal.begin() as session:
        bot = _owned(session, user.id, for_update=True)
        if bot is None:
            raise HTTPException(status_code=404, detail="Connect a Telegram bot first.")
        columns = {"input": "voice_input", "replies": "voice_replies", "speed": "voice_speed",
                   "voice_es": "voice_es", "voice_en": "voice_en",
                   "transcriber": "transcriber", "speaker": "speaker",
                   "transcription_model": "transcription_model"}
        if payload.groq_key is not None:
            bot.groq_key_encrypted = encrypt(key) if key else None
            if not key and bot.transcriber == "groq":
                bot.transcriber = "local"
        if payload.transcriber == "groq" and not bot.groq_key_encrypted:
            raise HTTPException(status_code=400, detail="Add a Groq API key first.")
        if "openrouter" in (payload.transcriber, payload.speaker) and remote.openrouter_connection(session, user.id) is None:
            raise HTTPException(status_code=400, detail="Add an OpenRouter connection in Models first.")
        if payload.transcriber is not None and payload.transcriber != bot.transcriber:
            bot.transcription_model = ""  # Each service has its own models.
        for name, value in payload.model_dump(exclude_none=True, exclude={"groq_key"}).items():
            setattr(bot, columns[name], value)
        session.flush()
        return _status(session, bot)


@router.post("/link", response_model=TelegramLinkView)
def start_link(user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        bot = _owned(session, user.id, for_update=True)
        if bot is None:
            raise HTTPException(status_code=404, detail="Connect a Telegram bot first.")
        code, expires = new_link_code(bot)
        return TelegramLinkView(url=link_url(bot, code), expires_at=expires)


@router.delete("/link", response_model=TelegramStatus)
def unlink_chat(user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        bot = _owned(session, user.id, for_update=True)
        if bot is None:
            raise HTTPException(status_code=404, detail="No Telegram bot is connected.")
        bot.chat_id = bot.chat_name = bot.linked_at = None
        bot.link_code_digest = bot.link_code_expires_at = None
        session.flush()
        return _status(session, bot)


@router.delete("", status_code=204)
def disconnect(user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        bot = _owned(session, user.id, for_update=True)
        if bot is not None:
            session.delete(bot)
