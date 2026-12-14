"""User-scoped connector configuration: integrations, channels, tool policies, autonomy.

Secrets (OAuth/manual tokens, bot tokens) are only ever stored encrypted with
the same Fernet key as provider API keys; API views expose ``has_secret``
booleans, never the plaintext.
"""
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class IntegrationConnection(Base):
    __tablename__ = "integration_connections"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('gmail','google-calendar','github','postgres','google-drive','notion','linear','slack','brave-search','filesystem','custom_mcp')",
            name="ck_integration_connections_kind",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(50), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    encrypted_secret: Mapped[str | None] = mapped_column(Text)
    config: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("now()"), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("now()"), onupdate=text("now()"), nullable=False)


class ChannelConnection(Base):
    __tablename__ = "channel_connections"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('telegram','whatsapp','slack','email','discord')",
            name="ck_channel_connections_kind",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(50), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    encrypted_secret: Mapped[str | None] = mapped_column(Text)
    config: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("now()"), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("now()"), onupdate=text("now()"), nullable=False)


class ToolPolicy(Base):
    __tablename__ = "tool_policies"
    __table_args__ = (
        UniqueConstraint("user_id", "tool_id", name="uq_tool_policies_user_tool"),
        CheckConstraint("policy IN ('allow','ask','deny')", name="ck_tool_policies_policy"),
    )

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    tool_id: Mapped[str] = mapped_column(String(50), primary_key=True)
    policy: Mapped[str] = mapped_column(String(10), nullable=False)


class UserAutonomySettings(Base):
    __tablename__ = "user_autonomy_settings"
    __table_args__ = (CheckConstraint("default_level BETWEEN 0 AND 4", name="ck_user_autonomy_level"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    default_level: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    require_approval_sensitive: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    paused_all: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    monthly_token_budget: Mapped[int | None] = mapped_column(Integer)
    monthly_cost_limit_usd: Mapped[float | None] = mapped_column(Float)
