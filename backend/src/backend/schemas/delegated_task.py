import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from backend.tasks.scheduling import normalize_timezone, valid_cron


REPOSITORY_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$")


def _clean_names(values: list[str], what: str) -> list[str]:
    cleaned = list(dict.fromkeys(value.strip() for value in values if value.strip()))
    if any(len(value) > 200 for value in cleaned):
        raise ValueError(f"{what} must be at most 200 characters each")
    return cleaned


class GitHubFilter(BaseModel):
    """Which pull request events wake a GitHub task."""
    model_config = ConfigDict(extra="forbid")

    repositories: list[str] = Field(min_length=1, max_length=20)
    # Empty: any base branch, any labels.
    base_branches: list[str] = Field(default_factory=list, max_length=20)
    labels: list[str] = Field(default_factory=list, max_length=20)
    ignore_authors: list[str] = Field(default_factory=list, max_length=50)
    include_drafts: bool = False
    ignore_bots: bool = True
    # Wake on comments on a pull request that mention the app.
    mentions: bool = True

    @field_validator("repositories")
    @classmethod
    def _valid_repositories(cls, values: list[str]) -> list[str]:
        cleaned = _clean_names(values, "Repositories")
        if not cleaned or any(not REPOSITORY_RE.match(value) for value in cleaned):
            raise ValueError("Repositories must look like owner/name")
        return cleaned

    @field_validator("base_branches", "labels", "ignore_authors")
    @classmethod
    def _valid_names(cls, values: list[str]) -> list[str]:
        return _clean_names(values, "Names")


class DelegatedTaskCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=200)
    instructions: str = Field(min_length=1, max_length=20_000)
    # The agent that owns the task; the user's primary agent when omitted.
    agent_id: int | None = Field(default=None, gt=0)
    trigger_kind: Literal["manual", "schedule", "once", "webhook", "github"] = "manual"
    schedule_cron: str | None = Field(default=None, max_length=120)
    schedule_timezone: str | None = Field(default=None, max_length=64)
    # One-off run time for "once" tasks; without an offset it is read in the task's timezone.
    run_at: datetime | None = None
    github_filter: GitHubFilter | None = None

    @field_validator("title", "instructions")
    @classmethod
    def _trim_required(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("must not be blank")
        return trimmed

    @field_validator("schedule_cron")
    @classmethod
    def _normalize_cron(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = " ".join(value.split())
        return normalized or None

    @field_validator("schedule_timezone")
    @classmethod
    def _valid_timezone(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_timezone(value)

    @model_validator(mode="after")
    def _schedule_fields_match_trigger(self):
        if self.trigger_kind == "schedule":
            if not self.schedule_cron or not valid_cron(self.schedule_cron):
                raise ValueError("schedule_cron must be a valid cron expression")
        elif self.schedule_cron is not None:
            raise ValueError("schedule_cron is only allowed for scheduled tasks")
        if self.trigger_kind == "once":
            if self.run_at is None:
                raise ValueError("run_at is required for once tasks")
        elif self.run_at is not None:
            raise ValueError("run_at is only allowed for once tasks")
        if self.trigger_kind not in ("schedule", "once") and self.schedule_timezone is not None:
            raise ValueError("schedule_timezone is only allowed for scheduled tasks")
        if (self.trigger_kind == "github") != (self.github_filter is not None):
            raise ValueError("github_filter is required for GitHub tasks and only allowed for them")
        return self


class TaskExecutionView(BaseModel):
    id: int
    status: str
    attempts: int
    created_at: datetime
    finished_at: datetime | None = None
    prompt_preview: str = ""


class DelegatedTaskView(BaseModel):
    id: int
    title: str
    instructions: str
    agent_id: int
    agent_name: str
    trigger_kind: str
    schedule_cron: str | None
    schedule_timezone: str | None
    next_run_at: datetime | None
    last_run_at: datetime | None
    enabled: bool
    status: str
    conversation_id: int
    webhook_configured: bool
    github_filter: dict | None = None
    created_at: datetime
    updated_at: datetime


class DelegatedTaskCreateResult(DelegatedTaskView):
    webhook_token: str | None = None
    webhook_path: str | None = None


class DelegatedTaskDetailView(DelegatedTaskView):
    executions: list[TaskExecutionView] = Field(default_factory=list)


class TaskUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = None
    # GitHub tasks only: replaces the filters.
    github_filter: GitHubFilter | None = None


class TaskMessageCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content: str = Field(min_length=1, max_length=100_000)


class TaskAccepted(BaseModel):
    message_id: int
    execution_id: int
