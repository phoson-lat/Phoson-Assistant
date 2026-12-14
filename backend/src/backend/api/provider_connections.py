import ipaddress
import os
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.app_settings import resolve_allowlists
from backend.models.provider_connection import ProviderConnection
from backend.schemas.auth import CurrentUser
from backend.schemas.provider_connection import ProviderConnectionCreate, ProviderConnectionUpdate, ProviderConnectionView

router = APIRouter(prefix="/users/me/provider-connections", tags=["provider connections"])
catalog_router = APIRouter(prefix="/providers", tags=["provider connections"])


@catalog_router.get("/catalog")
def provider_catalog(user: CurrentUser = Depends(current_user)):
    return [
        {"id": "openai", "name": "OpenAI", "requires_api_key": True, "requires_base_url": False},
        {"id": "anthropic", "name": "Anthropic", "requires_api_key": True, "requires_base_url": False},
        {"id": "openrouter", "name": "OpenRouter", "requires_api_key": True, "requires_base_url": False},
        {"id": "ollama", "name": "Ollama", "requires_api_key": False, "requires_base_url": True},
        {"id": "vllm", "name": "vLLM", "requires_api_key": False, "requires_base_url": True},
        {"id": "chatgpt", "name": "ChatGPT", "requires_api_key": False, "requires_base_url": False},
    ]
PROVIDER_URLS = {"openai": "https://api.openai.com/v1", "anthropic": "https://api.anthropic.com/v1", "openrouter": "https://openrouter.ai/api/v1", "chatgpt": "https://chatgpt.com/backend-api/codex"}


def _fernet():
    key = os.getenv("PHOSON_CREDENTIAL_KEY")
    if not key:
        raise HTTPException(status_code=503, detail="Credential encryption is not configured")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError):
        raise HTTPException(status_code=503, detail="Credential encryption is not configured")


def _encrypt_api_key(key):
    secret = key.get_secret_value().encode("utf-8")
    try:
        return _fernet().encrypt(secret).decode("ascii")
    except ValueError:
        raise HTTPException(status_code=422, detail="API key exceeds the maximum supported length")


def _ollama_allowlist():
    return {entry.strip().rstrip("/") for entry in os.getenv("PHOSON_OLLAMA_ALLOWLIST", "").split(",") if entry.strip()}


def _vllm_allowlist():
    return {entry.strip().rstrip("/") for entry in os.getenv("PHOSON_VLLM_ALLOWLIST", "").split(",") if entry.strip()}


def _safe_url(value: str, provider: str, *, ollama_allowlist=None, vllm_allowlist=None) -> str:
    if provider == "chatgpt":
        expected = PROVIDER_URLS[provider]
        if value and value.rstrip("/") != expected:
            raise HTTPException(status_code=422, detail="Custom provider URLs are not allowed")
        return expected
    if provider == "vllm":
        if not value:
            raise HTTPException(status_code=422, detail="vLLM URL is required")
        try:
            parsed = urlsplit(value)
            if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
                raise ValueError()
            host = parsed.hostname.lower()
            try:
                address = ipaddress.ip_address(host)
            except ValueError:
                if host.replace(".", "").isdigit():
                    raise
            else:
                if address.is_link_local or not (address.is_private or address.is_loopback):
                    raise ValueError()
            normalized = value.rstrip("/")
            if normalized not in (vllm_allowlist if vllm_allowlist is not None else _vllm_allowlist()):
                raise ValueError()
            return normalized
        except (ValueError, TypeError):
            raise HTTPException(status_code=422, detail="vLLM URL must exactly match a configured safe allowlist entry")
    if provider != "ollama":
        expected = PROVIDER_URLS[provider]
        if value and value.rstrip("/") != expected:
            raise HTTPException(status_code=422, detail="Custom provider URLs are not allowed")
        return expected
    if not value:
        raise HTTPException(status_code=422, detail="Ollama URL is required")
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError()
        host = parsed.hostname.lower()
        # Do not permit public-address targets; Ollama endpoints must be explicitly allowlisted.
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            # Hostnames are permitted only if explicitly allowlisted; reject ambiguous
            # numeric forms that URL parsers or resolvers may interpret as IP addresses.
            if host.replace(".", "").isdigit():
                raise
        else:
            if address.is_link_local or not (address.is_private or address.is_loopback):
                raise ValueError()
        normalized = value.rstrip("/")
        # The configured entry is the trust boundary; require exact normalized URL
        # equality rather than trusting a hostname merely because it is private.
        allowlist = ollama_allowlist if ollama_allowlist is not None else _ollama_allowlist()
        if normalized not in allowlist:
            raise ValueError()
        return normalized
    except (ValueError, TypeError):
        raise HTTPException(status_code=422, detail="Ollama URL must exactly match a configured safe allowlist entry")


