"""Chat attachments: upload before sending, download after, both owner-only.

Files live on the server filesystem under ATTACHMENT_STORAGE_PATH; the worker
copies them into the sandbox home before a turn so file tools can read them.
"""
import os
import re
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.attachment import MessageAttachment
from backend.models.conversation import Conversation
from backend.schemas.auth import CurrentUser
from backend.schemas.conversation import AttachmentView

router = APIRouter(tags=["attachments"])

MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
_CHUNK = 1024 * 1024


def attachments_dir() -> Path:
    return Path(os.getenv("ATTACHMENT_STORAGE_PATH", "./data/attachments")).resolve()


def _sanitize_filename(name: str) -> str:
    base = Path(name or "file").name
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._") or "file"
    return cleaned[:200]


@router.post("/conversations/{conversation_id}/attachments", status_code=201, response_model=AttachmentView)
async def upload_attachment(conversation_id: int, file: UploadFile, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        owned = session.scalar(select(Conversation.id).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id
        ))
        if owned is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
    data = bytearray()
    while True:
        chunk = await file.read(_CHUNK)
        if not chunk:
            break
        data.extend(chunk)
        if len(data) > MAX_ATTACHMENT_BYTES:
            raise HTTPException(status_code=422, detail="Attachment exceeds the 10 MB limit")
    if not data:
        raise HTTPException(status_code=422, detail="Attachment is empty")
    filename = _sanitize_filename(file.filename or "file")
    relative = f"{conversation_id}/{uuid.uuid4().hex}-{filename}"
    target = attachments_dir() / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    mime_type = (file.content_type or "application/octet-stream")[:100]
    with SessionLocal.begin() as session:
        row = MessageAttachment(
            conversation_id=conversation_id, user_id=user.id, filename=filename,
            mime_type=mime_type, size_bytes=len(data), storage_path=relative,
        )
        session.add(row)
        session.flush()
        session.refresh(row)
        return AttachmentView(id=row.id, filename=row.filename, mime_type=row.mime_type, size_bytes=row.size_bytes)


@router.get("/users/me/attachments/{attachment_id}")
def download_attachment(attachment_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        row = session.scalar(select(MessageAttachment).where(
            MessageAttachment.id == attachment_id, MessageAttachment.user_id == user.id
        ))
        if row is None:
            raise HTTPException(status_code=404, detail="Attachment not found")
        path = attachments_dir() / row.storage_path
        if not path.is_file():
            raise HTTPException(status_code=404, detail="Attachment file is missing")
        return FileResponse(path, media_type=row.mime_type, filename=row.filename)
