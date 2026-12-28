from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.encoders import jsonable_encoder

from backend.api.proactivity import router as proactivity_router
from backend.api.safety import router as safety_router
from backend.api.skills import router as skills_router
from backend.api.suggestions import router as suggestions_router
from backend.api.voice import router as voice_router
from backend.api.onboarding import router as onboarding_router
from backend.api.auth import router as auth_router
from backend.api.avatar import router as avatar_router
from backend.api.conversations import router as conversations_router
from backend.api.users import router as users_router
from backend.api.preferences import router as preferences_router
from backend.api.agent_model import router as agent_model_router
from backend.api.approvals import router as approvals_router
from backend.api.attachments import router as attachments_router
from backend.api.github import router as github_router, webhook_router as github_webhook_router
from backend.api.mcp import router as mcp_router
from backend.api.oauth import router as oauth_router
from backend.api.provider_connections import router as provider_connections_router, catalog_router
from backend.api.provider_discovery import router as provider_discovery_router
from backend.api.chatgpt_device_authorization import router as chatgpt_device_authorization_router
from backend.api.task_stream import router as task_stream_router
from backend.api.agents import router as agents_router
from backend.api.delegated_tasks import router as delegated_tasks_router, webhook_router
from backend.api.telegram import router as telegram_router
from backend.api.usage import router as usage_router
from backend.api.version import router as version_router

app = FastAPI()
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
app.include_router(agents_router)
app.include_router(approvals_router)
app.include_router(attachments_router)
app.include_router(github_router)
app.include_router(mcp_router)
app.include_router(oauth_router)
app.include_router(github_webhook_router)
app.include_router(telegram_router)
app.include_router(usage_router)
app.include_router(delegated_tasks_router)
app.include_router(webhook_router)
app.include_router(version_router)
app.include_router(proactivity_router)
app.include_router(safety_router)
app.include_router(skills_router)
app.include_router(suggestions_router)
app.include_router(voice_router)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    # Validation errors can contain raw passwords and setup codes, even with SecretStr.
    errors = [{k: v for k, v in error.items() if k not in {"input", "ctx"}} for error in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
