"""Receiving GitHub webhooks on a server without a public address, through a quick tunnel.

The optional `tunnel` service (Cloudflare Quick Tunnel) forwards only /api/webhooks/* and
gets a new hostname every time it starts. The worker reads that hostname and points the
GitHub App's webhook at it.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Callable

import httpx
from sqlalchemy import select

from backend.github import app as github_app
from backend.github import client as github
from backend.models.github import GitHubApp

logger = logging.getLogger(__name__)

SYNC_INTERVAL = 30.0
HOSTNAME_RE = re.compile(r"[a-z0-9-]+\.trycloudflare\.com")


def metrics_url() -> str:
    return os.getenv("PHOSON_TUNNEL_METRICS", "").strip().rstrip("/")


def webhook_url(client: httpx.Client | None = None) -> str | None:
    """The GitHub webhook address of the running tunnel; None when there is no tunnel."""
    metrics = metrics_url()
    if not metrics:
        return None
    http = client or httpx.Client(timeout=2.0, trust_env=False)
    try:
        hostname = http.get(f"{metrics}/quicktunnel").json().get("hostname")
    except (httpx.HTTPError, ValueError, AttributeError):
        return None
    finally:
        if client is None:
            http.close()
    if not isinstance(hostname, str) or not HOSTNAME_RE.fullmatch(hostname):
        return None
    return f"https://{hostname}/api/webhooks/github"


def sync_webhook_urls(url: str, session_factory: Callable | None = None, client: httpx.Client | None = None) -> int:
    """Point every connected GitHub App that uses another address at url; returns how many changed."""
    if session_factory is None:
        from backend.infrastructure.database.session import SessionLocal
        session_factory = SessionLocal
    with session_factory() as session:
        stale = [(record.id, record.app_id, record.private_key_encrypted) for record in
                 session.scalars(select(GitHubApp).where(GitHubApp.webhook_url != url))]
    changed = 0
    for row_id, app_id, private_key in stale:
        try:
            token = github.app_jwt(app_id, github_app.decrypt(private_key))
            github._request("PATCH", "/app/hook/config", token=token, client=client, json={"url": url})
        except (github.GitHubError, RuntimeError, ValueError) as exc:
            logger.warning("Could not update the webhook URL of GitHub App %s: %s", app_id, exc)
            continue
        with session_factory() as session:
            record = session.get(GitHubApp, row_id)
            if record is not None:
                record.webhook_url = url
                session.commit()
                changed += 1
                logger.info("GitHub App %s now sends its webhooks to %s", app_id, url)
    return changed
