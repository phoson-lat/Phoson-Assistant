"""Voice notes, transcribed on this server with Whisper (faster-whisper).

The audio stays here unless the user picks an outside service (remote.py). The model is downloaded once, on the first voice note,
into PHOSON_MODELS_DIR; PHOSON_WHISPER_MODEL picks its size (tiny, base, small, medium).
"""
from __future__ import annotations

import io
import os
import threading
from pathlib import Path

DEFAULT_MODEL = "small"
MAX_SECONDS = 5 * 60

_lock = threading.Lock()
_model = None


class TooLong(ValueError):
    """The audio itself is over the limit, whatever its sender declared."""


def _load():
    # Imported here: only the Telegram service needs it, and it is heavy.
    from faster_whisper import WhisperModel
    return WhisperModel(os.getenv("PHOSON_WHISPER_MODEL") or DEFAULT_MODEL, device="cpu", compute_type="int8",
                        download_root=os.getenv("PHOSON_MODELS_DIR") or None)


def preload() -> None:
    """Load the model ahead of the first note, if it was downloaded before; never downloads."""
    global _model
    name = os.getenv("PHOSON_WHISPER_MODEL") or DEFAULT_MODEL
    folder = os.getenv("PHOSON_MODELS_DIR")
    if folder and (Path(folder) / f"models--Systran--faster-whisper-{name}").exists():
        with _lock:
            if _model is None:
                _model = _load()


def check_length(data: bytes) -> None:
    """Raise TooLong from the audio itself, without transcribing it."""
    from faster_whisper.audio import decode_audio

    if len(decode_audio(io.BytesIO(data), sampling_rate=16000)) > MAX_SECONDS * 16000:
        raise TooLong


def transcribe(data: bytes) -> tuple[str, str]:
    """(what was said, its language code); the text is empty when there is no speech."""
    global _model
    # One at a time: the model already uses every core it can.
    with _lock:
        if _model is None:
            _model = _load()
        # The words are only worked out as the segments are read; the length is known at once.
        # One candidate instead of five: noticeably faster on small servers, for the same words.
        segments, info = _model.transcribe(io.BytesIO(data), vad_filter=True, beam_size=1)
        if info.duration > MAX_SECONDS:
            raise TooLong
        return " ".join(segment.text.strip() for segment in segments).strip(), info.language
