"""How hard the user's default model thinks: low to max, or null for the model's own default."""
from alembic import op
import sqlalchemy as sa

revision = "0028_reasoning_effort"
down_revision = "0027_attachment_source_path"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("user_agent_models", sa.Column("reasoning_effort", sa.String(16), nullable=True))


def downgrade():
    op.drop_column("user_agent_models", "reasoning_effort")
