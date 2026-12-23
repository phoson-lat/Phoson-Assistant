"""Agent tool to change, at the user's request, whether replies are spoken and how fast."""
from __future__ import annotations

from phoson_agent import AgentTool
from sqlalchemy import select

from backend.infrastructure.database.session import SessionLocal
from backend.models.telegram import TelegramBot
from backend.telegram.voice_settings import MAX_SPEED, MIN_SPEED, REPLY_MODES, settings_to_change

VOICE_REPLIES = "voice_replies"


def voice_replies_tool(user_id: int | None, session_factory=None) -> AgentTool | None:
    """None when the user has no Telegram bot: there is nothing to configure."""
    sessions = session_factory or SessionLocal
    if user_id is None:
        return None
    with sessions() as session:
        if session.scalar(select(TelegramBot.id).where(TelegramBot.user_id == user_id)) is None:
            return None

    def handler(args, run_context=None) -> str:
        mode, speed = args.get("replies"), args.get("speed")
        if mode is not None and mode not in REPLY_MODES:
            raise ValueError(f"replies must be one of {', '.join(REPLY_MODES)}")
        if speed is not None and not (isinstance(speed, (int, float)) and MIN_SPEED <= speed <= MAX_SPEED):
            raise ValueError(f"speed must be between {MIN_SPEED} and {MAX_SPEED}")
        with sessions.begin() as session:
            # The bot may have been disconnected while the run was going.
            if session.scalar(select(TelegramBot.id).where(TelegramBot.user_id == user_id).with_for_update()) is None:
                raise ValueError("No Telegram bot is connected")
            settings = settings_to_change(session, user_id)
            if mode is not None:
                settings.voice_replies = mode
            if speed is not None:
                settings.voice_speed = float(speed)
            return f"Voice replies: {settings.voice_replies}, speed {settings.voice_speed:g}."

    return AgentTool(
        name=VOICE_REPLIES,
        description="Change the user's Telegram voice replies, only when they ask: stop or start sending audio, or speak "
                    "faster or slower. The speed also applies to reading aloud in the web app. Applies from this reply on.",
        parameters={"type": "object", "additionalProperties": False, "properties": {
            "replies": {"type": "string", "enum": list(REPLY_MODES),
                        "description": "never: text only. when_spoken: audio only after their voice notes. always."},
            "speed": {"type": "number", "minimum": MIN_SPEED, "maximum": MAX_SPEED, "description": "1 is natural."},
        }},
        handler=handler, metadata={})
