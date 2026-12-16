"""Messages from the linked Telegram chat, to the user's primary agent.

Each text message is queued like a chat message from the web app, in the bot's current
conversation (made on first use; /new starts another), with the payload's channel set
so its reply goes back to Telegram. Messages sent while the agent works wait their turn.
"""
from __future__ import annotations

from sqlalchemy import func, select

from backend.models.conversation import Conversation
from backend.models.telegram import TelegramBot
from backend.models.worker_task import WorkerTask
from backend.tasks.service import enqueue_message
from backend.telegram.linking import Reply
from backend.worker_status import PENDING

CHANNEL = "telegram"
# Messages that may wait for the agent at once; more are turned away until it catches up.
MAX_WAITING = 5
MAX_TEXT = 20_000

GREETING = "Hi! Write to me here as you would in the web app. /new starts a new conversation."
NEW_CONVERSATION = "Started a new conversation. What should we work on?"
TEXT_ONLY = "I can only read text messages here for now. Files and voice notes come later."
BUSY = "I'm still working on your earlier messages. Send this again once I answer."
TOO_LONG = f"That message is too long for me (the limit is {MAX_TEXT:,} characters)."


def _conversation(session, bot: TelegramBot, first_text: str) -> Conversation:
    conversation = session.get(Conversation, bot.conversation_id) if bot.conversation_id else None
    if conversation is None or conversation.user_id != bot.user_id:
        title = " ".join(first_text.split())[:60] or "Telegram"
        conversation = Conversation(user_id=bot.user_id, title=f"Telegram · {title}"[:200])
        session.add(conversation)
        session.flush()
        bot.conversation_id = conversation.id
    return conversation


def handle_chat(session, bot: TelegramBot, update: dict) -> list[Reply]:
    message = update.get("message")
    if not isinstance(message, dict) or bot.chat_id is None:
        return []  # Button presses arrive as callback queries; approvals handle those.
    chat_id = bot.chat_id
    text = (message.get("text") or message.get("caption") or "").strip()
    if not text:
        return [Reply(chat_id, TEXT_ONLY)]
    command = text.split(maxsplit=1)[0].split("@")[0].lower() if text.startswith("/") else ""
    if command == "/start":
        return [Reply(chat_id, GREETING)]
    if command == "/new":
        bot.conversation_id = None
        return [Reply(chat_id, NEW_CONVERSATION)]
    if len(text) > MAX_TEXT:
        return [Reply(chat_id, TOO_LONG)]
    conversation = _conversation(session, bot, text)
    waiting = session.scalar(select(func.count(WorkerTask.id)).where(
        WorkerTask.conversation_id == conversation.id, WorkerTask.status.in_(PENDING)))
    if waiting >= MAX_WAITING:
        return [Reply(chat_id, BUSY)]
    enqueue_message(session, conversation.id, text, payload={"channel": CHANNEL})
    return []
