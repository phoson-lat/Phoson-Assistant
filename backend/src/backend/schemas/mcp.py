from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr

Transport = Literal["http", "sse", "stdio"]


class McpServerCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,23}$")
    transport: Transport = "http"
    # http and sse.
    url: str = Field(default="", max_length=500)
    token: SecretStr | None = Field(default=None, max_length=4000)
    # Where the token goes. In Authorization it is sent as a Bearer token; elsewhere, as written.
    header: str = Field(default="Authorization", pattern=r"^[A-Za-z0-9-]{1,100}$")
    # stdio: the command line, such as "npx -y some-server", and its environment variables.
    command: str = Field(default="", max_length=1000)
    env: dict[str, SecretStr] = Field(default_factory=dict, max_length=30)


class McpSignInStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,23}$")
    transport: Literal["http", "sse"] = "http"
    url: str = Field(max_length=500)
    redirect_uri: str = Field(max_length=500)


class McpServerIcon(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # A data URL; null removes the icon.
    icon: str | None = Field(default=None, max_length=140_000)


class McpServerUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


class McpServerView(BaseModel):
    id: int
    name: str
    transport: Transport
    url: str
    command: str
    enabled: bool
    has_secrets: bool
    # Added by signing in to a service, and managed from its card.
    integration: bool = False
    # Added by hand and signed in to; it can be signed in to again.
    signed_in: bool = False
    icon: str | None = None
    tools: list[str]
    created_at: datetime
