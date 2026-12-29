"""Validated user profile and preference API schemas."""

import re
from datetime import time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


def validate_email(value: str) -> str:
    if len(value) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
        raise ValueError("email must be a valid email address")
    return value


class UserProfile(StrictModel):
    """Public-facing profile information; contains no credentials."""

    display_name: str = Field(min_length=1, max_length=100)
    email: str
    phone: str | None = Field(default=None, max_length=32)

    _validate_email = field_validator("email")(validate_email)


class UserProfilePatch(StrictModel):
    """Partial profile update; omitted fields remain unchanged."""

    display_name: str | None = Field(default=None, min_length=1, max_length=100)
    email: str | None = None
    phone: str | None = Field(default=None, max_length=32)

    @field_validator("display_name", "email")
    @classmethod
    def validate_patch_values(cls, value: str | None, info):
        if value is None:
            raise ValueError("null is not a valid value for this field")
        if info.field_name == "email":
            return validate_email(value)
        return value


class PasswordChange(StrictModel):
    current_password: SecretStr
    new_password: SecretStr = Field(min_length=12, max_length=128)

    @field_validator("current_password", "new_password")
    @classmethod
    def passwords_not_blank(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().strip():
            raise ValueError("password must not be blank")
        return value


class QuietHours(StrictModel):
    """Daily quiet-hours interval in the user's local timezone; may span midnight."""

    start: time
    end: time

    @field_validator("start", "end")
    @classmethod
    def require_local_minute_precision(cls, value: time) -> time:
        if value.tzinfo is not None or value.second or value.microsecond:
            raise ValueError("quiet-hours times must be local HH:MM values")
        return value

    @model_validator(mode="after")
    def require_nonzero_interval(self) -> "QuietHours":
        if self.start == self.end:
            raise ValueError("quiet-hours start and end must differ")
        return self


class NotificationPreferences(StrictModel):
    enabled: bool = True
    quiet_hours: QuietHours | None = None


class NotificationPreferencesPatch(StrictModel):
    enabled: bool | None = None
    quiet_hours: QuietHours | None = None

    @field_validator("enabled")
    @classmethod
    def enabled_cannot_be_null(cls, value: bool | None) -> bool:
        if value is None:
            raise ValueError("null is not a valid value for this field")
        return value


class UserPreferences(StrictModel):
    language: str = Field(default="en", min_length=2, max_length=35)
    timezone: str = "UTC"
    # Whether someone chose the time zone; until then the app takes the device's.
    timezone_confirmed: bool = False
    notifications: NotificationPreferences = Field(default_factory=NotificationPreferences)

    @field_validator("language")
    @classmethod
    def validate_language_tag(cls, value: str) -> str:
        if not re.fullmatch(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*", value):
            raise ValueError("language must be a valid BCP 47-style tag")
        return value

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError, TypeError) as exc:
            raise ValueError("timezone must be a valid IANA timezone") from exc
        return value


class UserPreferencesPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    language: str | None = Field(default=None, min_length=2, max_length=35)
    timezone: str | None = None
    # The device's zone, taken only while nobody has chosen one; decided here so it cannot overwrite a choice.
    device_timezone: str | None = None
    notifications: NotificationPreferencesPatch | None = None

    @field_validator("language")
    @classmethod
    def validate_language_tag(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("null is not a valid value for this field")
        if not re.fullmatch(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*", value):
            raise ValueError("language must be a valid BCP 47-style tag")
        return value

    @field_validator("notifications")
    @classmethod
    def notifications_cannot_be_null(cls, value: NotificationPreferencesPatch | None) -> NotificationPreferencesPatch:
        if value is None:
            raise ValueError("null is not a valid value for this field")
        return value

    @field_validator("timezone", "device_timezone")
    @classmethod
    def validate_timezone(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("null is not a valid value for this field")
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError, TypeError) as exc:
            raise ValueError("timezone must be a valid IANA timezone") from exc
        return value
