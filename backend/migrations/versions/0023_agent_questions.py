"""Questions an agent asks the user ride on approvals: an answered status and the answers."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0023_agent_questions"
down_revision = "0022_attachments"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("approvals", sa.Column("answer", JSONB()))
    op.drop_constraint("ck_approvals_status", "approvals", type_="check")
    op.create_check_constraint("ck_approvals_status", "approvals",
                               "status IN ('pending', 'approved', 'rejected', 'answered', 'cancelled')")


def downgrade():
    op.execute("UPDATE approvals SET status = 'approved' WHERE status = 'answered'")
    op.drop_constraint("ck_approvals_status", "approvals", type_="check")
    op.create_check_constraint("ck_approvals_status", "approvals",
                               "status IN ('pending', 'approved', 'rejected', 'cancelled')")
    op.drop_column("approvals", "answer")
