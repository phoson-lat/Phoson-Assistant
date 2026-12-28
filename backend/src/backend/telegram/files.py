"""Files between the linked Telegram chat and the agent.

Incoming: a photo, document, video or audio file the user sends is downloaded (at most
the web app's attachment limit) and attached to their message like a web upload, so the
worker copies it into the sandbox and the agent can read or view it. A voice note is
transcribed instead, and its text is the message.

Outgoing: files the agent shared in a run are sent after its reply, images as photos
and everything else as documents, read from attachment storage.
"""
from __future__ import annotations

import logging
import mimetypes
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from backend.api.attachments import MAX_ATTACHMENT_BYTES, attachments_dir, safe_filename
from backend.models.attachment import MessageAttachment
from backend.telegram import remote, speech, voice
from backend.telegram.client import BotApi, TelegramError

logger = logging.getLogger(__name__)

# Telegram's limits for what a bot sends: photos up to 10 MB, documents up to 50 MB.
MAX_PHOTO_BYTES = 10 * 1024 * 1024
MAX_DOCUMENT_BYTES = 50 * 1024 * 1024
PHOTO_TYPES = {"image/jpeg", "image/png", "image/webp"}


@dataclass
class IncomingFile:
    filename: str
    mime_type: str
    data: bytes


@dataclass
class Transcript:
    """What the user said in a voice note."""
    text: str
    language: str = ""


@dataclass
class Refused:
    """A file that could not be taken, and why, in words for the user."""
    reason: str


def _described(message: dict) -> tuple[str, str, str, int | None] | None:
    """(file id, filename, MIME type, size) of the file in a message, if it has one."""
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    photos = message.get("photo")
    if isinstance(photos, list) and photos:
        largest = max(photos, key=lambda item: (item.get("file_size") or 0, item.get("width") or 0))
        return largest.get("file_id"), f"photo-{stamp}.jpg", "image/jpeg", largest.get("file_size")
    for kind, default_name in (("document", "file"), ("video", "video.mp4"), ("audio", "audio.mp3"), ("animation", "animation.mp4")):
        item = message.get(kind)
        if isinstance(item, dict) and item.get("file_id"):
            name = item.get("file_name") or default_name
            mime = item.get("mime_type") or mimetypes.guess_type(name)[0] or "application/octet-stream"
            return item["file_id"], name, mime, item.get("file_size")
    return None


def has_file(message: dict) -> bool:
    return _described(message) is not None


def has_voice(message: dict) -> bool:
    note = message.get("voice")
    return isinstance(note, dict) and bool(note.get("file_id"))


def hear(api: BotApi, message: dict, service: remote.Service | None = None) -> Transcript | Refused:
    """Download a voice note and transcribe it, with the chosen service or on this server."""
    note = message["voice"]
    seconds, size = note.get("duration"), note.get("file_size")
    too_long = Refused(f"That voice note is longer than {voice.MAX_SECONDS // 60} minutes, the most I can take.")
    if isinstance(seconds, int) and seconds > voice.MAX_SECONDS:
        return too_long
    if isinstance(size, int) and size > MAX_ATTACHMENT_BYTES:
        return Refused("That voice note is too large for me.")
    try:
        data = api.download(str(note["file_id"]), MAX_ATTACHMENT_BYTES)
    except TelegramError as exc:
        logger.warning("Could not download a Telegram voice note: %s", exc)
        return Refused("I could not download that voice note from Telegram. Try sending it again.")
    try:
        started = time.monotonic()
        text, language, by = transcribe_audio(data, service)
        logger.info("Voice note transcribed in %.1f s by %s (%s, %s s of audio)", time.monotonic() - started, by, language, seconds)
    except voice.TooLong:
        return too_long
    except Exception:  # noqa: BLE001 - a missing model or bad audio must not stop the bot
        logger.exception("Could not transcribe a voice note")
        return Refused("I could not transcribe that voice note. Try again, or write it.")
    return Transcript(text, language) if text else Refused("I could not hear any words in that voice note.")


def transcribe_audio(data: bytes, service: remote.Service | None, filename: str = "voice.ogg",
                     mime: str = "audio/ogg") -> tuple[str, str, str]:
    """(text, language, who did it); this server takes over when the service fails."""
    if service is not None:
        # The sender says how long a note is; the audio itself decides before it is sent out.
        voice.check_length(data)
        try:
            text, language = remote.transcribe(service, data, filename, mime)
            return text, language or speech.language_of(text), service.name
        except Exception as exc:  # noqa: BLE001
            logger.warning("%s could not transcribe a voice note (%s); using the local model", service.name, exc)
    return (*voice.transcribe(data), "this server")


def fetch(api: BotApi, message: dict) -> IncomingFile | Refused | None:
    described = _described(message)
    if described is None:
        return None
    file_id, filename, mime_type, size = described
    limit = MAX_ATTACHMENT_BYTES // (1024 * 1024)
    if isinstance(size, int) and size > MAX_ATTACHMENT_BYTES:
        return Refused(f"{filename} is larger than {limit} MB, the most I can take.")
    try:
        data = api.download(str(file_id), MAX_ATTACHMENT_BYTES)
    except TelegramError as exc:
        if exc.status == 413:
            return Refused(f"{filename} is larger than {limit} MB, the most I can take.")
        logger.warning("Could not download a Telegram file: %s", exc)
        return Refused(f"I could not download {filename} from Telegram. Try sending it again.")
    if not data:
        return Refused(f"{filename} is empty.")
    return IncomingFile(safe_filename(filename), mime_type[:100], data)


def store(session, *, conversation_id: int, user_id: int, message_id: int, file: IncomingFile) -> MessageAttachment:
    """Save the file like a web upload, attached to the user's message."""
    relative = f"{conversation_id}/{uuid.uuid4().hex}-{file.filename}"
    target = attachments_dir() / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(file.data)
    row = MessageAttachment(message_id=message_id, conversation_id=conversation_id, user_id=user_id, filename=file.filename,
                            mime_type=file.mime_type, size_bytes=len(file.data), storage_path=relative)
    session.add(row)
    return row


def send_file(api: BotApi, chat_id: int, attachment: MessageAttachment) -> None:
    """One file the agent shared; too large for Telegram, it says so instead."""
    path = attachments_dir() / attachment.storage_path
    try:
        data = path.read_bytes()
    except OSError:
        api.send_message(chat_id, f"📎 {attachment.filename} is no longer available.")
        return
    if attachment.mime_type in PHOTO_TYPES and len(data) <= MAX_PHOTO_BYTES:
        try:
            api.send_photo(chat_id, attachment.filename, data, attachment.mime_type, caption=attachment.filename)
            return
        except TelegramError as exc:
            if exc.status != 400:  # Telegram refuses some images as photos; send them as files.
                raise
    if len(data) > MAX_DOCUMENT_BYTES:
        api.send_message(chat_id, f"📎 {attachment.filename} is too large for Telegram. Open it in the web app.")
        return
    if attachment.mime_type == "video/mp4":
        try:
            api.send_video(chat_id, attachment.filename, data, attachment.mime_type, caption=attachment.filename)
            return
        except TelegramError as exc:
            if exc.status != 400:  # It may have arrived; sending it again as a file could repeat it.
                raise
    api.send_document(chat_id, attachment.filename, data, attachment.mime_type)
