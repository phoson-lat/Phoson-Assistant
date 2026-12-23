"""Voice notes: what is taken, and what the user is told when it is not."""
import sys
import unittest
from pathlib import Path
import httpx
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.telegram import files, remote, speech, voice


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

    def test_long_or_mostly_code_replies_are_only_written(self):
        table = "Name | State\n--- | ---\nAPI | Ready"
        self.assertEqual(speech.speakable(table), "")
        long = "One sentence. " * 100
        self.assertFalse(speech.worth_saying(long, speech.speakable(long)))
        code = "Here:\n```\n" + "x = 1\n" * 40 + "```"
        self.assertFalse(speech.worth_saying(code, speech.speakable(code)))
        self.assertTrue(speech.worth_saying("All green.", "All green."))

    def test_the_language_of_a_written_reply(self):
        self.assertEqual(speech.language_of("Ya está listo el reporte para la junta."), "es")
        self.assertEqual(speech.language_of("The build is green and you have no reviews."), "en")
        self.assertEqual(speech.language_of("Hola"), "es")
        self.assertEqual(speech.language_of("OK: 42", "what is the count?"), "en")
        self.assertEqual(speech.language_of("42", ""), "es")

    def test_other_languages_and_the_off_switch_stay_silent(self):
        self.assertIsNone(speech.synthesize("Bonjour", "fr", "F1", 1.0))
        with patch.dict("os.environ", {"PHOSON_TTS": "off"}):
            self.assertFalse(speech.speaks("es"))


class OutsideServiceTests(unittest.TestCase):
    def test_transcription_asks_the_service_and_reads_the_language(self):
        reply = httpx.Response(200, json={"text": " Hola ", "language": "Spanish"}, request=httpx.Request("POST", "https://x"))
        with patch.object(remote.httpx, "post", return_value=reply) as post:
            self.assertEqual(remote.transcribe(remote.Service("groq", "k"), b"ogg"), ("Hola", "es"))
        self.assertEqual(post.call_args.args[0], "https://api.groq.com/openai/v1/audio/transcriptions")
        self.assertEqual(post.call_args.kwargs["data"]["model"], "whisper-large-v3-turbo")

    def test_a_reply_without_a_transcript_is_a_failure(self):
        reply = httpx.Response(200, json={"text": None}, request=httpx.Request("POST", "https://x"))
        with patch.object(remote.httpx, "post", return_value=reply), self.assertRaises(ValueError):
            remote.transcribe(remote.Service("groq", "k"), b"ogg")

    def test_audio_longer_than_allowed_never_leaves_the_server(self):
        with patch.object(files.voice, "check_length", side_effect=files.voice.TooLong), \
                patch.object(remote, "transcribe") as sent, self.assertRaises(files.voice.TooLong):
            files.transcribe_audio(b"x", remote.Service("groq", "k"))
        sent.assert_not_called()

    def test_parts_keep_whole_sentences(self):
        pieces = speech.parts("One sentence here. " * 40, limit=100)
        self.assertTrue(all(len(piece) <= 100 and piece.endswith(".") for piece in pieces))
        self.assertEqual(" ".join(pieces), ("One sentence here. " * 40).strip())

    def test_this_server_takes_over_when_the_service_fails(self):
        service = remote.Service("openrouter", "secret")
        self.assertNotIn("secret", repr(service))
        with patch.object(remote, "transcribe", side_effect=RuntimeError("down")), \
                patch.object(files.voice, "check_length"), \
                patch.object(files.voice, "transcribe", return_value=("hi", "en")):
            self.assertEqual(files.transcribe_audio(b"x", service), ("hi", "en", "this server"))
        with patch.object(remote, "speak", side_effect=RuntimeError("down")), \
                patch.object(speech, "_spanish", return_value=([0.0], 24000)) as local, \
                patch.object(speech, "_ogg_opus", return_value=b"ogg"):
            self.assertEqual(speech.synthesize("Listo.", "es", "M1", 1.2, service), b"ogg")
        local.assert_called_once_with("Listo.", "M1", 1.2)

    def test_the_service_speaks_spanish_with_the_gender_chosen(self):
        with patch.object(remote, "speak", return_value=([0.0], 24000)) as speak, \
                patch.object(speech, "_ogg_opus", return_value=b"ogg"):
            speech.synthesize("Listo.", "es", "M3", 1.2, remote.Service("openrouter", "k"))
        self.assertEqual(speak.call_args.args[2], "em_alex")


if __name__ == "__main__":
    unittest.main()
