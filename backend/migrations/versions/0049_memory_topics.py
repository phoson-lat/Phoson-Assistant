"""Memory topics and the history of memory changes.

Revision ID: 0049_memory_topics
Revises: 0048_mcp_icons
"""
from alembic import op
import sqlalchemy as sa

revision = "0049_memory_topics"
down_revision = "0048_mcp_icons"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "memory_topics",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("agent_id", sa.Integer(), sa.ForeignKey("agents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("agent_id", "name", name="uq_memory_topics_agent_name"),
    )
    op.create_table(
        "memory_revisions",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("agent_id", sa.Integer(), sa.ForeignKey("agents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("topic", sa.String(60)),
        sa.Column("before", sa.Text(), nullable=False),
        sa.Column("after", sa.Text(), nullable=False),
        sa.Column("author", sa.String(8), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_memory_revisions_agent_id", "memory_revisions", ["agent_id"])


def downgrade() -> None:
    op.drop_table("memory_revisions")
    op.drop_table("memory_topics")
