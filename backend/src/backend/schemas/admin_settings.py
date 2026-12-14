"""Admin-editable application settings (Settings → Server)."""
import ipaddress
import re
from datetime import datetime
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator


def normalize_allowlist_entry(value: str) -> str:
    """Validate one exact allowlist URL, mirroring provider URL rules.

    Entries are explicit trust decisions: http(s) only, no embedded
    credentials/query/fragment, and IP literals must be private/loopback
    (public and link-local targets stay rejected).
    """
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError(f"Invalid allowlist entry: {value}")
    host = parsed.hostname.lower()
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        if host.replace(".", "").isdigit():
            raise ValueError(f"Invalid allowlist entry: {value}") from None
    else:
        if address.is_link_local or not (address.is_private or address.is_loopback):
            raise ValueError(f"Invalid allowlist entry: {value}")
    return value.strip().rstrip("/")


def _validate_allowlist(values):
    normalized = []
    for entry in values:
        cleaned = normalize_allowlist_entry(entry.strip())
        if cleaned not in normalized:
            normalized.append(cleaned)
    return normalized


class AppSettingsView(BaseModel):
    ollama_allowlist: list[str]
    vllm_allowlist: list[str]
    version_repo: str
    sandbox_enabled: bool
    sandbox_allow_root: bool
    updated_at: datetime | None = None


class AppSettingsPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    ollama_allowlist: list[str] | None = Field(default=None, max_length=50)
    vllm_allowlist: list[str] | None = Field(default=None, max_length=50)
    version_repo: str | None = Field(default=None, max_length=200)
    sandbox_enabled: bool | None = None
    sandbox_allow_root: bool | None = None
    current_password: SecretStr | None = None
    confirm_allow_root: bool = False

    @field_validator("ollama_allowlist", "vllm_allowlist")
    @classmethod
    def _validate_allowlists(cls, values):
        return _validate_allowlist(values)

    @field_validator("version_repo")
    @classmethod
    def _validate_version_repo(cls, value):
        if value and not re.fullmatch(r"[\w.-]+/[\w.-]+", value):
            raise ValueError("Version repository must look like owner/repo")
        return value
