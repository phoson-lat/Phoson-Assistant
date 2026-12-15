"""Creating the GitHub App through the manifest flow, and the secrets it brings."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken

# What the agent needs to review pull requests: read code, comment, and review.
PERMISSIONS = {"metadata": "read", "contents": "read", "pull_requests": "write", "issues": "write"}
EVENTS = ["pull_request", "pull_request_review", "pull_request_review_comment", "issue_comment"]
STATE_TTL_SECONDS = 3600
ORGANIZATION_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$")


class SetupError(ValueError):
    """Invalid input for setting up the app; the message is safe to show."""


def _key() -> bytes:
    key = os.getenv("PHOSON_CREDENTIAL_KEY")
    if not key:
        raise RuntimeError("Credential encryption is not configured")
    return key.encode("ascii")


def encrypt(value: str) -> str:
    return Fernet(_key()).encrypt(value.encode("utf-8")).decode("ascii")


def decrypt(value: str) -> str:
    try:
        return Fernet(_key()).decrypt(value.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise RuntimeError("GitHub credentials cannot be decrypted with the current PHOSON_CREDENTIAL_KEY") from exc


def _state_key() -> bytes:
    # A key of its own, derived so a state token is useless as anything else.
    return hmac.new(_key(), b"phoson:github-manifest-state", hashlib.sha256).digest()


def sign_state(user_id: int, now: float | None = None) -> str:
    """A short-lived token tying GitHub's redirect back to the user who started it."""
    payload = f"{user_id}.{int((now or time.time()) + STATE_TTL_SECONDS)}.{secrets.token_urlsafe(12)}"
    mac = hmac.new(_state_key(), payload.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=") + "." + base64.urlsafe_b64encode(mac).decode().rstrip("=")


def check_state(state: str, user_id: int, now: float | None = None) -> bool:
    try:
        encoded, mac = state.split(".")
        payload = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
        given = base64.urlsafe_b64decode(mac + "=" * (-len(mac) % 4))
    except (ValueError, TypeError):
        return False
    expected = hmac.new(_state_key(), payload, hashlib.sha256).digest()
    if not hmac.compare_digest(given, expected):
        return False
    owner, expires, _ = payload.decode().split(".", 2)
    return owner == str(user_id) and int(expires) >= (now or time.time())


def _origin(value: str, field: str) -> str:
    parts = urlsplit(value.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
        raise SetupError(f"{field} must be an http(s) URL")
    return f"{parts.scheme}://{parts.netloc}"


def webhook_url_problem(url: str) -> str | None:
    """Why GitHub could not deliver to this URL, if it obviously cannot."""
    host = (urlsplit(url).hostname or "").lower()
    if host in ("localhost", "127.0.0.1", "::1") or host.endswith(".localhost") or host.endswith(".local"):
        return "GitHub cannot reach this address. Use a public URL, or a forwarding service such as smee.io in development."
    return None


def build_manifest(origin: str, webhook_url: str, name: str) -> dict:
    origin = _origin(origin, "The app address")
    webhook_parts = urlsplit(webhook_url.strip())
    if webhook_parts.scheme not in ("http", "https") or not webhook_parts.hostname:
        raise SetupError("The webhook URL must be an http(s) URL")
    if not 1 <= len(name.strip()) <= 34:
        raise SetupError("The app name must be 1 to 34 characters")
    return {
        "name": name.strip(),
        "url": origin,
        "description": "Self-hosted Phoson Assistant: agents that review your pull requests.",
        "hook_attributes": {"url": webhook_url.strip(), "active": True},
        "redirect_url": f"{origin}/integrations/github/created",
        "setup_url": f"{origin}/integrations/github/installed",
        "setup_on_update": True,
        "public": False,
        "default_permissions": PERMISSIONS,
        "default_events": EVENTS,
    }


def manifest_action(organization: str | None, state: str) -> str:
    if organization:
        if not ORGANIZATION_RE.match(organization):
            raise SetupError("That is not a valid GitHub organization name")
        return f"https://github.com/organizations/{organization}/settings/apps/new?state={state}"
    return f"https://github.com/settings/apps/new?state={state}"


def verify_signature(secret: str, body: bytes, header: str | None) -> bool:
    """Check X-Hub-Signature-256, GitHub's HMAC of the raw body with the webhook secret."""
    if not header or not header.startswith("sha256="):
        return False
    expected = hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(header[7:], expected)


def default_name() -> str:
    # App names are unique across GitHub; a suffix avoids a clash on the first try.
    return f"Phoson {secrets.token_hex(3)}"


def manifest_json(manifest: dict) -> str:
    return json.dumps(manifest, separators=(",", ":"))
