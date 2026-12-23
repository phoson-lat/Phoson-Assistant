"""The Telegram listener: long-polls each user's bot and handles what it receives.

Long polling needs no public URL, so the deployment keeps its single public port. One
thread per bot; the bot list is re-read every few seconds, so connecting, replacing or
removing a bot in the web app takes effect without a restart. Each update is handled in
its own transaction with the bot's offset, so a restart never handles one twice.
"""
from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime

from sqlalchemy import select

from backend.github.app import decrypt
from backend.infrastructure.database.session import SessionLocal
from backend.models.telegram import TelegramBot
from backend.models.voice import VoiceSettings
from backend.telegram import remote, speech, voice
from backend.telegram.chat import handle_chat
from backend.telegram.client import BotApi, TelegramError
from backend.telegram.delivery import Deliverer
from backend.telegram.files import Refused, fetch, has_file, has_voice, hear
from backend.telegram.linking import Reply, handle_link, is_linked_chat
from backend.telegram.voice_settings import settings_of

logger = logging.getLogger(__name__)

POLL_TIMEOUT = 25
REFRESH_SECONDS = 5
HEARTBEAT_SECONDS = 20

# Handles an update from the linked chat, inside the update's transaction; returns replies to send.
ChatHandler = Callable[..., list[Reply]]


def process_update(bot_row_id: int, update: dict, on_chat: ChatHandler = handle_chat,
                   sessions=None, files: list | tuple = ()) -> list[Reply]:
    """Handle one update and move the bot's offset past it, in one transaction."""
    sessions = sessions or SessionLocal
    update_id = update.get("update_id")
    if not isinstance(update_id, int):
        return []
    with sessions.begin() as session:
        bot = session.get(TelegramBot, bot_row_id, with_for_update=True)
        if bot is None or update_id < bot.update_offset:
            return []
        reply = handle_link(bot, update)
        if reply is not None:
            replies = [reply]
        elif is_linked_chat(bot, update):
            replies = on_chat(session, bot, update, files)
        else:
            replies = []
        bot.update_offset = update_id + 1
        bot.polled_at = datetime.now(UTC)
    return replies


def send(api: BotApi, replies: list[Reply]) -> None:
    for reply in replies:
        try:
            if reply.callback_query_id:
                api.answer_callback_query(reply.callback_query_id, reply.toast)
            if reply.edit_message_id:
                api.edit_message_text(reply.chat_id, reply.edit_message_id, reply.text,
                                      reply_markup=reply.reply_markup, parse_mode=reply.parse_mode)
            elif reply.text:
                api.send_message(reply.chat_id, reply.text, reply_markup=reply.reply_markup, parse_mode=reply.parse_mode)
        except TelegramError as exc:
            logger.warning("Could not send a Telegram message: %s", exc)


