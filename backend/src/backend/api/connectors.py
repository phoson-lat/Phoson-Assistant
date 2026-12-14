"""Integrations, channels, tool policies and autonomy settings.

These are real persisted configuration records (the former sample-data
previews). Secrets are write-only: accepted on create/patch, encrypted at
rest, and never returned by any view. OAuth-style kinds (Gmail, GitHub, ...)
are configured with a manually supplied token/secret map for now; the
records and lifecycle are real, provider OAuth handshakes are not claimed.
"""
import json

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select

from backend.api.auth import current_user
from backend.api.provider_connections import _fernet
from backend.infrastructure.database.session import SessionLocal
from backend.models.connector import (
    ChannelConnection,
    IntegrationConnection,
    ToolPolicy,
    UserAutonomySettings,
)
from backend.schemas.auth import CurrentUser
from backend.schemas.connector import (
    AutonomyPatch,
    AutonomyView,
    ConnectorCreate,
    ConnectorPatch,
    ConnectorView,
    ToolPolicyPatch,
    ToolView,
)

router = APIRouter(prefix="/users/me", tags=["connectors"])

INTEGRATION_CATALOG = [
    {"id": "gmail", "name": "Gmail", "description": "Read, label and draft email.", "category": "Communication", "auth": "OAuth"},
    {"id": "google-calendar", "name": "Google Calendar", "description": "See your schedule and create events.", "category": "Productivity", "auth": "OAuth"},
    {"id": "github", "name": "GitHub", "description": "Pull requests, issues and repository events.", "category": "Development", "auth": "OAuth"},
    {"id": "postgres", "name": "Postgres", "description": "Query a database you control.", "category": "Data", "auth": "MCP server"},
    {"id": "google-drive", "name": "Google Drive", "description": "Search and read documents and files.", "category": "Productivity", "auth": "OAuth"},
    {"id": "notion", "name": "Notion", "description": "Read and update pages and databases.", "category": "Productivity", "auth": "OAuth"},
    {"id": "linear", "name": "Linear", "description": "Create and track issues.", "category": "Development", "auth": "API token"},
    {"id": "slack", "name": "Slack", "description": "Read channels and post messages.", "category": "Communication", "auth": "OAuth"},
    {"id": "brave-search", "name": "Brave Search", "description": "Private web search API.", "category": "Data", "auth": "API token"},
    {"id": "filesystem", "name": "Filesystem", "description": "Reference MCP server for local files.", "category": "Development", "auth": "MCP server"},
    {"id": "custom_mcp", "name": "Custom MCP server", "description": "Any MCP server reachable from the sandbox network.", "category": "Development", "auth": "MCP server"},
]

CHANNEL_CATALOG = [
    {"id": "telegram", "name": "Telegram", "description": "Bot conversations on Telegram."},
    {"id": "whatsapp", "name": "WhatsApp", "description": "WhatsApp Business conversations."},
    {"id": "slack", "name": "Slack", "description": "Slack channels and direct messages."},
    {"id": "email", "name": "Email", "description": "Conversations over email threads."},
    {"id": "discord", "name": "Discord", "description": "Discord servers and DMs."},
]

TOOL_CATALOG = [
    {"id": "shell", "name": "Run commands", "description": "Execute shell commands inside the Docker sandbox.", "group": "Sandbox", "policy": "allow"},
    {"id": "files", "name": "Read and write files", "description": "Modify files in the isolated sandbox filesystem.", "group": "Sandbox", "policy": "allow"},
    {"id": "packages", "name": "Install dependencies", "description": "Install packages from approved registries in the sandbox.", "group": "Sandbox", "policy": "ask"},
    {"id": "search", "name": "Web search", "description": "Search public information on the web.", "group": "Web", "policy": "allow"},
    {"id": "browser", "name": "Browser", "description": "Open and interact with web pages in a headless browser.", "group": "Web", "policy": "allow"},
    {"id": "purchase", "name": "Make purchases", "description": "Complete checkouts or payments on websites.", "group": "Web", "policy": "ask", "locked": True},
    {"id": "notify", "name": "Notify you", "description": "Send messages to your linked channels.", "group": "Communication", "policy": "allow"},
    {"id": "email", "name": "Send external email", "description": "Send email to recipients outside your account.", "group": "Communication", "policy": "ask"},
    {"id": "memory-read", "name": "Read memory", "description": "Recall shared and agent memory.", "group": "Memory", "policy": "allow"},
    {"id": "memory-delete", "name": "Delete memory", "description": "Remove stored memories permanently.", "group": "Memory", "policy": "ask"},
    {"id": "gh-comment", "name": "Comment on pull requests", "description": "Post review comments on GitHub.", "group": "Integrations", "policy": "ask", "source": "GitHub"},
    {"id": "gh-merge", "name": "Merge pull requests", "description": "Merge pull requests into protected branches.", "group": "Integrations", "policy": "deny", "source": "GitHub"},
    {"id": "cal-create", "name": "Create calendar events", "description": "Add events to your calendar.", "group": "Integrations", "policy": "ask", "source": "Google Calendar"},
    {"id": "pg-write", "name": "Write to database", "description": "Run INSERT, UPDATE or DELETE statements.", "group": "Integrations", "policy": "deny", "source": "Postgres"},
]

_MAX_SECRET_BYTES = 8192


def _encrypt_secret(secret):
    if secret is None:
        return None
    if not isinstance(secret, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in secret.items()):
        raise HTTPException(status_code=422, detail="Secret must be a map of strings")
    raw = json.dumps(secret).encode("utf-8")
    if len(raw) > _MAX_SECRET_BYTES:
        raise HTTPException(status_code=422, detail="Secret is too large")
    try:
        return _fernet().encrypt(raw).decode("ascii")
    except ValueError:
        raise HTTPException(status_code=422, detail="Secret exceeds the maximum supported length") from None


