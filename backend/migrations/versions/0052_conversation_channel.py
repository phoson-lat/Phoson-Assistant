"""Where a conversation happens, so Telegram ones stay read-only in the web app.

Revision ID: 0052_conversation_channel
Revises: 0051_proactive_reads
"""
from alembic import op
import sqlalchemy as sa

revision = "0052_conversation_channel"
down_revision = "0051_proactive_reads"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("conversations", sa.Column("channel", sa.String(16)))
    # The bot's title covers chats that only hold the agent's messages and were left behind by /new.
    op.execute("""
        UPDATE conversations SET channel = 'telegram'
        WHERE id IN (SELECT conversation_id FROM worker_tasks WHERE payload ->> 'channel' = 'telegram')
           OR id IN (SELECT conversation_id FROM telegram_bots WHERE conversation_id IS NOT NULL)
           OR ((title = 'Telegram' OR title LIKE 'Telegram · %')
               AND user_id IN (SELECT user_id FROM telegram_bots)
               AND NOT EXISTS (SELECT 1 FROM worker_tasks WHERE worker_tasks.conversation_id = conversations.id))
    """)


def downgrade() -> None:
    op.drop_column("conversations", "channel")
