"""Chatting from Telegram: the bot's current conversation, and what was already sent."""
from alembic import op
import sqlalchemy as sa

revision = "0030_telegram_chat"
down_revision = "0029_telegram_bots"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("telegram_bots", sa.Column(
        "conversation_id", sa.Integer, sa.ForeignKey("conversations.id", ondelete="SET NULL"), nullable=True))
    op.create_table(
        "telegram_deliveries",
        sa.Column("bot_id", sa.Integer, sa.ForeignKey("telegram_bots.id", ondelete="CASCADE"), nullable=False),
        sa.Column("key", sa.String(64), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("bot_id", "key"),
    )


def downgrade():
    op.drop_table("telegram_deliveries")
    op.drop_column("telegram_bots", "conversation_id")
