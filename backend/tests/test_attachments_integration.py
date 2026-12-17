"""PostgreSQL integration tests for chat attachments: upload, send, list, delete, and the worker's copy."""
import asyncio
import os
import secrets
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, select, update
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.attachment import MessageAttachment
from backend.models.conversation import Conversation, Message
from backend.models.user import Base, User
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class PostgreSQLAttachmentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "attachments_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        from backend.main import app
        cls.engine = create_engine(url, pool_pre_ping=True, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        from backend import worker
        from backend.api import attachments, conversations
        from backend.api.auth import current_user
        from backend.schemas.auth import CurrentUser
        cls.modules = (attachments, conversations, worker)
        cls.worker = worker
        cls.app, cls.current_user, cls.user_schema = app, staticmethod(current_user), CurrentUser
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        self.storage = tempfile.TemporaryDirectory()
        with self.sessions.begin() as session:
            for model in (WorkerTaskEvent, WorkerTask, MessageAttachment, Message, Conversation, User):
                session.execute(delete(model))
            users = [User(display_name=name, email=f"{secrets.token_hex(8)}@example.org", password_hash="x") for name in ("Owner", "Other")]
            session.add_all(users)
            session.flush()
            self.user_id, self.other_id = users[0].id, users[1].id
        self.act_as(self.user_id)
        self.patches = [patch.object(module, "SessionLocal", self.sessions) for module in self.modules]
        self.patches.append(patch.dict("os.environ", {"ATTACHMENT_STORAGE_PATH": self.storage.name, "SANDBOX_ENABLED": "false"}))
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.app.dependency_overrides.pop(self.current_user, None)
        self.storage.cleanup()

    def act_as(self, user_id):
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=user_id, display_name="User", email="user@example.org", is_admin=True)

    def conversation(self):
        return self.client.post("/conversations", json={"title": "Files"}).json()["id"]

    def upload(self, conversation_id, name="report.pdf", data=b"%PDF-1.4 hello", mime="application/pdf"):
        return self.client.post(f"/conversations/{conversation_id}/attachments", files={"file": (name, data, mime)})

    def test_upload_send_list_and_download(self):
        conversation_id = self.conversation()
        uploaded = self.upload(conversation_id, name="../../etc/My Report!.pdf")
        self.assertEqual(uploaded.status_code, 201, uploaded.text)
        attachment = uploaded.json()
        self.assertEqual((attachment["filename"], attachment["size_bytes"]), ("My_Report_.pdf", 14))
        sent = self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "Read this", "attachment_ids": [attachment["id"]]})
        self.assertEqual(sent.status_code, 202, sent.text)
        self.assertEqual(sent.json()["attachments"], [attachment])
        [message] = self.client.get(f"/conversations/{conversation_id}/messages").json()
        self.assertEqual(message["attachments"], [attachment])
        download = self.client.get(f"/users/me/attachments/{attachment['id']}")
        self.assertEqual(download.content, b"%PDF-1.4 hello")
        self.assertIn("attachment", download.headers["content-disposition"])
        self.assertEqual(download.headers["x-content-type-options"], "nosniff")
        with self.sessions() as session:
            stored = session.scalar(select(MessageAttachment.storage_path))
        self.assertTrue((Path(self.storage.name) / stored).is_file())
        self.assertTrue(stored.startswith(f"{conversation_id}/"))

    def test_a_message_can_be_only_files_but_not_empty(self):
        conversation_id = self.conversation()
        attachment = self.upload(conversation_id).json()
        self.assertEqual(self.client.post(f"/conversations/{conversation_id}/messages", json={"content": " "}).status_code, 422)
        only_file = self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "", "attachment_ids": [attachment["id"]]})
        self.assertEqual(only_file.status_code, 202, only_file.text)

    def test_limits_and_bad_uploads(self):
        conversation_id = self.conversation()
        self.assertEqual(self.upload(conversation_id, data=b"").status_code, 422)
        self.assertEqual(self.upload(conversation_id, data=b"x" * (10 * 1024 * 1024 + 1)).status_code, 413)
        self.assertEqual(self.upload(999999).status_code, 404)
        self.assertEqual(list(Path(self.storage.name).rglob("*.pdf")), [])

    def test_files_are_private_to_their_owner_and_sent_once(self):
        conversation_id = self.conversation()
        attachment = self.upload(conversation_id).json()
        self.act_as(self.other_id)
        self.assertEqual(self.client.get(f"/users/me/attachments/{attachment['id']}").status_code, 404)
        self.assertEqual(self.upload(conversation_id).status_code, 404)
        mine = self.conversation()
        stolen = self.client.post(f"/conversations/{mine}/messages", json={"content": "x", "attachment_ids": [attachment["id"]]})
        self.assertEqual(stolen.status_code, 422)
        self.act_as(self.user_id)
        self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "x", "attachment_ids": [attachment["id"]]})
        with self.sessions.begin() as session:
            session.execute(update(WorkerTask).values(status="done"))
        again = self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "y", "attachment_ids": [attachment["id"]]})
        self.assertEqual(again.status_code, 422)

    def test_deleting_a_conversation_removes_its_files_and_unsent_uploads_expire(self):
        conversation_id = self.conversation()
        self.upload(conversation_id)
        old = self.upload(conversation_id).json()
        with self.sessions.begin() as session:
            session.execute(update(MessageAttachment).where(MessageAttachment.id == old["id"])
                            .values(created_at=datetime.now(timezone.utc) - timedelta(days=2)))
        self.upload(conversation_id)  # Any upload sweeps the user's stale unsent files.
        with self.sessions() as session:
            self.assertNotIn(old["id"], session.scalars(select(MessageAttachment.id)).all())
        self.assertEqual(len(list((Path(self.storage.name) / str(conversation_id)).iterdir())), 2)
        self.assertEqual(self.client.delete(f"/conversations/{conversation_id}").status_code, 204)
        self.assertFalse((Path(self.storage.name) / str(conversation_id)).exists())

    def test_files_of_an_approved_run_outlive_a_long_wait(self):
        conversation_id = self.conversation()
        shared = self.upload(conversation_id).json()
        self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "Plot it"})
        for status, kept in (("waiting", True), ("queued", True), ("running", True), ("failed", False)):
            with self.sessions.begin() as session:
                task = session.scalar(select(WorkerTask).where(WorkerTask.conversation_id == conversation_id))
                task.status = status
                session.execute(update(MessageAttachment).where(MessageAttachment.id == shared["id"]).values(
                    worker_task_id=task.id, created_at=datetime.now(timezone.utc) - timedelta(days=2)))
            self.upload(conversation_id)
            with self.sessions() as session:
                self.assertEqual(session.get(MessageAttachment, shared["id"]) is not None, kept, status)

    def test_the_worker_copies_new_files_into_the_sandbox_and_notes_them(self):
        conversation_id = self.conversation()
        first = self.upload(conversation_id, name="photo.png", data=b"png-bytes", mime="image/png").json()
        self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "Look", "attachment_ids": [first["id"]]})
        with self.sessions.begin() as session:
            task = session.scalar(select(WorkerTask))
            task.claim_token, task.status = "t1", "done"
            session.add(Message(conversation_id=conversation_id, role="assistant", content="A cat."))
        second = self.upload(conversation_id, name="data.csv", data=b"a,b", mime="text/csv").json()
        self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "And this", "attachment_ids": [second["id"]]})
        with self.sessions.begin() as session:
            task = session.scalars(select(WorkerTask).order_by(WorkerTask.id.desc())).first()
            task.claim_token = "t2"
            task_id = task.id

        written = []

        class FakeSandbox:
            def __init__(self, settings, client):
                pass

            def write(self, path, data):
                written.append((path, data))

        env = {"SANDBOX_ENABLED": "true", "SANDBOX_URL": "http://sandbox:8765", "SANDBOX_SECRET": "s"}
        with patch.dict("os.environ", env), patch.object(self.worker, "SandboxClient", FakeSandbox):
            _, history = self.worker._history(task_id, "t2")
        # Only the file of the message being answered is copied; the earlier one already was.
        self.assertEqual(written, [(f"attachments/{second['id']}/data.csv", b"a,b")])
        self.assertEqual(history[0]["content"], f"Look\n\n[Attached file: photo.png (image/png), in the sandbox at attachments/{first['id']}/photo.png. To see it, call view_image on that path.]")
        self.assertEqual(history[2]["content"], f"And this\n\n[Attached file: data.csv (text/csv), in the sandbox at attachments/{second['id']}/data.csv.]")

        # Without a sandbox the agent is told the file is out of its reach.
        _, history = self.worker._history(task_id, "t2")
        self.assertEqual(history[2]["content"], "And this\n\n[Attached file: data.csv (text/csv). It is not available to your tools.]")

    def test_files_the_agent_shares_show_with_their_tool_calls(self):
        conversation_id = self.conversation()
        upload = self.upload(conversation_id, name="photo.png", data=b"user-png", mime="image/png").json()
        self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "Plot it", "attachment_ids": [upload["id"]]})
        calls = [("v1", "view_image", {"path": "/home/phos/plot.png"}), ("s1", "send_file", {"path": "out/report.csv"}),
                 ("v2", "view_image", {"path": f"attachments/{upload['id']}/photo.png"}), ("s2", "send_file", {"path": "missing.txt"}),
                 ("v3", "view_image", {"path": f"attachments/{upload['id']}/viz/chart.png"})]

        class Runtime:
            async def stream_events(self, history):
                for call_id, tool, args in calls:
                    yield {"type": "tool.started", "tool": tool, "call_id": call_id, "index": 0, "args": args}
                    yield {"type": "tool.completed", "tool": tool, "call_id": call_id, "index": 0, "success": True,
                           "duration_ms": 1, "result": "ok", "error": None}
                yield ("Here it is. ![plot](plot.png) ![chart](./viz/chart.png) [data](/home/phos/out/data.csv) "
                       f"[web](https://example.com/a.png) ![photo](attachments/{upload['id']}/photo.png) [gone](missing.csv)")

            def turn_messages(self):
                return [
                    {"role": "assistant", "content": [{"type": "tool_use", "id": call_id, "name": tool, "args": args}
                                                      for call_id, tool, args in calls]},
                    {"role": "user", "content": [{"type": "tool_result", "id": call_id, "result": "ok", "error": False}
                                                 for call_id, _, _ in calls]},
                    {"role": "assistant", "content": "Here it is."},
                ]

        files = {"plot.png": b"\x89PNG plot", "out/report.csv": b"a,b\n1,2", f"attachments/{upload['id']}/photo.png": b"user-png",
                 f"attachments/{upload['id']}/viz/chart.png": b"\x89PNG chart",
                 "viz/chart.png": b"\x89PNG chart2", "out/data.csv": b"x\n1"}

        class FakeSandbox:
            def __init__(self, settings, client):
                pass

            def write(self, path, data):
                pass

            def download(self, path):
                if path not in files:
                    raise RuntimeError("Sandbox download failed: not found")
                return files[path]

        env = {"SANDBOX_ENABLED": "true", "SANDBOX_URL": "http://sandbox:8765", "SANDBOX_SECRET": "s"}
        with patch.dict("os.environ", env), patch.object(self.worker, "SandboxClient", FakeSandbox):
            self.assertTrue(asyncio.run(self.worker.process_one(Runtime())))
        with self.sessions() as session:
            task_id = session.scalar(select(WorkerTask.id))
            completed = [event.data for event in session.scalars(select(WorkerTaskEvent).where(
                WorkerTaskEvent.worker_task_id == task_id, WorkerTaskEvent.type == "tool.completed").order_by(WorkerTaskEvent.id))]
        # The chat sees each file as its call completes; the user's own photo and a missing file share nothing,
        # but a chart the agent saved next to the user's file is new and shows.
        self.assertEqual([[item["filename"] for item in data.get("files", [])] for data in completed],
                         [["plot.png"], ["report.csv"], [], [], ["chart.png"]])
        _, reply = self.client.get(f"/conversations/{conversation_id}/messages").json()
        tools = {part["tool"]["callId"]: part["tool"] for part in reply["parts"] if part["kind"] == "tool"}
        # Files the reply shows or links are shared once each, with where they came from; the plot
        # its view_image already shared, the user's photo, web addresses and missing files are not.
        self.assertEqual([(item["filename"], item["source_path"]) for item in reply["attachments"]],
                         [("chart.png", "viz/chart.png"), ("data.csv", "out/data.csv")])
        [plot], [report] = tools["v1"]["files"], tools["s1"]["files"]
        self.assertEqual((plot["mime_type"], report["mime_type"], report["size_bytes"]), ("image/png", "text/csv", 7))
        self.assertNotIn("files", tools["v2"])
        download = self.client.get(f"/users/me/attachments/{plot['id']}")
        self.assertEqual((download.status_code, download.content), (200, b"\x89PNG plot"))
        # A file the agent shared cannot be sent again as an upload.
        resent = self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "x", "attachment_ids": [report["id"]]})
        self.assertEqual(resent.status_code, 422)


if __name__ == "__main__":
    unittest.main()


class ReplyFilePathTests(unittest.TestCase):
    def test_only_sandbox_paths_count(self):
        from backend.worker import reply_file_paths
        text = ('![a](plot.png) [b](<out/my file.csv>) [s](out/my%20file.csv) ![c](plot.png "again") [d](#top) [e](mailto:x@y.z) '
                '![f](/etc/passwd) [g](../secret) ![h](~/viz/h.svg?raw=1) [i](//cdn.example/x.js) [j](/home/phos/k.txt)')
        self.assertEqual(reply_file_paths(text), ["plot.png", "out/my file.csv", "viz/h.svg", "k.txt"])
