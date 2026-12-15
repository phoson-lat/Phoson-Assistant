"""Persistent Markdown memory notes, one document per agent."""
from alembic import op
import sqlalchemy as sa

revision = "0017_agent_memory"
down_revision = "0016_agent_model"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "agent_memories",
        sa.Column("agent_id", sa.Integer(), sa.ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("content", sa.Text(), server_default="", nullable=False),
        sa.Column("version", sa.Integer(), server_default="0", nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade():
    op.drop_table("agent_memories")
