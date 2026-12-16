"""A bounded summary of each GitHub delivery, to show recent events and evaluate relevance decisions."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0033_github_delivery_summary"
down_revision = "0032_usage_records"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("github_deliveries", sa.Column("summary", postgresql.JSONB, nullable=True))


def downgrade():
    op.drop_column("github_deliveries", "summary")
