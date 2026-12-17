from alembic import op
import sqlalchemy as sa

revision = "0014_worker_retry_after"
down_revision = "0013_task_enabled"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("worker_tasks", sa.Column("retry_after", sa.DateTime(timezone=True), nullable=True))


def downgrade():
    op.drop_column("worker_tasks", "retry_after")
