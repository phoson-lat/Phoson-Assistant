from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ProactivitySettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = False
    watch: str = Field(default="", max_length=4000)
    suggestions: bool = True
    interval_minutes: int = Field(default=30, ge=15, le=1440)
    start_hour: int = Field(default=8, ge=0, le=23)
    end_hour: int = Field(default=20, ge=1, le=24)
    daily_budget_usd: float = Field(default=0.5, ge=0.05, le=100)

    brief_enabled: bool = False
    brief_hour: int = Field(default=8, ge=0, le=23)
    brief_voice: bool = False
    # The connected servers checks may read without asking; None leaves them as they are.
    background_sources: list[int] | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def hours_in_order(self):
        if self.start_hour >= self.end_hour:
            raise ValueError("The start hour must be before the end hour")
        return self


# The settings kept on the user's proactivity row; the sources are kept on each server.
STORED = tuple(name for name in ProactivitySettings.model_fields if name != "background_sources")


class SourceView(BaseModel):
    id: int
    name: str
    icon: str | None = None
    # How many of its tools only read, so checks could use them.
    read_tools: int


class NoteView(BaseModel):
    id: int
    content: str
    created_at: datetime


class ProactivityView(ProactivitySettings):
    sources: list[SourceView] = []
    notes: list[NoteView] = []
    last_check_at: datetime | None = None
    conversation_id: int | None = None
    telegram: bool = False
