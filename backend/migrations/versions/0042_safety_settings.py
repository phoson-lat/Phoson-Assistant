"""Pausing all agents and limiting what they spend in a month."""
from alembic import op
import sqlalchemy as sa

revision = "0042_safety_settings"
down_revision = "0041_voice_settings"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "safety_settings",
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("paused", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("monthly_limit_usd", sa.Numeric(10, 2)),
    )


def downgrade():
    op.drop_table("safety_settings")
