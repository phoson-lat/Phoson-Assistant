"""Replies read aloud, synthesized on this server.

Spanish uses Supertonic 3 and English uses Kokoro. Their models are downloaded on first
use into PHOSON_MODELS_DIR (Supertonic reads SUPERTONIC_CACHE_DIR). Set PHOSON_TTS=off
to answer in text only, and PHOSON_TTS_VOICE_ES or PHOSON_TTS_VOICE_EN to change voices.
"""
from __future__ import annotations

import hashlib
import io
import os
import re
import tempfile
import threading
from pathlib import Path

import httpx

LANGUAGES = ("es", "en")
# About a minute and a half of speech; the text message has the rest.
MAX_CHARS = 1500

KOKORO_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
KOKORO_FILES = {
    "kokoro-v1.0.onnx": "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5",
    "voices-v1.0.bin": "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d",
}

_lock = threading.Lock()
_engines: dict[str, object] = {}


def speaks(language: str) -> bool:
    return language in LANGUAGES and (os.getenv("PHOSON_TTS") or "on").lower() != "off"


def speakable(text: str) -> str:
    """The reply as it would be said: without code, tables, addresses or Markdown marks."""
    text = re.sub(r"```.*?(```|$)", " ", text, flags=re.DOTALL)
    text = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("|"))
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"(?m)^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+", "", text)
    text = re.sub(r"[*`~]+|(?<!\w)_+|_+(?!\w)", "", text)
    text = re.sub(r"[ \t]+", " ", re.sub(r"\s*\n\s*", "\n", text)).strip()
    if len(text) <= MAX_CHARS:
        return text
    cut = text[:MAX_CHARS]
    end = max(cut.rfind(mark) for mark in (". ", "? ", "! ", ".\n", "?\n", "!\n"))
    return cut[:end + 1] if end > 0 else cut.rsplit(" ", 1)[0]


def _kokoro_file(name: str) -> str:
    """A Kokoro model file, downloaded once and checked against its known digest."""
    folder = Path(os.getenv("PHOSON_MODELS_DIR") or Path.home() / ".cache" / "phoson") / "kokoro"
    target = folder / name
    if target.exists():
        return str(target)
    folder.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as partial:
        try:
            with httpx.stream("GET", KOKORO_URL + name, follow_redirects=True, timeout=120) as response:
                response.raise_for_status()
                for chunk in response.iter_bytes():
                    digest.update(chunk)
                    partial.write(chunk)
            if digest.hexdigest() != KOKORO_FILES[name]:
                raise RuntimeError(f"{name} does not match its expected digest")
        except BaseException:
            Path(partial.name).unlink(missing_ok=True)
            raise
    os.replace(partial.name, target)
    return str(target)


def _spanish(text: str):
    """(samples, sample rate) from Supertonic."""
    if "es" not in _engines:
        from supertonic import TTS
        _engines["es"] = TTS(auto_download=True)
    engine = _engines["es"]
    style = engine.get_voice_style(voice_name=os.getenv("PHOSON_TTS_VOICE_ES") or "F1")
    samples, _ = engine.synthesize(text, voice_style=style, lang="es")
    return samples.reshape(-1), engine.sample_rate


def _english(text: str):
    """(samples, sample rate) from Kokoro."""
    if "en" not in _engines:
        from kokoro_onnx import Kokoro
        _engines["en"] = Kokoro(*(_kokoro_file(name) for name in KOKORO_FILES))
    voice = os.getenv("PHOSON_TTS_VOICE_EN") or "af_heart"
    return _engines["en"].create(text, voice=voice, lang="en-gb" if voice.startswith("b") else "en-us")


def _ogg_opus(samples, rate: int) -> bytes:
    """What Telegram plays as a voice note."""
    import av
    import numpy

    output = io.BytesIO()
    with av.open(output, mode="w", format="ogg") as container:
        stream = container.add_stream("libopus", rate=48000, layout="mono")
        resampler = av.AudioResampler(format="s16", layout="mono", rate=48000, frame_size=960)
        pcm = (numpy.clip(samples, -1.0, 1.0) * 32767).astype(numpy.int16).reshape(1, -1)
        frame = av.AudioFrame.from_ndarray(pcm, format="s16", layout="mono")
        frame.sample_rate = rate
        for part in [*resampler.resample(frame), *resampler.resample(None)]:
            container.mux(stream.encode(part))
        container.mux(stream.encode(None))
    return output.getvalue()


def synthesize(text: str, language: str) -> bytes | None:
    """The reply as a voice note; None when there is nothing to say aloud."""
    said = speakable(text)
    if not said or not speaks(language):
        return None
    with _lock:
        samples, rate = (_spanish if language == "es" else _english)(said)
    return _ogg_opus(samples, rate)
