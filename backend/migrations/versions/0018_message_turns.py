"""Keep each assistant turn's structured history and mark replies the user stopped."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0018_message_turns"
down_revision = "0017_agent_memory"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("messages", sa.Column("stopped", sa.Boolean(), server_default=sa.text("false"), nullable=False))
    op.add_column("messages", sa.Column("turn", postgresql.JSONB(), nullable=True))


def downgrade():
    op.drop_column("messages", "turn")
    op.drop_column("messages", "stopped")
