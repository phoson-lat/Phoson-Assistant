from alembic import op
import sqlalchemy as sa

revision = "0009_chatgpt_device_auth"
down_revision = "0008_user_agent_model"
branch_labels = None
depends_on = None


def upgrade():
    op.alter_column("provider_connections", "encrypted_api_key", existing_type=sa.String(2048), type_=sa.Text())
    op.create_table(
        "chatgpt_device_authorizations",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("encrypted_state", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_chatgpt_device_authorizations_user_id", "chatgpt_device_authorizations", ["user_id"])


def downgrade():
    op.drop_index("ix_chatgpt_device_authorizations_user_id", table_name="chatgpt_device_authorizations")
    op.drop_table("chatgpt_device_authorizations")
    # Preserve token data if a downgrade encounters credentials longer than 2048 bytes.
    op.alter_column("provider_connections", "encrypted_api_key", existing_type=sa.Text(), type_=sa.String(2048))
