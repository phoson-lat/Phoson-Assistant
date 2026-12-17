"""Tool policies, approvals, and the saved turn of a run paused for an approval."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0019_approvals"
down_revision = "0018_message_turns"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "tool_policies",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("tool_name", sa.String(100), primary_key=True),
        sa.Column("policy", sa.String(8), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("policy IN ('allow', 'ask', 'deny')", name="ck_tool_policies_policy"),
    )
    op.create_table(
        "approvals",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("worker_task_id", sa.Integer(), sa.ForeignKey("worker_tasks.id", ondelete="CASCADE"), nullable=False),
        sa.Column("agent_id", sa.Integer(), sa.ForeignKey("agents.id", ondelete="SET NULL")),
        sa.Column("tool_name", sa.String(100), nullable=False),
        sa.Column("call_id", sa.String(128), nullable=False),
        sa.Column("args", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('pending', 'approved', 'rejected', 'cancelled')", name="ck_approvals_status"),
    )
    op.create_index("ix_approvals_worker_task_id", "approvals", ["worker_task_id"])
    op.create_index("ix_approvals_user_status", "approvals", ["user_id", "status"])
    op.create_index("uq_approvals_pending_task", "approvals", ["worker_task_id"], unique=True,
                    postgresql_where=sa.text("status = 'pending'"))
    op.add_column("worker_tasks", sa.Column("resume", postgresql.JSONB(), nullable=True))


def downgrade():
    op.drop_column("worker_tasks", "resume")
    op.drop_table("approvals")
    op.drop_table("tool_policies")
