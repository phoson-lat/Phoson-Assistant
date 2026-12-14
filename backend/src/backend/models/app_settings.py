"""Singleton application settings, editable by the admin from the UI.

Values are seeded from environment variables the first time the row is read,
so existing deployments keep working; afterwards the database wins. Secrets
(the credential-encryption key, the sandbox shared secret, database
credentials) deliberately stay in the environment and never land in this table.
"""
import os
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class AppSettings(Base):
    __tablename__ = "app_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    ollama_allowlist: Mapped[str] = mapped_column(Text, nullable=False, default="")
    vllm_allowlist: Mapped[str] = mapped_column(Text, nullable=False, default="")
    version_repo: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    sandbox_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sandbox_allow_root: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("now()"), onupdate=text("now()"), nullable=False)


def parse_allowlist(value: str) -> set[str]:
    return {entry.strip().rstrip("/") for entry in (value or "").split(",") if entry.strip()}


def _env_allowlist(name: str) -> str:
    return os.getenv(name, "").strip()


def get_or_create_app_settings(session) -> AppSettings:
    """Return the singleton row, seeded from the environment on first access."""
    row = session.get(AppSettings, 1)
    if row is not None:
        return row
    row = AppSettings(
        id=1,
        ollama_allowlist=_env_allowlist("PHOSON_OLLAMA_ALLOWLIST"),
        vllm_allowlist=_env_allowlist("PHOSON_VLLM_ALLOWLIST"),
        version_repo=os.getenv("PHOSON_VERSION_REPO", "").strip(),
        sandbox_enabled=os.getenv("SANDBOX_ENABLED", "").strip().lower() in {"1", "true", "yes", "on"},
        sandbox_allow_root=False,
    )
    session.add(row)
    session.flush()
    return row


def resolve_allowlists(session) -> tuple[set[str], set[str]]:
    row = get_or_create_app_settings(session)
    return parse_allowlist(row.ollama_allowlist), parse_allowlist(row.vllm_allowlist)
