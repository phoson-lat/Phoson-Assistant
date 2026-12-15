"""Let each agent use its own provider connection and model.

Both columns are optional: an agent without them uses the user's default model.
Deleting a provider connection moves its agents back to the default.
"""
from alembic import op
import sqlalchemy as sa

revision = "0016_agent_model"
down_revision = "0015_agents"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("agents", sa.Column("provider_connection_id", sa.Integer(), nullable=True))
    op.add_column("agents", sa.Column("model", sa.String(200), nullable=True))
    op.create_foreign_key("fk_agents_provider_connection_id", "agents", "provider_connections",
                          ["provider_connection_id"], ["id"], ondelete="SET NULL")
    op.create_index("ix_agents_provider_connection_id", "agents", ["provider_connection_id"])
    op.create_check_constraint("ck_agents_provider_has_model", "agents", "provider_connection_id IS NULL OR model IS NOT NULL")


def downgrade():
    op.drop_constraint("ck_agents_provider_has_model", "agents", type_="check")
    op.drop_index("ix_agents_provider_connection_id", table_name="agents")
    op.drop_constraint("fk_agents_provider_connection_id", "agents", type_="foreignkey")
    op.drop_column("agents", "model")
    op.drop_column("agents", "provider_connection_id")
