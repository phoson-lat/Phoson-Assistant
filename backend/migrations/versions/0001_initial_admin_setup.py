from alembic import op
import sqlalchemy as sa

revision = "0001_initial_admin_setup"
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("users",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("display_name", sa.String(100), nullable=False),
        sa.Column("email", sa.String(254), nullable=False, unique=True),
        sa.Column("password_hash", sa.String(255), nullable=False),
        sa.Column("phone", sa.String(32)), 
        sa.Column("is_admin", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.CheckConstraint("is_admin = true", name="ck_users_admin_only"))
    # Unique constant partial index enforces one admin across concurrent transactions in PostgreSQL.
    op.create_index("uq_single_admin", "users", [sa.text("(1)")], unique=True,
                    postgresql_where=sa.text("is_admin = true"))
    op.create_table("setup_codes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("digest", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_table("setup_codes")
    op.drop_index("uq_single_admin", table_name="users")
    op.drop_table("users")
