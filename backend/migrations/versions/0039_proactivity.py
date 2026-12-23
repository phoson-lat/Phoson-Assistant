"""Background checks by the user's agent."""
from alembic import op
import sqlalchemy as sa

revision = "0039_proactivity"
down_revision = "0038_voice_providers"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "proactivity",
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("enabled", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("watch", sa.Text, nullable=False, server_default=""),
        sa.Column("suggestions", sa.Boolean, nullable=False, server_default=sa.true()),
        sa.Column("interval_minutes", sa.Integer, nullable=False, server_default="30"),
        sa.Column("start_hour", sa.Integer, nullable=False, server_default="8"),
        sa.Column("end_hour", sa.Integer, nullable=False, server_default="20"),
        sa.Column("daily_budget_usd", sa.Numeric(8, 2), nullable=False, server_default="0.50"),
        sa.Column("conversation_id", sa.Integer, sa.ForeignKey("conversations.id", ondelete="SET NULL")),
        sa.Column("next_check_at", sa.DateTime(timezone=True)),
        sa.Column("last_check_at", sa.DateTime(timezone=True)),
    )


def downgrade():
    op.drop_table("proactivity")