def _view(row) -> ConnectorView:
    has_secret = bool(row.encrypted_secret)
    return ConnectorView(
        id=row.id, kind=row.kind, name=row.name, enabled=row.enabled,
        has_secret=has_secret, status="configured" if has_secret or row.config else "not_configured",
        config=row.config or {}, created_at=row.created_at, updated_at=row.updated_at,
    )


def _register(prefix, model, catalog, label):
    catalog_ids = {entry["id"] for entry in catalog}

    @router.get(f"/{prefix}/catalog")
    def catalog_list(user: CurrentUser = Depends(current_user)):
        return catalog

    @router.get(f"/{prefix}", response_model=list[ConnectorView])
    def list_rows(user: CurrentUser = Depends(current_user)):
        with SessionLocal() as session:
            rows = session.scalars(
                select(model).where(model.user_id == user.id).order_by(model.id)
            ).all()
            return [_view(row) for row in rows]

    @router.post(f"/{prefix}", response_model=ConnectorView, status_code=201)
    def create_row(payload: ConnectorCreate, user: CurrentUser = Depends(current_user)):
        if payload.kind not in catalog_ids:
            raise HTTPException(status_code=422, detail=f"Unknown {label} kind")
        encrypted = _encrypt_secret(payload.secret)
        with SessionLocal.begin() as session:
            row = model(user_id=user.id, name=payload.name, kind=payload.kind,
                        enabled=payload.enabled, encrypted_secret=encrypted, config=payload.config or {})
            session.add(row)
            session.flush()
            return _view(row)

    @router.patch(f"/{prefix}/{{row_id}}", response_model=ConnectorView)
    def patch_row(row_id: int, payload: ConnectorPatch, user: CurrentUser = Depends(current_user)):
        patch = payload.model_dump(exclude_unset=True)
        with SessionLocal.begin() as session:
            row = session.scalar(
                select(model).where(model.id == row_id, model.user_id == user.id).with_for_update()
            )
            if row is None:
                raise HTTPException(status_code=404, detail=f"{label} connection not found")
            if "name" in patch and patch["name"] is not None:
                row.name = patch["name"]
            if "enabled" in patch and patch["enabled"] is not None:
                row.enabled = patch["enabled"]
            if "config" in patch and patch["config"] is not None:
                row.config = patch["config"]
            if "secret" in patch:
                row.encrypted_secret = _encrypt_secret(patch["secret"]) if patch["secret"] else None
            session.flush()
            return _view(row)

    @router.delete(f"/{prefix}/{{row_id}}", status_code=204)
    def delete_row(row_id: int, user: CurrentUser = Depends(current_user)):
        with SessionLocal.begin() as session:
            row = session.scalar(select(model).where(model.id == row_id, model.user_id == user.id))
            if row is None:
                raise HTTPException(status_code=404, detail=f"{label} connection not found")
            session.delete(row)
        return Response(status_code=204)


_register("integrations", IntegrationConnection, INTEGRATION_CATALOG, "Integration")
_register("channels", ChannelConnection, CHANNEL_CATALOG, "Channel")


@router.get("/tools", response_model=list[ToolView])
def list_tools(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        stored = {
            row.tool_id: row.policy
            for row in session.scalars(select(ToolPolicy).where(ToolPolicy.user_id == user.id)).all()
        }
    return [ToolView(**{**tool, "policy": stored.get(tool["id"], tool["policy"])}) for tool in TOOL_CATALOG]


@router.patch("/tools/{tool_id}", response_model=ToolView)
def patch_tool(tool_id: str, payload: ToolPolicyPatch, user: CurrentUser = Depends(current_user)):
    tool = next((entry for entry in TOOL_CATALOG if entry["id"] == tool_id), None)
    if tool is None:
        raise HTTPException(status_code=404, detail="Tool not found")
    if tool.get("locked"):
        raise HTTPException(status_code=422, detail="This tool policy is locked")
    with SessionLocal.begin() as session:
        row = session.get(ToolPolicy, (user.id, tool_id))
        if row is None:
            row = ToolPolicy(user_id=user.id, tool_id=tool_id, policy=payload.policy)
            session.add(row)
        else:
            row.policy = payload.policy
        session.flush()
    return ToolView(**{**tool, "policy": payload.policy})


def _autonomy_view(row) -> AutonomyView:
    return AutonomyView(
        default_level=row.default_level,
        require_approval_sensitive=row.require_approval_sensitive,
        paused_all=row.paused_all,
        monthly_token_budget=row.monthly_token_budget,
        monthly_cost_limit_usd=row.monthly_cost_limit_usd,
    )


@router.get("/autonomy", response_model=AutonomyView)
def get_autonomy(user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        row = session.get(UserAutonomySettings, user.id)
        if row is None:
            row = UserAutonomySettings(user_id=user.id)
            session.add(row)
            session.flush()
        return _autonomy_view(row)


@router.patch("/autonomy", response_model=AutonomyView)
def patch_autonomy(payload: AutonomyPatch, user: CurrentUser = Depends(current_user)):
    patch = payload.model_dump(exclude_unset=True)
    with SessionLocal.begin() as session:
        row = session.get(UserAutonomySettings, user.id)
        if row is None:
            row = UserAutonomySettings(user_id=user.id)
            session.add(row)
        for field, value in patch.items():
            setattr(row, field, value)
        session.flush()
        return _autonomy_view(row)
