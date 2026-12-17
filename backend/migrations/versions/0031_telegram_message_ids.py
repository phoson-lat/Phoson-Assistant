"""The Telegram message each delivery became, so an approval's buttons can be closed later."""
from alembic import op
import sqlalchemy as sa

revision = "0031_telegram_message_ids"
down_revision = "0030_telegram_chat"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("telegram_deliveries", sa.Column("message_id", sa.BigInteger, nullable=True))


def downgrade():
    op.drop_column("telegram_deliveries", "message_id")
