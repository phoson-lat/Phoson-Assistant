"""A small client for the Telegram Bot API.

The bot token is part of every request URL, so neither URLs nor transport errors are
logged or raised as they are: failures become TelegramError with Telegram's own
description, and httpx's request log is kept quiet.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Any

import httpx

# httpx logs each request's URL at INFO, and the URL carries the token.
logging.getLogger("httpx").setLevel(logging.WARNING)

TOKEN_RE = re.compile(r"^\d{5,15}:[A-Za-z0-9_-]{30,64}$")
TIMEOUT = httpx.Timeout(20.0, connect=5.0)
# Telegram's limit for one message's text.
MAX_TEXT = 4096


def api_url() -> str:
    return os.getenv("TELEGRAM_API_URL", "https://api.telegram.org").rstrip("/")


class TelegramError(RuntimeError):
    """A failed Bot API call. status 0 means Telegram could not be reached."""

    def __init__(self, status: int, description: str, retry_after: int | None = None):
        super().__init__(description)
        self.status = status
        self.retry_after = retry_after


def valid_token(token: str) -> bool:
    return bool(TOKEN_RE.fullmatch(token))


class BotApi:
    def __init__(self, token: str, client: httpx.Client | None = None):
        self._token = token
        self._client = client or httpx.Client(timeout=TIMEOUT)
        self._owns_client = client is None

    def __repr__(self) -> str:
        return "BotApi(token=***)"

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def __enter__(self) -> "BotApi":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def call(self, method: str, http_timeout: float | None = None, **params: Any) -> Any:
        body = {key: value for key, value in params.items() if value is not None}
        try:
            response = self._client.post(f"{api_url()}/bot{self._token}/{method}", json=body,
                                         timeout=httpx.Timeout(http_timeout, connect=5.0) if http_timeout else TIMEOUT)
        except httpx.HTTPError as exc:
            # The exception's text can carry the URL, and so the token.
            raise TelegramError(0, f"Could not reach Telegram ({type(exc).__name__})") from None
        try:
            data = response.json()
        except ValueError:
            raise TelegramError(response.status_code, f"Telegram answered {response.status_code}") from None
        if not isinstance(data, dict) or not data.get("ok"):
            data = data if isinstance(data, dict) else {}
            retry = (data.get("parameters") or {}).get("retry_after")
            raise TelegramError(int(data.get("error_code") or response.status_code),
                                str(data.get("description") or "Telegram refused the request")[:300],
                                retry if isinstance(retry, int) else None)
        return data.get("result")

    def get_me(self) -> dict:
        return self.call("getMe")

    def delete_webhook(self) -> None:
        # Updates come by long polling, which a webhook would block.
        self.call("deleteWebhook", drop_pending_updates=False)

    def get_updates(self, offset: int, timeout: int = 25) -> list[dict]:
        result = self.call("getUpdates", http_timeout=timeout + 10, offset=offset, timeout=timeout,
                           allowed_updates=["message", "callback_query"])
        return result if isinstance(result, list) else []

    def send_message(self, chat_id: int, text: str, reply_markup: dict | None = None,
                     parse_mode: str | None = None) -> dict:
        return self.call("sendMessage", chat_id=chat_id, text=text[:MAX_TEXT], reply_markup=reply_markup,
                         parse_mode=parse_mode, link_preview_options={"is_disabled": True})

    def edit_message_text(self, chat_id: int, message_id: int, text: str, reply_markup: dict | None = None,
                          parse_mode: str | None = None) -> None:
        try:
            self.call("editMessageText", chat_id=chat_id, message_id=message_id, text=text[:MAX_TEXT],
                      reply_markup=reply_markup, parse_mode=parse_mode, link_preview_options={"is_disabled": True})
        except TelegramError as exc:
            if "message is not modified" not in str(exc):
                raise

    def answer_callback_query(self, callback_query_id: str, text: str | None = None) -> None:
        self.call("answerCallbackQuery", callback_query_id=callback_query_id, text=(text or None) and text[:200])

    def send_chat_action(self, chat_id: int, action: str = "typing") -> None:
        self.call("sendChatAction", chat_id=chat_id, action=action)
