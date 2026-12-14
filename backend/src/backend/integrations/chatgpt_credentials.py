"""Encrypted per-connection ChatGPT tokens with serialized refresh."""
import asyncio
import json
import os

from cryptography.fernet import Fernet
from phoson_llm.auth.chatgpt import ChatGPTTokens
from sqlalchemy import select

from backend.infrastructure.database.session import SessionLocal
from backend.models.provider_connection import ProviderConnection


def get_chatgpt_tokens(connection_id: int, user_id: int) -> ChatGPTTokens:
    """Load and, if necessary, refresh credentials under a database row lock.

    This synchronous function must run outside the event loop. It serializes
    refresh with workers so rotating refresh tokens are never used concurrently.
    """
    try:
        fernet = Fernet(os.environ["PHOSON_CREDENTIAL_KEY"].encode("ascii"))
        with SessionLocal.begin() as session:
            row = session.scalar(select(ProviderConnection).where(
                ProviderConnection.id == connection_id,
                ProviderConnection.user_id == user_id,
                ProviderConnection.provider == "chatgpt",
            ).with_for_update())
            if row is None or not row.encrypted_api_key:
                raise ValueError("ChatGPT credentials unavailable")
            data = json.loads(fernet.decrypt(row.encrypted_api_key.encode()).decode())
            if "tokens" not in data and "access_token" in data:
                data = {"auth_mode": "chatgpt", "tokens": data}
            tokens = ChatGPTTokens.from_auth_json(data)
            if tokens is None:
                raise ValueError("Invalid ChatGPT credentials")
            if tokens.is_expired():
                from phoson_llm.auth.chatgpt import refresh_tokens
                refreshed = asyncio.run(refresh_tokens(tokens.refresh_token))
                refreshed.refresh_token = refreshed.refresh_token or tokens.refresh_token
                refreshed.account_id = refreshed.account_id or tokens.account_id
                refreshed.id_token = refreshed.id_token or tokens.id_token
                row.encrypted_api_key = fernet.encrypt(json.dumps(refreshed.to_auth_json()).encode()).decode()
                tokens = refreshed
            return tokens
    except Exception:
        raise RuntimeError("ChatGPT credentials are unavailable or require reauthorization") from None
