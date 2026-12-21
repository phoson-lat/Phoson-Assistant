import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from sqlalchemy import select

from backend.infrastructure.database.session import SessionLocal
from backend.models.user import AuthSession, User
from backend.rate_limit import client_ip, enforce_rate_limit, login_limiter
from backend.schemas.auth import CurrentUser, LoginRequest, LoginResponse

router = APIRouter(tags=["authentication"])
password_hasher = PasswordHasher()
# Match the cost of a real verification for unknown accounts.
DUMMY_HASH = password_hasher.hash(secrets.token_urlsafe(32))
SESSION_TTL = timedelta(hours=12)
INVALID_CREDENTIALS = "Invalid email or password"
UNAUTHORIZED = "Invalid or expired session"


def normalize_email(email: str) -> str:
    # Email addresses are stored and looked up case-insensitively using Unicode casefold.
    return email.strip().casefold()


def _verify_password(stored_hash: str, password: str) -> bool:
    try:
        return password_hasher.verify(stored_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


@router.post("/auth/login", response_model=LoginResponse)
def login(payload: LoginRequest, request: Request):
    enforce_rate_limit(login_limiter, f"login:{client_ip(request)}", detail="Too many login attempts. Try again shortly.")
    with SessionLocal() as session:
        # The initial deployment permits one user; normalize legacy addresses too.
        user = session.scalar(select(User))
        if user is not None and normalize_email(user.email) != normalize_email(payload.email):
            user = None
        valid_password = _verify_password(user.password_hash if user else DUMMY_HASH, payload.password.get_secret_value())
        if user is None or not valid_password:
            raise HTTPException(status_code=401, detail=INVALID_CREDENTIALS)
        token = secrets.token_urlsafe(48)
        expires = datetime.now(timezone.utc) + SESSION_TTL
        session.add(AuthSession(token_digest=hashlib.sha256(token.encode()).hexdigest(),
                                user_id=user.id, expires_at=expires))
        session.commit()
        return LoginResponse(access_token=token, expires_at=expires,
                             user=CurrentUser(id=user.id, display_name=user.display_name,
                                              email=user.email, is_admin=user.is_admin))


def current_user(authorization: str | None = Header(default=None)) -> CurrentUser:
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 256 or not token.isascii() or any(c.isspace() for c in token):
        raise HTTPException(status_code=401, detail=UNAUTHORIZED, headers={"WWW-Authenticate": "Bearer"})
    digest = hashlib.sha256(token.encode()).hexdigest()
    with SessionLocal() as session:
        record = session.scalar(select(AuthSession).where(AuthSession.token_digest == digest,
                                                          AuthSession.revoked_at.is_(None),
                                                          AuthSession.expires_at > datetime.now(timezone.utc)))
        user = session.get(User, record.user_id) if record else None
        if user is None:
            raise HTTPException(status_code=401, detail=UNAUTHORIZED, headers={"WWW-Authenticate": "Bearer"})
        return CurrentUser(id=user.id, display_name=user.display_name, email=user.email, is_admin=user.is_admin)


@router.get("/auth/me", response_model=CurrentUser)
def me(user: CurrentUser = Depends(current_user)):
    return user


@router.post("/auth/logout", status_code=204)
def logout(authorization: str | None = Header(default=None)):
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 256 or not token.isascii() or any(c.isspace() for c in token):
        raise HTTPException(status_code=401, detail=UNAUTHORIZED, headers={"WWW-Authenticate": "Bearer"})
    digest = hashlib.sha256(token.encode()).hexdigest()
    with SessionLocal.begin() as session:
        record = session.scalar(select(AuthSession).where(AuthSession.token_digest == digest,
                                                          AuthSession.revoked_at.is_(None),
                                                          AuthSession.expires_at > datetime.now(timezone.utc)))
        if record is None:
            raise HTTPException(status_code=401, detail=UNAUTHORIZED, headers={"WWW-Authenticate": "Bearer"})
        record.revoked_at = datetime.now(timezone.utc)
    return None
