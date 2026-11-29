from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.encoders import jsonable_encoder

from backend.api.onboarding import router as onboarding_router
from backend.api.auth import router as auth_router
from backend.api.avatar import router as avatar_router
from backend.api.users import router as users_router
from backend.api.preferences import router as preferences_router

app = FastAPI(root_path="/api")
app.include_router(onboarding_router)
app.include_router(auth_router)
app.include_router(users_router)
app.include_router(preferences_router)
app.include_router(avatar_router)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    # Validation errors can contain raw passwords and setup codes, even with SecretStr.
    errors = [{k: v for k, v in error.items() if k not in {"input", "ctx"}} for error in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
