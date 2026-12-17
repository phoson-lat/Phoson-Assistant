"""The sandbox_exec tool became bash and the file tools: its saved policies now apply to bash."""
from alembic import op

revision = "0021_sandbox_tools"
down_revision = "0020_github_app"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        UPDATE tool_policies SET tool_name = 'bash'
        WHERE tool_name = 'sandbox_exec'
          AND NOT EXISTS (SELECT 1 FROM tool_policies other
                          WHERE other.user_id = tool_policies.user_id AND other.tool_name = 'bash')
    """)
    op.execute("DELETE FROM tool_policies WHERE tool_name = 'sandbox_exec'")


def downgrade():
    op.execute("""
        UPDATE tool_policies SET tool_name = 'sandbox_exec'
        WHERE tool_name = 'bash'
          AND NOT EXISTS (SELECT 1 FROM tool_policies other
                          WHERE other.user_id = tool_policies.user_id AND other.tool_name = 'sandbox_exec')
    """)
