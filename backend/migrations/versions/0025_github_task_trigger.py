"""Tasks woken by GitHub pull request events: the filters events must pass."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0025_github_task_trigger"
down_revision = "0024_agent_files"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("delegated_tasks", sa.Column("github_filter", JSONB()))


def downgrade():
    # A GitHub task cannot run without its filters; it is kept, paused, as a manual task.
    op.execute("UPDATE delegated_tasks SET trigger_kind = 'manual', enabled = false WHERE trigger_kind = 'github'")
    op.drop_column("delegated_tasks", "github_filter")
