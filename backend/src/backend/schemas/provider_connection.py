from typing import Literal
from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator


class ProviderConnectionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100)
    provider: Literal["openai", "anthropic", "openrouter", "ollama", "vllm", "chatgpt"]
    base_url: str | None = Field(default=None, max_length=500)
    api_key: SecretStr | None = Field(default=None, min_length=1, max_length=500)

    @field_validator("api_key")
    @classmethod
    def key_not_blank(cls, value):
        if value is not None and not value.get_secret_value().strip():
            raise ValueError("API key cannot be blank")
        return value

    @model_validator(mode="after")
    def require_hosted_key(self):
        if self.provider not in {"ollama", "vllm", "chatgpt"} and self.api_key is None:
            raise ValueError("API key is required for this provider")
        return self


class ProviderConnectionUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str | None = Field(default=None, min_length=1, max_length=100)
    base_url: str | None = Field(default=None, max_length=500)
    api_key: SecretStr | None = Field(default=None, min_length=1, max_length=500)

    @field_validator("api_key")
    @classmethod
    def key_not_blank(cls, value):
        if value is not None and not value.get_secret_value().strip():
            raise ValueError("API key cannot be blank")
        return value


class ProviderConnectionView(BaseModel):
    id: int
    name: str
    provider: str
    base_url: str
    has_api_key: bool
    created_at: datetime
    updated_at: datetime
