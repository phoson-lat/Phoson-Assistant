from fastapi import APIRouter, Depends
from sqlalchemy import select

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.user import User, UserPreferencesRecord
from backend.schemas.auth import CurrentUser
from backend.schemas.user import UserPreferences, UserPreferencesPatch

router = APIRouter(tags=["user preferences"])


def _defaults():
    return UserPreferences().model_dump(mode="json")


@router.get("/users/me/preferences", response_model=UserPreferences)
def get_preferences(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        record = session.get(UserPreferencesRecord, user.id)
        return UserPreferences.model_validate(record.preferences if record else _defaults())


@router.patch("/users/me/preferences", response_model=UserPreferences)
def patch_preferences(payload: UserPreferencesPatch, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        # Serialize updates, including the first insert, to avoid lost patches.
        session.scalar(select(User.id).where(User.id == user.id).with_for_update())
        record = session.get(UserPreferencesRecord, user.id)
        value = UserPreferences.model_validate(record.preferences if record else _defaults()).model_dump(mode="json")
        patch = payload.model_dump(mode="json", exclude_unset=True)
        if "notifications" in patch:
            value["notifications"].update(patch.pop("notifications"))
        device = patch.pop("device_timezone", None)
        value.update(patch)
        if "timezone" in patch:
            value["timezone_confirmed"] = True
        elif device and not value["timezone_confirmed"] and value["timezone"] == "UTC":
            value["timezone"] = device
        value = UserPreferences.model_validate(value).model_dump(mode="json")
        if record is None:
            record = UserPreferencesRecord(user_id=user.id, preferences=value)
            session.add(record)
        else:
            record.preferences = value
        session.flush()
        return value
