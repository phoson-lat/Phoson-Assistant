"""Persistent agents that own delegated tasks.

Every user gets a primary agent. Each distinct per-task subagent name becomes an agent
of that user, and delegated tasks reference their agent instead of storing a name.
"""
from alembic import op
import sqlalchemy as sa

revision = "0015_agents"
down_revision = "0014_worker_retry_after"
branch_labels = None
depends_on = None

PRIMARY_NAME = "Phoson"
PRIMARY_ROLE = "Primary assistant"


def upgrade():
    op.create_table(
        "agents",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("role", sa.String(200), server_default="", nullable=False),
        sa.Column("instructions", sa.Text(), server_default="", nullable=False),
        sa.Column("goals", sa.Text(), server_default="", nullable=False),
        sa.Column("is_primary", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_agents_user_id", "agents", ["user_id"])
    op.create_index("uq_agents_user_lower_name", "agents", ["user_id", sa.text("lower(name)")], unique=True)
    op.create_index("uq_agents_user_primary", "agents", ["user_id"], unique=True, postgresql_where=sa.text("is_primary"))

    op.execute(sa.text(
        "INSERT INTO agents (user_id, name, role, is_primary) SELECT id, :name, :role, true FROM users"
    ).bindparams(name=PRIMARY_NAME, role=PRIMARY_ROLE))
    # One agent per distinct subagent name; a name equal to the primary agent's maps to it.
    op.execute(
        "INSERT INTO agents (user_id, name) "
        "SELECT DISTINCT ON (t.user_id, lower(t.subagent_name)) t.user_id, t.subagent_name FROM delegated_tasks t "
        "WHERE NOT EXISTS (SELECT 1 FROM agents a WHERE a.user_id = t.user_id AND lower(a.name) = lower(t.subagent_name)) "
        "ORDER BY t.user_id, lower(t.subagent_name), t.id"
    )
    op.add_column("delegated_tasks", sa.Column("agent_id", sa.Integer(), nullable=True))
    op.execute(
        "UPDATE delegated_tasks t SET agent_id = a.id FROM agents a "
        "WHERE a.user_id = t.user_id AND lower(a.name) = lower(t.subagent_name)"
    )
    op.alter_column("delegated_tasks", "agent_id", nullable=False)
    op.create_foreign_key("fk_delegated_tasks_agent_id", "delegated_tasks", "agents", ["agent_id"], ["id"], ondelete="RESTRICT")
    op.create_index("ix_delegated_tasks_agent_id", "delegated_tasks", ["agent_id"])
    op.drop_column("delegated_tasks", "subagent_name")


def downgrade():
    op.add_column("delegated_tasks", sa.Column("subagent_name", sa.String(100), server_default="Task assistant", nullable=False))
    op.execute("UPDATE delegated_tasks t SET subagent_name = a.name FROM agents a WHERE a.id = t.agent_id")
    op.drop_index("ix_delegated_tasks_agent_id", table_name="delegated_tasks")
    op.drop_constraint("fk_delegated_tasks_agent_id", "delegated_tasks", type_="foreignkey")
    op.drop_column("delegated_tasks", "agent_id")
    op.drop_table("agents")
