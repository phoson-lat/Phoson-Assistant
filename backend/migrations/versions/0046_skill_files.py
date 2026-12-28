"""The files a skill comes with.

Revision ID: 0046_skill_files
Revises: 0045_skills
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0046_skill_files"
down_revision = "0045_skills"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("skills", sa.Column("files", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")))
    op.add_column("skills", sa.Column("proposed_files", postgresql.JSONB()))


def downgrade() -> None:
    op.drop_column("skills", "proposed_files")
    op.drop_column("skills", "files")
