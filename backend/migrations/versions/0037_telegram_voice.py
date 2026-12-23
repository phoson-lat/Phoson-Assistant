"""How the user's Telegram bot handles voice."""
from alembic import op
import sqlalchemy as sa

revision = "0037_telegram_voice"
down_revision = "0036_oauth_connections"
branch_labels = None
depends_on = None

COLUMNS = (
    ("voice_input", sa.Boolean, sa.true()),
    ("voice_replies", sa.String(12), "when_spoken"),
    ("voice_es", sa.String(24), "F1"),
    ("voice_en", sa.String(24), "af_heart"),
    ("voice_speed", sa.Float, "1.15"),
)


def upgrade():
    for name, kind, default in COLUMNS:
        op.add_column("telegram_bots", sa.Column(name, kind, nullable=False, server_default=default))


def downgrade():
    for name, _, _ in reversed(COLUMNS):
        op.drop_column("telegram_bots", name)
