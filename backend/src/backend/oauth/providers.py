"""The services Phoson can sign in to.

Each offers hosted MCP servers. Slack and Google need an app the administrator registered
with them; the others register a client by themselves.
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Server:
    """One MCP server a connection adds. `name` prefixes its tools."""
    name: str
    url: str
    scopes: tuple[str, ...] = ()


@dataclass(frozen=True)
class Provider:
    id: str
    servers: tuple[Server, ...]
    # Where the authorization server publishes its endpoints; used when it registers clients itself.
    metadata_url: str = ""
    authorize_url: str = ""
    token_url: str = ""
    needs_client: bool = False
    needs_secret: bool = False
    extra: dict[str, str] = field(default_factory=dict)
    # RFC 8707: what the token is for. Sent when authorizing, exchanging and renewing.
    resource: str = ""


GOOGLE = "https://www.googleapis.com/auth/"
SLACK_SCOPES = (
    "search:read.public", "search:read.private", "search:read.im", "search:read.mpim", "search:read.files",
    "search:read.users", "channels:history", "groups:history", "im:history", "mpim:history", "channels:read",
    "groups:read", "im:read", "mpim:read", "users:read", "chat:write",
)

PROVIDERS: dict[str, Provider] = {provider.id: provider for provider in (
    Provider("notion", (Server("notion", "https://mcp.notion.com/mcp"),),
             metadata_url="https://mcp.notion.com/.well-known/oauth-authorization-server"),
    Provider("linear", (Server("linear", "https://mcp.linear.app/mcp", ("read", "write")),),
             metadata_url="https://mcp.linear.app/.well-known/oauth-authorization-server"),
    # Jira and Confluence.
    Provider("atlassian", (Server("atlassian", "https://mcp.atlassian.com/v1/mcp"),),
             metadata_url="https://mcp.atlassian.com/.well-known/oauth-authorization-server"),
    Provider("clickup", (Server("clickup", "https://mcp.clickup.com/mcp", ("read", "write")),),
             metadata_url="https://mcp.clickup.com/.well-known/oauth-authorization-server",
             resource="https://mcp.clickup.com/mcp"),
    Provider("slack", (Server("slack", "https://mcp.slack.com/mcp", SLACK_SCOPES),),
             authorize_url="https://slack.com/oauth/v2_user/authorize",
             token_url="https://slack.com/api/oauth.v2.user.access", needs_client=True),
    Provider("google", (
        # The "self" variant drafts mail and cannot send it.
        Server("gmail", "https://gmailmcp.googleapis.com/mcp/v1self",
               (GOOGLE + "gmail.readonly", GOOGLE + "gmail.compose")),
        Server("calendar", "https://calendarmcp.googleapis.com/mcp/v1",
               (GOOGLE + "calendar.calendarlist.readonly", GOOGLE + "calendar.events.freebusy", GOOGLE + "calendar.events")),
        Server("drive", "https://drivemcp.googleapis.com/mcp/v1", (GOOGLE + "drive.readonly", GOOGLE + "drive.file")),
    ), authorize_url="https://accounts.google.com/o/oauth2/v2/auth", token_url="https://oauth2.googleapis.com/token",
        needs_client=True, needs_secret=True,
        # Without these Google gives no refresh token, and the connection lasts an hour.
        extra={"access_type": "offline", "prompt": "consent"}),
)}
