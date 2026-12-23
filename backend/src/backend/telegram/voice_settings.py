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
