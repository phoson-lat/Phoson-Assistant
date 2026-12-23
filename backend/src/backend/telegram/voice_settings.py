"""What a user can choose about voice, shared by the web app, the agent tool and delivery."""
from __future__ import annotations

# When replies are also sent as a voice note.
REPLY_MODES = ("never", "when_spoken", "always")
VOICES = {
    "es": ("F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"),
    "en": ("af_heart", "af_bella", "am_michael", "am_puck", "bf_emma", "bm_george"),
}
MIN_SPEED, MAX_SPEED = 0.8, 1.6
DEFAULT_SPEED = 1.15


def settings_of(session, user_id: int):
    """The user's settings; the defaults when they chose nothing. Not saved by reading."""
    from backend.models.voice import VoiceSettings

    return session.get(VoiceSettings, user_id) or VoiceSettings(
        user_id=user_id, voice_input=True, voice_replies="when_spoken", voice_es=VOICES["es"][0],
        voice_en=VOICES["en"][0], voice_speed=DEFAULT_SPEED, transcriber="local", speaker="local",
        transcription_model="", speech_model="", speech_voice_es="", speech_voice_en="")


def settings_to_change(session, user_id: int):
    """The user's row, created if needed and locked until the transaction ends."""
    from sqlalchemy.dialects.postgresql import insert

    from backend.models.voice import VoiceSettings

    session.execute(insert(VoiceSettings).values(user_id=user_id).on_conflict_do_nothing())
    return session.get(VoiceSettings, user_id, with_for_update=True, populate_existing=True)
