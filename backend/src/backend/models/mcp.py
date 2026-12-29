from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.oauth import OAuthConnection  # noqa: F401 - the table the foreign key names
from backend.models.user import Base


class McpServer(Base):
    """An MCP server the user connected; its tools are offered to every agent."""
    __tablename__ = "mcp_servers"
    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_mcp_servers_user_name"),
                      CheckConstraint("transport IN ('http', 'sse', 'stdio')", name="ck_mcp_servers_transport"))

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # Part of each tool's name (mcp_<name>_<tool>), so it cannot change.
    name: Mapped[str] = mapped_column(String(24), nullable=False)
    transport: Mapped[str] = mapped_column(String(5), nullable=False)
    # http and sse: the server's URL. stdio: the command the MCP runner starts.
    url: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    command: Mapped[list | None] = mapped_column(JSONB)
    # JSON encrypted with PHOSON_CREDENTIAL_KEY: request headers, or a command's environment variables.
    secrets_encrypted: Mapped[str | None] = mapped_column(Text)
    # A data URL: the site's favicon or the user's own image.
    icon: Mapped[str | None] = mapped_column(Text)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=text("true"))
    # Background checks may use its read-only tools without asking.
    background_read: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    # What the server offered the last time it was asked: name, description, input_schema.
    tools: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb"))
    # Set for servers signed in to with OAuth; their token is asked for at each call.
    oauth_connection_id: Mapped[int | None] = mapped_column(ForeignKey("oauth_connections.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
