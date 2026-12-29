"""Sending replies, approval requests and task results to the linked Telegram chat.

Everything is found from the database, not pushed by the worker, and recorded in
telegram_deliveries once sent, so each goes out once even across restarts (a crash
between sending and recording can repeat one):

- replies to runs queued from Telegram (payload channel "telegram"), also read aloud
  after the text when the user's voice settings ask for it;
- approvals from any of the user's agents, with buttons; once decided anywhere, the
  message is rewritten with the outcome and its buttons removed;
- results and failures of delegated task runs, labeled by agent and task.

Only what started after the chat was linked is sent. While a Telegram run works, the
chat shows "typing".
"""
from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from sqlalchemy import exists, select, true
from sqlalchemy.orm import aliased

from backend import proactivity, suggestions
from backend.github.app import decrypt
from backend.infrastructure.database.session import SessionLocal
from backend.models.agent import Agent
from backend.models.approval import Approval
from backend.models.attachment import MessageAttachment
from backend.models.conversation import Conversation, Message
from backend.models.delegated_task import DelegatedTask
from backend.models.telegram import TelegramBot, TelegramDelivery
from backend.models.voice import VoiceSettings
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent
from backend.tasks.cancel import streamed_text
from backend.telegram import format as tg_format
from backend.telegram import notices, remote, speech
from backend.telegram.chat import CHANNEL, approval_context
from backend.telegram.client import BotApi, TelegramError
from backend.telegram.files import send_file
from backend.telegram.voice_settings import settings_of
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
    # HTML goes as one message (with buttons); Markdown is converted and split.
    html: bool = False
    markup: dict | None = None
    # Rewrite this message instead of sending a new one.
    edit_message_id: int | None = None
    # A file the agent shared, sent after its run's text.
    attachment: MessageAttachment | None = None
    # Sends a run's text before its files: (run id, 0 for text, 1 for files, file id).
    order: tuple = ()
    # How to also say the text, once it is sent: (language, voice, speed, service or None).
    speak: tuple = ()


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
    out = []
    settings = settings_of(session, bot.user_id)
    service = remote.speaker_of(session, settings) if tasks else None
    for task in tasks:
        text = reply_text(session, task)
        message = session.get(Message, task.message_id)
        out.append(Outgoing(f"reply:{task.id}", text, order=(task.id, 0, 0),
                            speak=spoken_as(settings, task, text, message.content if message else "", service)))
    return out


def spoken_as(settings: VoiceSettings, task: WorkerTask, text: str, written: str = "",
              service: remote.Service | None = None) -> tuple:
    """(language, voice, speed, service) for a reply to be read aloud, by the settings as they are now."""
    asked = str(task.payload.get("voice") or "")
    if task.status != "done" or text == NO_TEXT or settings.voice_replies == "never" or (
            settings.voice_replies != "always" and not asked):
        return ()
    language = asked or speech.language_of(text, written)
    if not speech.speaks(language):
        return ()
    return language, settings.voice_es if language == "es" else settings.voice_en, settings.voice_speed, service


def _not_sent(bot: TelegramBot, key):
    # An alias, so the check never correlates with a delivery the outer query joins.
    sent = aliased(TelegramDelivery)
    return ~exists(select(sent.key).where(sent.bot_id == bot.id, sent.key == key))


def _since_linked(bot: TelegramBot, column):
    return column >= bot.linked_at if bot.linked_at is not None else true()


def pending_approvals(session, bot: TelegramBot) -> list[Outgoing]:
    key = "approval:" + Approval.id.cast(TelegramDelivery.key.type)
    approvals = session.scalars(select(Approval).where(
        Approval.user_id == bot.user_id, Approval.status == "pending",
        _since_linked(bot, Approval.created_at), _not_sent(bot, key),
    ).order_by(Approval.id).limit(BATCH)).all()
    out = []
    for approval in approvals:
        agent_name, title = approval_context(session, approval)
        out.append(Outgoing(f"approval:{approval.id}", notices.approval_text(approval, agent_name, title), html=True,
                            markup=notices.approval_markup(approval)))
    return out


def closed_approvals(session, bot: TelegramBot) -> list[Outgoing]:
    """Approvals decided elsewhere (or by a written answer) whose message still has buttons."""
    rows = session.execute(select(Approval, TelegramDelivery.message_id).join(
        TelegramDelivery, (TelegramDelivery.bot_id == bot.id)
        & (TelegramDelivery.key == "approval:" + Approval.id.cast(TelegramDelivery.key.type)),
    ).where(Approval.user_id == bot.user_id, Approval.status != "pending", TelegramDelivery.message_id.is_not(None),
            _not_sent(bot, "approval-closed:" + Approval.id.cast(TelegramDelivery.key.type)))
        .order_by(Approval.id).limit(BATCH)).all()
    out = []
    for approval, message_id in rows:
        agent_name, title = approval_context(session, approval)
        out.append(Outgoing(f"approval-closed:{approval.id}", notices.decided_text(approval, agent_name, title),
                            html=True, markup={"inline_keyboard": []}, edit_message_id=message_id))
    return out


