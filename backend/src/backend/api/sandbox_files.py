"""Admin browser for sandbox files (the agent's home), proxied with auth.

The sandbox file endpoints are internal-only; this router is the single
owner-facing door: admin check, bounded sizes, no path ever reaches the
browser as a server filesystem path.
"""
import os

import httpx
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response

from backend.api.admin_settings import _require_admin
from backend.api.auth import current_user
from backend.schemas.auth import CurrentUser

router = APIRouter(prefix="/admin/sandbox/files", tags=["sandbox files"])

_TIMEOUT = httpx.Timeout(15.0, connect=5.0)
_MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024


def _sandbox_config():
    url = os.getenv("SANDBOX_URL", "").strip().rstrip("/")
    secret = os.getenv("SANDBOX_SECRET", "")
    if not url or not secret:
        raise HTTPException(status_code=503, detail="Sandbox is not configured on this server")
    return url, {"Authorization": f"Bearer {secret}"}


@router.get("")
def list_files(path: str = ".", user: CurrentUser = Depends(current_user)):
    _require_admin(user)
    url, headers = _sandbox_config()
    try:
        response = httpx.get(url + "/v1/files/list-all", params={"path": path}, headers=headers, timeout=_TIMEOUT, trust_env=False, follow_redirects=False)
        response.raise_for_status()
        return response.json()
    except (httpx.HTTPError, ValueError):
        raise HTTPException(status_code=502, detail="Sandbox file listing failed") from None


@router.get("/download")
def download_file(path: str, user: CurrentUser = Depends(current_user)):
    _require_admin(user)
    url, headers = _sandbox_config()
    try:
        response = httpx.get(url + "/v1/files/download", params={"path": path}, headers=headers, timeout=_TIMEOUT, trust_env=False, follow_redirects=False)
        response.raise_for_status()
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Sandbox download failed") from None
    if len(response.content) > _MAX_DOWNLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File is too large to download")
    media_type = response.headers.get("content-type") or "application/octet-stream"
    filename = path.rsplit("/", 1)[-1] or "file"
    return Response(
        response.content, media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
