"""The authorization code flow with PKCE, and keeping access tokens fresh."""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Callable
from urllib.parse import urlencode, urlsplit

import httpx
from sqlalchemy.orm import Session

from backend.github import app as secrets_box
from backend.models.oauth import OAuthConnection
from backend.oauth.providers import PROVIDERS, Provider

TIMEOUT = 20.0
# Renewed this long before it expires, so a call does not start with a dying token.
REFRESH_MARGIN = timedelta(minutes=2)
CALLBACK_PATH = "/integrations/oauth/callback"


class OAuthError(RuntimeError):
    """A failure with a message safe to show: it never contains tokens or secrets."""


def check_redirect(uri: str) -> str:
    """Providers accept HTTPS, or plain HTTP to this computer."""
    parts = urlsplit(uri)
    local = parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1")
    if parts.path != CALLBACK_PATH or parts.query or parts.fragment or parts.username or not (
            local or (parts.scheme == "https" and parts.hostname)):
        raise OAuthError("The return address is not valid")
    return uri


def seal(value: dict) -> str:
    return secrets_box.encrypt(json.dumps(value))


def unseal(value: str) -> dict:
    return json.loads(secrets_box.decrypt(value))


def digest(state: str) -> str:
    return hashlib.sha256(state.encode()).hexdigest()


def _json(method: str, url: str, **kwargs) -> dict:
    try:
        response = httpx.request(method, url, timeout=TIMEOUT, headers={"Accept": "application/json"}, **kwargs)
        body = response.json()
    except (httpx.HTTPError, ValueError):
        raise OAuthError("The service could not be reached or did not answer as expected") from None
    if not isinstance(body, dict):
        raise OAuthError("The service did not answer as expected")
    # Slack answers 200 with ok: false; the others use the status.
    if response.status_code >= 400 or body.get("ok") is False:
        code = str(body.get("error") or response.status_code)[:80]
        raise OAuthError(f"The service refused the request: {code}")
    return body


def endpoints(provider: Provider) -> tuple[str, str, str]:
    """(authorize, token, registration) URLs."""
    if not provider.metadata_url:
        return provider.authorize_url, provider.token_url, ""
    found = _json("GET", provider.metadata_url)
    urls = tuple(str(found.get(key) or "") for key in
                 ("authorization_endpoint", "token_endpoint", "registration_endpoint"))
    if not all(url.startswith("https://") for url in urls):
        raise OAuthError("The service did not publish its sign-in addresses")
    return urls


def register(registration_url: str, redirect_uri: str) -> tuple[str, str]:
    """Dynamic client registration: the service gives this installation its own client."""
    body = _json("POST", registration_url, json={
        "client_name": "Phoson Assistant", "redirect_uris": [redirect_uri], "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
    })
    client_id = body.get("client_id")
    if not isinstance(client_id, str) or not client_id:
        raise OAuthError("The service did not register a client")
    return client_id, str(body.get("client_secret") or "")


def authorize(provider: Provider, url: str, *, client_id: str, redirect_uri: str, scopes: tuple[str, ...]) -> tuple[str, str, str]:
    """(the address to open, state, PKCE verifier)."""
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    query = {"response_type": "code", "client_id": client_id, "redirect_uri": redirect_uri, "state": state,
             "code_challenge": challenge, "code_challenge_method": "S256", **provider.extra}
    if provider.resource:
        query["resource"] = provider.resource
    if scopes:
        query["scope"] = " ".join(scopes)
    return f"{url}{'&' if '?' in url else '?'}{urlencode(query)}", state, verifier


def _tokens(body: dict, previous: str = "") -> tuple[dict, datetime | None]:
    # Slack may nest the user's token.
    nested = body.get("authed_user")
    if not body.get("access_token") and isinstance(nested, dict):
        body = nested
    access = body.get("access_token")
    if not isinstance(access, str) or not access:
        raise OAuthError("The service did not give an access token")
    seconds = body.get("expires_in")
    expires = datetime.now(timezone.utc) + timedelta(seconds=int(seconds)) if isinstance(seconds, (int, float)) else None
    # A service that does not rotate the refresh token omits it: keep the one we have.
    return {"access_token": access, "refresh_token": str(body.get("refresh_token") or previous)}, expires


def exchange(token_url: str, *, client_id: str, client_secret: str, code: str, verifier: str,
             redirect_uri: str, resource: str = "") -> tuple[dict, datetime | None]:
    data = {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri,
            "client_id": client_id, "code_verifier": verifier}
    if client_secret:
        data["client_secret"] = client_secret
    if resource:
        data["resource"] = resource
    return _tokens(_json("POST", token_url, data=data))


def access_token(connection_id: int, *, session_factory: Callable[[], Session] | None = None) -> str:
    """A usable access token, renewing it when it is about to expire.

    The row stays locked while renewing: some services revoke the whole grant when an old
    refresh token is used a second time.
    """
    if session_factory is None:
        from backend.infrastructure.database.session import SessionLocal
        session_factory = SessionLocal
    with session_factory() as session, session.begin():
        record = session.get(OAuthConnection, connection_id, with_for_update=True)
        if record is None or not record.tokens_encrypted:
            raise OAuthError("This integration is no longer connected")
        tokens = unseal(record.tokens_encrypted)
        if record.expires_at is None or record.expires_at > datetime.now(timezone.utc) + REFRESH_MARGIN:
            return tokens["access_token"]
        if not tokens.get("refresh_token"):
            raise OAuthError("The sign-in expired; connect the integration again")
        data = {"grant_type": "refresh_token", "refresh_token": tokens["refresh_token"], "client_id": record.client_id}
        if record.client_secret_encrypted:
            data["client_secret"] = secrets_box.decrypt(record.client_secret_encrypted)
        provider = PROVIDERS.get(record.provider)
        if provider and provider.resource:
            data["resource"] = provider.resource
        elif record.resource:
            # A server the user added: its token address was its own word, so it is checked again.
            from backend.oauth.discovery import check_endpoint
            data["resource"] = record.resource
            check_endpoint(record.token_url, record.resource)
        renewed, record.expires_at = _tokens(_json("POST", record.token_url, data=data), tokens["refresh_token"])
        record.tokens_encrypted = seal(renewed)
        return renewed["access_token"]
