"""Calls to the GitHub REST API as the app (JWT) or as one of its installations (token)."""
from __future__ import annotations

import base64
import json
import os
import threading
import time
from dataclasses import dataclass

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

API_VERSION = "2022-11-28"
TIMEOUT = httpx.Timeout(20.0, connect=5.0)
MAX_REPOSITORY_PAGES = 10


def api_url() -> str:
    return os.getenv("GITHUB_API_URL", "https://api.github.com").rstrip("/")


class GitHubError(RuntimeError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def app_jwt(app_id: int, private_key_pem: str, now: float | None = None) -> str:
    """The short-lived RS256 token that authenticates as the app itself."""
    issued = int(now or time.time()) - 60  # GitHub allows for clock drift this way.
    header = _b64(json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode())
    claims = _b64(json.dumps({"iat": issued, "exp": issued + 540, "iss": str(app_id)}, separators=(",", ":")).encode())
    key = serialization.load_pem_private_key(private_key_pem.encode("utf-8"), password=None)
    signature = key.sign(f"{header}.{claims}".encode(), padding.PKCS1v15(), hashes.SHA256())
    return f"{header}.{claims}.{_b64(signature)}"


def _headers(token: str | None, scheme: str = "Bearer") -> dict[str, str]:
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION, "User-Agent": "phoson-assistant"}
    if token:
        headers["Authorization"] = f"{scheme} {token}"
    return headers


def _request(method: str, path: str, *, token: str | None = None, client: httpx.Client | None = None, **kwargs) -> httpx.Response:
    http = client or httpx.Client(timeout=TIMEOUT, follow_redirects=False, trust_env=False)
    try:
        response = http.request(method, api_url() + path, headers=_headers(token), **kwargs)
    except httpx.HTTPError as exc:
        raise GitHubError(0, f"Could not reach GitHub: {type(exc).__name__}") from exc
    finally:
        if client is None:
            http.close()
    if response.status_code >= 400:
        try:
            message = str(response.json().get("message") or response.reason_phrase)
        except ValueError:
            message = response.reason_phrase
        raise GitHubError(response.status_code, f"GitHub answered {response.status_code}: {message[:200]}")
    return response


def convert_manifest(code: str, client: httpx.Client | None = None) -> dict:
    """Exchange the manifest flow's one-time code for the new app's id and secrets."""
    return _request("POST", f"/app-manifests/{code}/conversions", client=client).json()


@dataclass(frozen=True)
class AppCredentials:
    app_id: int
    private_key_pem: str


def get_installation(app: AppCredentials, installation_id: int, client: httpx.Client | None = None) -> dict:
    return _request("GET", f"/app/installations/{installation_id}", token=app_jwt(app.app_id, app.private_key_pem), client=client).json()


_tokens: dict[tuple[int, int], tuple[str, float]] = {}
_tokens_lock = threading.Lock()


def installation_token(app: AppCredentials, installation_id: int, client: httpx.Client | None = None) -> str:
    """A token acting as the installation, reused until shortly before it expires (an hour)."""
    key = (app.app_id, installation_id)
    with _tokens_lock:
        cached = _tokens.get(key)
        if cached and cached[1] > time.time() + 120:
            return cached[0]
    data = _request("POST", f"/app/installations/{installation_id}/access_tokens",
                    token=app_jwt(app.app_id, app.private_key_pem), client=client).json()
    token = data["token"]
    # Tokens last an hour; without a parseable expiry, assume less.
    expires = time.time() + 3000
    with _tokens_lock:
        _tokens[key] = (token, expires)
    return token


def forget_tokens(app_id: int) -> None:
    with _tokens_lock:
        for key in [key for key in _tokens if key[0] == app_id]:
            del _tokens[key]


def installation_repositories(app: AppCredentials, installation_id: int, client: httpx.Client | None = None) -> list[dict]:
    token = installation_token(app, installation_id, client=client)
    repositories: list[dict] = []
    for page in range(1, MAX_REPOSITORY_PAGES + 1):
        data = _request("GET", "/installation/repositories", token=token, client=client,
                        params={"per_page": 100, "page": page}).json()
        batch = data.get("repositories") or []
        repositories.extend(batch)
        if len(batch) < 100:
            break
    return repositories
