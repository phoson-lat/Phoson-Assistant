from alembic import op
import sqlalchemy as sa

revision = "0012_delegated_tasks"
down_revision = "0011_allow_vllm_provider"
branch_labels = None
depends_on = None


def upgrade():
    op.rename_table("tasks", "worker_tasks")
    op.execute("ALTER INDEX ix_tasks_conversation_id RENAME TO ix_worker_tasks_conversation_id")
    op.execute("ALTER INDEX ix_tasks_status RENAME TO ix_worker_tasks_status")

    op.rename_table("task_events", "worker_task_events")
    op.alter_column("worker_task_events", "task_id", new_column_name="worker_task_id")
    op.execute("ALTER INDEX ix_task_events_task_id RENAME TO ix_worker_task_events_worker_task_id")
    op.execute("ALTER TABLE worker_task_events RENAME CONSTRAINT ix_task_events_task_sequence TO ix_worker_task_events_worker_task_sequence")

    op.create_table(
        "delegated_tasks",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("conversation_id", sa.Integer(), sa.ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("instructions", sa.Text(), nullable=False),
        sa.Column("subagent_name", sa.String(100), server_default="Task assistant", nullable=False),
        sa.Column("trigger_kind", sa.String(16), server_default="manual", nullable=False),
        sa.Column("schedule_cron", sa.String(120)),
        sa.Column("schedule_timezone", sa.String(64)),
        sa.Column("next_run_at", sa.DateTime(timezone=True)),
        sa.Column("last_run_at", sa.DateTime(timezone=True)),
        sa.Column("webhook_token_digest", sa.String(64)),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("conversation_id", name="uq_delegated_tasks_conversation_id"),
        sa.UniqueConstraint("webhook_token_digest", name="uq_delegated_tasks_webhook_token_digest"),
    )
    op.create_index("ix_delegated_tasks_user_id", "delegated_tasks", ["user_id"])
    op.create_index("ix_delegated_tasks_next_run_at", "delegated_tasks", ["next_run_at"])


def downgrade():
    op.drop_index("ix_delegated_tasks_next_run_at", table_name="delegated_tasks")
    op.drop_index("ix_delegated_tasks_user_id", table_name="delegated_tasks")
    op.drop_table("delegated_tasks")

    op.execute("ALTER TABLE worker_task_events RENAME CONSTRAINT ix_worker_task_events_worker_task_sequence TO ix_task_events_task_sequence")
    op.execute("ALTER INDEX ix_worker_task_events_worker_task_id RENAME TO ix_task_events_task_id")
    op.alter_column("worker_task_events", "worker_task_id", new_column_name="task_id")
    op.rename_table("worker_task_events", "task_events")

    op.execute("ALTER INDEX ix_worker_tasks_status RENAME TO ix_tasks_status")
    op.execute("ALTER INDEX ix_worker_tasks_conversation_id RENAME TO ix_tasks_conversation_id")
    op.rename_table("worker_tasks", "tasks")
