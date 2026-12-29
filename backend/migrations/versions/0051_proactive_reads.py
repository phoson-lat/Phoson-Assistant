"""Background reads per server, the morning brief and the agent's pending notes.

Revision ID: 0051_proactive_reads
Revises: 0050_memory_learning
"""
from alembic import op
import sqlalchemy as sa

revision = "0051_proactive_reads"
down_revision = "0050_memory_learning"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mcp_servers", sa.Column("background_read", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("proactivity", sa.Column("brief_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("proactivity", sa.Column("brief_hour", sa.Integer(), nullable=False, server_default="8"))
    op.add_column("proactivity", sa.Column("brief_voice", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("proactivity", sa.Column("last_brief_at", sa.DateTime(timezone=True)))
    op.create_table(
        "agent_notes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("content", sa.String(500), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_agent_notes_user_id", "agent_notes", ["user_id"])


def downgrade() -> None:
    op.drop_table("agent_notes")
    for column in ("last_brief_at", "brief_voice", "brief_hour", "brief_enabled"):
        op.drop_column("proactivity", column)
    op.drop_column("mcp_servers", "background_read")
