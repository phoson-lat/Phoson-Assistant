from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class Skill(Base):
    """A procedure agents follow. Only the approved text is ever used; changes wait as a proposal."""
    __tablename__ = "skills"
    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_skills_user_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    # The approved version: empty until the user first approves one.
    description: Mapped[str] = mapped_column(String(1024), nullable=False, default="", server_default="")
    instructions: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    source: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    # Path inside the skill -> text: references and scripts.
    files: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb"))
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    # A version waiting for the user to read it.
    proposed_description: Mapped[str | None] = mapped_column(String(1024))
    proposed_instructions: Mapped[str | None] = mapped_column(Text)
    proposed_source: Mapped[str | None] = mapped_column(String(500))
    proposed_files: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    # Counts proposals, so an approval applies to the text the user read.
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default=text("0"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(),
                                                 onupdate=func.now())
