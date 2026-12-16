"""Sending replies to the linked Telegram chat.

Replies are found from the database, not pushed by the worker: a run queued from
Telegram (payload channel "telegram") that has finished and is not yet in
telegram_deliveries is sent, then recorded, so each goes out once even across restarts
(a crash between sending and recording can repeat one). While such a run works, the
chat shows "typing".
"""
from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from sqlalchemy import exists, select

from backend.github.app import decrypt
from backend.infrastructure.database.session import SessionLocal
from backend.models.conversation import Conversation
from backend.models.telegram import TelegramBot, TelegramDelivery
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent
from backend.tasks.cancel import streamed_text
from backend.telegram import format as tg_format
from backend.telegram.chat import CHANNEL
from backend.telegram.client import BotApi, TelegramError
from backend.worker_status import FINISHED

logger = logging.getLogger(__name__)

INTERVAL = 1.0
# Telegram shows "typing" for about 5 seconds per call.
TYPING_EVERY = 4.5
BATCH = 20
NO_TEXT = "Done. This reply has no text; the web app shows what I did."


@dataclass
class Outgoing:
    key: str
    text: str


def _last_event(session, task: WorkerTask, kind: str) -> dict:
    data = session.scalar(select(WorkerTaskEvent.data).where(
        WorkerTaskEvent.worker_task_id == task.id, WorkerTaskEvent.type == kind,
    ).order_by(WorkerTaskEvent.sequence.desc()).limit(1))
    return data or {}


def reply_text(session, task: WorkerTask) -> str:
    if task.status == "done":
        return str(_last_event(session, task, "assistant.completed").get("content") or "").strip() or NO_TEXT
    written = streamed_text(session, task).strip()
    if task.status == "cancelled":
        return f"{written}\n\n_Stopped._" if written else "_Stopped._"
    detail = str(_last_event(session, task, "task.failed").get("detail") or "").strip()
    note = f"⚠️ This reply failed{f': {detail}' if detail else '.'}"
    return f"{written}\n\n{note}" if written else note


def _telegram_runs(bot: TelegramBot):
    return (select(WorkerTask).join(Conversation, Conversation.id == WorkerTask.conversation_id)
            .where(Conversation.user_id == bot.user_id, WorkerTask.payload["channel"].astext == CHANNEL))


def pending_replies(session, bot: TelegramBot) -> list[Outgoing]:
    sent = exists(select(TelegramDelivery.key).where(
        TelegramDelivery.bot_id == bot.id, TelegramDelivery.key == "reply:" + WorkerTask.id.cast(TelegramDelivery.key.type)))
    query = _telegram_runs(bot).where(WorkerTask.status.in_(tuple(FINISHED)), ~sent)
    if bot.linked_at is not None:
        query = query.where(WorkerTask.created_at >= bot.linked_at)
    tasks = session.scalars(query.order_by(WorkerTask.id).limit(BATCH)).all()
    return [Outgoing(f"reply:{task.id}", reply_text(session, task)) for task in tasks]


def is_working(session, bot: TelegramBot) -> bool:
    return session.scalar(_telegram_runs(bot).with_only_columns(WorkerTask.id)
                          .where(WorkerTask.status == "running").limit(1)) is not None


def send_markdown(api: BotApi, chat_id: int, text: str) -> None:
    """Send Markdown as Telegram HTML, piece by piece; plain text if Telegram refuses the HTML."""
    for piece in tg_format.split(text):
        try:
            api.send_message(chat_id, tg_format.to_html(piece), parse_mode="HTML")
        except TelegramError as exc:
            if exc.status != 400:
                raise
            api.send_message(chat_id, piece)


class Deliverer(threading.Thread):
    def __init__(self, api_factory: Callable[[str], BotApi] = BotApi, sessions=None):
        super().__init__(name="telegram-delivery", daemon=True)
        self.stopping = threading.Event()
        self._api_factory, self._sessions = api_factory, sessions or SessionLocal
        self._apis: dict[int, tuple[str, BotApi]] = {}
        self._typed: dict[int, float] = {}

    def _api(self, bot: TelegramBot) -> BotApi:
        cached = self._apis.get(bot.id)
        if cached is None or cached[0] != bot.token_encrypted:
            if cached is not None:
                cached[1].close()
            cached = (bot.token_encrypted, self._api_factory(decrypt(bot.token_encrypted)))
            self._apis[bot.id] = cached
        return cached[1]

    def deliver_once(self) -> None:
        with self._sessions() as session:
            bots = session.scalars(select(TelegramBot).where(TelegramBot.chat_id.is_not(None))).all()
            work = [(bot, pending_replies(session, bot), is_working(session, bot)) for bot in bots]
        for bot, outgoing, working in work:
            api = self._api(bot)
            for item in outgoing:
                try:
                    send_markdown(api, bot.chat_id, item.text)
                except TelegramError as exc:
                    if exc.status in (0, 429) or exc.status >= 500:
                        logger.warning("Could not send a Telegram reply; will retry: %s", exc)
                        break  # Keep the order: try this one again before the next.
                    # The chat blocked the bot, or the bot is gone: retrying would not help.
                    logger.warning("Telegram refused a reply; dropping it: %s", exc)
                with self._sessions.begin() as session:
                    session.merge(TelegramDelivery(bot_id=bot.id, key=item.key))
            if working and time.monotonic() - self._typed.get(bot.id, 0) >= TYPING_EVERY:
                self._typed[bot.id] = time.monotonic()
                try:
                    api.send_chat_action(bot.chat_id)
                except TelegramError:
                    pass

    def run(self) -> None:
        while not self.stopping.is_set():
            try:
                self.deliver_once()
            except Exception:  # noqa: BLE001 - keep delivering after an unexpected error
                logger.exception("Telegram delivery failed")
                self.stopping.wait(5)
            self.stopping.wait(INTERVAL)
