"""Connecting the deployment's GitHub App, and receiving its signed webhooks."""
from __future__ import annotations

import asyncio
import json
import logging

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from backend.api.auth import current_user
from backend.github import app as github_app
from backend.github import client as github
from backend.events import pipeline
from backend.github import events, tunnel
from backend.infrastructure.database.session import SessionLocal
from backend.models.event import EventRecord
from backend.models.github import GitHubApp, GitHubInstallation
from backend.rate_limit import client_ip, enforce_rate_limit, webhook_limiter
from backend.schemas.auth import CurrentUser
from backend.schemas.github import (
    DeliveryView, GitHubAppView, GitHubStatus, InstallationView, ManifestComplete, ManifestRequest, ManifestStart,
    RepositoryView,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/github", tags=["github"])
webhook_router = APIRouter(tags=["github"])

MAX_WEBHOOK_BODY = 5 * 1024 * 1024
RECENT_DELIVERIES = 10


def _credentials(record: GitHubApp) -> github.AppCredentials:
    return github.AppCredentials(app_id=record.app_id, private_key_pem=github_app.decrypt(record.private_key_encrypted))


def _owned_app(session: Session, user_id: int, *, lock: bool = False) -> GitHubApp | None:
    query = select(GitHubApp).where(GitHubApp.user_id == user_id)
    return session.scalar(query.with_for_update() if lock else query)


def _status(session: Session, user_id: int) -> GitHubStatus:
    record = _owned_app(session, user_id)
    if record is None:
        return GitHubStatus(app=None, installations=[], deliveries=[])
    installations = session.scalars(select(GitHubInstallation).where(GitHubInstallation.github_app_id == record.id)
                                    .order_by(GitHubInstallation.account_login)).all()
    deliveries = session.scalars(select(EventRecord).where(EventRecord.user_id == user_id, EventRecord.source == "github")
                                 .order_by(EventRecord.received_at.desc(), EventRecord.id.desc()).limit(RECENT_DELIVERIES)).all()
    return GitHubStatus(
        app=GitHubAppView(app_id=record.app_id, slug=record.slug, name=record.name, html_url=record.html_url,
                          owner_login=record.owner_login, webhook_url=record.webhook_url,
                          install_url=f"https://github.com/apps/{record.slug}/installations/new", created_at=record.created_at),
        installations=[InstallationView(
            id=item.id, account_login=item.account_login, account_type=item.account_type,
            repository_selection=item.repository_selection, suspended=item.suspended,
            settings_url=(f"https://github.com/organizations/{item.account_login}/settings/installations/{item.id}"
                          if item.account_type == "Organization" else f"https://github.com/settings/installations/{item.id}"),
        ) for item in installations],
        deliveries=[DeliveryView(delivery_id=item.external_id, event=str(item.attributes.get("event") or ""),
                                 action=item.attributes.get("action"), repository=item.attributes.get("repository"),
                                 outcome=item.outcome, received_at=item.received_at)
                    for item in deliveries],
    )


def _save_installation(session: Session, app_row_id: int, installation: dict) -> None:
    account = installation.get("account") or {}
    values = {
        "github_app_id": app_row_id,
        "account_login": str(account.get("login") or "")[:100],
        "account_type": str(installation.get("target_type") or account.get("type") or "User")[:32],
        "repository_selection": str(installation.get("repository_selection") or "selected")[:16],
        "suspended": installation.get("suspended_at") is not None,
    }
    session.execute(insert(GitHubInstallation).values(id=int(installation["id"]), **values)
                    .on_conflict_do_update(index_elements=["id"], set_=values))


@router.get("", response_model=GitHubStatus)
def get_status(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        status = _status(session, user.id)
    status.tunnel_webhook_url = tunnel.webhook_url()
    return status


@router.post("/manifest", response_model=ManifestStart)
def start_manifest(payload: ManifestRequest, user: CurrentUser = Depends(current_user)):
    """The form the browser posts to GitHub to create the app with everything filled in."""
    with SessionLocal() as session:
        if _owned_app(session, user.id) is not None:
            raise HTTPException(status_code=409, detail="A GitHub App is already connected")
    try:
        manifest = github_app.build_manifest(payload.origin, payload.webhook_url, payload.name or github_app.default_name())
        action = github_app.manifest_action(payload.organization or None, github_app.sign_state(user.id))
    except github_app.SetupError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    return ManifestStart(action=action, manifest=github_app.manifest_json(manifest),
                         warning=github_app.webhook_url_problem(payload.webhook_url))


@router.post("/manifest/complete", response_model=GitHubStatus)
def complete_manifest(payload: ManifestComplete, user: CurrentUser = Depends(current_user)):
    """GitHub sent the browser back with a one-time code: trade it for the app's credentials."""
    if not github_app.check_state(payload.state, user.id):
        raise HTTPException(status_code=400, detail="This GitHub setup link expired or was not started here. Start again.")
    with SessionLocal() as session:
        if _owned_app(session, user.id) is not None:
            raise HTTPException(status_code=409, detail="A GitHub App is already connected")
    try:
        created = github.convert_manifest(payload.code)
    except github.GitHubError as exc:
        raise HTTPException(status_code=502, detail=f"GitHub did not create the app: {exc}") from None
    with SessionLocal.begin() as session:
        session.add(GitHubApp(
            user_id=user.id, app_id=int(created["id"]), slug=str(created["slug"]), name=str(created["name"])[:200],
            html_url=str(created["html_url"])[:500], owner_login=str((created.get("owner") or {}).get("login") or "")[:100],
            client_id=str(created["client_id"]), client_secret_encrypted=github_app.encrypt(created["client_secret"]),
            webhook_secret_encrypted=github_app.encrypt(created["webhook_secret"]),
            private_key_encrypted=github_app.encrypt(created["pem"]),
            webhook_url=str(((created.get("hook_attributes") or {}).get("url")) or "")[:500],
        ))
        session.flush()
        return _status(session, user.id)


@router.post("/installations/{installation_id}/sync", response_model=GitHubStatus)
def sync_installation(installation_id: int, user: CurrentUser = Depends(current_user)):
    """Record an installation after GitHub's setup redirect, confirming it with GitHub first."""
    with SessionLocal() as session:
        record = _owned_app(session, user.id)
        if record is None:
            raise HTTPException(status_code=404, detail="No GitHub App is connected")
        credentials, app_row_id = _credentials(record), record.id
    try:
        # Asking as the app proves the installation is ours; the redirect's id alone does not.
        installation = github.get_installation(credentials, installation_id)
    except github.GitHubError as exc:
        status = 404 if exc.status == 404 else 502
        raise HTTPException(status_code=status, detail="GitHub does not know this installation of your app"
                            if status == 404 else str(exc)) from None
    with SessionLocal.begin() as session:
        _save_installation(session, app_row_id, installation)
        session.flush()
        return _status(session, user.id)


@router.get("/installations/{installation_id}/repositories", response_model=list[RepositoryView])
def list_repositories(installation_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        record = _owned_app(session, user.id)
        installed = record is not None and session.get(GitHubInstallation, installation_id)
        if not installed or installed.github_app_id != record.id:
            raise HTTPException(status_code=404, detail="Installation not found")
        credentials = _credentials(record)
    try:
        repositories = github.installation_repositories(credentials, installation_id)
    except github.GitHubError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None
    return [RepositoryView(full_name=item["full_name"], private=bool(item.get("private")),
                           default_branch=item.get("default_branch"), html_url=item["html_url"]) for item in repositories]


@router.delete("", status_code=204)
def disconnect(user: CurrentUser = Depends(current_user)):
    """Forget the app's credentials here. The app itself stays on GitHub until deleted there."""
    with SessionLocal.begin() as session:
        # Locked so a delivery under way is saved before the history goes, or not at all.
        record = _owned_app(session, user.id, lock=True)
        if record is None:
            raise HTTPException(status_code=404, detail="No GitHub App is connected")
        github.forget_tokens(record.app_id)
        # The app's history goes with it.
        session.execute(delete(EventRecord).where(EventRecord.user_id == user.id, EventRecord.source == "github"))
        session.delete(record)
    return Response(status_code=204)


# ── Webhooks ────────────────────────────────────────────────────────────────

def _matching_app(session: Session, body: bytes, signature: str | None) -> GitHubApp | None:
    # Shared lock: conflicts with disconnect, not with other deliveries.
    for record in session.scalars(select(GitHubApp).with_for_update(read=True)):
        try:
            secret = github_app.decrypt(record.webhook_secret_encrypted)
        except RuntimeError:
            logger.error("Cannot decrypt the webhook secret of GitHub App %s", record.app_id)
            continue
        if github_app.verify_signature(secret, body, signature):
            return record
    return None


def _handle_delivery(event: str, delivery_id: str, signature: str | None, body: bytes) -> dict:
    with SessionLocal.begin() as session:
        record = _matching_app(session, body, signature)
        if record is None:
            raise HTTPException(status_code=401, detail="Invalid signature")
        try:
            payload = json.loads(body)
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise HTTPException(status_code=400, detail="Payload must be JSON") from None
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="Payload must be a JSON object")
        action = payload.get("action") if isinstance(payload.get("action"), str) else None
        installation = payload.get("installation") if isinstance(payload.get("installation"), dict) else {}

        # Recorded first: GitHub redelivers with the same id, and a redelivery changes nothing.
        received = events.to_event(event, payload, delivery_id, record.slug)
        record_id = pipeline.record(session, record.user_id, received)
        if record_id is None:
            return {"duplicate": True}

        outcome = "received"
        if event == "ping":
            outcome = "ping"
        elif event == "installation" and installation.get("id"):
            if action == "deleted":
                session.execute(delete(GitHubInstallation).where(GitHubInstallation.id == int(installation["id"]),
                                                                 GitHubInstallation.github_app_id == record.id))
            else:
                _save_installation(session, record.id, installation)
            outcome = "synced"
        elif event == "installation_repositories" and installation.get("id"):
            _save_installation(session, record.id, installation)
            outcome = "synced"
        elif events.wakes(received):
            outcome = pipeline.dispatch(session, record.user_id, record_id, received, trigger_kind="github",
                                        accepts=lambda task: events.matches(task.github_filter or {}, received),
                                        guidance=events.guidance(received))
        pipeline.set_outcome(session, record_id, outcome)
        return {"outcome": outcome}


@webhook_router.post("/webhooks/github", status_code=202)
async def github_webhook(request: Request):
    enforce_rate_limit(webhook_limiter, f"github_webhook:{client_ip(request)}")
    event = request.headers.get("x-github-event", "")
    delivery_id = request.headers.get("x-github-delivery", "")
    if not event or not delivery_id or len(delivery_id) > 64:
        raise HTTPException(status_code=400, detail="Missing GitHub delivery headers")
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_WEBHOOK_BODY:
            raise HTTPException(status_code=413, detail="Payload is too large")
    return await asyncio.to_thread(_handle_delivery, event, delivery_id, request.headers.get("x-hub-signature-256"), bytes(body))
