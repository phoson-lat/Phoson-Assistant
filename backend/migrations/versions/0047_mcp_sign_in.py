"""Signing in to MCP servers the user adds.

Revision ID: 0047_mcp_sign_in
Revises: 0046_skill_files
"""
from alembic import op
import sqlalchemy as sa

revision = "0047_mcp_sign_in"
down_revision = "0046_skill_files"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("oauth_connections", "provider", type_=sa.String(40), existing_type=sa.String(24), existing_nullable=False)
    op.add_column("oauth_connections", sa.Column("resource", sa.String(500), nullable=False, server_default=""))


def downgrade() -> None:
    op.execute("DELETE FROM oauth_connections WHERE provider LIKE 'mcp:%'")
    op.drop_column("oauth_connections", "resource")
    op.alter_column("oauth_connections", "provider", type_=sa.String(24), existing_type=sa.String(40), existing_nullable=False)
