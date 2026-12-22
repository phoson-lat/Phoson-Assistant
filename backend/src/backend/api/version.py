import os
import re
import subprocess
from pathlib import Path
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from backend import updates
from backend.api.auth import current_user
from backend.schemas.auth import CurrentUser

router = APIRouter(prefix="/version", tags=["version"])

# Cache to avoid repeated calls to GitHub.
_latest_version_cache: Optional[str] = None
_cache_timestamp: float = 0.0
CACHE_TTL_SECONDS = 3600  # 1 hour
DEFAULT_VERSION_REPO = "phoson-lat/Phoson-Assistant"


class VersionInfo(BaseModel):
    current: str
    latest: Optional[str] = None
    update_available: bool = False
    release_url: Optional[str] = None
    notes: Optional[str] = None


def _get_current_version() -> str:
    """Read version from pyproject.toml or git tag."""
    # Try pyproject.toml first
    pyproject_path = Path(__file__).parent.parent.parent.parent / "pyproject.toml"
    if pyproject_path.exists():
        content = pyproject_path.read_text()
        match = re.search(r'^version\s*=\s*"([^"]+)"', content, re.MULTILINE)
        if match:
            return match.group(1)

    # Fallback: git describe
    try:
        result = subprocess.run(
            ["git", "describe", "--tags", "--always"],
            capture_output=True,
            text=True,
            cwd=Path(__file__).parent.parent.parent.parent,
            timeout=2,
        )
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip()
    except Exception:
        pass

    return "unknown"


def _github_repo() -> str:
    """Repository whose releases are checked. Compose passes an empty value when it is unset."""
    return os.getenv("PHOSON_VERSION_REPO", "").strip() or DEFAULT_VERSION_REPO


async def _fetch_latest_version() -> Optional[str]:
    """Fetch latest version from GitHub releases."""
    global _latest_version_cache, _cache_timestamp

    import time

    now = time.time()
    if _latest_version_cache and (now - _cache_timestamp) < CACHE_TTL_SECONDS:
        return _latest_version_cache

    repo = _github_repo()
    url = f"https://api.github.com/repos/{repo}/releases/latest"

    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(
                url,
                headers={"Accept": "application/vnd.github+json"},
            )
            if resp.status_code == 200:
                data = resp.json()
                tag = data.get("tag_name", "")
                # Strip 'v' prefix if present
                version = tag.lstrip("v")
                _latest_version_cache = version
                _cache_timestamp = now
                return version
    except Exception:
        pass

    return None


def _compare_versions(current: str, latest: str) -> bool:
    """Simple version comparison. Returns True if latest > current."""
    try:
        # Normalize: split by dots, handle pre-release suffixes
        def parse(v: str):
            parts = []
            for part in v.split("."):
                # Split numeric and non-numeric
                num = ""
                for ch in part:
                    if ch.isdigit():
                        num += ch
                    else:
                        break
                parts.append(int(num) if num else 0)
            return parts

        cur_parts = parse(current)
        lat_parts = parse(latest)

        # Pad shorter with zeros
        max_len = max(len(cur_parts), len(lat_parts))
        cur_parts += [0] * (max_len - len(cur_parts))
        lat_parts += [0] * (max_len - len(lat_parts))

        return lat_parts > cur_parts
    except Exception:
        return False


@router.get("", response_model=VersionInfo)
async def get_version() -> VersionInfo:
    """Get current and latest version info."""
    current = _get_current_version()
    latest = await _fetch_latest_version()

    update_available = False
    release_url = None
    notes = None

    if latest and current != "unknown":
        update_available = _compare_versions(current, latest)
        if update_available:
            repo = _github_repo()
            release_url = f"https://github.com/{repo}/releases/tag/v{latest}"
            notes = f"Version {latest} is available"

    return VersionInfo(
        current=current,
        latest=latest,
        update_available=update_available,
        release_url=release_url,
        notes=notes,
    )


@router.post("/check", response_model=VersionInfo)
async def force_check() -> VersionInfo:
    """Force a fresh check (bypasses cache)."""
    global _latest_version_cache, _cache_timestamp
    _latest_version_cache = None
    _cache_timestamp = 0.0
    return await get_version()


class UpdateStatus(BaseModel):
    supported: bool
    state: str
    version: Optional[str] = None
    message: Optional[str] = None
    updated_at: Optional[str] = None


def _admin(user: CurrentUser = Depends(current_user)) -> CurrentUser:
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="Only an administrator can update the installation")
    return user


@router.get("/update", response_model=UpdateStatus)
def get_update_status(user: CurrentUser = Depends(_admin)) -> UpdateStatus:
    return UpdateStatus(supported=updates.supported(), **updates.status())


@router.post("/update", response_model=UpdateStatus, status_code=202)
async def start_update(user: CurrentUser = Depends(_admin)) -> UpdateStatus:
    """Ask the host to install the latest release. The client cannot choose the version."""
    if not updates.supported():
        raise HTTPException(status_code=409, detail="Updating from the web app is not enabled on this server")
    info = await get_version()
    if not info.update_available or not info.latest:
        raise HTTPException(status_code=409, detail="There is no newer version to install")
    try:
        started = updates.request_update(info.latest)
    except updates.UpdateInProgress:
        raise HTTPException(status_code=409, detail="An update is already in progress") from None
    return UpdateStatus(supported=True, **started)