def task_results(session, bot: TelegramBot) -> list[Outgoing]:
    key = "task-run:" + WorkerTask.id.cast(TelegramDelivery.key.type)
    rows = session.execute(select(WorkerTask, DelegatedTask.title, Agent.name)
                           .join(DelegatedTask, DelegatedTask.conversation_id == WorkerTask.conversation_id)
                           .outerjoin(Agent, Agent.id == DelegatedTask.agent_id)
                           .where(DelegatedTask.user_id == bot.user_id, WorkerTask.status.in_(tuple(FINISHED)),
                                  _since_linked(bot, WorkerTask.created_at), _not_sent(bot, key))
                           .order_by(WorkerTask.id).limit(BATCH)).all()
    return [Outgoing(f"task-run:{task.id}", notices.task_notice(agent_name, title, reply_text(session, task)),
                     order=(task.id, 0, 0)) for task, title, agent_name in rows]


def _brief_voice(session, settings: VoiceSettings, task: WorkerTask, text: str) -> tuple:
    """The morning brief, read aloud when the user asked for that."""
    if not task.payload.get("speak") or task.status != "done":
        return ()
    language = speech.language_of(text, "")
    if not speech.speaks(language):
        return ()
    voice = settings.voice_es if language == "es" else settings.voice_en
    return language, voice, settings.voice_speed, remote.speaker_of(session, settings)


def proactive_notes(session, bot: TelegramBot) -> list[Outgoing]:
    """What the background checks found worth saying; the quiet ones send nothing."""
    key = "proactive:" + WorkerTask.id.cast(TelegramDelivery.key.type)
    tasks = session.scalars(select(WorkerTask).join(Conversation, Conversation.id == WorkerTask.conversation_id)
                            .where(Conversation.user_id == bot.user_id, WorkerTask.payload["trigger"].astext.in_(proactivity.SPOKEN_UP),
                                   WorkerTask.status == "done", WorkerTask.payload["quiet"].astext.is_distinct_from("true"),
                                   _since_linked(bot, WorkerTask.created_at), _not_sent(bot, key))
                            .order_by(WorkerTask.id).limit(BATCH)).all()
    out = []
    settings = settings_of(session, bot.user_id)
    for task in tasks:
        text = reply_text(session, task)
        if text != NO_TEXT and not proactivity.is_quiet(text):
            out.append(Outgoing(f"proactive:{task.id}", text, order=(task.id, 0, 0),
                                speak=_brief_voice(session, settings, task, text)))
    return out


def suggestion_notes(session, bot: TelegramBot) -> list[Outgoing]:
    """Each open suggestion, once, with its buttons; held back while notifications are off or quiet."""
    if proactivity.muted(session, bot.user_id):
        return []
    return [Outgoing(f"suggestion:{item.id}", notices.suggestion_text(item.title, item.reason, item.kind, item.request), html=True,
                     markup=notices.suggestion_markup(item.id))
            for item in reversed(suggestions.pending(session, bot.user_id))
            if (bot.linked_at is None or item.created_at >= bot.linked_at)
            and session.get(TelegramDelivery, (bot.id, f"suggestion:{item.id}")) is None]


def run_files(session, bot: TelegramBot) -> list[Outgoing]:
    """Files the agent shared in finished Telegram runs and delegated task runs."""
    key = "file:" + MessageAttachment.id.cast(TelegramDelivery.key.type)
    from_telegram = WorkerTask.payload["channel"].astext == CHANNEL
    from_task = exists(select(DelegatedTask.id).where(DelegatedTask.conversation_id == WorkerTask.conversation_id))
    rows = session.execute(select(MessageAttachment, WorkerTask.id)
                           .join(WorkerTask, WorkerTask.id == MessageAttachment.worker_task_id)
                           .join(Conversation, Conversation.id == WorkerTask.conversation_id)
                           .where(Conversation.user_id == bot.user_id, MessageAttachment.call_id.is_not(None),
                                  WorkerTask.status.in_(tuple(FINISHED)), from_telegram | from_task,
                                  _since_linked(bot, WorkerTask.created_at), _not_sent(bot, key))
                           .order_by(MessageAttachment.id).limit(BATCH)).all()
    return [Outgoing(f"file:{item.id}", item.filename, attachment=item, order=(task_id, 1, item.id)) for item, task_id in rows]


