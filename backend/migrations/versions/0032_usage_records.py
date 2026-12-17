"""Tokens and estimated cost of every model call, for spend per run and per agent."""
from alembic import op
import sqlalchemy as sa

revision = "0032_usage_records"
down_revision = "0031_telegram_message_ids"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "usage_records",
        sa.Column("id", sa.BigInteger, primary_key=True),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("agent_id", sa.Integer, sa.ForeignKey("agents.id", ondelete="SET NULL"), nullable=True),
        sa.Column("worker_task_id", sa.Integer, sa.ForeignKey("worker_tasks.id", ondelete="SET NULL"), nullable=True),
        sa.Column("conversation_id", sa.Integer, sa.ForeignKey("conversations.id", ondelete="SET NULL"), nullable=True),
        sa.Column("delegated_task_id", sa.Integer, sa.ForeignKey("delegated_tasks.id", ondelete="SET NULL"), nullable=True),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("billing", sa.String(16), nullable=False),
        sa.Column("input_tokens", sa.Integer, nullable=False, server_default="0"),
        sa.Column("output_tokens", sa.Integer, nullable=False, server_default="0"),
        sa.Column("cache_read_tokens", sa.Integer, nullable=False, server_default="0"),
        sa.Column("cache_write_tokens", sa.Integer, nullable=False, server_default="0"),
        sa.Column("cost_usd", sa.Numeric(14, 8), nullable=False, server_default="0"),
        sa.Column("cost_known", sa.Boolean, nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_usage_records_user_created", "usage_records", ["user_id", "created_at"])
    op.create_index("ix_usage_records_agent_id", "usage_records", ["agent_id"])
    op.create_index("ix_usage_records_worker_task_id", "usage_records", ["worker_task_id"])
    op.create_index("ix_usage_records_delegated_task_id", "usage_records", ["delegated_task_id"])


def downgrade():
    op.drop_table("usage_records")
