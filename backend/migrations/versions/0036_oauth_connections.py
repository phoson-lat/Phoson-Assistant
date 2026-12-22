"""OAuth sign-ins, and the MCP servers that use them."""
from alembic import op
import sqlalchemy as sa

revision = "0036_oauth_connections"
down_revision = "0035_events"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "oauth_connections",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("provider", sa.String(24), nullable=False),
        sa.Column("client_id", sa.String(500), nullable=False, server_default=""),
        sa.Column("client_secret_encrypted", sa.Text),
        sa.Column("token_url", sa.String(500), nullable=False, server_default=""),
        sa.Column("tokens_encrypted", sa.Text),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
        sa.Column("state_digest", sa.String(64)),
        sa.Column("pending_encrypted", sa.Text),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("user_id", "provider", name="uq_oauth_connections_user_provider"),
    )
    op.create_index("ix_oauth_connections_state_digest", "oauth_connections", ["state_digest"])
    op.add_column("mcp_servers", sa.Column("oauth_connection_id", sa.Integer,
                                           sa.ForeignKey("oauth_connections.id", ondelete="CASCADE")))


def downgrade():
    # Servers that signed in with OAuth cannot work without their connection.
    op.execute("DELETE FROM mcp_servers WHERE oauth_connection_id IS NOT NULL")
    op.drop_column("mcp_servers", "oauth_connection_id")
    op.drop_table("oauth_connections")
