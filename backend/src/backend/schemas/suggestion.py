from typing import Literal

from pydantic import BaseModel, ConfigDict


class SuggestionView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    title: str
    reason: str
    kind: Literal["action", "automation"]
    request: str
    cron: str


class SuggestionsView(BaseModel):
    items: list[SuggestionView]
    # A run is coming up with more right now.
    generating: bool
    # The last run could not finish.
    failed: bool = False


class Accepted(BaseModel):
    # Where the agent is doing it.
    conversation_id: int
