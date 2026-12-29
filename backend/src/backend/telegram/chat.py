"""Messages from the linked Telegram chat, to the user's primary agent.

Each text message is queued like a chat message from the web app, in the bot's current
conversation (made on first use; /new starts another), with the payload's channel set
so its reply goes back to Telegram. Messages sent while the agent works wait their turn.
"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from backend import suggestions
from backend.approvals.decisions import DecisionError, answer, approve_or_reject, decide
from backend.integrations.engine.questions import ASK_USER
from backend.models.agent import Agent
from backend.models.approval import Approval
from backend.models.delegated_task import DelegatedTask
from backend.models.telegram import TelegramDelivery
from backend.telegram import notices, speech
from backend.telegram.files import IncomingFile, Refused, Transcript, store
from backend.telegram.voice_settings import settings_of

from backend.models.conversation import Conversation, Message
from backend.models.telegram import TelegramBot
from backend.models.worker_task import WorkerTask
from backend.tasks.service import enqueue_message
from backend.telegram.linking import Reply
from backend.worker_status import PENDING

CHANNEL = "telegram"
# Messages that may wait for the agent at once; more are turned away until it catches up.
MAX_WAITING = 5
MAX_TEXT = 20_000

GREETING = "Hi! Write to me here as you would in the web app, and send voice notes, files or photos too. /new starts a new conversation."
NEW_CONVERSATION = "Started a new conversation. What should we work on?"
TEXT_ONLY = "I can read text, voice notes, photos and files here. Stickers are not supported yet."
BUSY = "I'm still working on your earlier messages. Send this again once I answer."
TOO_LONG = f"That message is too long for me (the limit is {MAX_TEXT:,} characters)."


def _conversation(session, bot: TelegramBot, first_text: str) -> Conversation:
    conversation = session.get(Conversation, bot.conversation_id) if bot.conversation_id else None
    if conversation is None or conversation.user_id != bot.user_id:
        title = " ".join(first_text.split())[:60] or "Telegram"
        conversation = Conversation(user_id=bot.user_id, title=f"Telegram · {title}"[:200], channel=CHANNEL)
        session.add(conversation)
        session.flush()
        bot.conversation_id = conversation.id
    return conversation


def approval_context(session, approval: Approval) -> tuple[str | None, str | None]:
    """The asking agent's name and the task (or conversation) title, for the message."""
    agent = session.get(Agent, approval.agent_id) if approval.agent_id else None
    row = session.execute(select(DelegatedTask.title, Conversation.title)
                          .select_from(WorkerTask).join(Conversation, Conversation.id == WorkerTask.conversation_id)
                          .outerjoin(DelegatedTask, DelegatedTask.conversation_id == Conversation.id)
                          .where(WorkerTask.id == approval.worker_task_id)).first()
    return (agent.name if agent else None), ((row[0] or row[1]) if row else None)


def mark_closed(session, bot: TelegramBot, approval_id: int) -> None:
    """The approval's message already shows its outcome: delivery need not rewrite it."""
    session.execute(insert(TelegramDelivery).values(bot_id=bot.id, key=f"approval-closed:{approval_id}")
                    .on_conflict_do_nothing())


def _suggestion(session, bot: TelegramBot, base: Reply, message: dict, suggestion_id: int, accepted: bool) -> list[Reply]:
    """Accepting an action does it here; an automation stays open to be saved in the web app."""
    # Locked first: the web app may be deciding the same one.
    suggestion = suggestions.open_suggestion(session, bot.user_id, suggestion_id)
    if suggestion is None:
        base.toast = "This suggestion is no longer open."
        return [base]
    if accepted and suggestion.kind == "automation":
        base.toast = "Open Phoson Assistant in your browser to review and save it."
        return [base]
    if accepted:
        conversation = _conversation(session, bot, suggestion.request)
        waiting = session.scalar(select(func.count()).select_from(WorkerTask).where(
            WorkerTask.conversation_id == conversation.id, WorkerTask.status.in_(tuple(PENDING))))
        if waiting >= MAX_WAITING:
            base.toast = BUSY[:200]
            return [base]
        enqueue_message(session, conversation.id, suggestion.request, {"channel": CHANNEL})
    suggestions.decide(session, bot.user_id, suggestion_id, "accepted" if accepted else "dismissed")
    base.toast = "On it." if accepted else "Dismissed."
    if isinstance(message.get("message_id"), int):
        base.edit_message_id = message["message_id"]
        base.text = notices.suggestion_text(suggestion.title, suggestion.reason, suggestion.kind, suggestion.request) + (
            "\n\n<b>✅ Accepted</b>" if accepted else "\n\n<b>Dismissed</b>")
        base.parse_mode = "HTML"
        base.reply_markup = {"inline_keyboard": []}
    return [base]


def _press(session, bot: TelegramBot, query: dict) -> list[Reply]:
    """A button under an approval message: decide it, then rewrite the message with the outcome."""
    message = query.get("message") or {}
    parsed = notices.parse_callback(str(query.get("data") or ""))
    base = Reply(bot.chat_id, "", callback_query_id=str(query.get("id") or "") or None)
    if parsed is None:
        base.toast = "This button no longer works."
        return [base]
    kind, approval_id, choice = parsed
    if kind == "sg":
        return _suggestion(session, bot, base, message, approval_id, choice == "a")
    approval = session.scalar(select(Approval).where(Approval.id == approval_id, Approval.user_id == bot.user_id))
    if approval is None:
        base.toast = "This request no longer exists."
        return [base]
    try:
        if kind == "ap":
            decide(session, approval_id, bot.user_id, approve_or_reject("approve" if choice == "a" else "reject"))
        else:
            question = notices.single_question(approval)
            options = (question or {}).get("options") or []
            if question is None or int(choice) >= len(options):
                raise DecisionError(422, "Answer this one in the web app.")
            decide(session, approval_id, bot.user_id, answer({question["id"]: {"selected": [options[int(choice)]["id"]]}}))
        base.toast = "Done."
    except DecisionError as exc:
        base.toast = str(exc)
        if exc.status != 409:
            return [base]
    session.refresh(approval)
    agent_name, title = approval_context(session, approval)
    mark_closed(session, bot, approval.id)
    if isinstance(message.get("message_id"), int):
        base.edit_message_id = message["message_id"]
        base.text = notices.decided_text(approval, agent_name, title)
        base.parse_mode = "HTML"
        base.reply_markup = {"inline_keyboard": []}
    return [base]