def is_working(session, bot: TelegramBot) -> bool:
    return session.scalar(_telegram_runs(bot).with_only_columns(WorkerTask.id)
                          .where(WorkerTask.status == "running").limit(1)) is not None


def send_markdown(api: BotApi, chat_id: int, text: str) -> None:
    """Send Markdown as Telegram HTML, piece by piece, with each table as a rich message."""
    for segment in tg_format.segments(text):
        if isinstance(segment, tg_format.Table):
            _send_table(api, chat_id, segment)
        else:
            _send_pieces(api, chat_id, segment)


def _send_table(api: BotApi, chat_id: int, table: tg_format.Table) -> None:
    if len(table.header) <= tg_format.MAX_COLUMNS:
        try:
            api.send_rich_message(chat_id, tg_format.table_html(table))
            return
        except TelegramError as exc:
            # 400: over another limit or malformed; 404: a Bot API server without rich messages.
            if exc.status not in (400, 404):
                raise
            logger.warning("Telegram refused a table; sending it as text: %s", exc)
    _send_pieces(api, chat_id, tg_format.table_text(table))


def _send_pieces(api: BotApi, chat_id: int, text: str) -> None:
    """Plain text if Telegram refuses the HTML."""
    for piece in tg_format.split(text):
        try:
            api.send_message(chat_id, tg_format.to_html(piece), parse_mode="HTML")
        except TelegramError as exc:
            if exc.status != 400:
                raise
            api.send_message(chat_id, piece)


def send_item(api: BotApi, chat_id: int, item: Outgoing) -> int | None:
    """Send or rewrite one item; the id of the message sent, when there is one."""
    if item.attachment is not None:
        send_file(api, chat_id, item.attachment)
        return None
    if item.edit_message_id is not None:
        api.edit_message_text(chat_id, item.edit_message_id, item.text, reply_markup=item.markup, parse_mode="HTML")
        return item.edit_message_id
    if item.html:
        sent = api.send_message(chat_id, item.text, reply_markup=item.markup, parse_mode="HTML")
        return sent.get("message_id") if isinstance(sent, dict) else None
    send_markdown(api, chat_id, item.text)
    return None


def say(api: BotApi, chat_id: int, item: Outgoing) -> None:
    """The voice note that follows a text. The text is already there, so a failure only logs."""
    try:
        api.send_chat_action(chat_id, "record_voice")
        started = time.monotonic()
        audio = speech.synthesize(item.text, *item.speak)
        if audio:
            logger.info("Voice reply made in %.1f s (%s, %s characters)", time.monotonic() - started, item.speak[0], len(item.text))
            api.send_voice(chat_id, audio)
    except Exception:  # noqa: BLE001 - a missing model must not stop delivery
        logger.exception("Could not send a voice reply")


class Deliverer(threading.Thread):
    def __init__(self, api_factory: Callable[[str], BotApi] = BotApi, sessions=None):
        super().__init__(name="telegram-delivery", daemon=True)
        self.stopping = threading.Event()
        self._api_factory, self._sessions = api_factory, sessions or SessionLocal
        self._apis: dict[int, tuple[str, BotApi]] = {}
        self._typed: dict[int, float] = {}
        # Speech is slow (the first time it downloads a model), so it never holds up delivery.
        self.voices = ThreadPoolExecutor(max_workers=1, thread_name_prefix="telegram-voice")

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
            work = []
            for bot in bots:
                # A run's text, then its files, run by run; then approvals.
                runs = sorted([*pending_replies(session, bot), *task_results(session, bot), *proactive_notes(session, bot),
                               *run_files(session, bot)],
                              key=lambda item: item.order)
                work.append((bot, [*runs, *suggestion_notes(session, bot), *pending_approvals(session, bot), *closed_approvals(session, bot)],
                             is_working(session, bot)))
        for bot, outgoing, working in work:
            api = self._api(bot)
            for item in outgoing:
                message_id = None
                try:
                    message_id = send_item(api, bot.chat_id, item)
                except TelegramError as exc:
                    if exc.status in (0, 429) or exc.status >= 500:
                        logger.warning("Could not send a Telegram reply; will retry: %s", exc)
                        break  # Keep the order: try this one again before the next.
                    # The chat blocked the bot, or the bot is gone: retrying would not help.
                    logger.warning("Telegram refused a reply; dropping it: %s", exc)
                with self._sessions.begin() as session:
                    session.merge(TelegramDelivery(bot_id=bot.id, key=item.key, message_id=message_id))
                if item.speak:
                    self.voices.submit(say, api, bot.chat_id, item)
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
