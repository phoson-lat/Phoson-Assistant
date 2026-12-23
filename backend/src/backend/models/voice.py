from sqlalchemy import Boolean, Float, ForeignKey, String, Text, true
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base
from backend.telegram.voice_settings import DEFAULT_SPEED, VOICES


class VoiceSettings(Base):
    """What a user chose about voice, for the web app and their Telegram bot.

    A user without a row has the defaults. The service key is encrypted with
    PHOSON_CREDENTIAL_KEY, like provider API keys.
    """
    __tablename__ = "voice_settings"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    # On Telegram: whether voice notes are understood and when replies are spoken.
    voice_input: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    voice_replies: Mapped[str] = mapped_column(String(12), nullable=False, default="when_spoken", server_default="when_spoken")
    voice_es: Mapped[str] = mapped_column(String(24), nullable=False, default=VOICES["es"][0], server_default=VOICES["es"][0])
    voice_en: Mapped[str] = mapped_column(String(24), nullable=False, default=VOICES["en"][0], server_default=VOICES["en"][0])
    voice_speed: Mapped[float] = mapped_column(Float, nullable=False, default=DEFAULT_SPEED, server_default=str(DEFAULT_SPEED))
    # Who transcribes and speaks: "local" or an outside service (telegram/remote.py).
    transcriber: Mapped[str] = mapped_column(String(12), nullable=False, default="local", server_default="local")
    speaker: Mapped[str] = mapped_column(String(12), nullable=False, default="local", server_default="local")
    groq_key_encrypted: Mapped[str | None] = mapped_column(Text)
    transcription_model: Mapped[str] = mapped_column(String(100), nullable=False, default="", server_default="")
    # The service's speech model; empty for its default, which uses the voices above.
    speech_model: Mapped[str] = mapped_column(String(100), nullable=False, default="", server_default="")
    speech_voice_es: Mapped[str] = mapped_column(String(100), nullable=False, default="", server_default="")
    speech_voice_en: Mapped[str] = mapped_column(String(100), nullable=False, default="", server_default="")
