from pydantic import BaseModel, ConfigDict, Field


class AgentModelUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    provider_connection_id: int = Field(gt=0)
    model: str = Field(min_length=1, max_length=200)


class AgentModelView(BaseModel):
    provider_connection_id: int
    provider_connection_name: str
    provider: str
    model: str
