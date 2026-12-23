"""The speech model and voices chosen for an outside service.

Revision ID: 0043_speech_model
Revises: 0042_safety_settings
"""
from alembic import op
import sqlalchemy as sa

revision = "0043_speech_model"
down_revision = "0042_safety_settings"
branch_labels = None
depends_on = None

COLUMNS = ("speech_model", "speech_voice_es", "speech_voice_en")


def upgrade() -> None:
    for name in COLUMNS:
        op.add_column("voice_settings", sa.Column(name, sa.String(100), nullable=False, server_default=""))


def downgrade() -> None:
    for name in COLUMNS:
        op.drop_column("voice_settings", name)
