from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class OAuthConnection(Base):
    """A user's sign-in to one service. Secrets are encrypted with PHOSON_CREDENTIAL_KEY."""
    __tablename__ = "oauth_connections"
    __table_args__ = (UniqueConstraint("user_id", "provider", name="uq_oauth_connections_user_provider"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    # A provider's id, or "mcp:<server name>" for a server the user added.
    provider: Mapped[str] = mapped_column(String(40), nullable=False)
    client_id: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    # What the tokens are for; kept for servers the user added.
    resource: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    client_secret_encrypted: Mapped[str | None] = mapped_column(Text)
    token_url: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    # Empty until the first sign-in finishes.
    tokens_encrypted: Mapped[str | None] = mapped_column(Text)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # A sign-in under way; it replaces the fields above only when it succeeds.
    state_digest: Mapped[str | None] = mapped_column(String(64), index=True)
    pending_encrypted: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
