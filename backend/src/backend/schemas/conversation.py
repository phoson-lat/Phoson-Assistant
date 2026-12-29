from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.schemas.usage import MessageUsage


class ConversationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, max_length=200)


class MessageCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content: str = Field(max_length=100000)
    attachment_ids: list[int] = Field(default_factory=list, max_length=10)

    @model_validator(mode="after")
    def _not_empty(self):
        if not self.content.strip() and not self.attachment_ids:
            raise ValueError("Write a message or attach a file")
        return self


class AttachmentView(BaseModel):
    id: int
    filename: str
    mime_type: str
    size_bytes: int
    # For files the agent shared: where they were in the sandbox, so a reply's
    # ![chart](viz/chart.png) can show the file in place.
    source_path: str | None = None


class ConversationResult(BaseModel):
    id: int
    title: str | None
    created_at: datetime


class ConversationSummary(BaseModel):
    id: int
    title: str | None
    created_at: datetime
    # When the last message was written.
    updated_at: datetime
    # Where it happens: the web chat, Telegram, or what the agent does on its own.
    channel: Literal["web", "telegram", "auto"]


class MessageResult(BaseModel):
    id: int
    conversation_id: int
    role: str
    content: str
    stopped: bool = False
    # Set when the reply failed partway; it shows what the agent did until then.
    failure: str | None = None
    created_at: datetime
    # For assistant replies that used tools: the reply's text and tool calls in order.
    parts: list[dict] | None = None
    attachments: list[AttachmentView] = Field(default_factory=list)
    # For assistant replies: the tokens and estimated cost of the run that wrote it.
    usage: MessageUsage | None = None