def _waiting_question(session, bot: TelegramBot) -> Approval | None:
    """A single question the current conversation's run is waiting on, that takes a written answer."""
    if bot.conversation_id is None:
        return None
    approval = session.scalar(select(Approval).join(WorkerTask, WorkerTask.id == Approval.worker_task_id).where(
        WorkerTask.conversation_id == bot.conversation_id, Approval.status == "pending", Approval.tool_name == ASK_USER,
    ).order_by(Approval.id.desc()).limit(1))
    question = notices.single_question(approval) if approval else None
    return approval if question and question.get("allow_other") else None


def _album_message(session, bot: TelegramBot, group: str) -> Message | None:
    """The user message an album's earlier photo started, while its run has not begun.

    Locks the run, so the worker cannot claim it and read its files before this photo joins.
    """
    if bot.conversation_id is None:
        return None
    return session.scalar(select(Message).join(WorkerTask, WorkerTask.message_id == Message.id).where(
        WorkerTask.conversation_id == bot.conversation_id, WorkerTask.status == "queued", WorkerTask.attempts == 0,
        WorkerTask.payload["media_group"].astext == group,
    ).order_by(WorkerTask.id.desc()).limit(1).with_for_update(of=WorkerTask))


def _shown_back(chat_id: int, spoken: str) -> list[Reply]:
    """The whole transcript, in as many messages as Telegram needs."""
    text = f"🎤 {spoken}" if spoken else ""
    return [Reply(chat_id, text[start:start + 4000]) for start in range(0, len(text), 4000)]


def handle_chat(session, bot: TelegramBot, update: dict, files: list | tuple = ()) -> list[Reply]:
    if bot.chat_id is None:
        return []
    if isinstance(update.get("callback_query"), dict):
        return _press(session, bot, update["callback_query"])
    message = update.get("message")
    if not isinstance(message, dict):
        return []
    chat_id = bot.chat_id
    text = (message.get("text") or message.get("caption") or "").strip()
    refused = [item.reason for item in files if isinstance(item, Refused)]
    incoming = [item for item in files if isinstance(item, IncomingFile)]
    note = next((item for item in files if isinstance(item, Transcript)), None)
    spoken = note.text if note else ""
    written, text = text, spoken or text
    # Shown back, so a word misheard is noticed.
    heard = _shown_back(chat_id, spoken)
    if refused and not incoming:
        return [Reply(chat_id, " ".join(refused))]
    if not text and not incoming:
        return [Reply(chat_id, TEXT_ONLY)]
    command = text.split(maxsplit=1)[0].split("@")[0].lower() if text.startswith("/") and not spoken else ""
    if command == "/start":
        return [Reply(chat_id, GREETING)]
    if command == "/new":
        bot.conversation_id = None
        return [Reply(chat_id, NEW_CONVERSATION)]
    if len(text) > MAX_TEXT:
        return [Reply(chat_id, TOO_LONG)]
    # The agent asked something here: a written reply answers it rather than queueing.
    question = _waiting_question(session, bot) if not incoming else None
    if question is not None:
        asked = notices.single_question(question)
        try:
            decide(session, question.id, bot.user_id, answer({asked["id"]: {"other": text[:2000]}}))
        except DecisionError:
            pass  # Decided meanwhile: treat it as a new message.
        else:
            return [*heard, Reply(chat_id, "Thanks, passing that on.")]
    group = message.get("media_group_id")
    if incoming and isinstance(group, str):
        # The rest of an album: its photos join the first one's message, while it waits.
        album = _album_message(session, bot, group)
        if album is not None:
            if text and not album.content:
                album.content = text
            for item in incoming:
                store(session, conversation_id=album.conversation_id, user_id=bot.user_id, message_id=album.id, file=item)
            return []
    conversation = _conversation(session, bot, text or (incoming[0].filename if incoming else ""))
    waiting = session.scalar(select(func.count(WorkerTask.id)).where(
        WorkerTask.conversation_id == conversation.id, WorkerTask.status.in_(PENDING)))
    if waiting >= MAX_WAITING:
        return [Reply(chat_id, BUSY)]
    payload = {"channel": CHANNEL, **({"media_group": group} if incoming and isinstance(group, str) else {})}
    if note and speech.speaks(note.language):
        payload["voice"] = note.language  # The language it was asked in.
    replies = settings_of(session, bot.user_id).voice_replies
    if replies == "always" or (replies == "when_spoken" and "voice" in payload):
        payload["aloud"] = True  # The agent is told to answer briefly.
    # The microphone tells the agent, and the web app, that the words were transcribed.
    user_message, _ = enqueue_message(session, conversation.id, "\n\n".join(filter(None, [f"🎤 {spoken}", written])) if spoken else text, payload=payload)
    for item in incoming:
        store(session, conversation_id=conversation.id, user_id=bot.user_id, message_id=user_message.id, file=item)
    return [Reply(chat_id, " ".join(refused))] if refused else heard
