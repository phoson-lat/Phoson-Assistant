"""Pending interaction schemas (approvals and agent questions)."""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ApprovalView(BaseModel):
    id: int
    kind: str
    summary: str
    detail: str | None = None
    status: str
    task_id: int | None = None
    conversation_id: int | None = None
    created_at: datetime
    expires_at: datetime


class QuestionView(BaseModel):
    id: int
    payload: dict
    status: str
    task_id: int | None = None
    conversation_id: int | None = None
    created_at: datetime
    expires_at: datetime


class PendingInteractions(BaseModel):
    approvals: list[ApprovalView]
    questions: list[QuestionView]


class ApprovalDecide(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Literal["approved", "rejected"]


class QuestionAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    selections: dict[str, list[str]] = Field(default_factory=dict)
    other: dict[str, str] = Field(default_factory=dict)
