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
    model_config = ConfigDict(extra="forbid")
    input: bool
    replies: Literal["never", "when_spoken", "always"]
    voice_es: str
    voice_en: str
    speed: float = Field(ge=MIN_SPEED, le=MAX_SPEED)

    @model_validator(mode="after")
    def known_voices(self):
        if self.voice_es not in VOICES["es"] or self.voice_en not in VOICES["en"]:
            raise ValueError("Unknown voice")
        return self


class TelegramStatus(BaseModel):
    bot: TelegramBotView | None
    chat: TelegramChatView | None
    # Whether the listener heard from Telegram recently: without it nothing arrives.
    listening: bool
    voice: TelegramVoice | None = None
