from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# The engine's levels (phoson_llm REASONING_EFFORTS); None leaves it to the model.
ReasoningEffort = Literal["low", "medium", "high", "xhigh", "max"]


class AgentModelUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    provider_connection_id: int = Field(gt=0)
    model: str = Field(min_length=1, max_length=200)
    # Left out keeps the current level; null means the model's own default.
    reasoning_effort: ReasoningEffort | None = None


class AgentModelView(BaseModel):
    provider_connection_id: int
    provider_connection_name: str
    provider: str
    model: str
    reasoning_effort: ReasoningEffort | None = None
