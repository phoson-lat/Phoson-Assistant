from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, Float, ForeignKey, Integer, PrimaryKeyConstraint, String, Text, func, true
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class TelegramBot(Base):
    """The user's own Telegram bot, from BotFather, and the private chat linked to it.

    The token is encrypted with PHOSON_CREDENTIAL_KEY, like provider API keys. Only the
    linked chat talks to the user's agents; everyone else is turned away.
    """
    __tablename__ = "telegram_bots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True)
    bot_id: Mapped[int] = mapped_column(BigInteger, nullable=False, unique=True)
    username: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    token_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    # The linked private chat; its id is also the Telegram user's id.
    chat_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    chat_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    linked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # A one-time code sent as /start <code>: only its digest is kept.
    link_code_digest: Mapped[str | None] = mapped_column(String(64), nullable=True)
    link_code_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The conversation Telegram messages go to; /new starts another.
    conversation_id: Mapped[int | None] = mapped_column(ForeignKey("conversations.id", ondelete="SET NULL"), nullable=True)
    # The next update to ask Telegram for, so a restart does not handle one twice.
    update_offset: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # Voice: whether notes are understood, when replies are spoken, and with which voices.
    voice_input: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    voice_replies: Mapped[str] = mapped_column(String(12), nullable=False, default="when_spoken", server_default="when_spoken")
    voice_es: Mapped[str] = mapped_column(String(24), nullable=False, default="F1", server_default="F1")
    voice_en: Mapped[str] = mapped_column(String(24), nullable=False, default="af_heart", server_default="af_heart")
    voice_speed: Mapped[float] = mapped_column(Float, nullable=False, default=1.15, server_default="1.15")
    # Who transcribes and speaks: "local" or an outside service (telegram/remote.py).
    transcriber: Mapped[str] = mapped_column(String(12), nullable=False, default="local", server_default="local")
    speaker: Mapped[str] = mapped_column(String(12), nullable=False, default="local", server_default="local")
    groq_key_encrypted: Mapped[str | None] = mapped_column(Text)
    transcription_model: Mapped[str] = mapped_column(String(100), nullable=False, default="", server_default="")
    # When the listener last heard from Telegram for this bot.
    polled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class TelegramDelivery(Base):
    """Something already sent to the linked chat (a reply, a notice), so it is sent once.

    The key names what was sent, such as "reply:<worker task id>".
    """
    __tablename__ = "telegram_deliveries"
    __table_args__ = (PrimaryKeyConstraint("bot_id", "key"),)

    bot_id: Mapped[int] = mapped_column(ForeignKey("telegram_bots.id", ondelete="CASCADE"), nullable=False)
    key: Mapped[str] = mapped_column(String(64), nullable=False)
    # The message it became, for approvals whose buttons are closed once decided.
    message_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
