from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class GitHubApp(Base):
    """The GitHub App this deployment created through the manifest flow.

    Its secrets are encrypted with PHOSON_CREDENTIAL_KEY, like provider API keys.
    """
    __tablename__ = "github_apps"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True)
    app_id: Mapped[int] = mapped_column(BigInteger, nullable=False, unique=True)
    slug: Mapped[str] = mapped_column(String(100), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    html_url: Mapped[str] = mapped_column(String(500), nullable=False)
    owner_login: Mapped[str] = mapped_column(String(100), nullable=False)
    client_id: Mapped[str] = mapped_column(String(100), nullable=False)
    client_secret_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    webhook_secret_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    private_key_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    webhook_url: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class GitHubInstallation(Base):
    """Where the app is installed: an account and the repositories it was given."""
    __tablename__ = "github_installations"

    # GitHub's installation id.
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    github_app_id: Mapped[int] = mapped_column(ForeignKey("github_apps.id", ondelete="CASCADE"), nullable=False, index=True)
    account_login: Mapped[str] = mapped_column(String(100), nullable=False)
    account_type: Mapped[str] = mapped_column(String(32), nullable=False)
    repository_selection: Mapped[str] = mapped_column(String(16), nullable=False)
    suspended: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class GitHubDelivery(Base):
    """A webhook delivery GitHub sent, kept to drop redeliveries and to show recent events."""
    __tablename__ = "github_deliveries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # X-GitHub-Delivery: GitHub retries a delivery with the same id.
    delivery_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    github_app_id: Mapped[int] = mapped_column(ForeignKey("github_apps.id", ondelete="CASCADE"), nullable=False, index=True)
    event: Mapped[str] = mapped_column(String(64), nullable=False)
    action: Mapped[str | None] = mapped_column(String(64))
    installation_id: Mapped[int | None] = mapped_column(BigInteger)
    repository: Mapped[str | None] = mapped_column(String(200))
    outcome: Mapped[str] = mapped_column(String(32), nullable=False)
    # A bounded summary of the pull request, issue or comment (title, body excerpt, author, labels),
    # to show recent events and to evaluate relevance decisions on real traffic.
    summary: Mapped[dict | None] = mapped_column(JSONB)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
