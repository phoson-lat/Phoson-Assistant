from decimal import Decimal

from sqlalchemy import Boolean, ForeignKey, Numeric, false
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class Safety(Base):
    """The user's brakes on their agents. A user without a row has none set."""
    __tablename__ = "safety_settings"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    paused: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # Null for no limit.
    monthly_limit_usd: Mapped[Decimal | None] = mapped_column(Numeric(10, 2))
