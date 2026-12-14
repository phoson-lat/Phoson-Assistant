"""Provider model discovery and connectivity checks.

This router is intentionally separate from provider connection CRUD so it can be
mounted independently by the application.
"""

from __future__ import annotations

import asyncio
import json

import httpx
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from backend.api.auth import current_user
from backend.api.provider_connections import _fernet, _safe_url
from backend.infrastructure.database.session import SessionLocal
from backend.models.app_settings import resolve_allowlists
from backend.models.provider_connection import ProviderConnection
from backend.schemas.auth import CurrentUser

router = APIRouter(prefix="/users/me/provider-connections", tags=["provider connections"])
_TIMEOUT = httpx.Timeout(10.0, connect=5.0)
_MAX_RESPONSE_BYTES = 2 * 1024 * 1024


def _connection(connection_id: int, user: CurrentUser) -> ProviderConnection:
    with SessionLocal() as session:
        row = session.scalar(
            select(ProviderConnection).where(
                ProviderConnection.id == connection_id,
                ProviderConnection.user_id == user.id,
            )
        )
        if row is None:
            raise HTTPException(status_code=404, detail="Provider connection not found")
        # Return detached values, never expose the encrypted key in a response.
        return ProviderConnection(
            id=row.id, user_id=row.user_id, name=row.name, provider=row.provider,
            base_url=row.base_url, encrypted_api_key=row.encrypted_api_key,
        )


def _effective_allowlists():
    try:
        with SessionLocal() as session:
            return resolve_allowlists(session)
    except Exception:
        # No database reachable (unit tests): fall back to the env allowlists.
        from backend.api.provider_connections import _ollama_allowlist, _vllm_allowlist

        return _ollama_allowlist(), _vllm_allowlist()


def _credentials(row: ProviderConnection, ollama_allowlist=None, vllm_allowlist=None) -> tuple[str, dict[str, str]]:
    if ollama_allowlist is None or vllm_allowlist is None:
        ollama_allowlist, vllm_allowlist = _effective_allowlists()
    base_url = _safe_url(row.base_url, row.provider, ollama_allowlist=ollama_allowlist, vllm_allowlist=vllm_allowlist)
    key = None
    if row.encrypted_api_key:
        try:
            key = _fernet().decrypt(row.encrypted_api_key.encode()).decode()
        except Exception:
            raise HTTPException(status_code=503, detail="Stored provider credentials are unavailable") from None
    elif row.provider not in {"ollama", "vllm"}:
        raise HTTPException(status_code=400, detail="An API key is required for this operation")
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    if row.provider == "anthropic":
        headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
    return base_url.rstrip("/"), headers


async def _request(client: httpx.AsyncClient, method: str, url: str, **kwargs) -> dict:
    try:
        async with client.stream(method, url, **kwargs) as response:
            chunks = bytearray()
            async for chunk in response.aiter_bytes():
                if len(chunks) + len(chunk) > _MAX_RESPONSE_BYTES:
                    raise HTTPException(status_code=502, detail="Provider response exceeded the allowed size")
                chunks.extend(chunk)
            if not 200 <= response.status_code < 300:
                raise HTTPException(status_code=502, detail="Provider request failed")
            try:
                value = json.loads(chunks)
            except (ValueError, UnicodeDecodeError):
                raise HTTPException(status_code=502, detail="Provider returned an invalid response") from None
            if not isinstance(value, dict):
                raise HTTPException(status_code=502, detail="Provider returned an invalid response")
            return value
    except HTTPException:
        raise
    except (httpx.HTTPError, TimeoutError):
        raise HTTPException(status_code=502, detail="Provider request failed") from None


