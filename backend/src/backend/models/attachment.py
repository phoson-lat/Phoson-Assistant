"""Files in a chat: uploaded from the composer and linked to a user message when it is sent,
or shared by the agent from its sandbox and linked to its reply."""
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, func, update
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class MessageAttachment(Base):
    __tablename__ = "message_attachments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Empty from the upload until the message is sent.
    message_id: Mapped[int | None] = mapped_column(ForeignKey("messages.id", ondelete="CASCADE"), index=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    filename: Mapped[str] = mapped_column(String(200), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(100), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    # Relative to ATTACHMENT_STORAGE_PATH: "<conversation id>/<random>-<filename>".
    storage_path: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    # Set for files the agent shared: the run and the tool call that shared them.
    worker_task_id: Mapped[int | None] = mapped_column(ForeignKey("worker_tasks.id", ondelete="SET NULL"), index=True)
    call_id: Mapped[str | None] = mapped_column(String(128))
    # For files the agent shared: the sandbox path, relative to its home, they came from.
    source_path: Mapped[str | None] = mapped_column(String(512))

    @property
    def sandbox_path(self) -> str:
        """Where the worker copies the file in the sandbox home."""
        return f"attachments/{self.id}/{self.filename}"


def link_run_files(session, worker_task_id: int, message_id: int) -> None:
    """Attach the files a run shared to the reply it saved."""
    session.execute(update(MessageAttachment).where(
        MessageAttachment.worker_task_id == worker_task_id, MessageAttachment.message_id.is_(None),
    ).values(message_id=message_id))
