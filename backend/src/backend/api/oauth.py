"""Connecting a service by signing in to it."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy import delete, select

from backend.api.mcp import MAX_SERVERS, OWN, _admin, _discover, count_own, refuse_waiting, remove_server
from backend.github import app as secrets_box
from backend.infrastructure.database.session import SessionLocal
from backend.mcp_servers import client, icons
from backend.mcp_servers import tools as mcp_tools
from backend.models.approval import ToolPolicy
from backend.models.mcp import McpServer
from backend.models.oauth import OAuthConnection
from backend.models.user import User
from backend.oauth import discovery, flow
from backend.oauth.providers import PROVIDERS, Provider
from backend.schemas.auth import CurrentUser
from backend.schemas.mcp import McpSignInStart

router = APIRouter(prefix="/integrations/oauth", tags=["integrations"])
# How long the person has to approve at the service.
PENDING_TTL = timedelta(minutes=15)


class StartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    redirect_uri: str = Field(max_length=500)
    # For services that need an app of yours; left empty, the saved one is used.
    client_id: str = Field(default="", max_length=500)
    client_secret: SecretStr | None = Field(default=None, max_length=1000)
    # Which of the service's servers to connect; empty means all.
    servers: list[str] = Field(default_factory=list, max_length=10)


class StartResponse(BaseModel):
    authorize_url: str


class CompleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: str = Field(min_length=1, max_length=200)
    code: str = Field(min_length=1, max_length=2000)


class ConnectedServer(BaseModel):
    name: str
    tools: list[str]
    enabled: bool


class ConnectionView(BaseModel):
    provider: str
    connected: bool
    client_id: str
    servers: list[ConnectedServer]
    # Chosen on the last sign-in but did not answer with their tools.
    failed: list[str] = Field(default_factory=list)


def _provider(provider_id: str) -> Provider:
    if provider_id not in PROVIDERS:
        raise HTTPException(status_code=404, detail="Unknown integration")
    return PROVIDERS[provider_id]


def _find(session, user_id: int, provider_id: str, *, lock: bool = False) -> OAuthConnection | None:
    query = select(OAuthConnection).where(OAuthConnection.user_id == user_id, OAuthConnection.provider == provider_id)
    return session.scalar(query.with_for_update() if lock else query)


def _view(session, record: OAuthConnection) -> ConnectionView:
    servers = session.scalars(select(McpServer).where(McpServer.oauth_connection_id == record.id).order_by(McpServer.name))
    return ConnectionView(provider=record.provider, connected=record.tokens_encrypted is not None,
                          client_id=record.client_id if PROVIDERS[record.provider].needs_client else "",
                          servers=[ConnectedServer(name=item.name, tools=[tool["name"] for tool in item.tools],
                                                   enabled=item.enabled) for item in servers])


def _check_names(session, user_id: int, names: list[str], connection_id: int | None) -> None:
    for item in session.scalars(select(McpServer).where(McpServer.user_id == user_id, McpServer.name.in_(names))):
        if item.oauth_connection_id is None or item.oauth_connection_id != connection_id:
            raise HTTPException(status_code=409, detail=f"Disconnect the MCP server named {item.name} first")


@router.get("", response_model=list[ConnectionView])
def list_connections(user: CurrentUser = Depends(_admin)):
    with SessionLocal() as session:
        records = session.scalars(select(OAuthConnection).where(OAuthConnection.user_id == user.id))
        return [_view(session, record) for record in records if record.provider in PROVIDERS]


# Declared before /{provider_id}/start, which would take "mcp" for a provider.
@router.post("/mcp/start", response_model=StartResponse)
def start_own(payload: McpSignInStart, user: CurrentUser = Depends(_admin)):
    """Sign in to an MCP server the user is adding: found out from the server itself."""
    try:
        url = client.check_url(payload.url)
    except client.McpError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    with SessionLocal() as session:
        _check_own(session, user.id, payload.name, url)
    try:
        redirect_uri = flow.check_redirect(payload.redirect_uri)
        found = discovery.discover(url, payload.transport)
        client_id, secret = flow.register(found.registration_url, redirect_uri)
        address, state, verifier = flow.authorize(
            Provider(payload.name, (), resource=found.resource), found.authorize_url,
            client_id=client_id, redirect_uri=redirect_uri, scopes=found.scopes)
        pending = flow.seal({"verifier": verifier, "redirect_uri": redirect_uri, "client_id": client_id,
                             "client_secret": secret, "token_url": found.token_url, "resource": found.resource,
                             "url": url, "transport": payload.transport,
                             "expires": (datetime.now(timezone.utc) + PENDING_TTL).timestamp()})
    except (flow.OAuthError, RuntimeError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    _keep_pending(user.id, OWN + payload.name, state, pending)
    return StartResponse(authorize_url=address)


def _keep_pending(user_id: int, provider_id: str, state: str, pending: str) -> None:
    with SessionLocal.begin() as session:
        session.execute(select(User.id).where(User.id == user_id).with_for_update())
        record = _find(session, user_id, provider_id)
        if record is None:
            record = OAuthConnection(user_id=user_id, provider=provider_id)
            session.add(record)
        record.state_digest, record.pending_encrypted = flow.digest(state), pending


def _check_own(session, user_id: int, name: str, url: str) -> McpServer | None:
    """The server this sign-in renews, or None for a new one; 409 or 422 when it cannot be."""
    existing = session.scalar(select(McpServer).where(McpServer.user_id == user_id, McpServer.name == name))
    if existing is None:
        if count_own(session, user_id) >= MAX_SERVERS:
            raise HTTPException(status_code=409, detail=f"At most {MAX_SERVERS} MCP servers")
        return None
    own = _find(session, user_id, OWN + name)
    # Another address under this name would inherit what its tools are allowed to do.
    if own is None or existing.oauth_connection_id != own.id or existing.url != url:
        raise HTTPException(status_code=409, detail="A server with that name is already connected")
    # What was approved for the current sign-in must not run with the next one.
    refuse_waiting(session, user_id, name)
    return existing


@router.post("/{provider_id}/start", response_model=StartResponse)
def start(provider_id: str, payload: StartRequest, user: CurrentUser = Depends(_admin)):
    """The address where the person approves the connection."""
    provider = _provider(provider_id)
    names = [server.name for server in provider.servers]
    chosen = payload.servers or names
    if not set(chosen) <= set(names):
        raise HTTPException(status_code=422, detail="Unknown product")
    with SessionLocal() as session:
        record = _find(session, user.id, provider_id)
        _check_names(session, user.id, chosen, record.id if record else None)
        client_id = payload.client_id.strip()
        secret = payload.client_secret.get_secret_value().strip() if payload.client_secret else ""
        if provider.needs_client and not client_id and record:
            client_id = record.client_id
            if not secret and record.client_secret_encrypted:
                secret = secrets_box.decrypt(record.client_secret_encrypted)
    if provider.needs_client and not client_id:
        raise HTTPException(status_code=422, detail="Enter the client ID of your app")
    if provider.needs_secret and not secret:
        raise HTTPException(status_code=422, detail="Enter the client secret of your app")
    scopes = tuple(scope for server in provider.servers if server.name in chosen for scope in server.scopes)
    try:
        redirect_uri = flow.check_redirect(payload.redirect_uri)
        authorize_url, token_url, registration_url = flow.endpoints(provider)
        if not provider.needs_client:
            client_id, secret = flow.register(registration_url, redirect_uri)
        url, state, verifier = flow.authorize(provider, authorize_url, client_id=client_id,
                                              redirect_uri=redirect_uri, scopes=scopes)
        pending = flow.seal({"verifier": verifier, "redirect_uri": redirect_uri, "client_id": client_id,
                             "client_secret": secret, "token_url": token_url, "servers": chosen,
                             "expires": (datetime.now(timezone.utc) + PENDING_TTL).timestamp()})
    except (flow.OAuthError, RuntimeError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    _keep_pending(user.id, provider_id, state, pending)
    return StartResponse(authorize_url=url)


def _complete_own(user_id: int, connection_id: int, name: str, pending: dict, code: str) -> ConnectionView:
    try:
        discovery.check_endpoint(pending["token_url"], pending["url"])
        tokens, expires_at = flow.exchange(
            pending["token_url"], client_id=pending["client_id"], client_secret=pending["client_secret"], code=code,
            verifier=pending["verifier"], redirect_uri=pending["redirect_uri"], resource=pending["resource"])
    except flow.OAuthError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    tools = _discover(client.Connection(pending["transport"], pending["url"],
                                        secrets={"Authorization": f"Bearer {tokens['access_token']}"}))
    icon = icons.find(pending["url"])
    with SessionLocal.begin() as session:
        session.execute(select(User.id).where(User.id == user_id).with_for_update())
        record = session.get(OAuthConnection, connection_id, with_for_update=True)
        if record is None:
            raise HTTPException(status_code=400, detail="This sign-in expired or was not started here. Start again.")
        item = _check_own(session, user_id, name, pending["url"])
        record.client_id, record.token_url = pending["client_id"], pending["token_url"]
        record.resource = pending["resource"]
        record.client_secret_encrypted = secrets_box.encrypt(pending["client_secret"]) if pending["client_secret"] else None
        record.tokens_encrypted, record.expires_at = flow.seal(tokens), expires_at
        enabled = True
        if item is not None:
            enabled, icon = item.enabled, item.icon
            # Another account or more permissions may be behind this sign-in. What was allowed asks
            # again, and runs already under way, which hold the old row, can no longer call it.
            session.execute(delete(ToolPolicy).where(
                ToolPolicy.user_id == user_id, ToolPolicy.policy == "allow",
                ToolPolicy.tool_name.startswith(f"{mcp_tools.PREFIX}{name}_", autoescape=True)))
            session.delete(item)
            session.flush()
        item = McpServer(user_id=user_id, name=name, transport=pending["transport"], url=pending["url"],
                         oauth_connection_id=record.id, enabled=enabled, tools=tools, icon=icon)
        session.add(item)
        session.flush()
        return ConnectionView(provider=record.provider, connected=True, client_id="",
                              servers=[ConnectedServer(name=name, tools=[tool["name"] for tool in tools],
                                                       enabled=enabled)])


@router.post("/complete", response_model=ConnectionView)
def complete(payload: CompleteRequest, user: CurrentUser = Depends(_admin)):
    """The service sent the person back with a code: trade it for tokens and add the servers."""
    expired = HTTPException(status_code=400, detail="This sign-in expired or was not started here. Start again.")
    with SessionLocal.begin() as session:
        record = session.scalar(select(OAuthConnection).where(
            OAuthConnection.user_id == user.id, OAuthConnection.state_digest == flow.digest(payload.state),
        ).with_for_update())
        if record is None or not (record.provider in PROVIDERS or record.provider.startswith(OWN)):
            raise expired
        try:
            pending = flow.unseal(record.pending_encrypted)
        except (RuntimeError, ValueError):  # the credential key changed, or the row is damaged
            raise expired from None
        # One use only, whatever happens next.
        record.state_digest, record.pending_encrypted = None, None
        connection_id, kind = record.id, record.provider
    if pending["expires"] < datetime.now(timezone.utc).timestamp():
        raise expired
    if kind.startswith(OWN):
        return _complete_own(user.id, connection_id, kind.removeprefix(OWN), pending, payload.code)
    provider = PROVIDERS[kind]
    try:
        tokens, expires_at = flow.exchange(
            pending["token_url"], client_id=pending["client_id"], client_secret=pending["client_secret"],
            code=payload.code, verifier=pending["verifier"], redirect_uri=pending["redirect_uri"],
            resource=provider.resource)
    except flow.OAuthError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    # The code is spent: keep every server that answers, and fail only if none does.
    found, failed, error = {}, [], None
    for server in provider.servers:
        if server.name not in pending["servers"]:
            continue
        try:
            found[server] = _discover(client.Connection(
                "http", server.url, secrets={"Authorization": f"Bearer {tokens['access_token']}"}))
        except HTTPException as exc:
            failed.append(server.name)
            error = exc
    if error and not found:
        raise error
    with SessionLocal.begin() as session:
        record = session.get(OAuthConnection, connection_id, with_for_update=True)
        if record is None:
            raise expired
        _check_names(session, user.id, [server.name for server in found], record.id)
        record.client_id, record.token_url = pending["client_id"], pending["token_url"]
        record.client_secret_encrypted = secrets_box.encrypt(pending["client_secret"]) if pending["client_secret"] else None
        record.tokens_encrypted, record.expires_at = flow.seal(tokens), expires_at
        existing = {item.name: item for item in session.scalars(
            select(McpServer).where(McpServer.oauth_connection_id == record.id))}
        for server, tools in found.items():
            item = existing.pop(server.name, None)
            if item is None:
                item = McpServer(user_id=user.id, name=server.name, transport="http", url=server.url,
                                 oauth_connection_id=record.id)
                session.add(item)
            # The provider's address may have changed since this was first connected.
            item.url, item.tools = server.url, tools
        # Products left out this time go away; one that did not answer keeps what it had.
        for name, item in existing.items():
            if name not in failed:
                remove_server(session, user.id, item)
        session.flush()
        return _view(session, record).model_copy(update={"failed": failed})


@router.delete("/{provider_id}", status_code=204)
def disconnect(provider_id: str, user: CurrentUser = Depends(_admin)):
    """Forget the tokens here. The grant can also be revoked in the service's settings."""
    with SessionLocal.begin() as session:
        record = _find(session, user.id, _provider(provider_id).id, lock=True)
        if record is None:
            raise HTTPException(status_code=404, detail="This integration is not connected")
        for item in session.scalars(select(McpServer).where(McpServer.oauth_connection_id == record.id)).all():
            remove_server(session, user.id, item)
        session.delete(record)
    return Response(status_code=204)
