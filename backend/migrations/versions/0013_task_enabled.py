from alembic import op
import sqlalchemy as sa

revision = "0013_task_enabled"
down_revision = "0012_delegated_tasks"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "delegated_tasks",
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    )


def downgrade():
    op.drop_column("delegated_tasks", "enabled")
