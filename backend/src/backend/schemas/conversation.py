from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field


class ConversationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, max_length=200)


class MessageCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content: str = Field(min_length=1, max_length=100000)
    attachment_ids: list[int] = Field(default_factory=list, max_length=10)


class AttachmentView(BaseModel):
    id: int
    filename: str
    mime_type: str
    size_bytes: int


class ConversationResult(BaseModel):
    id: int
    title: str | None
    created_at: datetime


class MessageResult(BaseModel):
    id: int
    conversation_id: int
    role: str
    content: str
    created_at: datetime
    attachments: list[AttachmentView] = Field(default_factory=list)
    # The worker task answering this (user) message, when there is one; lets the
    # thread anchor settled interactions to the turn they belong to.
    task_id: int | None = None
