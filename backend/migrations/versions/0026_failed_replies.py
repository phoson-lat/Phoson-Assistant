"""Replies that failed after the agent used tools: keep them, with why they failed."""
from alembic import op
import sqlalchemy as sa

revision = "0026_failed_replies"
down_revision = "0025_github_task_trigger"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("messages", sa.Column("failure", sa.Text(), nullable=True))


def downgrade():
    # Without the column a failed reply reads as one the user stopped: it keeps its work.
    op.execute("UPDATE messages SET stopped = true WHERE failure IS NOT NULL")
    op.drop_column("messages", "failure")
