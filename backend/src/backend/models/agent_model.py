from sqlalchemy import ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class UserAgentModel(Base):
    __tablename__ = "user_agent_models"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    provider_connection_id: Mapped[int] = mapped_column(ForeignKey("provider_connections.id", ondelete="CASCADE"), nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    # low…max, or None to leave it to the model.
    reasoning_effort: Mapped[str | None] = mapped_column(String(16), nullable=True)
