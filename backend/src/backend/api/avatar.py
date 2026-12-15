import asyncio
import io
import os
import secrets
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, UnidentifiedImageError
from sqlalchemy.dialects.postgresql import insert
from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.avatar import Avatar
from backend.schemas.auth import CurrentUser

router = APIRouter(tags=["users"])
MAX_AVATAR_BYTES = 5 * 1024 * 1024
MAX_AVATAR_DIMENSION = 4096
AVATAR_DIR = Path(os.getenv("AVATAR_STORAGE_PATH", "./data/avatars")).resolve()
FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}


def _store_avatar(user_id: int, content: bytes, fmt: str) -> None:
    AVATAR_DIR.mkdir(parents=True, exist_ok=True)
    filename = secrets.token_hex(24) + {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}[fmt]
    path = AVATAR_DIR / filename
    path.write_bytes(content)
    try:
        with SessionLocal.begin() as session:
            session.execute(
                insert(Avatar)
                .values(user_id=user_id, filename=filename, media_type=FORMATS[fmt])
                .on_conflict_do_update(
                    index_elements=[Avatar.user_id],
                    set_={"filename": filename, "media_type": FORMATS[fmt]},
                )
            )
    except Exception:
        path.unlink(missing_ok=True)
        raise


@router.post("/users/me/avatar", status_code=204)
async def upload_avatar(file: UploadFile, user: CurrentUser = Depends(current_user)):
    content = await file.read(MAX_AVATAR_BYTES + 1)
    if not content or len(content) > MAX_AVATAR_BYTES:
        raise HTTPException(status_code=413 if len(content) > MAX_AVATAR_BYTES else 400, detail="Invalid avatar size")
    try:
        image = Image.open(io.BytesIO(content))
        image.verify()
        fmt = image.format
        if fmt not in FORMATS:
            raise ValueError("unsupported image format")
        if image.width > MAX_AVATAR_DIMENSION or image.height > MAX_AVATAR_DIMENSION:
            raise ValueError("image dimensions exceed limit")
        image = Image.open(io.BytesIO(content))
        image.load()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(status_code=400, detail="Upload must contain a valid JPEG, PNG, or WebP image")
    await asyncio.to_thread(_store_avatar, user.id, content, fmt)
    return None


@router.get("/users/me/avatar", responses={204: {"description": "No photo was uploaded"}})
def get_avatar(user: CurrentUser = Depends(current_user)):
    # No photo is the normal state, not an error: 204 keeps the browser console quiet.
    with SessionLocal() as session:
        avatar = session.get(Avatar, user.id)
        if avatar is None:
            return Response(status_code=204)
        filename, media_type = avatar.filename, avatar.media_type
    path = AVATAR_DIR / filename
    if not path.is_file():
        return Response(status_code=204)
    return FileResponse(path, media_type=media_type)
