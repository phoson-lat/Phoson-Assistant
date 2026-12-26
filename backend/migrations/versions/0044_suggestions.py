"""Suggestions the agent makes, and when it last made them.

Revision ID: 0044_suggestions
Revises: 0043_speech_model
"""
from alembic import op
import sqlalchemy as sa

revision = "0044_suggestions"
down_revision = "0043_speech_model"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "suggestions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("reason", sa.String(300), nullable=False, server_default=""),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("request", sa.Text(), nullable=False),
        sa.Column("cron", sa.String(120), nullable=False, server_default=""),
        sa.Column("status", sa.String(12), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("kind IN ('action', 'automation')", name="ck_suggestions_kind"),
        sa.CheckConstraint("status IN ('pending', 'accepted', 'dismissed')", name="ck_suggestions_status"),
    )
    op.create_index("ix_suggestions_user_id", "suggestions", ["user_id"])
    op.add_column("proactivity", sa.Column("last_suggested_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("proactivity", "last_suggested_at")
    op.drop_table("suggestions")
