"""Voice settings belong to the user, not to their Telegram bot."""
from alembic import op
import sqlalchemy as sa

revision = "0041_voice_settings"
down_revision = "0040_transcription_model"
branch_labels = None
depends_on = None



def _columns():
    """What moves, as columns of either table."""
    return [
        sa.Column("voice_input", sa.Boolean, nullable=False, server_default=sa.true()),
        sa.Column("voice_replies", sa.String(12), nullable=False, server_default="when_spoken"),
        sa.Column("voice_es", sa.String(24), nullable=False, server_default="F1"),
        sa.Column("voice_en", sa.String(24), nullable=False, server_default="af_heart"),
        sa.Column("voice_speed", sa.Float, nullable=False, server_default="1.15"),
        sa.Column("transcriber", sa.String(12), nullable=False, server_default="local"),
        sa.Column("speaker", sa.String(12), nullable=False, server_default="local"),
        sa.Column("groq_key_encrypted", sa.Text),
        sa.Column("transcription_model", sa.String(100), nullable=False, server_default=""),
    ]


NAMES = ", ".join(column.name for column in _columns())


def upgrade():
    op.create_table(
        "voice_settings",
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        *_columns(),
    )
    op.execute(f"INSERT INTO voice_settings (user_id, {NAMES}) SELECT user_id, {NAMES} FROM telegram_bots")
    for column in _columns():
        op.drop_column("telegram_bots", column.name)


def downgrade():
    # The old schema can only keep settings on a bot: rather than lose the rest, stop.
    orphans = op.get_bind().scalar(sa.text(
        "SELECT count(*) FROM voice_settings v WHERE NOT EXISTS (SELECT 1 FROM telegram_bots b WHERE b.user_id = v.user_id)"))
    if orphans:
        raise RuntimeError(f"{orphans} user(s) have voice settings but no Telegram bot, which the previous version "
                           "cannot store. Delete those rows of voice_settings to downgrade anyway.")
    for column in _columns():
        op.add_column("telegram_bots", column)
    assignments = ", ".join(f"{column.name} = v.{column.name}" for column in _columns())
    op.execute(f"UPDATE telegram_bots SET {assignments} FROM voice_settings v WHERE v.user_id = telegram_bots.user_id")
    op.drop_table("voice_settings")
