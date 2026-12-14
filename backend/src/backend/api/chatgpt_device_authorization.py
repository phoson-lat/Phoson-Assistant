"""User-scoped ChatGPT device authorization. Tokens are consumed server-side only."""
from dataclasses import asdict, is_dataclass
from datetime import datetime, timedelta, timezone
import json

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from backend.api.auth import current_user
from backend.api.provider_connections import _fernet
from backend.infrastructure.database.session import SessionLocal
from backend.models.chatgpt_device_authorization import ChatGPTDeviceAuthorization
from backend.models.provider_connection import ProviderConnection
from backend.schemas.auth import CurrentUser

router = APIRouter(prefix="/users/me/provider-connections/chatgpt/device", tags=["ChatGPT device authorization"])
ISSUER = "https://auth.openai.com"
CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"
DEVICE_TOKEN_URL = f"{ISSUER}/api/accounts/deviceauth/token"
REDIRECT_URI = f"{ISSUER}/deviceauth/callback"
AUTHORIZATION_TTL = 15 * 60


class StartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(default="ChatGPT", min_length=1, max_length=100)


class StartResponse(BaseModel):
    authorization_id: int
    user_code: str
    verification_uri: str
    expires_in: int
    interval: int


class PollResponse(BaseModel):
    status: str
    provider_connection_id: int | None = None


def _device_api():
    try:
        from phoson_llm.auth.chatgpt import request_device_code, exchange_authorization_code
        return request_device_code, exchange_authorization_code
    except ImportError:
        raise HTTPException(status_code=503, detail="ChatGPT device authorization is unavailable") from None


def _encrypt_state(state: dict) -> str:
    return _fernet().encrypt(json.dumps(state).encode()).decode("ascii")


def _decrypt_state(value: str) -> dict:
    try:
        return json.loads(_fernet().decrypt(value.encode("ascii")))
    except Exception:
        raise HTTPException(status_code=503, detail="Authorization state is unavailable") from None


def _device_values(device):
    return device if isinstance(device, dict) else asdict(device) if is_dataclass(device) else device.model_dump() if hasattr(device, "model_dump") else vars(device)


@router.post("/start", response_model=StartResponse, status_code=201)
async def start_device_authorization(payload: StartRequest, user: CurrentUser = Depends(current_user)):
    request_device_code, _ = _device_api()
    try:
        device = _device_values(await request_device_code())
    except Exception:
        raise HTTPException(status_code=502, detail="Could not start ChatGPT device authorization") from None
    code = device.get("user_code")
    verification_uri = device.get("verification_url")
    interval = max(1, int(device.get("interval", 5)))
    if not code or not verification_uri or not device.get("device_auth_id"):
        raise HTTPException(status_code=502, detail="Invalid device authorization response")
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=AUTHORIZATION_TTL)
    state = {"device_auth_id": device["device_auth_id"], "user_code": code,
             "interval": interval, "next_poll_at": 0, "name": payload.name}
    with SessionLocal.begin() as session:
        row = ChatGPTDeviceAuthorization(user_id=user.id, encrypted_state=_encrypt_state(state), expires_at=expires_at)
        session.add(row)
        session.flush()
        return StartResponse(authorization_id=row.id, user_code=code, verification_uri=verification_uri,
                             expires_in=AUTHORIZATION_TTL, interval=interval)


@router.post("/poll/{authorization_id}", response_model=PollResponse)
async def poll_device_authorization(authorization_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        row = session.scalar(select(ChatGPTDeviceAuthorization).where(
            ChatGPTDeviceAuthorization.id == authorization_id,
            ChatGPTDeviceAuthorization.user_id == user.id,
        ).with_for_update())
        if row is None:
            raise HTTPException(status_code=404, detail="Device authorization not found")
        if row.status == "complete":
            completed = _decrypt_state(row.encrypted_state)
            return PollResponse(status="complete", provider_connection_id=completed.get("provider_connection_id"))
        if row.status != "pending":
            return PollResponse(status=row.status)
        now = datetime.now(timezone.utc)
        expires_at = row.expires_at if row.expires_at.tzinfo else row.expires_at.replace(tzinfo=timezone.utc)
        if expires_at <= now:
            row.status = "expired"
            return PollResponse(status="expired")
        state = _decrypt_state(row.encrypted_state)
        if now.timestamp() < state.get("next_poll_at", 0):
            # Commit the rate-limit window before returning the HTTP error.
            session.commit()
            raise HTTPException(status_code=429, detail="Device authorization polling interval has not elapsed")
        state["next_poll_at"] = now.timestamp() + state["interval"]
        row.encrypted_state = _encrypt_state(state)
        try:
            async with httpx.AsyncClient(timeout=10, follow_redirects=False, trust_env=False) as client:
                response = await client.post(DEVICE_TOKEN_URL, json={
                    "device_auth_id": state["device_auth_id"], "user_code": state["user_code"]
                }, headers={"Content-Type": "application/json"})
            if response.status_code in (403, 404):
                return PollResponse(status="pending")
            if response.status_code != 200:
                raise HTTPException(status_code=502, detail="ChatGPT device polling failed")
            data = response.json()
            code, verifier = data.get("authorization_code"), data.get("code_verifier")
            if not isinstance(code, str) or not isinstance(verifier, str):
                raise HTTPException(status_code=502, detail="Invalid ChatGPT device response")
            _, exchange_authorization_code = _device_api()
            tokens = await exchange_authorization_code(code, verifier, redirect_uri=REDIRECT_URI)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=502, detail="ChatGPT device authorization failed") from None
        token_data = tokens.to_auth_json() if hasattr(tokens, "to_auth_json") else asdict(tokens) if is_dataclass(tokens) else tokens.model_dump() if hasattr(tokens, "model_dump") else vars(tokens)
        encrypted = _encrypt_state(token_data)
        connection = ProviderConnection(user_id=user.id, name=state["name"], provider="chatgpt",
            base_url="https://chatgpt.com/backend-api/codex", encrypted_api_key=encrypted)
        session.add(connection)
        session.flush()
        row.status = "complete"
        row.encrypted_state = _encrypt_state({"completed": True, "provider_connection_id": connection.id})
        return PollResponse(status="complete", provider_connection_id=connection.id)
