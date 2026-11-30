from alembic import op
import sqlalchemy as sa

revision = "0008_user_agent_model"
down_revision = "0007_provider_connections"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "user_agent_models",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("provider_connection_id", sa.Integer(), sa.ForeignKey("provider_connections.id", ondelete="CASCADE"), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
    )


def downgrade():
    op.drop_table("user_agent_models")
