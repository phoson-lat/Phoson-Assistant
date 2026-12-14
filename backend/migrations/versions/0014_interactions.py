"""Pending user interactions: sudo approvals and agent questions."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0014_interactions"
down_revision = "0013_connectors"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "approvals",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("task_id", sa.Integer(), sa.ForeignKey("tasks.id", ondelete="CASCADE")),
        sa.Column("conversation_id", sa.Integer(), sa.ForeignKey("conversations.id", ondelete="CASCADE")),
        sa.Column("kind", sa.String(20), nullable=False, server_default="sudo"),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("detail", sa.Text()),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("kind IN ('sudo','tool')", name="ck_approvals_kind"),
        sa.CheckConstraint("status IN ('pending','approved','rejected','expired')", name="ck_approvals_status"),
    )
    op.create_index("ix_approvals_user_status", "approvals", ["user_id", "status"])
    op.create_table(
        "agent_questions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("task_id", sa.Integer(), sa.ForeignKey("tasks.id", ondelete="CASCADE")),
        sa.Column("conversation_id", sa.Integer(), sa.ForeignKey("conversations.id", ondelete="CASCADE")),
        sa.Column("payload", postgresql.JSONB(), nullable=False),
        sa.Column("answer", postgresql.JSONB()),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('pending','answered','cancelled','expired')", name="ck_agent_questions_status"),
    )
    op.create_index("ix_agent_questions_user_status", "agent_questions", ["user_id", "status"])


def downgrade():
    op.drop_index("ix_agent_questions_user_status", table_name="agent_questions")
    op.drop_table("agent_questions")
    op.drop_index("ix_approvals_user_status", table_name="approvals")
    op.drop_table("approvals")
