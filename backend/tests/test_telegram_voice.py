"""Voice notes: what is taken, and what the user is told when it is not."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.telegram import files, speech, voice


class Api:
    def download(self, file_id, limit):
        return b"audio"


def note(**extra):
    return {"voice": {"file_id": "v", "duration": 3, **extra}}


class VoiceNoteTests(unittest.TestCase):
    def test_the_words_are_the_result(self):
        with patch.object(voice, "transcribe", return_value=("hola", "es")):
            self.assertEqual(files.hear(Api(), note()), files.Transcript("hola", "es"))

    def test_silence_failures_and_long_notes_are_explained(self):
        with patch.object(voice, "transcribe", return_value=("", "es")):
            self.assertIn("any words", files.hear(Api(), note()).reason)
        with patch.object(voice, "transcribe", side_effect=RuntimeError("no model")), self.assertLogs(files.logger):
            self.assertIn("could not transcribe", files.hear(Api(), note()).reason)
        self.assertIn("longer than", files.hear(Api(), note(duration=voice.MAX_SECONDS + 1)).reason)
        # A short declared length does not get a long recording through.
        with patch.object(voice, "transcribe", side_effect=voice.TooLong):
            self.assertIn("longer than", files.hear(Api(), note(duration=1)).reason)


class SpokenReplyTests(unittest.TestCase):
    def test_only_what_can_be_said_is_read(self):
        reply = "## Status\n- **Build** failed in `api_server`: [log](https://x.test/1)\n```sh\nmake\n```\n| a | b |\nSee https://x.test"
        self.assertEqual(speech.speakable(reply), "Status\nBuild failed in api_server: log\nSee")
        long = speech.speakable("One sentence. " * 300)
        self.assertLessEqual(len(long), speech.MAX_CHARS)
        self.assertTrue(long.endswith("."))

    def test_other_languages_and_the_off_switch_stay_silent(self):
        self.assertIsNone(speech.synthesize("Bonjour", "fr"))
        with patch.dict("os.environ", {"PHOSON_TTS": "off"}):
            self.assertFalse(speech.speaks("es"))


if __name__ == "__main__":
    unittest.main()
