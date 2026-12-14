from alembic import op
import sqlalchemy as sa

revision = "0004_avatar"
down_revision = "0003_user_preferences"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "user_avatars",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("filename", sa.String(64), nullable=False, unique=True),
        sa.Column("media_type", sa.String(32), nullable=False),
    )


def downgrade():
    op.drop_table("user_avatars")
