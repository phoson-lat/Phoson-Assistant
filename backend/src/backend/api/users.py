from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from backend.api.auth import _verify_password, current_user, password_hasher
from backend.infrastructure.database.session import SessionLocal
from backend.models.user import AuthSession, User
from backend.schemas.auth import CurrentUser
from backend.schemas.user import PasswordChange, UserProfile, UserProfilePatch

router = APIRouter(prefix="/users/me", tags=["users"])


@router.patch("", response_model=UserProfile)
def patch_profile(payload: UserProfilePatch, principal: CurrentUser = Depends(current_user)):
    changes = payload.model_dump(exclude_unset=True)
    with SessionLocal.begin() as session:
        user = session.get(User, principal.id)
        if user is None:
            raise HTTPException(status_code=401, detail="Invalid or expired session")
        if "email" in changes:
            changes["email"] = changes["email"].strip().casefold()
            other = session.scalar(select(User.id).where(User.email == changes["email"], User.id != user.id))
            if other is not None:
                raise HTTPException(status_code=409, detail="Email address is already in use")
        for field, value in changes.items():
            setattr(user, field, value)
        return UserProfile(display_name=user.display_name, email=user.email, phone=user.phone)


@router.post("/password", status_code=204)
def change_password(payload: PasswordChange, principal: CurrentUser = Depends(current_user)):
    current_password = payload.current_password.get_secret_value()
    new_password = payload.new_password.get_secret_value()
    with SessionLocal.begin() as session:
        user = session.scalar(select(User).where(User.id == principal.id).with_for_update())
        if user is None or not _verify_password(user.password_hash if user else "", current_password):
            raise HTTPException(status_code=400, detail="Current password is incorrect")
        user.password_hash = password_hasher.hash(new_password)
        now = datetime.now(timezone.utc)
        session.query(AuthSession).filter(
            AuthSession.user_id == user.id,
            AuthSession.revoked_at.is_(None),
        ).update({AuthSession.revoked_at: now}, synchronize_session=False)
    return None
