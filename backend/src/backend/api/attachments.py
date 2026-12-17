"""Chat attachments: upload before sending, download after; only by their owner.

Files live under ATTACHMENT_STORAGE_PATH, shared by the server and the worker; the worker
copies a message's files into the sandbox home before answering it.
"""
from __future__ import annotations

import os
import re
import shutil
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import delete, select

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.attachment import MessageAttachment
from backend.models.conversation import Conversation
from backend.models.worker_task import WorkerTask
from backend.schemas.auth import CurrentUser
from backend.schemas.conversation import AttachmentView
from backend.worker_status import PENDING

router = APIRouter(tags=["attachments"])

MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
# Uploads never sent with a message are removed after this long.
UNSENT_TTL = timedelta(hours=24)
_CHUNK = 1024 * 1024


def attachments_dir() -> Path:
    return Path(os.getenv("ATTACHMENT_STORAGE_PATH", "./data/attachments")).resolve()


def safe_filename(name: str) -> str:
    base = Path(name or "file").name
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._") or "file"
    return cleaned[-120:]


def remove_conversation_files(conversation_id: int) -> None:
    shutil.rmtree(attachments_dir() / str(int(conversation_id)), ignore_errors=True)


def _remove_unsent(session, user_id: int) -> None:
    cutoff = datetime.now(timezone.utc) - UNSENT_TTL
    # Files an agent shared stay until their run ends, however long it waits for the user; a
    # run that ended without a reply leaves files that are removed like unsent uploads.
    unfinished = select(WorkerTask.id).where(WorkerTask.id == MessageAttachment.worker_task_id, WorkerTask.status.in_(PENDING))
    stale = session.scalars(delete(MessageAttachment).where(
        MessageAttachment.user_id == user_id, MessageAttachment.message_id.is_(None), MessageAttachment.created_at < cutoff,
        ~unfinished.exists(),
    ).returning(MessageAttachment.storage_path)).all()
    for relative in stale:
        (attachments_dir() / relative).unlink(missing_ok=True)


@router.post("/conversations/{conversation_id}/attachments", status_code=201, response_model=AttachmentView)
async def upload_attachment(conversation_id: int, file: UploadFile, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        owned = session.scalar(select(Conversation.id).where(Conversation.id == conversation_id, Conversation.user_id == user.id))
    if owned is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    data = bytearray()
    while chunk := await file.read(_CHUNK):
        data.extend(chunk)
        if len(data) > MAX_ATTACHMENT_BYTES:
            raise HTTPException(status_code=413, detail="Attachments can be at most 10 MB")
    if not data:
        raise HTTPException(status_code=422, detail="The file is empty")
    filename = safe_filename(file.filename or "file")
    relative = f"{conversation_id}/{uuid.uuid4().hex}-{filename}"
    target = attachments_dir() / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(bytes(data))
    mime_type = (file.content_type or "application/octet-stream")[:100]
    try:
        with SessionLocal.begin() as session:
            _remove_unsent(session, user.id)
            row = MessageAttachment(conversation_id=conversation_id, user_id=user.id, filename=filename,
                                    mime_type=mime_type, size_bytes=len(data), storage_path=relative)
            session.add(row)
            session.flush()
            return AttachmentView(id=row.id, filename=row.filename, mime_type=row.mime_type, size_bytes=row.size_bytes)
    except Exception:
        target.unlink(missing_ok=True)
        raise


@router.get("/users/me/attachments/{attachment_id}")
def download_attachment(attachment_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        row = session.scalar(select(MessageAttachment).where(
            MessageAttachment.id == attachment_id, MessageAttachment.user_id == user.id))
        if row is None:
            raise HTTPException(status_code=404, detail="Attachment not found")
        path, mime_type, filename = attachments_dir() / row.storage_path, row.mime_type, row.filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Attachment file is missing")
    # Always a download, never rendered inline from this origin, whatever type the uploader claimed.
    return FileResponse(path, media_type=mime_type, filename=filename,
                        headers={"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"})
