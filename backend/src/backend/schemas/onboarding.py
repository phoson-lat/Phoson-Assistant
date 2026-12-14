from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator
from backend.schemas.user import validate_email


class SetupComplete(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: SecretStr = Field(min_length=32, max_length=256)
    display_name: str = Field(min_length=1, max_length=100)
    email: str = Field(max_length=254)
    password: SecretStr = Field(min_length=12, max_length=1024)
    phone: str | None = Field(default=None, max_length=32)

    _email = field_validator("email")(validate_email)

    @field_validator("display_name")
    @classmethod
    def valid_display_name(cls, value):
        if not value.strip():
            raise ValueError("display_name must not be blank")
        return value

    @field_validator("phone")
    @classmethod
    def phone_format(cls, value):
        if value is not None and (len(value) < 3 or not all(c.isdigit() or c in "+ -()." for c in value)):
            raise ValueError("phone must be a valid phone number")
        return value


class SetupStatus(BaseModel):
    completed: bool


class SetupResult(BaseModel):
    """The created administrator; never includes the password, its hash, or the setup code."""

    id: int
    display_name: str
    email: str
    phone: str | None
    is_admin: bool
