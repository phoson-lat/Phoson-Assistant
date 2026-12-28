from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class SkillView(BaseModel):
    id: int
    name: str
    description: str
    enabled: bool
    # Whether a version has ever been approved, and whether one is waiting.
    approved: bool
    pending: bool
    source: str
    updated_at: datetime


class SkillDetail(SkillView):
    instructions: str
    files: dict[str, str]
    proposed_files: dict[str, str] | None
    proposed_description: str | None
    proposed_instructions: str | None
    proposed_source: str | None
    revision: int


class SkillImport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=1, max_length=500)


class SkillReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # The proposal the user read.
    revision: int


class SkillSwitch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool
