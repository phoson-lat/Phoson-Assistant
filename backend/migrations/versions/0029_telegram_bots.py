"""The user's Telegram bot and the private chat linked to it."""
from alembic import op
import sqlalchemy as sa

revision = "0029_telegram_bots"
down_revision = "0028_reasoning_effort"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "telegram_bots",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("bot_id", sa.BigInteger, nullable=False, unique=True),
        sa.Column("username", sa.String(64), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("token_encrypted", sa.Text, nullable=False),
        sa.Column("chat_id", sa.BigInteger, nullable=True),
        sa.Column("chat_name", sa.String(200), nullable=True),
        sa.Column("linked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("link_code_digest", sa.String(64), nullable=True),
        sa.Column("link_code_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("update_offset", sa.BigInteger, nullable=False, server_default="0"),
        sa.Column("polled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.drop_table("telegram_bots")
