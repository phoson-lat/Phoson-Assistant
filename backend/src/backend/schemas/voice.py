from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.telegram.voice_settings import MAX_SPEED, MIN_SPEED, VOICES


class VoiceView(BaseModel):
    input: bool
    replies: Literal["never", "when_spoken", "always"]
    voice_es: str
    voice_en: str
    speed: float
    transcriber: Literal["local", "openrouter", "groq"]
    speaker: Literal["local", "openrouter"]
    # Whether each service can be chosen; keys are never sent back.
    openrouter: bool
    groq_key: bool
    transcription_model: str
    speech_model: str
    speech_voice_es: str
    speech_voice_en: str


class SpeechModelView(BaseModel):
    id: str
    voices: list[str]


class VoiceUpdate(BaseModel):
    """Only the settings being changed: the rest may have changed since the page loaded."""
    model_config = ConfigDict(extra="forbid")
    input: bool | None = None
    replies: Literal["never", "when_spoken", "always"] | None = None
    voice_es: str | None = None
    voice_en: str | None = None
    speed: float | None = Field(default=None, ge=MIN_SPEED, le=MAX_SPEED)
    transcriber: Literal["local", "openrouter", "groq"] | None = None
    speaker: Literal["local", "openrouter"] | None = None
    # A new key; an empty one removes the saved key.
    groq_key: str | None = Field(default=None, max_length=200)
    # Empty for the default model of the service.
    transcription_model: str | None = Field(default=None, max_length=100, pattern=r"^[\w./:-]*$")

    # Empty for the default speech model of the service.
    speech_model: str | None = Field(default=None, max_length=100, pattern=r"^[\w./:-]*$")
    speech_voice_es: str | None = Field(default=None, max_length=100)
    speech_voice_en: str | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def known_voices(self):
        if (self.voice_es is not None and self.voice_es not in VOICES["es"]) or (
                self.voice_en is not None and self.voice_en not in VOICES["en"]):
            raise ValueError("Unknown voice")
        return self
