from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0003_user_preferences"
down_revision = "0002_auth_sessions"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "user_preferences",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("preferences", postgresql.JSONB(), nullable=False),
    )


def downgrade():
    op.drop_table("user_preferences")
