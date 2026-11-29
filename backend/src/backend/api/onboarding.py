import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException
from argon2 import PasswordHasher
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from backend.infrastructure.database.session import SessionLocal
from backend.models.user import SetupCode, User
from backend.schemas.onboarding import SetupComplete, SetupStatus

router = APIRouter(prefix="/setup", tags=["setup"])
password_hasher = PasswordHasher()


def issue_setup_code(ttl_hours: int = 1) -> str:
    """Create a high-entropy code for local administrative use; never expose via HTTP."""
    code = secrets.token_urlsafe(48)
    with SessionLocal.begin() as session:
        if session.scalar(select(func.count()).select_from(User)):
            raise RuntimeError("Initial setup has already been completed")
        session.add(SetupCode(digest=hashlib.sha256(code.encode()).hexdigest(),
                              expires_at=datetime.now(timezone.utc) + timedelta(hours=ttl_hours)))
    return code


@router.get("/status", response_model=SetupStatus)
def status():
    with SessionLocal() as session:
        return {"completed": session.scalar(select(func.count()).select_from(User)) > 0}


@router.post("/complete", status_code=201)
def complete(payload: SetupComplete):
    digest = hashlib.sha256(payload.code.get_secret_value().encode()).hexdigest()
    # Hash before acquiring the code row lock to minimize transaction time.
    password_hash = password_hasher.hash(payload.password.get_secret_value())
    try:
        with SessionLocal.begin() as session:
            code = session.scalar(select(SetupCode).where(SetupCode.digest == digest).with_for_update())
            if (code is None or code.consumed_at is not None or
                    code.expires_at <= datetime.now(timezone.utc) or
                    session.scalar(select(func.count()).select_from(User))):
                raise HTTPException(status_code=400, detail="Invalid or expired setup code")
            # Consume atomically with account creation; uniqueness and DB constraints are final safeguards.
            code.consumed_at = datetime.now(timezone.utc)
            user = User(display_name=payload.display_name, email=payload.email,
                        password_hash=password_hash, phone=payload.phone)
            session.add(user)
            session.flush()
            result = {"id": user.id, "display_name": user.display_name, "email": user.email,
                      "phone": user.phone, "is_admin": True}
            return result
    except IntegrityError:
        raise HTTPException(status_code=400, detail="Invalid or expired setup code") from None
