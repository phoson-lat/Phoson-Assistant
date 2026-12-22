"""One table for events from every source; GitHub deliveries move into it."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0035_events"
down_revision = "0034_mcp_servers"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "events",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column("type", sa.String(100), nullable=False),
        sa.Column("external_id", sa.String(200), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("subject", sa.String(300), nullable=False, server_default=""),
        sa.Column("title", sa.String(300), nullable=False, server_default=""),
        sa.Column("actor", postgresql.JSONB),
        sa.Column("url", sa.String(500), nullable=False, server_default=""),
        sa.Column("attributes", postgresql.JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("body", sa.Text, nullable=False, server_default=""),
        sa.Column("coalesce", sa.Boolean, nullable=False, server_default=sa.text("true")),
        sa.Column("outcome", sa.String(32), nullable=False),
        sa.UniqueConstraint("user_id", "source", "external_id", name="uq_events_user_source_external"),
    )
    op.create_index("ix_events_user_source_received", "events", ["user_id", "source", "received_at"])
    op.execute("""
        INSERT INTO events (user_id, source, type, external_id, occurred_at, received_at, subject, title, actor, url,
                            attributes, body, outcome)
        SELECT a.user_id, 'github', left(concat_ws('.', 'github', d.event, d.action), 100), d.delivery_id,
               d.received_at, d.received_at,
               CASE WHEN d.repository IS NULL OR i.item->>'number' IS NULL THEN ''
                    ELSE d.repository || '#' || (i.item->>'number') END,
               coalesce(i.item->>'title', ''),
               CASE WHEN coalesce(c.comment, i.item)->>'author' IS NULL THEN NULL
                    ELSE jsonb_build_object('id', coalesce(c.comment, i.item)->>'author',
                                            'name', coalesce(c.comment, i.item)->>'author',
                                            'is_bot', coalesce((coalesce(c.comment, i.item)->>'author_is_bot')::boolean, false)) END,
               coalesce(i.item->>'url', ''),
               jsonb_strip_nulls(jsonb_build_object(
                   'event', d.event, 'action', d.action, 'repository', d.repository,
                   'installation_id', d.installation_id, 'number', i.item->'number', 'labels', i.item->'labels',
                   'base', i.item->'base', 'draft', i.item->'draft', 'author_association', i.item->'author_association')),
               coalesce(c.comment->>'body', i.item->>'body', ''),
               d.outcome
        FROM github_deliveries d
        JOIN github_apps a ON a.id = d.github_app_id
        CROSS JOIN LATERAL (SELECT coalesce(d.summary->'pull_request', d.summary->'issue') AS item) i
        CROSS JOIN LATERAL (SELECT d.summary->'comment' AS comment) c
    """)
    op.drop_table("github_deliveries")


def downgrade():
    op.create_table(
        "github_deliveries",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("delivery_id", sa.String(64), nullable=False, unique=True),
        sa.Column("github_app_id", sa.Integer, sa.ForeignKey("github_apps.id", ondelete="CASCADE"), nullable=False),
        sa.Column("event", sa.String(64), nullable=False),
        sa.Column("action", sa.String(64)),
        sa.Column("installation_id", sa.BigInteger),
        sa.Column("repository", sa.String(200)),
        sa.Column("outcome", sa.String(32), nullable=False),
        sa.Column("summary", postgresql.JSONB),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_github_deliveries_github_app_id", "github_deliveries", ["github_app_id"])
    # The bounded summaries are not rebuilt.
    op.execute("""
        INSERT INTO github_deliveries (delivery_id, github_app_id, event, action, installation_id, repository, outcome, received_at)
        SELECT left(e.external_id, 64), a.id, left(e.attributes->>'event', 64), e.attributes->>'action',
               (e.attributes->>'installation_id')::bigint, e.attributes->>'repository', e.outcome, e.received_at
        FROM events e JOIN github_apps a ON a.user_id = e.user_id
        WHERE e.source = 'github'
    """)
    op.drop_table("events")