def _view(row):
    return ProviderConnectionView(id=row.id, name=row.name, provider=row.provider, base_url=row.base_url,
                                  has_api_key=bool(row.encrypted_api_key), created_at=row.created_at, updated_at=row.updated_at)


@router.get("", response_model=list[ProviderConnectionView])
def list_connections(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        rows = session.scalars(select(ProviderConnection).where(ProviderConnection.user_id == user.id).order_by(ProviderConnection.id)).all()
        return [_view(row) for row in rows]


@router.post("", response_model=ProviderConnectionView, status_code=201)
def create_connection(payload: ProviderConnectionCreate, user: CurrentUser = Depends(current_user)):
    encrypted = _encrypt_api_key(payload.api_key) if payload.api_key else None
    if payload.provider == "chatgpt":
        raise HTTPException(status_code=422, detail="ChatGPT connections must be created through device authorization")
    with SessionLocal.begin() as session:
        ollama_allowlist, vllm_allowlist = resolve_allowlists(session)
        base_url = _safe_url(payload.base_url or "", payload.provider, ollama_allowlist=ollama_allowlist, vllm_allowlist=vllm_allowlist)
        row = ProviderConnection(user_id=user.id, name=payload.name, provider=payload.provider, base_url=base_url, encrypted_api_key=encrypted)
        session.add(row)
        session.flush()
        return _view(row)


@router.patch("/{connection_id}", response_model=ProviderConnectionView)
def update_connection(connection_id: int, payload: ProviderConnectionUpdate, user: CurrentUser = Depends(current_user)):
    patch = payload.model_dump(exclude_unset=True)
    with SessionLocal.begin() as session:
        row = session.scalar(select(ProviderConnection).where(ProviderConnection.id == connection_id, ProviderConnection.user_id == user.id).with_for_update())
        if row is None:
            raise HTTPException(status_code=404, detail="Provider connection not found")
        if "name" in patch:
            if patch["name"] is None:
                raise HTTPException(status_code=422, detail="Name cannot be null")
            row.name = patch["name"]
        if "base_url" in patch:
            ollama_allowlist, vllm_allowlist = resolve_allowlists(session)
            row.base_url = _safe_url(patch["base_url"] or "", row.provider, ollama_allowlist=ollama_allowlist, vllm_allowlist=vllm_allowlist)
        if "api_key" in patch:
            if row.provider == "chatgpt":
                raise HTTPException(status_code=422, detail="ChatGPT credentials require device authorization")
            key = patch["api_key"]
            if key is None:
                raise HTTPException(status_code=422, detail="API key cannot be null")
            row.encrypted_api_key = _encrypt_api_key(key)
        session.flush()
        return _view(row)


@router.delete("/{connection_id}", status_code=204)
def delete_connection(connection_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        row = session.scalar(select(ProviderConnection).where(ProviderConnection.id == connection_id, ProviderConnection.user_id == user.id))
        if row is None:
            raise HTTPException(status_code=404, detail="Provider connection not found")
        session.delete(row)
    return Response(status_code=204)
