"""Where a bot's voice is transcribed and made: this server or an outside service."""
from alembic import op
import sqlalchemy as sa

revision = "0038_voice_providers"
down_revision = "0037_telegram_voice"
branch_labels = None
depends_on = None


def upgrade():
    for name in ("transcriber", "speaker"):
        op.add_column("telegram_bots", sa.Column(name, sa.String(12), nullable=False, server_default="local"))
    op.add_column("telegram_bots", sa.Column("groq_key_encrypted", sa.Text))


def downgrade():
    for name in ("groq_key_encrypted", "speaker", "transcriber"):
        op.drop_column("telegram_bots", name)