class BotListener(threading.Thread):
    """Polls one bot until it is removed or the listener stops."""

    def __init__(self, bot_row_id: int, on_chat: ChatHandler = handle_chat,
                 api_factory: Callable[[str], BotApi] = BotApi, sessions=None):
        super().__init__(name=f"telegram-bot-{bot_row_id}", daemon=True)
        self.bot_row_id = bot_row_id
        self.stopping = threading.Event()
        self._on_chat, self._api_factory, self._sessions = on_chat, api_factory, sessions or SessionLocal
        self._api: BotApi | None = None
        self._token_encrypted: str | None = None

    def _bot_api(self) -> tuple[BotApi, int, int | None] | None:
        with self._sessions() as session:
            bot = session.get(TelegramBot, self.bot_row_id)
            if bot is None:
                return None
            encrypted, offset, chat_id = bot.token_encrypted, bot.update_offset, bot.chat_id
        if self._api is None or encrypted != self._token_encrypted:
            if self._api is not None:
                self._api.close()
            self._api, self._token_encrypted = self._api_factory(decrypt(encrypted)), encrypted
        return self._api, offset, chat_id

    def _linked_bot(self, message: dict) -> TelegramBot | None:
        """The bot, when the message is from its linked chat. Read per update: the one before may have linked it."""
        with self._sessions() as session:
            bot = session.get(TelegramBot, self.bot_row_id)
            if bot is None or bot.chat_id is None or (message.get("chat") or {}).get("id") != bot.chat_id:
                return None
            return bot

    def _voice_input(self, bot: TelegramBot) -> tuple[bool, remote.Service | None]:
        """Whether voice notes are understood, and the outside service that transcribes them."""
        with self._sessions() as session:
            settings = settings_of(session, bot.user_id)
            current = session.get(TelegramBot, bot.id)
            if current is None or current.chat_id != bot.chat_id:
                return True, None  # Unlinked meanwhile: the audio must not leave this server.
            if not settings.voice_input:
                return False, None
            return True, remote.service_for(session, settings, settings.transcriber, settings.transcription_model)

    def _stamp(self) -> None:
        with self._sessions.begin() as session:
            bot = session.get(TelegramBot, self.bot_row_id)
            if bot is not None:
                bot.polled_at = datetime.now(UTC)

    @contextmanager
    def _alive(self) -> Iterator[None]:
        """Keeps saying the bot is being listened to while a long file or voice note is handled."""
        done = threading.Event()

        def beat() -> None:
            while not done.wait(HEARTBEAT_SECONDS):
                try:
                    self._stamp()
                except Exception:  # noqa: BLE001 - only the status shown in the web app depends on it
                    logger.warning("Could not record that bot %s is alive", self.bot_row_id)

        thread = threading.Thread(target=beat, daemon=True)
        thread.start()
        try:
            yield
        finally:
            done.set()
            thread.join()

    def poll_once(self, timeout: int = POLL_TIMEOUT) -> bool:
        """One long poll; False once the bot is gone."""
        current = self._bot_api()
        if current is None:
            return False
        api, offset, _ = current
        updates = api.get_updates(offset, timeout=timeout)
        for update in updates:
            # Files are downloaded (and voice notes transcribed) before the update's transaction,
            # and only from the linked chat.
            message = update.get("message") or {}
            files = []
            linked = self._linked_bot(message) if has_voice(message) or has_file(message) else None
            understands, transcriber = self._voice_input(linked) if linked is not None and has_voice(message) else (True, None)
            if not understands:
                files = [Refused("Voice notes are turned off. Turn them on in Settings, or write it.")]
            elif linked is not None:
                with self._alive():
                    if has_voice(message):
                        try:  # Transcribing takes a while; the first time, the model is downloaded too.
                            api.send_chat_action((message.get("chat") or {}).get("id"))
                        except TelegramError:
                            pass
                        files = [hear(api, message, transcriber)]
                    else:
                        fetched = fetch(api, message)
                        files = [fetched] if fetched is not None else []
            send(api, process_update(self.bot_row_id, update, self._on_chat, self._sessions, files))
        if not updates:
            self._stamp()
        return True

    def run(self) -> None:
        failures = 0
        while not self.stopping.is_set():
            try:
                if not self.poll_once():
                    break
                failures = 0
            except TelegramError as exc:
                failures += 1
                if exc.status == 409 and self._api is not None:
                    # A webhook blocks polling; another poller for the same bot also gives 409.
                    try:
                        self._api.delete_webhook()
                    except TelegramError:
                        pass
                    wait = 5
                elif exc.status in (401, 404):
                    logger.warning("Telegram rejected bot %s's token; waiting for a new one", self.bot_row_id)
                    wait = 60
                else:
                    wait = exc.retry_after or min(60, 2 ** min(failures, 6))
                    logger.warning("Telegram polling failed for bot %s: %s", self.bot_row_id, exc)
                self.stopping.wait(wait)
            except Exception:  # noqa: BLE001 - keep listening after an unexpected error
                failures += 1
                logger.exception("Telegram update handling failed for bot %s", self.bot_row_id)
                self.stopping.wait(min(60, 2 ** min(failures, 6)))
        if self._api is not None:
            self._api.close()


def preload_voice(sessions=None) -> None:
    """Models already downloaded are loaded at start, when some bot still uses voice."""
    with (sessions or SessionLocal)() as session:
        chosen = [settings_of(session, user_id) for user_id in session.scalars(select(TelegramBot.user_id))]
    bots = [(s.voice_input, s.voice_replies, s.transcriber, s.speaker) for s in chosen]
    try:
        if any(understands and transcriber == "local" for understands, _, transcriber, _ in bots):
            voice.preload()
        if any(replies != "never" and speaker == "local" for _, replies, _, speaker in bots):
            speech.preload()
    except Exception:  # noqa: BLE001 - they load again on first use
        logger.warning("Could not load the voice models ahead of time", exc_info=True)


def run_listener(on_chat: ChatHandler = handle_chat) -> None:
    listeners: dict[int, BotListener] = {}
    Deliverer().start()
    logger.info("Telegram listener started")
    threading.Thread(target=preload_voice, name="telegram-preload", daemon=True).start()
    while True:
        try:
            with SessionLocal() as session:
                ids = set(session.scalars(select(TelegramBot.id)).all())
        except Exception:  # noqa: BLE001 - the database may be restarting
            logger.exception("Could not read Telegram bots")
            ids = set(listeners)
        for row_id, listener in list(listeners.items()):
            if row_id not in ids or not listener.is_alive():
                listener.stopping.set()
                del listeners[row_id]
        for row_id in ids - set(listeners):
            listeners[row_id] = BotListener(row_id, on_chat)
            listeners[row_id].start()
        time.sleep(REFRESH_SECONDS)
