from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class GitHubAppView(BaseModel):
    app_id: int
    slug: str
    name: str
    html_url: str
    owner_login: str
    webhook_url: str
    install_url: str
    created_at: datetime


class InstallationView(BaseModel):
    id: int
    account_login: str
    account_type: str
    repository_selection: str
    suspended: bool
    settings_url: str


class DeliveryView(BaseModel):
    delivery_id: str
    event: str
    action: str | None
    repository: str | None
    outcome: str
    received_at: datetime


class GitHubStatus(BaseModel):
    app: GitHubAppView | None
    installations: list[InstallationView]
    deliveries: list[DeliveryView]
    # The webhook address of the tunnel service, when one is running.
    tunnel_webhook_url: str | None = None


class ManifestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # Where the user reaches this app; GitHub sends the browser back here.
    origin: str = Field(max_length=300)
    webhook_url: str = Field(max_length=500)
    organization: str | None = Field(default=None, max_length=39)
    name: str | None = Field(default=None, max_length=34)


class ManifestStart(BaseModel):
    # The browser posts `manifest` to `action` in a form: GitHub's manifest flow requires it.
    action: str
    manifest: str
    warning: str | None


class ManifestComplete(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    state: str = Field(min_length=1, max_length=300)


class RepositoryView(BaseModel):
    full_name: str
    private: bool
    default_branch: str | None
    html_url: str
