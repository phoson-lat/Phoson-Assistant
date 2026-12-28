"""Connecting MCP servers."""
from __future__ import annotations

import asyncio
import re
import shlex
from dataclasses import replace

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.mcp_servers import client, icons, tools
from backend.models.approval import Approval, ToolPolicy
from backend.models.mcp import McpServer
from backend.models.oauth import OAuthConnection
from backend.oauth import flow
from backend.models.user import User
from backend.models.worker_task import WorkerTask
from backend.schemas.auth import CurrentUser
from backend.schemas.mcp import McpServerCreate, McpServerIcon, McpServerUpdate, McpServerView

router = APIRouter(prefix="/mcp/servers", tags=["mcp"])

MAX_SERVERS = 10
# The connection of a server the user added and signed in to is named after it.
OWN = "mcp:"
# Not an error to show: the client offers to sign in instead.
SIGN_IN_REQUIRED = 428
# What the runner image can start: Node and Python packages.
RUNNERS = ("npx", "uvx")
ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,99}")


def _admin(user: CurrentUser = Depends(current_user)) -> CurrentUser:
    # A server URL makes this deployment send requests, private addresses included.
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="Only an administrator can connect MCP servers")
    return user


def _signed_in(session, record: McpServer) -> OAuthConnection | None:
    """The sign-in of a server the user added; None for any other server."""
    if record.oauth_connection_id is None:
        return None
    found = session.get(OAuthConnection, record.oauth_connection_id)
    return found if found is not None and found.provider.startswith(OWN) else None


def count_own(session, user_id: int) -> int:
    """The servers the user added, signed in to or not; integrations' own do not count."""
    return session.scalar(select(func.count()).select_from(McpServer).outerjoin(
        OAuthConnection, OAuthConnection.id == McpServer.oauth_connection_id).where(
        McpServer.user_id == user_id,
        McpServer.oauth_connection_id.is_(None) | OAuthConnection.provider.startswith(OWN)))


def _view(session, record: McpServer) -> McpServerView:
    signed_in = _signed_in(session, record) is not None
    return McpServerView(id=record.id, name=record.name, transport=record.transport, url=record.url,
                         command=shlex.join(record.command or []), enabled=record.enabled,
                         has_secrets=record.secrets_encrypted is not None, integration=record.oauth_connection_id is not None and not signed_in,
                         signed_in=signed_in, icon=record.icon,
                         tools=[tool["name"] for tool in record.tools], created_at=record.created_at)


def _owned(session, server_id: int, user_id: int, *, lock: bool = False) -> McpServer:
    record = session.get(McpServer, server_id, with_for_update=lock)
    if record is None or record.user_id != user_id:
        raise HTTPException(status_code=404, detail="MCP server not found")
    return record


def _connection(payload: McpServerCreate) -> client.Connection:
    """What the request asks to connect to, or 422 saying why it cannot be."""
    def refuse(detail: str):
        raise HTTPException(status_code=422, detail=detail)

    if payload.transport == "stdio":
        try:
            command = shlex.split(payload.command)
        except ValueError:
            refuse("The command has an unclosed quote")
        if not command or command[0] not in RUNNERS:
            refuse("The command must start with npx or uvx")
        env = {name: value.get_secret_value() for name, value in payload.env.items()}
        if any(not ENV_NAME.fullmatch(name) or "\0" in value or len(value) > 4000 for name, value in env.items()):
            refuse("Variable names use letters, numbers and underscores; values are at most 4000 characters")
        return client.Connection("stdio", command=tuple(command), secrets=env)
    try:
        url = client.check_url(payload.url)
    except client.McpError as exc:
        refuse(str(exc))
    token = payload.token.get_secret_value().strip() if payload.token else ""
    if payload.header.lower() == "authorization":
        # Often copied with the scheme, which is added below.
        token = re.sub(r"^bearer\s+", "", token, flags=re.IGNORECASE)
    if not token:
        return client.Connection(payload.transport, url)
    if not (token.isascii() and token.isprintable()):
        refuse("The token has characters a header cannot carry")
    value = f"Bearer {token}" if payload.header.lower() == "authorization" else token
    return client.Connection(payload.transport, url, secrets={payload.header: value})


def _discover(target: client.Connection) -> list[dict]:
    try:
        return asyncio.run(client.list_tools(target))
    except client.McpError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None


@router.get("", response_model=list[McpServerView])
def list_servers(user: CurrentUser = Depends(_admin)):
    with SessionLocal() as session:
        return [_view(session, record) for record in session.scalars(
            select(McpServer).where(McpServer.user_id == user.id).order_by(McpServer.name))]


