"""Replies read aloud, synthesized on this server.

Spanish uses Supertonic 3 and English uses Kokoro. Their models are downloaded on first
use into PHOSON_MODELS_DIR (Supertonic reads SUPERTONIC_CACHE_DIR). Each user picks voices
and speed in the web app; PHOSON_TTS=off turns speech off for the whole installation.
"""
from __future__ import annotations

import hashlib
import io
import logging
import os
import re
import tempfile
import threading
from pathlib import Path

import httpx

from backend.telegram import remote
from backend.telegram.format import segments

logger = logging.getLogger(__name__)

LANGUAGES = ("es", "en")
# About a minute of speech. Longer replies are for reading: they are only written.
MAX_CHARS = 900
# Size of each piece read aloud in the web app.
PART_CHARS = 350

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
    text = "\n".join(part for part in segments(text) if isinstance(part, str))
    text = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("|"))
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"(?m)^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+", "", text)
    text = re.sub(r"[*`~]+|(?<!\w)_+|_+(?!\w)", "", text)
    return re.sub(r"[ \t]+", " ", re.sub(r"\s*\n\s*", "\n", text)).strip()


def worth_saying(text: str, said: str) -> bool:
    """Not when it is long, or mostly code, tables and addresses."""
    return bool(said) and len(said) <= MAX_CHARS and len(said) >= 0.4 * len(text.strip())


def language_of(*texts: str) -> str:
    """Spanish or English, for a reply to a written message: the first text that tells, else Spanish."""
    for text in texts:
        lower = text.lower()
        words = re.findall(r"[a-záéíóúüñ]+", lower)
        spanish = sum(word in _SPANISH for word in words) + len(re.findall(r"[áéíóúñ¿¡]", lower))
        english = sum(word in _ENGLISH for word in words)
        if spanish != english:
            return "es" if spanish > english else "en"
    return "es"


_SPANISH = frozenset("el la los las de que y en un una es por para con no se su al lo como tu te ya está hay "
                     "hola gracias listo vale claro sí buenos buenas dime quiero".split())
_ENGLISH = frozenset("the of and to in is it you that for on with this are was be have your i there "
                     "hello hi thanks thank done yes sure okay please good what".split())


def _kokoro_folder() -> Path:
    return Path(os.getenv("PHOSON_MODELS_DIR") or Path.home() / ".cache" / "phoson") / "kokoro"


def _kokoro_file(name: str) -> str:
    """A Kokoro model file, downloaded once and checked against its known digest."""
    folder = _kokoro_folder()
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


def _engine(language: str, download: bool = True):
    """The loaded engine for a language, loading (and the first time downloading) it."""
    if language not in _engines:
        if language == "es":
            from supertonic import TTS
            _engines["es"] = TTS(auto_download=download)
        else:
            from kokoro_onnx import Kokoro
            _engines["en"] = Kokoro(*(_kokoro_file(name) for name in KOKORO_FILES))
    return _engines[language]


def preload() -> None:
    """Load the engines already downloaded, so the first reply after a restart is not slower."""
    kokoro = all((_kokoro_folder() / name).exists() for name in KOKORO_FILES)
    for language in LANGUAGES:
        if not speaks(language) or (language == "en" and not kokoro):
            continue
        with _lock:
            try:
                # A half-downloaded model fails here and is fetched on first use instead.
                _engine(language, download=False)
            except Exception:  # noqa: BLE001 - not downloaded, or not completely
                continue


def _spanish(text: str, voice: str, speed: float):
    """(samples, sample rate) from Supertonic."""
    engine = _engine("es")
    style = engine.get_voice_style(voice_name=voice)
    samples, _ = engine.synthesize(text, voice_style=style, lang="es", speed=speed)
    return samples.reshape(-1), engine.sample_rate


def _english(text: str, voice: str, speed: float):
    """(samples, sample rate) from Kokoro."""
    return _engine("en").create(text, voice=voice, speed=speed, lang="en-gb" if voice.startswith("b") else "en-us")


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


def _remote_voice(language: str, voice: str) -> str:
    """The services speak with Kokoro: English voices are the same, Spanish ones follow the gender chosen."""
    if language == "en":
        return voice
    return "em_alex" if voice.startswith("M") else "ef_dora"


def parts(text: str, limit: int = PART_CHARS) -> list[str]:
    """A reply in pieces of whole sentences, so it starts playing before all of it is made."""
    said = speakable(text)
    out: list[str] = []
    for sentence in re.split(r"(?<=[.!?:;])\s+|\n+", said):
        while len(sentence) > limit:
            cut = sentence.rfind(" ", 0, limit)
            cut = cut if cut > 0 else limit
            out.append(sentence[:cut])
            sentence = sentence[cut:].strip()
        if not sentence:
            continue
        if out and len(out[-1]) + len(sentence) < limit:
            out[-1] = f"{out[-1]} {sentence}"
        else:
            out.append(sentence)
    return out


def render(said: str, language: str, voice: str, speed: float, service: remote.Service | None = None) -> bytes:
    """Speakable text as OGG/Opus, by the chosen service or on this server."""
    if service is not None:
        try:
            return _ogg_opus(*remote.speak(
                service, said, service.voices[language] if service.model else _remote_voice(language, voice), speed))
        except Exception as exc:  # noqa: BLE001
            logger.warning("%s could not make a voice reply (%s); using the local model", service.name, exc)
    with _lock:
        samples, rate = (_spanish if language == "es" else _english)(said, voice, speed)
    return _ogg_opus(samples, rate)


def synthesize(text: str, language: str, voice: str, speed: float,
               service: remote.Service | None = None) -> bytes | None:
    """The reply as a voice note; None when it is not worth saying aloud."""
    said = speakable(text)
    if not speaks(language) or not worth_saying(text, said):
        return None
    return render(said, language, voice, speed, service)
