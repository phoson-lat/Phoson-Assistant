"""Persisted stop requests for worker tasks (cancelled is a terminal status)."""

from alembic import op
import sqlalchemy as sa

revision = "0016_task_stop"
down_revision = "0015_attachments"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("tasks", sa.Column("stop_requested_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("tasks", "stop_requested_at")
