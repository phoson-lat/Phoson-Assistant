"""Minimal API shell; domain functionality is intentionally not implemented."""
from fastapi import FastAPI

app = FastAPI(title="Phoson Assistant API", version="0.1.0")


@app.get("/health", tags=["health"])
def health() -> dict[str, str]:
    return {"status": "ok"}
