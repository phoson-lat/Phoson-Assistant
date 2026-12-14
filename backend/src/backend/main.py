from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.encoders import jsonable_encoder

from backend.api.onboarding import router as onboarding_router
from backend.api.auth import router as auth_router
from backend.api.avatar import router as avatar_router
from backend.api.conversations import router as conversations_router
from backend.api.users import router as users_router
from backend.api.preferences import router as preferences_router
from backend.api.agent_model import router as agent_model_router
from backend.api.provider_connections import router as provider_connections_router, catalog_router
from backend.api.provider_discovery import router as provider_discovery_router
from backend.api.chatgpt_device_authorization import router as chatgpt_device_authorization_router
from backend.api.task_stream import router as task_stream_router
from backend.api.version import router as version_router
from backend.api.admin_settings import router as admin_settings_router
from backend.api.attachments import router as attachments_router
from backend.api.connectors import router as connectors_router
from backend.api.interactions import approvals_router, questions_router, router as interactions_router
from backend.api.sandbox_files import router as sandbox_files_router

app = FastAPI(root_path="/api")
app.include_router(onboarding_router)
app.include_router(auth_router)
app.include_router(users_router)
app.include_router(preferences_router)
app.include_router(agent_model_router)
app.include_router(provider_connections_router)
app.include_router(catalog_router)
app.include_router(provider_discovery_router)
app.include_router(chatgpt_device_authorization_router)
app.include_router(avatar_router)
app.include_router(conversations_router)
app.include_router(task_stream_router)
app.include_router(version_router)
app.include_router(admin_settings_router)
app.include_router(connectors_router)
app.include_router(interactions_router)
app.include_router(approvals_router)
app.include_router(questions_router)
app.include_router(attachments_router)
app.include_router(sandbox_files_router)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    # Validation errors can contain raw passwords and setup codes, even with SecretStr.
    errors = [{k: v for k, v in error.items() if k not in {"input", "ctx"}} for error in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
