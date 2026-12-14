"""User connectors: integrations, channels, tool policies and autonomy settings."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0013_connectors"
down_revision = "0012_app_settings"
branch_labels = None
depends_on = None

INTEGRATION_KINDS = (
    "kind IN ('gmail','google-calendar','github','postgres','google-drive',"
    "'notion','linear','slack','brave-search','filesystem','custom_mcp')"
)
CHANNEL_KINDS = "kind IN ('telegram','whatsapp','slack','email','discord')"


def _connector_columns(check_name, kinds):
    return [
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(50), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("encrypted_secret", sa.Text()),
        sa.Column("config", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint(kinds, name=check_name),
    ]


def upgrade():
    op.create_table("integration_connections", *_connector_columns("ck_integration_connections_kind", INTEGRATION_KINDS))
    op.create_index("ix_integration_connections_user_id", "integration_connections", ["user_id"])
    op.create_table("channel_connections", *_connector_columns("ck_channel_connections_kind", CHANNEL_KINDS))
    op.create_index("ix_channel_connections_user_id", "channel_connections", ["user_id"])
    op.create_table(
        "tool_policies",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("tool_id", sa.String(50), primary_key=True),
        sa.Column("policy", sa.String(10), nullable=False),
        sa.CheckConstraint("policy IN ('allow','ask','deny')", name="ck_tool_policies_policy"),
        sa.UniqueConstraint("user_id", "tool_id", name="uq_tool_policies_user_tool"),
    )
    op.create_table(
        "user_autonomy_settings",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("default_level", sa.Integer(), nullable=False, server_default="2"),
        sa.Column("require_approval_sensitive", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("paused_all", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("monthly_token_budget", sa.Integer()),
        sa.Column("monthly_cost_limit_usd", sa.Float()),
        sa.CheckConstraint("default_level BETWEEN 0 AND 4", name="ck_user_autonomy_level"),
    )


def downgrade():
    op.drop_table("user_autonomy_settings")
    op.drop_table("tool_policies")
    op.drop_index("ix_channel_connections_user_id", table_name="channel_connections")
    op.drop_table("channel_connections")
    op.drop_index("ix_integration_connections_user_id", table_name="integration_connections")
    op.drop_table("integration_connections")
