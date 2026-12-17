"""The sandbox path a file the agent shared came from, so replies can show it in place."""
from alembic import op
import sqlalchemy as sa

revision = "0027_attachment_source_path"
down_revision = "0026_failed_replies"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("message_attachments", sa.Column("source_path", sa.String(512), nullable=True))


def downgrade():
    op.drop_column("message_attachments", "source_path")
