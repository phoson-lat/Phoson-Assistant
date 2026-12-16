"""Files the agent shares from its sandbox: the run and tool call that shared them."""
from alembic import op
import sqlalchemy as sa

revision = "0024_agent_files"
down_revision = "0023_agent_questions"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("message_attachments", sa.Column(
        "worker_task_id", sa.Integer(), sa.ForeignKey("worker_tasks.id", ondelete="SET NULL")))
    op.add_column("message_attachments", sa.Column("call_id", sa.String(128)))
    op.create_index("ix_message_attachments_worker_task_id", "message_attachments", ["worker_task_id"])


def downgrade():
    op.execute("DELETE FROM message_attachments WHERE call_id IS NOT NULL")
    op.drop_index("ix_message_attachments_worker_task_id", "message_attachments")
    op.drop_column("message_attachments", "call_id")
    op.drop_column("message_attachments", "worker_task_id")
