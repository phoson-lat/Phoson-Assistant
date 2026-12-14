"""Singleton application settings editable by the admin from the UI."""

from alembic import op
import sqlalchemy as sa

revision = "0012_app_settings"
down_revision = "0011_allow_vllm_provider"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "app_settings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("ollama_allowlist", sa.Text(), nullable=False, server_default=""),
        sa.Column("vllm_allowlist", sa.Text(), nullable=False, server_default=""),
        sa.Column("version_repo", sa.String(200), nullable=False, server_default=""),
        sa.Column("sandbox_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("sandbox_allow_root", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_app_settings_singleton"),
    )


def downgrade():
    op.drop_table("app_settings")
