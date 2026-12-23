"""Which model an outside service transcribes with."""
from alembic import op
import sqlalchemy as sa

revision = "0040_transcription_model"
down_revision = "0039_proactivity"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("telegram_bots", sa.Column("transcription_model", sa.String(100), nullable=False, server_default=""))


def downgrade():
    op.drop_column("telegram_bots", "transcription_model")
