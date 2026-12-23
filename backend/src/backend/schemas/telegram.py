from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from backend.telegram.voice_settings import MAX_SPEED, MIN_SPEED, VOICES


class TelegramBotUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    token: str = Field(min_length=1, max_length=100, repr=False)


class TelegramBotView(BaseModel):
    username: str
    name: str
    url: str


class TelegramChatView(BaseModel):
    name: str
    linked_at: datetime


class TelegramLinkView(BaseModel):
    url: str
    expires_at: datetime


class TelegramVoice(BaseModel):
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


class TelegramVoiceUpdate(BaseModel):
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

    @model_validator(mode="after")
    def known_voices(self):
        if (self.voice_es is not None and self.voice_es not in VOICES["es"]) or (
                self.voice_en is not None and self.voice_en not in VOICES["en"]):
            raise ValueError("Unknown voice")
        return self


class TelegramStatus(BaseModel):
    bot: TelegramBotView | None
    chat: TelegramChatView | None
    # Whether the listener heard from Telegram recently: without it nothing arrives.
    listening: bool
    voice: TelegramVoice | None = None
