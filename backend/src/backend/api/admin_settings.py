"""Admin application settings (Settings → Server) and sandbox status.

Changing ``sandbox_allow_root`` additionally requires the account password
(re-authentication) and, when enabling, an explicit confirmation flag.
Changes are audit-logged by field name only — never values or secrets.
"""
import logging
import os

import httpx
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from backend.api.auth import _verify_password, current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.app_settings import get_or_create_app_settings, parse_allowlist
from backend.models.user import User
from backend.schemas.admin_settings import AppSettingsPatch, AppSettingsView
from backend.schemas.auth import CurrentUser

router = APIRouter(prefix="/admin", tags=["admin settings"])
logger = logging.getLogger(__name__)


def _require_admin(user: CurrentUser) -> None:
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="Administrator access is required")


def _view(row) -> AppSettingsView:
    return AppSettingsView(
        ollama_allowlist=sorted(parse_allowlist(row.ollama_allowlist)),
        vllm_allowlist=sorted(parse_allowlist(row.vllm_allowlist)),
        version_repo=row.version_repo or "",
        sandbox_enabled=row.sandbox_enabled,
        sandbox_allow_root=row.sandbox_allow_root,
        updated_at=row.updated_at,
    )


@router.get("/settings", response_model=AppSettingsView)
def get_settings(user: CurrentUser = Depends(current_user)):
    _require_admin(user)
    with SessionLocal.begin() as session:
        return _view(get_or_create_app_settings(session))


@router.patch("/settings", response_model=AppSettingsView)
def patch_settings(payload: AppSettingsPatch, user: CurrentUser = Depends(current_user)):
    _require_admin(user)
    with SessionLocal.begin() as session:
        row = get_or_create_app_settings(session)
        patch = payload.model_dump(exclude_unset=True)
        if "sandbox_allow_root" in patch and patch["sandbox_allow_root"] != row.sandbox_allow_root:
            account = session.get(User, user.id)
            password = payload.current_password.get_secret_value() if payload.current_password else ""
            if account is None or not password or not _verify_password(account.password_hash, password):
                raise HTTPException(status_code=401, detail="Current password is incorrect")
            if patch["sandbox_allow_root"] and not payload.confirm_allow_root:
                raise HTTPException(status_code=422, detail="Enabling root execution requires explicit confirmation")
        changed = []
        for field in ("ollama_allowlist", "vllm_allowlist"):
            if field in patch:
                setattr(row, field, ",".join(patch[field] or []))
                changed.append(field)
        for field in ("version_repo", "sandbox_enabled", "sandbox_allow_root"):
            if field in patch:
                setattr(row, field, patch[field])
                changed.append(field)
        session.flush()
        if changed:
            logger.warning("admin settings changed user_id=%s fields=%s", user.id, ",".join(sorted(changed)))
        return _view(row)


@router.get("/sandbox/status")
def sandbox_status(user: CurrentUser = Depends(current_user)):
    _require_admin(user)
    with SessionLocal() as session:
        row = get_or_create_app_settings(session)
        enabled, allow_root = row.sandbox_enabled, row.sandbox_allow_root
    url = os.getenv("SANDBOX_URL", "").strip().rstrip("/")
    secret = os.getenv("SANDBOX_SECRET", "")
    reachable = None
    sandbox_allow_root = None
    if url:
        try:
            probe = httpx.get(
                url + "/v1/status", timeout=2.0, trust_env=False, follow_redirects=False,
                headers={"Authorization": f"Bearer {secret}"} if secret else {},
            )
            reachable = True
            if probe.status_code == 200:
                payload = probe.json()
                if isinstance(payload, dict) and isinstance(payload.get("allow_root"), bool):
                    sandbox_allow_root = payload["allow_root"]
        except httpx.HTTPError:
            reachable = False
    return {
        "enabled": enabled,
        "allow_root": allow_root,
        "sandbox_allow_root": sandbox_allow_root,
        "url_configured": bool(url),
        "secret_configured": bool(secret),
        "reachable": reachable,
    }
