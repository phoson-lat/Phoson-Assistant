"""An icon for each MCP server.

Revision ID: 0048_mcp_icons
Revises: 0047_mcp_sign_in
"""
from alembic import op
import sqlalchemy as sa

revision = "0048_mcp_icons"
down_revision = "0047_mcp_sign_in"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mcp_servers", sa.Column("icon", sa.Text()))


def downgrade() -> None:
    op.drop_column("mcp_servers", "icon")
