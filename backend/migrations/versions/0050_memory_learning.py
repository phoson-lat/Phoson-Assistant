"""Learning from conversations in the background.

Revision ID: 0050_memory_learning
Revises: 0049_memory_topics
"""
from alembic import op
import sqlalchemy as sa

revision = "0050_memory_learning"
down_revision = "0049_memory_topics"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "memory_learning",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("conversation_id", sa.Integer(), sa.ForeignKey("conversations.id", ondelete="SET NULL")),
        sa.Column("last_review_at", sa.DateTime(timezone=True)),
        sa.Column("last_tidy_at", sa.DateTime(timezone=True)),
    )


def downgrade() -> None:
    op.drop_table("memory_learning")
