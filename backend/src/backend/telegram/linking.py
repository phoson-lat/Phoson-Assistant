"""Linking the user's private Telegram chat to their bot, and handling what the bot receives.

Linking uses a one-time code: the web app makes a t.me deep link that opens the bot with
/start <code>; the chat that sends a valid code within its lifetime becomes the linked
chat. Only a digest of the code is stored.
"""
from __future__ import annotations

import hashlib
import hmac
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from backend.models.telegram import TelegramBot

LINK_CODE_TTL = timedelta(minutes=10)

PRIVATE_BOT = ("This bot belongs to a private Phoson Assistant installation. "
               "Its owner links their chat from the Channels page.")
EXPIRED_CODE = "This link has expired or was already used. Make a new one from the Channels page."
LINKED = "Linked. You can talk to your Phoson agent here, and its notifications and approvals will arrive in this chat."
ALREADY_LINKED = "This bot is already linked to another chat. Unlink it from the Channels page first."


@dataclass
class Reply:
    """A message to send, or (with edit_message_id) one to rewrite; callback_query_id answers a button press."""
    chat_id: int
    text: str
    reply_markup: dict | None = field(default=None)
    parse_mode: str | None = None
    edit_message_id: int | None = None
    callback_query_id: str | None = None
    toast: str | None = None


def _digest(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def new_link_code(bot: TelegramBot, now: datetime | None = None) -> tuple[str, datetime]:
    """A fresh code for the deep link; it replaces any earlier one."""
    code = secrets.token_urlsafe(18)  # Letters, digits, - and _: what /start allows.
    expires = (now or datetime.now(UTC)) + LINK_CODE_TTL
    bot.link_code_digest, bot.link_code_expires_at = _digest(code), expires
    return code, expires


def link_url(bot: TelegramBot, code: str) -> str:
    return f"https://t.me/{bot.username}?start={code}"


def _chat_name(chat: dict, sender: dict) -> str:
    name = " ".join(part for part in (sender.get("first_name"), sender.get("last_name")) if part)
    username = sender.get("username") or chat.get("username")
    if username:
        name = f"{name} (@{username})" if name else f"@{username}"
    return (name or str(chat.get("id")))[:200]


def _try_link(bot: TelegramBot, chat: dict, sender: dict, code: str, now: datetime) -> str:
    valid = (bot.link_code_digest is not None and bot.link_code_expires_at is not None
             and now < bot.link_code_expires_at and hmac.compare_digest(bot.link_code_digest, _digest(code)))
    if not valid:
        return EXPIRED_CODE
    if bot.chat_id is not None and bot.chat_id != chat["id"]:
        return ALREADY_LINKED
    bot.chat_id, bot.chat_name, bot.linked_at = chat["id"], _chat_name(chat, sender), now
    bot.link_code_digest = bot.link_code_expires_at = None
    return LINKED


def is_linked_chat(bot: TelegramBot, update: dict) -> bool:
    message = update.get("message") or (update.get("callback_query") or {}).get("message") or {}
    chat = message.get("chat") or {}
    return bot.chat_id is not None and chat.get("type") == "private" and chat.get("id") == bot.chat_id


def handle_link(bot: TelegramBot, update: dict, now: datetime | None = None) -> Reply | None:
    """Link a chat on /start <code>, or turn away a chat that is not linked.

    None when the update is for the linked chat (or is not a private text message), so
    the caller handles it as a message to the agent.
    """
    message = update.get("message")
    if not isinstance(message, dict):
        return None
    chat, sender = message.get("chat") or {}, message.get("from") or {}
    if chat.get("type") != "private" or not isinstance(chat.get("id"), int):
        return None  # Groups and channels are not supported; stay quiet there.
    text = (message.get("text") or "").strip()
    command, _, argument = text.partition(" ")
    if command.split("@")[0] == "/start" and argument.strip():
        return Reply(chat["id"], _try_link(bot, chat, sender, argument.strip(), now or datetime.now(UTC)))
    if bot.chat_id != chat["id"]:
        return Reply(chat["id"], PRIVATE_BOT)
    return None