@router.get("/{connection_id}/models")
async def discover_models(connection_id: int, user: CurrentUser = Depends(current_user)):
    row = _connection(connection_id, user)
    if row.provider == "chatgpt":
        from backend.integrations.chatgpt_credentials import get_chatgpt_tokens
        from phoson_llm.chats.chatgpt import list_models
        try:
            tokens = await asyncio.to_thread(get_chatgpt_tokens, connection_id, user.id)
            async with httpx.AsyncClient(timeout=_TIMEOUT, trust_env=False, follow_redirects=False) as client:
                found = await list_models(base_url=_safe_url(row.base_url, row.provider), tokens=tokens, client=client)
            if len(found) > 10000:
                raise ValueError("Model list exceeds limit")
            return [{"id": model.slug, "name": model.label} for model in found]
        except Exception:
            raise HTTPException(status_code=502, detail="ChatGPT model discovery failed or requires reauthorization") from None
    base, headers = _credentials(row)
    headers["Accept"] = "application/json"
    models: list[dict] = []
    async with httpx.AsyncClient(timeout=_TIMEOUT, trust_env=False, follow_redirects=False) as client:
        if row.provider == "anthropic":
            url = f"{base}/models"
            params = {"limit": "1000"}
            seen_cursors: set[str] = set()
            for _ in range(100):
                if not url:
                    break
                payload = await _request(client, "GET", url, headers=headers, params=params)
                data = payload.get("data", [])
                if not isinstance(data, list):
                    raise HTTPException(status_code=502, detail="Provider returned an invalid model list")
                models.extend({"id": item["id"], "name": item.get("display_name") or item["id"]}
                              for item in data if isinstance(item, dict) and isinstance(item.get("id"), str))
                if len(models) > 10000:
                    raise HTTPException(status_code=502, detail="Provider model list exceeded the allowed size")
                more = payload.get("has_more", False)
                cursor = payload.get("last_id") if more else None
                if not isinstance(more, bool) or (more and (not isinstance(cursor, str) or not cursor or cursor in seen_cursors)):
                    raise HTTPException(status_code=502, detail="Provider returned invalid pagination data")
                if cursor:
                    seen_cursors.add(cursor)
                url = f"{base}/models" if cursor else ""
                params = {"limit": "1000", "after_id": cursor} if cursor else {}
            else:
                raise HTTPException(status_code=502, detail="Provider pagination limit exceeded")
        elif row.provider == "ollama":
            payload = await _request(client, "GET", f"{base}/api/tags", headers=headers)
            data = payload.get("models", [])
            if not isinstance(data, list):
                raise HTTPException(status_code=502, detail="Provider returned an invalid model list")
            models = [{"id": item["name"], "name": item["name"]}
                      for item in data if isinstance(item, dict) and isinstance(item.get("name"), str)]
        else:
            payload = await _request(client, "GET", f"{base}/models", headers=headers)
            data = payload.get("data", [])
            if not isinstance(data, list):
                raise HTTPException(status_code=502, detail="Provider returned an invalid model list")
            models = [{"id": item["id"], "name": item.get("name") or item["id"]}
                      for item in data if isinstance(item, dict) and isinstance(item.get("id"), str)]
    if len(models) > 10000:
        raise HTTPException(status_code=502, detail="Provider model list exceeded the allowed size")
    return models


@router.post("/{connection_id}/test")
async def test_connection(connection_id: int, user: CurrentUser = Depends(current_user)):
    row = _connection(connection_id, user)
    if row.provider == "chatgpt":
        raise HTTPException(status_code=501, detail="ChatGPT model discovery and connection testing are not supported yet")
    base, headers = _credentials(row)
    headers["Accept"] = "application/json"
    async with httpx.AsyncClient(timeout=_TIMEOUT, trust_env=False, follow_redirects=False) as client:
        if row.provider == "openrouter":
            # OpenRouter documents this endpoint for checking the supplied credential.
            await _request(client, "GET", f"{base}/auth/key", headers=headers)
        elif row.provider == "ollama":
            await _request(client, "GET", f"{base}/api/tags", headers=headers)
        else:
            await _request(client, "GET", f"{base}/models", headers=headers, params={"limit": "1"} if row.provider == "anthropic" else None)
    return {"ok": True}