@router.post("", response_model=McpServerView, status_code=201)
def connect_server(payload: McpServerCreate, user: CurrentUser = Depends(_admin)):
    """Save a server only once it has answered with its tools."""
    with SessionLocal() as session:
        if session.scalar(select(McpServer.id).where(McpServer.user_id == user.id, McpServer.name == payload.name)):
            raise HTTPException(status_code=409, detail="A server with that name is already connected")
    target = _connection(payload)
    try:
        found = asyncio.run(client.list_tools(target))
    except client.McpError as exc:
        if exc.status == 401 and target.transport != "stdio" and not target.secrets:
            raise HTTPException(status_code=SIGN_IN_REQUIRED, detail="This server asks you to sign in") from None
        raise HTTPException(status_code=422, detail=str(exc)) from None
    icon = icons.find(target.url) if target.url else None
    try:
        with SessionLocal.begin() as session:
            # Locked so two requests cannot both take the last free place.
            session.execute(select(User.id).where(User.id == user.id).with_for_update())
            if count_own(session, user.id) >= MAX_SERVERS:
                raise HTTPException(status_code=409, detail=f"At most {MAX_SERVERS} MCP servers")
            record = McpServer(user_id=user.id, name=payload.name, transport=target.transport, url=target.url,
                               command=list(target.command) or None,
                               secrets_encrypted=tools.encrypt_secrets(target.secrets), tools=found, icon=icon)
            session.add(record)
            session.flush()
            session.refresh(record)
            return _view(session, record)
    except IntegrityError:
        raise HTTPException(status_code=409, detail="A server with that name is already connected") from None


@router.post("/{server_id}/refresh", response_model=McpServerView)
def refresh_server(server_id: int, user: CurrentUser = Depends(_admin)):
    with SessionLocal() as session:
        record = _owned(session, server_id, user.id)
        own = _signed_in(session, record)
        if record.oauth_connection_id is not None and own is None:
            raise HTTPException(status_code=409, detail="Reconnect it from its integration card")
        target = tools.connection(record)
    if own is not None:
        try:
            token = flow.access_token(own.id, session_factory=SessionLocal)
        except (flow.OAuthError, RuntimeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None
        target = replace(target, secrets={"Authorization": f"Bearer {token}"})
    found = _discover(target)
    with SessionLocal.begin() as session:
        record = _owned(session, server_id, user.id)
        record.tools = found
        session.flush()
        session.refresh(record)
        return _view(session, record)


@router.patch("/{server_id}", response_model=McpServerView)
def update_server(server_id: int, payload: McpServerUpdate, user: CurrentUser = Depends(_admin)):
    with SessionLocal.begin() as session:
        record = _owned(session, server_id, user.id)
        record.enabled = payload.enabled
        session.flush()
        session.refresh(record)
        return _view(session, record)


def refuse_waiting(session, user_id: int, name: str) -> None:
    """409 while an approval still waits to run a tool of this server."""
    prefix = f"{tools.PREFIX}{name}_"
    # An approval names the tool, not the connection: one still waiting to run would
    # reach whatever is connected under this name next.
    unfinished = session.scalar(select(Approval.id).join(WorkerTask, WorkerTask.id == Approval.worker_task_id).where(
        Approval.user_id == user_id, Approval.tool_name.startswith(prefix, autoescape=True),
        (Approval.status == "pending") | ((Approval.status == "approved") & WorkerTask.status.in_(("waiting", "queued")))).limit(1))
    if unfinished is not None:
        raise HTTPException(status_code=409, detail="Answer this server's pending approvals first")


def _set_icon(user_id: int, server_id: int, icon: str | None) -> McpServerView:
    with SessionLocal.begin() as session:
        record = _owned(session, server_id, user_id)
        record.icon = icon
        session.flush()
        session.refresh(record)
        return _view(session, record)


@router.put("/{server_id}/icon", response_model=McpServerView)
def choose_icon(server_id: int, payload: McpServerIcon, user: CurrentUser = Depends(_admin)):
    try:
        icon = None if payload.icon is None else icons.check(payload.icon)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    return _set_icon(user.id, server_id, icon)


@router.post("/{server_id}/icon", response_model=McpServerView)
def fetch_icon(server_id: int, user: CurrentUser = Depends(_admin)):
    """The favicon of the server's site, asked for again."""
    with SessionLocal() as session:
        url = _owned(session, server_id, user.id).url
    icon = icons.find(url) if url else None
    if icon is None:
        raise HTTPException(status_code=422, detail="That site has no icon to use; choose an image instead")
    return _set_icon(user.id, server_id, icon)


def remove_server(session, user_id: int, record: McpServer) -> None:
    """Delete a server, its tool policies included, unless an approval still waits for it."""
    refuse_waiting(session, user_id, record.name)
    prefix = f"{tools.PREFIX}{record.name}_"
    # Its policies go too: a later server with this name must not inherit an "allow".
    session.execute(delete(ToolPolicy).where(
        ToolPolicy.user_id == user_id, ToolPolicy.tool_name.startswith(prefix, autoescape=True)))
    session.delete(record)


@router.delete("/{server_id}", status_code=204)
def disconnect_server(server_id: int, user: CurrentUser = Depends(_admin)):
    with SessionLocal.begin() as session:
        record = _owned(session, server_id, user.id, lock=True)
        own = _signed_in(session, record)
        if record.oauth_connection_id is not None and own is None:
            raise HTTPException(status_code=409, detail="Disconnect it from its integration card")
        remove_server(session, user.id, record)
        if own is not None:
            # Its tokens go with it.
            session.flush()
            session.delete(own)
    return Response(status_code=204)
