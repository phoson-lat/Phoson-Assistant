from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ToolView(BaseModel):
    name: str
    label: str
    description: str
    group: str
    policy: Literal["allow", "ask", "deny"]
    default: Literal["allow", "ask", "deny"]
    locked: bool


class ToolPolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    policy: Literal["allow", "ask", "deny"]


class ApprovalView(BaseModel):
    id: int
    status: str
    tool_name: str
    label: str
    args: dict
    # For questions: the user's answers once given.
    answer: dict | None = None
    created_at: datetime
    decided_at: datetime | None
    worker_task_id: int
    conversation_id: int
    # Set when the run belongs to a task rather than a chat.
    task_id: int | None
    title: str | None
    agent_name: str | None


class ApprovalDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject"]


class QuestionAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    selected: list[str] = Field(default_factory=list, max_length=6)
    other: str = Field(default="", max_length=2000)


class ApprovalAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answers: dict[str, QuestionAnswer] = Field(max_length=4)
