"""Allow vLLM connections in the provider registry."""

from alembic import op

revision = "0011_allow_vllm_provider"
down_revision = "0010_allow_chatgpt_provider"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("ck_provider_connections_provider", "provider_connections", type_="check")
    op.create_check_constraint(
        "ck_provider_connections_provider", "provider_connections",
        "provider IN ('openai', 'anthropic', 'openrouter', 'ollama', 'chatgpt', 'vllm')",
    )


def downgrade():
    # PostgreSQL rejects this downgrade while vLLM connections exist.
    op.drop_constraint("ck_provider_connections_provider", "provider_connections", type_="check")
    op.create_check_constraint(
        "ck_provider_connections_provider", "provider_connections",
        "provider IN ('openai', 'anthropic', 'openrouter', 'ollama', 'chatgpt')",
    )
