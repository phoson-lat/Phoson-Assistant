from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, Integer, String, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.models import provider_connection as _provider_connection  # noqa: F401  (registers the table for the foreign key)
from backend.models.user import Base


class Agent(Base):
    """A persistent agent: an identity with a role, instructions and goals that owns tasks.

    Every user has exactly one primary agent, the one they talk to in chat; it can
    delegate work to the user's other agents through tasks.
    """
    __tablename__ = "agents"
    __table_args__ = (
        # A provider without a model cannot run; a model left behind by a deleted provider is ignored.
        CheckConstraint("provider_connection_id IS NULL OR model IS NOT NULL", name="ck_agents_provider_has_model"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    role: Mapped[str] = mapped_column(String(200), nullable=False, default="", server_default="")
    instructions: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    goals: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    # The agent's own provider and model; when unset it uses the user's default model.
    provider_connection_id: Mapped[int | None] = mapped_column(
        ForeignKey("provider_connections.id", ondelete="SET NULL"), nullable=True, index=True)
    model: Mapped[str | None] = mapped_column(String(200), nullable=True)
    provider_connection = relationship("ProviderConnection", lazy="selectin")
    is_primary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


# Names are unique per user regardless of case, and a user has at most one primary agent.
Index("uq_agents_user_lower_name", Agent.user_id, func.lower(Agent.name), unique=True)
Index("uq_agents_user_primary", Agent.user_id, unique=True, postgresql_where=Agent.is_primary)
