from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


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


class TelegramStatus(BaseModel):
    bot: TelegramBotView | None
    chat: TelegramChatView | None
    # Whether the listener heard from Telegram recently: without it nothing arrives.
    listening: bool
