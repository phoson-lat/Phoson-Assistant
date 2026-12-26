"""PostgreSQL integration tests for connecting a Telegram bot and linking a chat."""
import json
import os
import secrets
import threading
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.agent import Agent
from backend.models.attachment import MessageAttachment
from backend.models.approval import Approval
from backend.models.conversation import Conversation, Message
from backend.models.delegated_task import DelegatedTask
from backend.models.proactivity import Proactivity
from backend.models.telegram import TelegramBot, TelegramDelivery
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent
from backend.models.voice import VoiceSettings
from backend.models.user import Base, User
from backend.telegram.client import TelegramError
from backend.telegram import linking

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
KEY = {"PHOSON_CREDENTIAL_KEY": "wbB612oAQkMjWv79UsUVdg_ez9k5FHxlylnVTt1zcHs="}
TOKEN = "123456789:AAH" + "x" * 32
OTHER_TOKEN = "987654321:BBH" + "y" * 32


class FakeApi:
    """Stands in for BotApi: answers getMe per token and records what is sent."""
    bots = {TOKEN: {"id": 111, "is_bot": True, "username": "phoson_test_bot", "first_name": "Phoson"},
            OTHER_TOKEN: {"id": 222, "is_bot": True, "username": "other_bot", "first_name": "Other"}}
    sent: list = []
    markups: list = []
    updates: list = []

    def __init__(self, token):
        self.token = token

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        pass

    def close(self):
        pass

    def get_me(self):
        if self.token not in self.bots:
            raise TelegramError(401, "Unauthorized")
        return self.bots[self.token]

    def delete_webhook(self):
        pass

    def get_updates(self, offset, timeout=25):
        return [update for update in self.updates if update["update_id"] >= offset]

    def send_message(self, chat_id, text, reply_markup=None, parse_mode=None):
        self.sent.append((chat_id, text))
        self.markups.append(reply_markup)
        return {"message_id": 500 + len(self.sent)}

    def edit_message_text(self, chat_id, message_id, text, reply_markup=None, parse_mode=None):
        self.sent.append((chat_id, f"<edit {message_id}>{text}"))

    def send_photo(self, chat_id, filename, data, mime_type, caption=None):
        self.sent.append((chat_id, f"<photo {filename} {len(data)}>"))

    def send_document(self, chat_id, filename, data, mime_type, caption=None):
        self.sent.append((chat_id, f"<document {filename} {len(data)}>"))

    def download(self, file_id, max_bytes):
        return f"data of {file_id}".encode()

    def answer_callback_query(self, callback_query_id, text=None):
        self.sent.append((0, f"<toast>{text}"))

    def send_chat_action(self, chat_id, action="typing"):
        self.sent.append((chat_id, f"<{action}>"))

    def send_voice(self, chat_id, data):
        self.sent.append((chat_id, "<voice>"))


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
@patch.dict("os.environ", KEY)
class PostgreSQLTelegramTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "telegram_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        from backend.main import app
        from backend.api import telegram as telegram_api
        from backend.api.auth import current_user
        from backend.schemas.auth import CurrentUser
        cls.engine = create_engine(url, pool_pre_ping=True, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        cls.module, cls.app, cls.current_user, cls.user_schema = telegram_api, app, staticmethod(current_user), CurrentUser
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        with self.sessions.begin() as session:
            for model in (TelegramDelivery, TelegramBot, Proactivity, Approval, MessageAttachment, WorkerTaskEvent, WorkerTask, DelegatedTask, Message, Conversation, Agent, User):
                session.execute(delete(model))
            users = [User(display_name=name, email=f"{secrets.token_hex(6)}@example.org", password_hash="x") for name in ("Owner", "Other")]
            session.add_all(users)
            session.flush()
            self.user_id, self.other_id = users[0].id, users[1].id
        self.act_as(self.user_id)
        self.addCleanup(self.app.dependency_overrides.pop, self.current_user, None)
        FakeApi.sent, FakeApi.updates, FakeApi.markups = [], [], []
        import tempfile
        self.storage = tempfile.TemporaryDirectory()
        self.addCleanup(self.storage.cleanup)
        storage = patch.dict("os.environ", {"ATTACHMENT_STORAGE_PATH": self.storage.name})
        storage.start()
        self.addCleanup(storage.stop)
        from backend.api import voice as voice_api
        patches = [patch.object(voice_api, "SessionLocal", self.sessions), patch.object(self.module, "SessionLocal", self.sessions), patch.object(self.module, "bot_api", FakeApi)]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def act_as(self, user_id):
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=user_id, display_name="User", email="telegram@example.org", is_admin=True)

    def test_connecting_checks_the_token_and_keeps_it_encrypted(self):
        self.assertEqual(self.client.get("/telegram").json(), {"bot": None, "chat": None, "listening": False})
        self.assertEqual(self.client.put("/telegram/bot", json={"token": "nope"}).status_code, 422)
        self.assertEqual(self.client.put("/telegram/bot", json={"token": "555555555:CCH" + "z" * 32}).status_code, 400)
        connected = self.client.put("/telegram/bot", json={"token": TOKEN})
        self.assertEqual(connected.status_code, 200, connected.text)
        self.assertEqual(connected.json()["bot"], {"username": "phoson_test_bot", "name": "Phoson", "url": "https://t.me/phoson_test_bot"})
        self.assertNotIn(TOKEN, connected.text)
        with self.sessions() as session:
            stored = session.query(TelegramBot).one()
            self.assertNotIn(TOKEN, stored.token_encrypted)
        # Another account cannot take the same bot.
        self.act_as(self.other_id)
        self.assertEqual(self.client.put("/telegram/bot", json={"token": TOKEN}).status_code, 409)

    def test_linking_a_chat_through_the_listener(self):
        from backend.telegram.listener import BotListener
        self.assertEqual(self.client.post("/telegram/link").status_code, 404)
        self.client.put("/telegram/bot", json={"token": TOKEN})
        link = self.client.post("/telegram/link").json()
        parts = urlsplit(link["url"])
        self.assertEqual((parts.netloc, parts.path), ("t.me", "/phoson_test_bot"))
        code = parts.query.removeprefix("start=")

        FakeApi.updates = [
            {"update_id": 10, "message": {"chat": {"id": 7, "type": "private"}, "from": {"id": 7, "first_name": "Eve"}, "text": "hi"}},
            {"update_id": 11, "message": {"chat": {"id": 42, "type": "private"}, "from": {"id": 42, "first_name": "Ada"}, "text": f"/start {code}"}},
        ]
        with self.sessions() as session:
            row_id = session.query(TelegramBot.id).scalar()
        listener = BotListener(row_id, api_factory=FakeApi, sessions=self.sessions)
        self.assertTrue(listener.poll_once(timeout=0))
        self.assertEqual(FakeApi.sent, [(7, linking.PRIVATE_BOT), (42, linking.LINKED)])
        status = self.client.get("/telegram").json()
        self.assertEqual(status["chat"]["name"], "Ada")
        self.assertTrue(status["listening"])
        # The offset moved past both updates: polling again handles nothing twice.
        FakeApi.sent = []
        self.assertTrue(listener.poll_once(timeout=0))
        self.assertEqual(FakeApi.sent, [])

        self.assertIsNone(self.client.delete("/telegram/link").json()["chat"])
        self.assertEqual(self.client.delete("/telegram").status_code, 204)
        self.assertFalse(listener.poll_once(timeout=0))

    def test_switching_bots_drops_the_old_link(self):
        self.client.put("/telegram/bot", json={"token": TOKEN})
        with self.sessions.begin() as session:
            bot = session.query(TelegramBot).one()
            bot.chat_id, bot.chat_name, bot.linked_at = 42, "Ada", datetime.now(UTC)
            bot.polled_at = datetime.now(UTC) - timedelta(minutes=5)
        self.assertFalse(self.client.get("/telegram").json()["listening"])
        self.assertIsNotNone(self.client.put("/telegram/bot", json={"token": TOKEN}).json()["chat"])
        switched = self.client.put("/telegram/bot", json={"token": OTHER_TOKEN}).json()
        self.assertEqual(switched["bot"]["username"], "other_bot")
        self.assertIsNone(switched["chat"])


    def linked_bot(self) -> int:
        self.client.put("/telegram/bot", json={"token": TOKEN})
        with self.sessions.begin() as session:
            bot = session.query(TelegramBot).one()
            bot.chat_id, bot.chat_name, bot.linked_at = 42, "Ada", datetime.now(UTC) - timedelta(minutes=1)
            return bot.id

    def say(self, row_id, update_id, text):
        from backend.telegram.listener import process_update
        update = {"update_id": update_id, "message": {"chat": {"id": 42, "type": "private"}, "from": {"id": 42}, "text": text}}
        return [reply.text for reply in process_update(row_id, update, sessions=self.sessions)]

    def test_messages_from_the_linked_chat_go_to_the_agent_in_one_conversation(self):
        from backend.telegram import chat
        row_id = self.linked_bot()
        self.assertEqual(self.say(row_id, 1, "Check my open pull requests"), [])
        self.assertEqual(self.say(row_id, 2, "and the failing build"), [])
        with self.sessions() as session:
            tasks = session.query(WorkerTask).order_by(WorkerTask.id).all()
            self.assertEqual([task.payload for task in tasks], [{"channel": "telegram"}] * 2)
            self.assertEqual(len({task.conversation_id for task in tasks}), 1)
            conversation = session.get(Conversation, tasks[0].conversation_id)
            self.assertEqual((conversation.user_id, conversation.title), (self.user_id, "Telegram · Check my open pull requests"))
            first = tasks[0].conversation_id
        # /new starts another conversation; the web app shows both.
        self.assertEqual(self.say(row_id, 3, "/new"), [chat.NEW_CONVERSATION])
        self.say(row_id, 4, "Hello again")
        with self.sessions() as session:
            self.assertNotEqual(session.query(WorkerTask).order_by(WorkerTask.id.desc()).first().conversation_id, first)
        for update_id in range(5, 9):
            self.say(row_id, update_id, f"more {update_id}")
        self.assertEqual(self.say(row_id, 9, "one too many"), [chat.BUSY])
        self.assertEqual(self.say(row_id, 10, "/start"), [chat.GREETING])

    def test_a_voice_note_is_a_message_and_is_shown_back(self):
        from backend.telegram.files import Transcript
        from backend.telegram.listener import process_update
        row_id = self.linked_bot()
        update = {"update_id": 1, "message": {"chat": {"id": 42, "type": "private"}, "from": {"id": 42},
                                              "voice": {"file_id": "v", "duration": 3}}}
        replies = process_update(row_id, update, sessions=self.sessions, files=[Transcript("/new deploy it")])
        # Spoken words are never a command.
        self.assertEqual([reply.text for reply in replies], ["🎤 /new deploy it"])
        with self.sessions() as session:
            self.assertEqual(session.query(Message).one().content, "🎤 /new deploy it")

    def test_a_written_caption_is_kept_and_a_long_transcript_is_shown_whole(self):
        from backend.telegram.files import Transcript
        from backend.telegram.listener import process_update
        row_id = self.linked_bot()
        update = {"update_id": 1, "message": {"chat": {"id": 42, "type": "private"}, "from": {"id": 42},
                                              "voice": {"file_id": "v"}, "caption": "About the API"}}
        spoken = "word " * 1500
        replies = process_update(row_id, update, sessions=self.sessions, files=[Transcript(spoken)])
        self.assertEqual("".join(reply.text for reply in replies), f"🎤 {spoken}")
        self.assertTrue(all(len(reply.text) <= 4000 for reply in replies))
        with self.sessions() as session:
            self.assertEqual(session.query(Message).one().content, f"🎤 {spoken}\n\nAbout the API")

    def test_voice_settings_from_the_web_the_agent_and_the_chat(self):
        from backend.telegram.delivery import spoken_as
        from backend.telegram.tool import voice_replies_tool
        self.assertEqual(self.client.get("/voice/settings").json(),
                         {"input": True, "replies": "when_spoken", "voice_es": "F1", "voice_en": "af_heart", "speed": 1.15,
                          "transcriber": "local", "speaker": "local", "openrouter": False, "groq_key": False, "transcription_model": "",
                          "speech_model": "", "speech_voice_es": "", "speech_voice_en": ""})
        unchosen = {"transcriber": "local", "speaker": "local", "openrouter": False, "groq_key": False, "transcription_model": "",
                    "speech_model": "", "speech_voice_es": "", "speech_voice_en": ""}
        chosen = {"input": False, "replies": "always", "voice_es": "M2", "voice_en": "bm_george", "speed": 1.4}
        self.assertEqual(self.client.patch("/voice/settings", json=chosen).json(), {**chosen, **unchosen})
        # One setting at a time: the others stay as they are now.
        self.assertEqual(self.client.patch("/voice/settings", json={"voice_es": "F3"}).json(), {**chosen, **unchosen, "voice_es": "F3"})
        self.client.patch("/voice/settings", json={"voice_es": "M2"})
        self.assertEqual(self.client.patch("/voice/settings", json={"voice_es": "zz"}).status_code, 422)
        self.assertEqual(self.client.patch("/voice/settings", json={"speed": 9}).status_code, 422)
        written = WorkerTask(status="done", payload={"channel": "telegram"})
        with self.sessions() as session:
            settings = session.get(VoiceSettings, self.user_id)
            self.assertEqual(spoken_as(settings, written, "Ya está el reporte."), ("es", "M2", 1.4, None))
        self.assertIsNone(voice_replies_tool(self.user_id, self.sessions))
        self.linked_bot()
        tool = voice_replies_tool(self.user_id, self.sessions)
        self.assertIn("never", tool.handler({"replies": "never", "speed": 1.2}))
        with self.sessions() as session:
            settings = session.get(VoiceSettings, self.user_id)
            self.assertEqual((settings.voice_replies, settings.voice_speed), ("never", 1.2))
            self.assertEqual(spoken_as(settings, written, "Ya está."), ())
        with self.assertRaises(ValueError):
            tool.handler({"speed": 5})
        # A run that still holds the tool cannot use it once the bot is gone.
        with self.sessions.begin() as session:
            session.execute(delete(TelegramBot))
        with self.assertRaises(ValueError):
            tool.handler({"speed": 1.4})

    def test_outside_services_are_chosen_only_with_a_key(self):
        from cryptography.fernet import Fernet
        from backend.models.provider_connection import ProviderConnection
        from backend.telegram import remote
        patch_voice = lambda body: self.client.patch("/voice/settings", json=body)
        self.assertEqual(patch_voice({"transcriber": "groq"}).status_code, 400)
        self.assertEqual(patch_voice({"speaker": "openrouter"}).status_code, 400)
        self.assertEqual(patch_voice({"speaker": "groq"}).status_code, 422)
        with patch.object(remote, "key_works", return_value=False):
            self.assertEqual(patch_voice({"groq_key": "gsk_bad", "transcriber": "groq"}).status_code, 400)
        with patch.object(remote, "key_works", return_value=True):
            saved = patch_voice({"groq_key": "gsk_good", "transcriber": "groq"})
        self.assertNotIn("gsk_good", saved.text)
        self.assertEqual((saved.json()["transcriber"], saved.json()["groq_key"]), ("groq", True))
        with self.sessions() as session:
            settings = session.get(VoiceSettings, self.user_id)
            self.assertNotIn("gsk_good", settings.groq_key_encrypted)
            self.assertEqual(remote.service_for(session, settings, "groq"), remote.Service("groq", "gsk_good"))
        removed = patch_voice({"groq_key": ""}).json()
        self.assertEqual((removed["transcriber"], removed["groq_key"]), ("local", False))
        key = Fernet(os.environ["PHOSON_CREDENTIAL_KEY"].encode())
        with self.sessions.begin() as session:
            session.add(ProviderConnection(user_id=self.user_id, name="OpenRouter", provider="openrouter",
                                           base_url="https://openrouter.ai/api/v1",
                                           encrypted_api_key=key.encrypt(b"sk-or-test").decode()))
        chosen = patch_voice({"transcriber": "openrouter", "speaker": "openrouter"}).json()
        self.assertEqual((chosen["openrouter"], chosen["speaker"]), (True, "openrouter"))
        with self.sessions() as session:
            settings = session.get(VoiceSettings, self.user_id)
            self.assertEqual(remote.service_for(session, settings, settings.speaker).key, "sk-or-test")
        with patch.object(remote, "transcription_models", return_value=["openai/gpt-transcribe"]):
            listed = self.client.get("/voice/models", params={"provider": "openrouter"})
        self.assertEqual(listed.json(), ["openai/gpt-transcribe"])
        self.assertEqual(patch_voice({"transcription_model": "openai/gpt-transcribe"}).json()["transcription_model"],
                         "openai/gpt-transcribe")
        self.assertEqual(patch_voice({"transcription_model": "bad model"}).status_code, 422)
        self.assertEqual(patch_voice({"transcriber": "local"}).json()["transcription_model"], "")
        models = {"acme/tts": remote.SpeechModel("acme/tts", ("ana-en", "eva-es"), "mp3"),
                  remote.SPEECH_MODEL: remote.SpeechModel(remote.SPEECH_MODEL, ("af_heart",), "mp3")}
        with patch.object(remote, "speech_models", return_value=models):
            listed = self.client.get("/voice/speech-models").json()
            self.assertEqual(listed, [{"id": "acme/tts", "voices": ["ana-en", "eva-es"]}])
            self.assertEqual(patch_voice({"speech_model": "acme/none"}).status_code, 400)
            picked = patch_voice({"speech_model": "acme/tts"}).json()
            self.assertEqual((picked["speech_voice_es"], picked["speech_voice_en"]), ("eva-es", "ana-en"))
            self.assertEqual(patch_voice({"speech_voice_es": "nobody"}).status_code, 400)
            self.assertEqual(patch_voice({"speech_voice_es": "ana-en"}).json()["speech_voice_es"], "ana-en")
            with self.sessions() as session:
                speaker = remote.speaker_of(session, session.get(VoiceSettings, self.user_id))
            self.assertEqual((speaker.model, speaker.voices), ("acme/tts", {"es": "ana-en", "en": "ana-en"}))
        default = patch_voice({"speech_model": ""}).json()
        self.assertEqual((default["speech_model"], default["speech_voice_es"]), ("", ""))

    def test_dictating_and_reading_aloud_in_the_web_app(self):
        from backend.api import voice as voice_api
        from backend.telegram import files, remote, speech
        with patch.object(voice_api, "SessionLocal", self.sessions), \
                patch.object(files.voice, "transcribe", return_value=("status?", "en")):
            heard = self.client.post("/voice/transcribe", files={"file": ("voice.webm", b"audio", "audio/webm")})
            self.assertEqual(heard.json(), {"text": "status?", "language": "en"})
            self.assertEqual(self.client.post("/voice/transcribe", files={"file": ("voice.webm", b"", "audio/webm")}).status_code, 400)
            long = "The build is green. " * 60
            with patch.object(speech, "render", return_value=b"ogg") as render:
                spoken = self.client.post("/voice/speak", json={"text": long, "part": 1})
            self.assertEqual((spoken.content, spoken.headers["content-type"]), (b"ogg", "audio/ogg"))
            self.assertGreater(int(spoken.headers["x-voice-parts"]), 2)
            self.assertEqual(render.call_args.args[1:], ("en", "af_heart", 1.15, None))
            self.assertEqual(self.client.post("/voice/speak", json={"text": "```\nx\n```"}).status_code, 204)
        # Dictation uses the service and model chosen.
        with self.sessions.begin() as session:
            session.add(VoiceSettings(user_id=self.user_id, transcriber="groq", transcription_model="whisper-large-v3"))
        service = remote.Service("groq", "k", "whisper-large-v3")
        with patch.object(remote, "service_for", return_value=service) as chosen, \
                patch.object(files, "transcribe_audio", return_value=("hola", "es", "groq")):
            self.client.post("/voice/transcribe", files={"file": ("voice.webm", b"audio", "audio/webm")})
        self.assertEqual(chosen.call_args.args[2:], ("groq", "whisper-large-v3"))

    def test_a_background_check_speaks_only_when_it_has_something(self):
        from backend import proactivity, worker
        from backend.api import proactivity as proactivity_api
        from backend.tasks.service import enqueue_message
        from backend.telegram.delivery import proactive_notes
        row_id = self.linked_bot()
        noon = datetime(2030, 5, 6, 12, 0, tzinfo=UTC)
        with patch.object(proactivity_api, "SessionLocal", self.sessions):
            self.assertFalse(self.client.get("/proactivity").json()["enabled"])
            self.assertEqual(self.client.put("/proactivity", json={"start_hour": 9, "end_hour": 9}).status_code, 422)
            saved = self.client.put("/proactivity", json={"enabled": True, "watch": "Broken builds"}).json()
        self.assertEqual((saved["enabled"], saved["telegram"], saved["interval_minutes"]), (True, True, 30))
        # Outside the active hours nothing runs, and it is asked again later.
        self.assertEqual(proactivity.enqueue_due_checks(self.sessions, noon.replace(hour=3)), 0)
        self.assertEqual(proactivity.enqueue_due_checks(self.sessions, noon.replace(hour=3, minute=10)), 0)
        self.assertEqual(proactivity.enqueue_due_checks(self.sessions, noon), 1)
        with self.sessions.begin() as session:
            record = session.get(Proactivity, self.user_id)
            check_conversation = record.conversation_id
            run = session.query(WorkerTask).one()
            run.claim_token, run.status = "t", "running"
            run_id = run.id
        with patch.object(worker, "SessionLocal", self.sessions):
            _, history = worker._history(run_id, "t")
            self.assertEqual(len(history), 1)
            self.assertIn("Broken builds", history[0]["content"])
            self.assertTrue(worker._complete(run_id, "t", check_conversation, "NOTHING."))
        with self.sessions() as session:
            self.assertEqual(proactive_notes(session, session.get(TelegramBot, row_id)), [])
        # Many quiet checks must not crowd out a later one.
        with self.sessions.begin() as session:
            for _ in range(25):
                _, quiet = enqueue_message(session, check_conversation, "check", {"trigger": "proactive"})
                quiet.status = "done"
                proactivity.publish(session, quiet, "NOTHING")
        # One that finds something reaches Telegram and the chat the user answers in.
        with self.sessions.begin() as session:
            session.get(Proactivity, self.user_id).next_check_at = None
        self.assertEqual(proactivity.enqueue_due_checks(self.sessions, noon + timedelta(hours=1)), 1)
        with self.sessions.begin() as session:
            run = session.query(WorkerTask).filter_by(status="queued").one()
            run.claim_token, run.status, run_id = "u", "running", run.id
        with patch.object(worker, "SessionLocal", self.sessions):
            worker._complete(run_id, "u", check_conversation, "The build on main is failing.")
        with self.sessions() as session:
            bot = session.get(TelegramBot, row_id)
            self.assertEqual([note.text for note in proactive_notes(session, bot)], ["The build on main is failing."])
            chat = session.query(Message).filter_by(conversation_id=bot.conversation_id).one()
            self.assertEqual((chat.role, chat.content), ("assistant", "The build on main is failing."))
        with patch.object(proactivity_api, "SessionLocal", self.sessions):
            self.assertEqual(self.client.post("/proactivity/check").status_code, 200)
            self.assertEqual(self.client.post("/proactivity/check").status_code, 409)
            # What a check never got to look at is given to the next one.
            from backend.models.event import EventRecord
            with self.sessions.begin() as session:
                session.query(WorkerTask).filter_by(status="queued").one().status = "done"
            with self.sessions.begin() as session:
                session.add(EventRecord(user_id=self.user_id, source="github", type="ci.failed", external_id="1",
                                        occurred_at=noon, title="Deploy broke", outcome="stored"))
            for _ in range(2):
                self.assertEqual(self.client.post("/proactivity/check").status_code, 200)
                with self.sessions.begin() as session:
                    run = session.query(WorkerTask).filter_by(status="queued").one()
                    self.assertIn("Deploy broke", session.get(Message, run.message_id).content)
                    run.status = "failed"

    def test_suggestions_are_offered_and_nothing_runs_until_accepted(self):
        from backend import proactivity, worker
        from backend.api import delegated_tasks as tasks_api
        from backend.api import suggestions as suggestions_api
        from backend.models.suggestion import Suggestion
        from backend.telegram.delivery import suggestion_notes
        from backend.telegram.listener import process_update
        row_id = self.linked_bot()
        noon = datetime(2030, 5, 6, 12, 0, tzinfo=UTC)
        with self.sessions.begin() as session:
            session.add(Proactivity(user_id=self.user_id, enabled=True, watch="Releases", start_hour=0, end_hour=24))
        self.assertEqual(proactivity.enqueue_due_checks(self.sessions, noon), 1)
        with self.sessions.begin() as session:
            self.assertEqual(session.get(Proactivity, self.user_id).next_check_at, noon + timedelta(minutes=5))
            run = session.query(WorkerTask).one()
            self.assertEqual(run.payload, {"trigger": "suggest"})
            run.claim_token, run.status, run_id = "s", "running", run.id
            conversation_id = run.conversation_id
        reply = json.dumps([{"title": "Summarise PRs", "kind": "action", "request": "Summarise my open PRs"},
                            {"title": "Daily review", "kind": "automation", "request": "Review", "cron": "0 8 * * *"}])
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertTrue(worker._complete(run_id, "s", conversation_id, reply))
        with self.sessions() as session:
            action, automation = session.query(Suggestion).order_by(Suggestion.id).all()
            self.assertEqual([item.key for item in suggestion_notes(session, session.get(TelegramBot, row_id))],
                             [f"suggestion:{action.id}", f"suggestion:{automation.id}"])
            self.assertEqual(session.query(WorkerTask).filter_by(status="queued").count(), 0)

        def press(update_id, data):
            process_update(row_id, {"update_id": update_id, "callback_query": {
                "id": str(update_id), "data": data, "from": {"id": 42},
                "message": {"message_id": 1, "chat": {"id": 42, "type": "private"}}}}, sessions=self.sessions)

        press(1, f"sg:{automation.id}:a")  # Saved in the web app, so it stays open.
        press(2, f"sg:{action.id}:a")
        press(3, f"sg:{action.id}:a")  # Pressing twice does not run it twice.
        with self.sessions() as session:
            run = session.query(WorkerTask).filter_by(status="queued").one()
            self.assertEqual(run.payload, {"channel": "telegram"})
            self.assertEqual(session.get(Message, run.message_id).content, "Summarise my open PRs")
        with patch.object(suggestions_api, "SessionLocal", self.sessions):
            self.assertEqual([item["title"] for item in self.client.get("/suggestions").json()["items"]], ["Daily review"])
            self.assertEqual(self.client.post(f"/suggestions/{action.id}/accept").status_code, 404)
            # An automation is accepted only by saving its task, and only once.
            self.assertEqual(self.client.post(f"/suggestions/{automation.id}/accept").status_code, 409)
            task = {"title": "Daily review", "instructions": "Review", "trigger_kind": "schedule", "schedule_cron": "0 8 * * *"}
            with patch.object(tasks_api, "SessionLocal", self.sessions):
                saved = self.client.post(f"/tasks?suggestion_id={automation.id}", json=task)
                self.assertEqual(saved.status_code, 201, saved.text)
                self.assertEqual(self.client.post(f"/tasks?suggestion_id={automation.id}", json=task).status_code, 409)
            self.assertEqual(self.client.get("/suggestions").json()["items"], [])

    def test_a_reply_to_a_voice_note_is_also_said(self):
        from backend.telegram import speech
        from backend.telegram.delivery import Deliverer
        from backend.telegram.files import Transcript
        from backend.telegram.listener import process_update
        row_id = self.linked_bot()
        update = {"update_id": 1, "message": {"chat": {"id": 42, "type": "private"}, "from": {"id": 42},
                                              "voice": {"file_id": "v"}}}
        process_update(row_id, update, sessions=self.sessions, files=[Transcript("status?", "en")])
        with self.sessions.begin() as session:
            task = session.query(WorkerTask).one()
            self.assertEqual(task.payload, {"channel": "telegram", "voice": "en", "aloud": True})
            task.claim_token = "t"
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            _, history = worker._history(task.id, "t")
        # Only the model is asked to be brief; the stored message stays as it was said.
        self.assertEqual(history[-1]["content"], f"🎤 status?\n\n{worker.ALOUD_NOTE}")
        with self.sessions.begin() as session:
            task = session.query(WorkerTask).one()
            task.status, task.attempts = "done", 1
            session.add(WorkerTaskEvent(worker_task_id=task.id, sequence=1, attempt=1, type="assistant.completed",
                                        data={"content": "All green."}))
        FakeApi.sent = []
        deliverer = Deliverer(api_factory=FakeApi, sessions=self.sessions)
        release = threading.Event()

        def slow(text, language, voice, speed, service):
            release.wait(10)
            return b"ogg"

        with patch.object(speech, "synthesize", side_effect=slow) as synthesize:
            deliverer.deliver_once()
            # Delivery goes on while the speech is still being made.
            deliverer.deliver_once()
            self.assertNotIn((42, "<voice>"), FakeApi.sent)
            release.set()
            deliverer.voices.shutdown(wait=True)
        synthesize.assert_called_once_with("All green.", "en", "af_heart", 1.15, None)
        self.assertEqual(FakeApi.sent, [(42, "All green."), (42, "<record_voice>"), (42, "<voice>")])

    def test_finished_runs_are_sent_back_once_and_failures_say_so(self):
        from backend.telegram.delivery import Deliverer
        row_id = self.linked_bot()
        self.say(row_id, 1, "Summarize")
        self.say(row_id, 2, "Then this")
        with self.sessions.begin() as session:
            done, failed = session.query(WorkerTask).order_by(WorkerTask.id).all()
            done.status, done.attempts = "running", 1
            failed.status, failed.attempts = "failed", 1
            session.add_all([
                WorkerTaskEvent(worker_task_id=failed.id, sequence=1, attempt=1, type="assistant.delta", data={"content": "Half"}),
                WorkerTaskEvent(worker_task_id=failed.id, sequence=2, attempt=1, type="task.failed", data={"reason": "error", "detail": "Model timed out"}),
            ])
            done_id = done.id
        deliverer = Deliverer(api_factory=FakeApi, sessions=self.sessions)
        deliverer.deliver_once()
        # The first run is still working: the chat shows typing, and the later failure waits for nothing.
        self.assertIn((42, "<typing>"), FakeApi.sent)
        self.assertIn((42, "Half\n\n⚠️ This reply failed: Model timed out"), FakeApi.sent)
        with self.sessions.begin() as session:
            done = session.get(WorkerTask, done_id)
            done.status = "done"
            session.add(WorkerTaskEvent(worker_task_id=done_id, sequence=1, attempt=1, type="assistant.completed",
                                        data={"content": "**Three** things changed."}))
        FakeApi.sent = []
        deliverer.deliver_once()
        self.assertEqual(FakeApi.sent, [(42, "<b>Three</b> things changed.")])
        FakeApi.sent = []
        deliverer.deliver_once()
        self.assertEqual(FakeApi.sent, [])


    def paused_run(self, tool_name: str, args: dict, *, task_title: str | None = None) -> tuple[int, int]:
        """A run waiting on an approval: in a delegated task's conversation when task_title is given."""
        from backend.agents.service import ensure_primary_agent
        with self.sessions.begin() as session:
            agent = ensure_primary_agent(session, self.user_id)
            conversation = Conversation(user_id=self.user_id, title="Chat")
            session.add(conversation)
            session.flush()
            if task_title:
                session.add(DelegatedTask(user_id=self.user_id, conversation_id=conversation.id, title=task_title,
                                          instructions="Do it", agent_id=agent.id))
            message = Message(conversation_id=conversation.id, role="user", content="go")
            session.add(message)
            session.flush()
            task = WorkerTask(conversation_id=conversation.id, message_id=message.id, status="waiting", attempts=1)
            session.add(task)
            session.flush()
            approval = Approval(user_id=self.user_id, worker_task_id=task.id, agent_id=agent.id, tool_name=tool_name,
                                call_id="c1", args=args)
            session.add(approval)
            session.flush()
            return task.id, approval.id

    def press(self, row_id, update_id, data, message_id=501):
        from backend.telegram.listener import process_update
        update = {"update_id": update_id, "callback_query": {"id": "cb", "data": data,
                                                              "message": {"message_id": message_id, "chat": {"id": 42, "type": "private"}}}}
        return process_update(row_id, update, sessions=self.sessions)

    def test_approvals_arrive_with_buttons_and_a_press_decides(self):
        from backend.telegram.delivery import Deliverer
        from backend.telegram.listener import send
        row_id = self.linked_bot()
        task_id, approval_id = self.paused_run("bash", {"command": "rm -rf build", "as_root": True}, task_title="Nightly cleanup")
        deliverer = Deliverer(api_factory=FakeApi, sessions=self.sessions)
        deliverer.deliver_once()
        self.assertEqual(len(FakeApi.sent), 1)
        text = FakeApi.sent[0][1]
        self.assertIn("as root", text)
        self.assertIn("Nightly cleanup", text)
        self.assertIn("<pre>rm -rf build</pre>", text)
        buttons = FakeApi.markups[0]["inline_keyboard"][0]
        self.assertEqual([button["callback_data"] for button in buttons], [f"ap:{approval_id}:a", f"ap:{approval_id}:r"])

        FakeApi.sent = []
        send(FakeApi(TOKEN), self.press(row_id, 1, f"ap:{approval_id}:a"))
        self.assertEqual(FakeApi.sent[0], (0, "<toast>Done."))
        self.assertTrue(FakeApi.sent[1][1].startswith("<edit 501>"))
        self.assertIn("✅ Approved", FakeApi.sent[1][1])
        with self.sessions() as session:
            self.assertEqual(session.get(Approval, approval_id).status, "approved")
            self.assertEqual(session.get(WorkerTask, task_id).status, "queued")
        # Pressing again changes nothing; delivery does not rewrite what the press already closed.
        FakeApi.sent = []
        send(FakeApi(TOKEN), self.press(row_id, 2, f"ap:{approval_id}:r"))
        self.assertEqual(FakeApi.sent[0], (0, "<toast>This approval was already decided"))
        FakeApi.sent = []
        deliverer.deliver_once()
        self.assertEqual(FakeApi.sent, [])

    def test_approvals_decided_in_the_web_app_lose_their_buttons(self):
        from backend.telegram.delivery import Deliverer
        self.linked_bot()
        _, approval_id = self.paused_run("github_review_verdict", {"repository": "o/r", "number": 3, "event": "APPROVE"})
        deliverer = Deliverer(api_factory=FakeApi, sessions=self.sessions)
        deliverer.deliver_once()
        from backend.approvals.decisions import approve_or_reject, decide
        with self.sessions.begin() as session:
            decide(session, approval_id, self.user_id, approve_or_reject("reject"))
        FakeApi.sent = []
        deliverer.deliver_once()
        self.assertEqual(len(FakeApi.sent), 1)
        self.assertTrue(FakeApi.sent[0][1].startswith("<edit 501>"))
        self.assertIn("❌ Rejected", FakeApi.sent[0][1])
        FakeApi.sent = []
        deliverer.deliver_once()
        self.assertEqual(FakeApi.sent, [])

    def test_questions_take_a_button_or_a_written_answer(self):
        from backend.telegram.delivery import Deliverer
        from backend.telegram.listener import send
        row_id = self.linked_bot()
        asked = {"title": "", "questions": [{"id": "db", "header": "Database", "question": "Which one?", "multi_select": False,
                                             "allow_other": True, "options": [{"id": "pg", "label": "PostgreSQL", "description": ""},
                                                                              {"id": "my", "label": "MySQL", "description": ""}]}]}
        _, first = self.paused_run("ask_user", asked)
        Deliverer(api_factory=FakeApi, sessions=self.sessions).deliver_once()
        self.assertEqual([row[0]["callback_data"] for row in FakeApi.markups[0]["inline_keyboard"]],
                         [f"aq:{first}:0", f"aq:{first}:1", f"ap:{first}:r"])
        FakeApi.sent = []
        send(FakeApi(TOKEN), self.press(row_id, 1, f"aq:{first}:1"))
        self.assertIn("💬 Answered: MySQL", FakeApi.sent[1][1])
        with self.sessions() as session:
            self.assertEqual(session.get(Approval, first).answer, {"db": {"selected": ["my"], "other": ""}})

        # A question in the Telegram conversation: a written reply answers it instead of queueing.
        self.say(row_id, 2, "Set up the database")
        with self.sessions.begin() as session:
            bot = session.get(TelegramBot, row_id)
            task = session.query(WorkerTask).filter(WorkerTask.conversation_id == bot.conversation_id).one()
            task.status, task.attempts = "waiting", 1
            question = Approval(user_id=self.user_id, worker_task_id=task.id, tool_name="ask_user", call_id="c2", args=asked)
            session.add(question)
            session.flush()
            second = question.id
        self.assertEqual(self.say(row_id, 3, "SQLite, it is small"), ["Thanks, passing that on."])
        with self.sessions() as session:
            self.assertEqual(session.get(Approval, second).answer, {"db": {"selected": [], "other": "SQLite, it is small"}})
            self.assertEqual(session.query(WorkerTask).filter(WorkerTask.payload["channel"].astext == "telegram").count(), 1)

    def test_task_results_are_labeled_by_agent_and_task(self):
        from backend.telegram.delivery import Deliverer
        self.linked_bot()
        task_id, approval_id = self.paused_run("bash", {"command": "ls"}, task_title="Review PRs")
        with self.sessions.begin() as session:
            session.delete(session.get(Approval, approval_id))
            task = session.get(WorkerTask, task_id)
            task.status = "done"
            session.add(WorkerTaskEvent(worker_task_id=task_id, sequence=1, attempt=1, type="assistant.completed",
                                        data={"content": "Two PRs reviewed."}))
        Deliverer(api_factory=FakeApi, sessions=self.sessions).deliver_once()
        self.assertEqual(len(FakeApi.sent), 1)
        self.assertIn("Review PRs", FakeApi.sent[0][1])
        self.assertIn("Two PRs reviewed.", FakeApi.sent[0][1])


    def send_file_update(self, row_id, update_id, message):
        from backend.telegram.listener import BotListener
        FakeApi.updates = [{"update_id": update_id, "message": {"chat": {"id": 42, "type": "private"}, "from": {"id": 42}, **message}}]
        FakeApi.sent = []
        BotListener(row_id, api_factory=FakeApi, sessions=self.sessions).poll_once(timeout=0)

    def test_files_from_the_chat_are_attached_like_uploads(self):
        from pathlib import Path
        row_id = self.linked_bot()
        self.send_file_update(row_id, 1, {"document": {"file_id": "doc1", "file_name": "sales q4.csv", "file_size": 12},
                                          "caption": "Summarize this"})
        with self.sessions() as session:
            message = session.query(Message).filter(Message.role == "user").one()
            self.assertEqual(message.content, "Summarize this")
            attachment = session.query(MessageAttachment).one()
            self.assertEqual((attachment.message_id, attachment.filename, attachment.mime_type, attachment.call_id),
                             (message.id, "sales_q4.csv", "text/csv", None))
            self.assertEqual((Path(self.storage.name) / attachment.storage_path).read_bytes(), b"data of doc1")
        self.assertEqual(FakeApi.sent, [])

        # An album: its photos arrive one by one and join the first one's message.
        self.send_file_update(row_id, 2, {"photo": [{"file_id": "p1", "file_size": 3}], "media_group_id": "g1", "caption": "Compare"})
        self.send_file_update(row_id, 3, {"photo": [{"file_id": "p2", "file_size": 3}], "media_group_id": "g1"})
        with self.sessions() as session:
            tasks = session.query(WorkerTask).order_by(WorkerTask.id).all()
            self.assertEqual(len(tasks), 2)
            self.assertEqual(session.query(MessageAttachment).filter(MessageAttachment.message_id == tasks[1].message_id).count(), 2)

        # While a photo joins, the worker cannot claim that run and miss it.
        with self.sessions() as session:
            bot = session.get(TelegramBot, row_id)
            from sqlalchemy import select
            from backend.telegram.chat import _album_message
            self.assertIsNotNone(_album_message(session, bot, "g1"))
            with self.sessions() as other:
                self.assertIsNone(other.scalar(select(WorkerTask.id).where(WorkerTask.id == tasks[1].id)
                                               .with_for_update(skip_locked=True)))

        # Stickers are not read; files over the limit are refused with a reason.
        self.send_file_update(row_id, 4, {"sticker": {"file_id": "s1"}})
        self.assertIn("Stickers", FakeApi.sent[0][1])
        self.send_file_update(row_id, 5, {"document": {"file_id": "big", "file_name": "dump.sql", "file_size": 80 * 1024 * 1024}})
        self.assertIn("dump.sql is larger than", FakeApi.sent[0][1])

    def test_files_the_agent_shared_follow_its_reply(self):
        from pathlib import Path
        from backend.telegram.delivery import Deliverer
        row_id = self.linked_bot()
        self.say(row_id, 1, "Make me a chart and a report")
        root = Path(self.storage.name)
        with self.sessions.begin() as session:
            task = session.query(WorkerTask).one()
            task.status, task.attempts = "done", 1
            session.add(WorkerTaskEvent(worker_task_id=task.id, sequence=1, attempt=1, type="assistant.completed",
                                        data={"content": "Here they are: ![chart](chart.png)"}))
            for name, mime, data in (("chart.png", "image/png", b"png!"), ("report.html", "text/html", b"<p>ok</p>")):
                (root / str(task.conversation_id)).mkdir(parents=True, exist_ok=True)
                (root / str(task.conversation_id) / name).write_bytes(data)
                session.add(MessageAttachment(conversation_id=task.conversation_id, user_id=self.user_id, filename=name,
                                              mime_type=mime, size_bytes=len(data), storage_path=f"{task.conversation_id}/{name}",
                                              worker_task_id=task.id, call_id="c1"))
        deliverer = Deliverer(api_factory=FakeApi, sessions=self.sessions)
        deliverer.deliver_once()
        self.assertEqual([text for _, text in FakeApi.sent],
                         ["Here they are: 🖼 chart", "<photo chart.png 4>", "<document report.html 9>"])
        FakeApi.sent = []
        deliverer.deliver_once()
        self.assertEqual(FakeApi.sent, [])


if __name__ == "__main__":
    unittest.main()
