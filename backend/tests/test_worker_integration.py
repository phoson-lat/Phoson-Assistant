"""PostgreSQL integration tests for transactional conversation tasks and worker leases.

Set TEST_DATABASE_URL to a disposable PostgreSQL database. Tests isolate their
schema and never modify application tables.
"""
import asyncio
import os
import secrets
import sys
from pathlib import Path

# Allow direct execution from backend/tests as well as unittest discovery at repo root.
_BACKEND_ROOT = str(Path(__file__).resolve().parents[1])
if _BACKEND_ROOT not in sys.path:
    sys.path.insert(0, _BACKEND_ROOT)
import unittest
from datetime import timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text, update, func
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.user import Base, User
from backend.models.conversation import Conversation, Message
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class PostgreSQLWorkerIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "worker_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(url, pool_pre_ping=True,
                                   connect_args={"options": f"-csearch_path={cls.schema}"})
        # Importing the app registers every model before the tables are created.
        from backend.api import approvals, conversations, task_stream
        from backend.api.auth import current_user
        from backend.main import app
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        from backend.schemas.auth import CurrentUser
        cls.conversations = conversations
        cls.approvals = approvals
        cls.task_stream = task_stream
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
        with self.sessions.begin() as session:
            session.execute(update(WorkerTask).values(status="failed"))
            session.query(WorkerTask).delete()
            session.query(Message).delete()
            session.query(Conversation).delete()
            session.query(User).delete()
            self.user = User(display_name="Worker test", email=f"{secrets.token_hex(8)}@example.org",
                             password_hash="not-used")
            session.add(self.user)
            session.flush()
            self.user_id = self.user.id
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id, display_name="Worker test", email="worker@example.org", is_admin=True
        )
        self.api_patch = patch.object(self.conversations, "SessionLocal", self.sessions)
        self.api_patch.start()
        self.stream_patch = patch.object(self.task_stream, "SessionLocal", self.sessions)
        self.stream_patch.start()
        self.approvals_patch = patch.object(self.approvals, "SessionLocal", self.sessions)
        self.approvals_patch.start()

    def tearDown(self):
        self.approvals_patch.stop()
        self.stream_patch.stop()
        self.api_patch.stop()
        self.app.dependency_overrides.pop(self.current_user, None)

    def create_conversation(self):
        response = self.client.post("/conversations", json={"title": "Integration"})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def post_message(self, conversation_id, content="question"):
        response = self.client.post(f"/conversations/{conversation_id}/messages", json={"content": content})
        self.assertEqual(response.status_code, 202, response.text)
        return response.json()["id"]

    def test_task_stream_replays_all_pages_with_cursor_and_attempt(self):
        from backend.models.worker_task_event import WorkerTaskEvent
        conversation_id = self.create_conversation()
        message_id = self.post_message(conversation_id)
        with self.sessions.begin() as session:
            task = session.scalar(select(WorkerTask).where(WorkerTask.message_id == message_id))
            task.status = "done"
            session.add_all(WorkerTaskEvent(worker_task_id=task.id, sequence=i, attempt=2, type="delta", data={"n": i})
                            for i in range(1, 206))
            task_id = task.id
        response = self.client.get(f"/worker-tasks/{task_id}/events", headers={"Last-Event-ID": "100"})
        self.assertEqual(response.status_code, 200)
        lines = response.text.splitlines()
        ids = [int(line[4:]) for line in lines if line.startswith("id: ")]
        self.assertEqual(ids, list(range(101, 206)))
        self.assertIn('"attempt":2', response.text)
        self.assertNotIn("event: done", response.text)

    def test_task_stream_requires_authentication_and_hides_other_users(self):
        conversation_id = self.create_conversation()
        task_id = self.post_message(conversation_id)
        self.app.dependency_overrides.pop(self.current_user, None)
        self.assertEqual(self.client.get(f"/worker-tasks/{task_id}/events").status_code, 401)
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id + 10000, display_name="Other", email="other@example.org", is_admin=False
        )
        self.assertEqual(self.client.get(f"/worker-tasks/{task_id}/events").status_code, 404)

    def test_delete_conversation_checks_owner_and_pending_then_cascades(self):
        conversation_id = self.create_conversation()
        task_id = self.post_message(conversation_id)
        self.assertEqual(self.client.delete(f"/conversations/{conversation_id}").status_code, 409)
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id + 1, display_name="Other", email="other@example.org", is_admin=True
        )
        self.assertEqual(self.client.delete(f"/conversations/{conversation_id}").status_code, 404)
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id, display_name="Worker test", email="worker@example.org", is_admin=True
        )
        with self.sessions.begin() as session:
            task = session.scalar(select(WorkerTask).where(WorkerTask.message_id == task_id))
            task.status = "done"
            session.add(WorkerTaskEvent(worker_task_id=task.id, sequence=1, attempt=1, type="assistant.completed", data={}))
        response = self.client.delete(f"/conversations/{conversation_id}")
        self.assertEqual(response.status_code, 204)
        self.assertEqual(response.content, b"")
        self.assertEqual(self.client.delete(f"/conversations/{conversation_id}").status_code, 404)
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(Message)), 0)
            self.assertEqual(session.scalar(select(func.count()).select_from(WorkerTask)), 0)
            self.assertEqual(session.scalar(select(func.count()).select_from(WorkerTaskEvent)), 0)

    def test_api_atomically_persists_user_message_and_task_and_rejects_duplicate_pending(self):
        conversation_id = self.create_conversation()
        message_id = self.post_message(conversation_id)
        rejected = self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "again"})
        self.assertEqual(rejected.status_code, 409)
        with self.sessions() as session:
            task = session.scalar(select(WorkerTask).where(WorkerTask.message_id == message_id))
            self.assertEqual((task.status, task.attempts), ("queued", 0))
            self.assertEqual(session.scalar(select(func.count()).select_from(Message)), 1)

    def test_claim_and_fake_runtime_response_complete_task(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "hello")
        class Runtime:
            async def stream(self, history):
                self.history = history
                yield "hello "
                yield "back"
        runtime = Runtime()
        with patch("backend.worker.SessionLocal", self.sessions):
            self.assertTrue(asyncio.run(__import__("backend.worker", fromlist=["process_one"]).process_one(runtime)))
            sent = dict(runtime.history[-1])
            self.assertTrue(sent.pop("sent_at"))
            self.assertEqual(sent, {"role": "user", "content": "hello", "turn": None, "stopped": False, "failure": None})
            with self.sessions() as session:
                task = session.scalar(select(WorkerTask))
                self.assertEqual((task.status, task.attempts), ("done", 1))
                self.assertIsNone(task.claim_token)
                self.assertEqual(session.scalar(select(Message).where(Message.role == "assistant")).content, "hello back")

    def test_pausing_and_the_monthly_limit_keep_runs_from_starting(self):
        from backend import safety, worker
        from backend.api import safety as safety_api
        from backend.models.usage import UsageRecord

        class Runtime:
            ran = 0

            async def stream(self, history):
                Runtime.ran += 1
                yield "done"

        def run(content):
            conversation_id = self.create_conversation()
            self.client.post(f"/conversations/{conversation_id}/messages", json={"content": content})
            with patch.object(worker, "SessionLocal", self.sessions):
                asyncio.run(worker.process_one(Runtime()))
            with self.sessions() as session:
                task = session.scalar(select(WorkerTask).where(WorkerTask.conversation_id == conversation_id))
                last = session.scalar(select(WorkerTaskEvent).where(WorkerTaskEvent.worker_task_id == task.id)
                                      .order_by(WorkerTaskEvent.sequence.desc()).limit(1))
                if task.status == "failed":
                    # A reloaded chat is told why too.
                    reloaded = self.client.get(f"/conversations/{conversation_id}/messages/{task.message_id}/task").json()
                    self.assertEqual((reloaded["reason"], reloaded["detail"]), ("blocked", last.data["detail"]))
                return task.status, last.data

        with patch.object(safety_api, "SessionLocal", self.sessions):
            self.assertFalse(self.client.get("/safety").json()["paused"])
            self.assertTrue(self.client.patch("/safety", json={"paused": True}).json()["paused"])
            self.assertEqual(run("one"), ("failed", {"reason": "blocked", "detail": safety.PAUSED}))
            self.client.patch("/safety", json={"paused": False, "monthly_limit_usd": 1})
            self.assertEqual(run("two")[0], "done")
            with self.sessions.begin() as session:
                session.add(UsageRecord(user_id=self.user_id, provider="openai", model="m", billing="api", cost_usd=1.5))
            self.assertEqual(run("three"), ("failed", {"reason": "blocked", "detail": safety.OVER_LIMIT}))
            self.assertEqual(self.client.get("/safety").json()["spent_usd"], 1.5)
            self.assertIsNone(self.client.patch("/safety", json={"monthly_limit_usd": None}).json()["monthly_limit_usd"])
            self.assertEqual(run("four")[0], "done")
            self.assertEqual(self.client.patch("/safety", json={"monthly_limit_usd": 0}).status_code, 422)
        self.assertEqual(Runtime.ran, 2)

    def test_a_pause_that_lands_after_the_claim_ends_the_run(self):
        from backend import safety, worker

        conversation_id = self.create_conversation()
        self.post_message(conversation_id)

        def paused_meanwhile(task_id, token):
            with self.sessions.begin() as session:
                session.execute(update(WorkerTask).values(status="cancelling"))
            return safety.PAUSED

        with patch.object(worker, "SessionLocal", self.sessions), patch.object(worker, "_blocked", paused_meanwhile):
            asyncio.run(worker.process_one(object()))
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(WorkerTask.status)), "cancelled")

    def test_a_pause_is_committed_before_runs_are_stopped(self):
        from backend import safety
        from backend.api import safety as safety_api
        from backend.models.safety import Safety
        seen = []

        def sweep(session, user_id):
            with self.sessions() as other:  # What a worker claiming a run would read.
                seen.append(other.get(Safety, user_id).paused)

        with patch.object(safety_api, "SessionLocal", self.sessions), patch.object(safety, "stop_runs", sweep):
            self.client.patch("/safety", json={"paused": True})
        self.assertEqual(seen, [True])

    def test_pausing_stops_what_is_running(self):
        from backend.api import safety as safety_api
        conversation_id = self.create_conversation()
        self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "go"})
        with self.sessions.begin() as session:
            session.execute(update(WorkerTask).values(status="running", claim_token="t"))
        with patch.object(safety_api, "SessionLocal", self.sessions):
            self.client.patch("/safety", json={"paused": True})
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(WorkerTask.status)), "cancelling")

    def test_tool_events_are_persisted_with_bounded_details(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)

        class Runtime:
            async def stream_events(self, history):
                yield {"type": "tool.composing", "index": 0, "tool": "bash", "args_chunk": "raw"}
                yield {"type": "tool.started", "tool": "bash", "call_id": "call-1", "index": 0,
                       "args": {"command": ["echo", "x" * 5000]}, "extra": "dropped"}
                yield {"type": "tool.completed", "tool": "bash", "call_id": "call-1", "index": 0,
                       "success": False, "duration_ms": 7, "result": "", "error": "boom"}
                yield "Done"

        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertTrue(asyncio.run(worker.process_one(Runtime())))
        with self.sessions() as session:
            events = session.scalars(select(WorkerTaskEvent).order_by(WorkerTaskEvent.sequence)).all()
            tools = [e for e in events if e.type.startswith("tool.")]
            self.assertEqual([e.type for e in tools], ["tool.composing", "tool.started", "tool.completed"])
            self.assertEqual(tools[0].data, {"tool": "bash", "index": 0})
            started = tools[1].data
            self.assertNotIn("extra", started)
            self.assertTrue(started["args_truncated"])
            self.assertEqual(len(started["args"]), worker.TOOL_ARGS_PREVIEW_CHARS)
            self.assertEqual(tools[2].data, {"tool": "bash", "index": 0, "call_id": "call-1",
                                             "success": False, "duration_ms": 7, "error": "boom"})

    def test_usage_of_each_model_call_is_recorded_and_reported(self):
        from backend.api import usage as usage_api
        from backend.models.usage import UsageRecord
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)

        class Runtime:
            async def stream_events(self, history):
                yield {"type": "usage", "model": "priced-model", "input_tokens": 1200, "output_tokens": 300,
                       "cache_read_tokens": 500, "cache_write_tokens": 0, "cost_usd": 0.0125}
                yield "Done"
                yield {"type": "usage", "model": "mystery-model", "input_tokens": 100, "output_tokens": "bad",
                       "cache_read_tokens": -5, "cost_usd": 0.0}
                yield {"type": "usage", "model": "priced-model", "cost_usd": 0.0, "reported": False}

        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertTrue(asyncio.run(worker.process_one(Runtime())))
        with self.sessions() as session:
            records = session.scalars(select(UsageRecord).order_by(UsageRecord.id)).all()
            self.assertEqual([(r.model, r.input_tokens, r.output_tokens, r.cache_read_tokens, r.cost_known)
                              for r in records],
                             [("priced-model", 700, 300, 500, True), ("mystery-model", 100, 0, 0, False), ("priced-model", 0, 0, 0, False)])
            self.assertEqual({r.user_id for r in records}, {self.user_id})
            self.assertEqual({r.conversation_id for r in records}, {conversation_id})

        messages = self.client.get(f"/conversations/{conversation_id}/messages").json()
        self.assertIsNone(messages[0]["usage"])
        reply = messages[1]["usage"]
        self.assertEqual((reply["calls"], reply["tokens"], reply["cost_usd"], reply["unpriced_calls"]), (3, 1600, 0.0125, 2))

        with patch.object(usage_api, "SessionLocal", self.sessions):
            summary = self.client.get("/usage?days=7").json()
            runs = self.client.get("/usage/runs").json()
        self.assertEqual((summary["runs"], summary["totals"]["tokens"], summary["totals"]["cost_usd"]), (1, 1600, 0.0125))
        self.assertEqual(sorted(m["model"] for m in summary["models"]), ["mystery-model", "priced-model"])
        self.assertEqual(len(summary["daily"]), 1)
        self.assertEqual(summary["daily"][0]["tokens"], 1600)
        self.assertEqual([(r["title"], r["calls"], r["tokens"]) for r in runs], [("Integration", 3, 1600)])

        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id + 10000, display_name="Other", email="other@example.org", is_admin=False)
        with patch.object(usage_api, "SessionLocal", self.sessions):
            self.assertEqual(self.client.get("/usage").json()["runs"], 0)
            self.assertEqual(self.client.get("/usage/runs").json(), [])

    def test_failure_retries_until_exhausted(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)
        class BrokenRuntime:
            async def stream(self, history):
                raise RuntimeError("transient")
                yield ""
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions), patch.object(worker, "RETRY_DELAYS", (0,)):
            for attempt in range(worker.MAX_ATTEMPTS):
                self.assertTrue(asyncio.run(worker.process_one(BrokenRuntime())))
            with self.sessions() as session:
                task = session.scalar(select(WorkerTask))
                self.assertEqual((task.status, task.attempts), ("failed", worker.MAX_ATTEMPTS))
                final = session.scalars(select(WorkerTaskEvent).where(WorkerTaskEvent.type == "task.failed")).one()
                self.assertEqual(final.data, {"reason": "error", "detail": "transient"})

    def test_failed_attempt_waits_before_retry_and_records_a_redacted_reason(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)
        class RateLimited:
            async def stream(self, history):
                raise RuntimeError("429 rate limited for key sk-abcdef1234567890")
                yield ""
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertTrue(asyncio.run(worker.process_one(RateLimited())))
            # The retry is not claimable until its backoff has passed.
            self.assertIsNone(worker._claim())
            with self.sessions.begin() as session:
                task = session.scalar(select(WorkerTask))
                self.assertEqual((task.status, task.attempts), ("queued", 1))
                self.assertIsNotNone(task.retry_after)
                event = session.scalars(select(WorkerTaskEvent).where(WorkerTaskEvent.type == "attempt.failed")).one()
                self.assertEqual(event.data["reason"], "error")
                self.assertIn("429 rate limited", event.data["detail"])
                self.assertNotIn("sk-abcdef", event.data["detail"])
                task.retry_after = func.now() - timedelta(seconds=1)
            claimed = worker._claim()
            self.assertIsNotNone(claimed)
            with self.sessions() as session:
                self.assertIsNone(session.get(WorkerTask, claimed[0]).retry_after)

    def test_failure_after_a_tool_ran_is_final_and_does_not_block_the_conversation(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "create the task")
        class FailsAfterTool:
            async def stream_events(self, history):
                yield {"type": "tool.started", "tool": "create_task", "call_id": "call-1", "index": 0, "args": {}}
                yield {"type": "tool.completed", "tool": "create_task", "call_id": "call-1", "index": 0,
                       "success": True, "result": "{}"}
                yield "Task created, now"
                raise RuntimeError("upstream error")

            def turn_messages(self):
                return [{"role": "assistant", "content": [{"type": "tool_use", "id": "call-1", "name": "create_task", "input": {}}]},
                        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "call-1", "content": "{}"}]}]
        seen = []
        class Answers:
            async def stream(self, history):
                seen.extend(history)
                yield "ok"
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertTrue(asyncio.run(worker.process_one(FailsAfterTool())))
            with self.sessions() as session:
                task = session.scalar(select(WorkerTask))
                self.assertEqual((task.status, task.attempts), ("failed", 1))
                event = session.scalars(select(WorkerTaskEvent).where(WorkerTaskEvent.type == "task.failed")).one()
                self.assertEqual(event.data, {"reason": "stopped_after_tools", "detail": "upstream error"})
                # What it did and wrote stays in the conversation, marked as failed.
                kept = session.scalar(select(Message).where(Message.role == "assistant"))
                self.assertEqual((kept.content, kept.failure, kept.turn[-1]),
                                 ("Task created, now", "upstream error", {"role": "assistant", "content": "Task created, now"}))
            # A later message in the same conversation is still answered.
            self.post_message(conversation_id, "are you there?")
            self.assertTrue(asyncio.run(worker.process_one(Answers())))
            with self.sessions() as session:
                self.assertEqual(session.scalars(select(Message).where(Message.role == "assistant").order_by(Message.id)).all()[-1].content, "ok")
            # ...and the agent remembers the failed attempt when it answers next.
            self.assertEqual(seen[1]["failure"], "upstream error")

    def test_a_long_run_renews_its_lease_so_it_is_not_taken_for_a_dead_one(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "work for a long time")
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            task_id, token = worker._claim(lease_seconds=1)
            with self.sessions.begin() as session:
                session.execute(text("UPDATE worker_tasks SET lease_expires_at = now() - interval '1 minute' WHERE id = :id"), {"id": task_id})
            worker._renew_lease(task_id, token)
            self.assertIsNone(worker._claim())  # still its own, not reclaimed
            worker._renew_lease(task_id, "someone-else")  # a stale claim renews nothing
            with self.sessions() as session:
                remaining = session.scalar(text("SELECT extract(epoch FROM lease_expires_at - now()) FROM worker_tasks WHERE id = :id"),
                                           {"id": task_id})
            self.assertGreater(remaining, worker.DEFAULT_LEASE_SECONDS - 30)

    def task_ids(self):
        with self.sessions() as session:
            return list(session.scalars(select(WorkerTask.id).order_by(WorkerTask.id)))

    def test_cancelling_a_queued_run_skips_it_and_unblocks_the_conversation(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "first")
        [first] = self.task_ids()
        cancelled = self.client.post(f"/worker-tasks/{first}/cancel")
        self.assertEqual(cancelled.status_code, 200, cancelled.text)
        self.assertEqual(cancelled.json(), {"id": first, "status": "cancelled"})
        self.assertEqual(self.client.post(f"/worker-tasks/{first}/cancel").status_code, 409)

        class Answers:
            async def stream(self, history):
                yield "answer"
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertFalse(asyncio.run(worker.process_one(Answers())))
            # A new message is accepted and answered, even though the earlier run never ran.
            self.post_message(conversation_id, "second")
            self.assertTrue(asyncio.run(worker.process_one(Answers())))
        with self.sessions() as session:
            statuses = [task.status for task in session.scalars(select(WorkerTask).order_by(WorkerTask.id))]
            self.assertEqual(statuses, ["cancelled", "done"])
            event = session.scalars(select(WorkerTaskEvent).where(WorkerTaskEvent.type == "task.cancelled")).one()
            self.assertEqual((event.worker_task_id, event.data), (first, {"was_running": False}))
        # The event stream ends on the cancellation instead of waiting forever.
        stream = self.client.get(f"/worker-tasks/{first}/events")
        self.assertIn("event: task.cancelled", stream.text)

    def test_stopping_a_running_run_interrupts_it_at_once_and_keeps_its_progress(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "long job")
        [task_id] = self.task_ids()
        client = self.client
        tool_call = {"role": "assistant", "content": [{"type": "tool_use", "id": "c1", "name": "bash", "args": {"command": ["sleep", "60"]}}]}
        tool_result = {"role": "user", "content": [{"type": "tool_result", "id": "c1", "result": "Tool execution cancelled by user.", "error": True}]}

        class LongTool:
            def __init__(self):
                self.interrupted = False

            async def stream_events(self, history):
                yield "Let me check. "
                yield {"type": "tool.started", "tool": "bash", "call_id": "c1", "index": 0, "args": {}}
                response = await asyncio.to_thread(client.post, f"/worker-tasks/{task_id}/cancel")
                assert response.json()["status"] == "cancelling", response.text
                try:
                    await asyncio.sleep(60)  # A long tool call: the stop must not wait for it.
                except asyncio.CancelledError:
                    self.interrupted = True
                    raise

            def turn_messages(self):
                return [tool_call, tool_result]

        runtime = LongTool()
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions), patch.object(worker, "CANCEL_POLL_SECONDS", 0.05):
            loop = asyncio.new_event_loop()
            try:
                begin = loop.time()
                self.assertTrue(loop.run_until_complete(worker.process_one(runtime)))
                elapsed = loop.time() - begin
            finally:
                loop.close()
        self.assertTrue(runtime.interrupted)
        self.assertLess(elapsed, 5)
        with self.sessions() as session:
            task = session.get(WorkerTask, task_id)
            self.assertEqual((task.status, task.claim_token), ("cancelled", None))
            types = [event.type for event in session.scalars(select(WorkerTaskEvent).where(
                WorkerTaskEvent.worker_task_id == task_id).order_by(WorkerTaskEvent.sequence))]
            self.assertEqual(types, ["attempt.started", "assistant.delta", "tool.started", "task.cancelled"])
            reply = session.scalar(select(Message).where(Message.role == "assistant"))
            self.assertEqual((reply.content, reply.stopped), ("Let me check. ", True))
            self.assertEqual(reply.turn, [tool_call, tool_result])
        # The chat gets the stopped reply with its tool call, interrupted.
        shown = self.client.get(f"/conversations/{conversation_id}/messages").json()[-1]
        self.assertTrue(shown["stopped"])
        self.assertEqual([part["tool"]["status"] for part in shown["parts"]], ["failed"])

        # The next turn remembers the stopped one, tool call and all, and it is answered.
        class Remembers:
            async def stream(self, history):
                self.history = history
                yield "Resuming."
        follow_up = Remembers()
        self.post_message(conversation_id, "go on")
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertTrue(asyncio.run(worker.process_one(follow_up)))
        stopped = follow_up.history[1]
        self.assertEqual((stopped["role"], stopped["stopped"], stopped["turn"]), ("assistant", True, [tool_call, tool_result]))

    def test_stopping_mid_sentence_keeps_the_streamed_text(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "write")
        [task_id] = self.task_ids()
        client = self.client

        class Writes:
            async def stream(self, history):
                yield "Once upon "
                await asyncio.to_thread(client.post, f"/worker-tasks/{task_id}/cancel")
                yield "a time"  # Refused: the run is being stopped.

            def turn_messages(self):
                return []
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertTrue(asyncio.run(worker.process_one(Writes())))
        with self.sessions() as session:
            reply = session.scalar(select(Message).where(Message.role == "assistant"))
            self.assertEqual((reply.content, reply.stopped), ("Once upon ", True))
            self.assertEqual(reply.turn, [{"role": "assistant", "content": "Once upon "}])

    def test_stopping_a_run_whose_worker_is_gone_ends_it_with_its_recorded_text(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)
        [task_id] = self.task_ids()
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            claimed = worker._claim()
            worker._delta(task_id, claimed[1], "Half an answer")
        with self.sessions.begin() as session:
            session.execute(update(WorkerTask).where(WorkerTask.id == task_id).values(lease_expires_at=func.now() - timedelta(seconds=1)))
        self.assertEqual(self.client.post(f"/worker-tasks/{task_id}/cancel").json()["status"], "cancelled")
        with self.sessions() as session:
            reply = session.scalar(select(Message).where(Message.role == "assistant"))
            self.assertEqual((reply.content, reply.stopped, reply.turn), ("Half an answer", True, None))

    def test_a_stop_abandoned_by_a_dead_worker_is_finished_by_the_next_claim(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)
        [task_id] = self.task_ids()
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            claimed = worker._claim()
            worker._delta(task_id, claimed[1], "Started")
            self.assertEqual(self.client.post(f"/worker-tasks/{task_id}/cancel").json()["status"], "cancelling")
            with self.sessions.begin() as session:
                session.execute(update(WorkerTask).where(WorkerTask.id == task_id).values(lease_expires_at=func.now() - timedelta(seconds=1)))
            self.assertIsNone(worker._claim())
        with self.sessions() as session:
            self.assertEqual(session.get(WorkerTask, task_id).status, "cancelled")
            self.assertEqual(session.scalar(select(Message.content).where(Message.role == "assistant")), "Started")

    def test_cancel_is_owner_scoped(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)
        [task_id] = self.task_ids()
        self.assertEqual(self.client.post("/worker-tasks/999999/cancel").status_code, 404)
        with self.sessions.begin() as session:
            other = User(display_name="Other", email=f"{secrets.token_hex(6)}@example.org", password_hash="x")
            session.add(other)
            session.flush()
            other_id = other.id
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=other_id, display_name="Other", email="other@example.org", is_admin=False)
        self.assertEqual(self.client.post(f"/worker-tasks/{task_id}/cancel").status_code, 404)

    def test_expired_attempt_that_ran_tools_is_not_reclaimed(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            task_id, token = worker._claim()
            self.assertTrue(worker._tool_event(task_id, token, {"type": "tool.started", "tool": "bash",
                                                                 "call_id": "call-1", "index": 0, "args": {}}))
            with self.sessions.begin() as session:
                session.execute(update(WorkerTask).where(WorkerTask.id == task_id)
                                .values(lease_expires_at=func.now() - timedelta(seconds=1)))
            self.assertIsNone(worker._claim())
            with self.sessions() as session:
                task = session.get(WorkerTask, task_id)
                self.assertEqual((task.status, task.attempts), ("failed", 1))
                event = session.scalars(select(WorkerTaskEvent).where(WorkerTaskEvent.type == "task.failed")).one()
                self.assertEqual(event.data, {"reason": "interrupted_after_tools"})

    def test_an_interrupted_attempt_that_ran_tools_keeps_what_it_wrote(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            task_id, token = worker._claim()
            worker._delta(task_id, token, "Deleted the old build.")
            worker._tool_event(task_id, token, {"type": "tool.started", "tool": "bash", "call_id": "c", "index": 0, "args": {}})
            with self.sessions.begin() as session:
                session.execute(update(WorkerTask).where(WorkerTask.id == task_id)
                                .values(lease_expires_at=func.now() - timedelta(seconds=1)))
            self.assertIsNone(worker._claim())
        with self.sessions() as session:
            reply = session.scalars(select(Message).where(Message.role == "assistant")).one()
            self.assertEqual((reply.content, reply.failure), ("Deleted the old build.", worker.INTERRUPTED))

    def test_an_approval_asked_on_the_last_attempt_still_resumes(self):
        from backend import worker
        conversation_id, task_id, runtime = self.pause_for_approval()
        with self.sessions.begin() as session:
            session.execute(update(WorkerTask).where(WorkerTask.id == task_id).values(attempts=worker.MAX_ATTEMPTS))
            later = Message(conversation_id=conversation_id, role="user", content="and then?")
            session.add(later)
            session.flush()
            session.add(WorkerTask(conversation_id=conversation_id, message_id=later.id, status="queued", payload={}))
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertIsNone(worker._claim(), "a later message must wait for the paused run")
        [pending] = self.client.get("/approvals").json()
        self.client.post(f"/approvals/{pending['id']}/decision", json={"decision": "approve"})
        self.run_worker(runtime)
        self.assertEqual(len(runtime.ran), 1)
        with self.sessions() as session:
            task = session.get(WorkerTask, task_id)
            self.assertEqual((task.status, task.attempts), ("done", worker.MAX_ATTEMPTS))

    def test_slow_reply_files_do_not_hold_or_lose_the_reply(self):
        import threading
        from backend import worker
        release = threading.Event()
        self.addCleanup(release.set)
        self.post_message(self.create_conversation())

        class Runtime:
            async def stream(self, history):
                yield "See [data](out/data.csv)"

        with patch.object(worker, "SessionLocal", self.sessions), patch.object(worker, "REPLY_FILES_TIMEOUT", 0.1), \
                patch.object(worker, "_share_reply_files", side_effect=lambda *_: release.wait(10)):
            async def go():
                await worker.process_one(Runtime())
                with self.sessions() as session:
                    saved = session.scalar(select(WorkerTask.status))
                release.set()
                return saved
            self.assertEqual(asyncio.run(go()), "done")

    def test_stopping_while_reply_files_are_copied_keeps_the_reply(self):
        import threading
        from backend import worker
        copying, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        self.post_message(self.create_conversation())
        [task_id] = self.task_ids()

        class Runtime:
            async def stream(self, history):
                yield "See [data](out/data.csv)"

        def slow(*_):
            copying.set()
            release.wait(10)

        with patch.object(worker, "SessionLocal", self.sessions), patch.object(worker, "_share_reply_files", side_effect=slow):
            async def go():
                run = asyncio.create_task(worker.process_one(Runtime()))
                await asyncio.to_thread(copying.wait, 5)
                with self.sessions.begin() as session:
                    session.execute(update(WorkerTask).where(WorkerTask.id == task_id).values(status="cancelling"))
                await asyncio.wait_for(run, 5)
                release.set()
            asyncio.run(go())
        with self.sessions() as session:
            self.assertEqual(session.get(WorkerTask, task_id).status, "cancelled")
            reply = session.scalars(select(Message).where(Message.role == "assistant")).one()
            self.assertEqual((reply.content, reply.stopped), ("See [data](out/data.csv)", True))

    def test_expired_claim_is_reclaimed_and_stale_token_is_fenced(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id)
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            first_id, old_token = worker._claim(lease_seconds=1)
            with self.sessions.begin() as session:
                session.execute(update(WorkerTask).where(WorkerTask.id == first_id).values(lease_expires_at=func.now() - timedelta(seconds=1)))
            second_id, new_token = worker._claim()
            self.assertEqual(first_id, second_id)
            self.assertNotEqual(old_token, new_token)
            self.assertFalse(worker._complete(first_id, old_token, conversation_id, "stale"))
            self.assertTrue(worker._complete(second_id, new_token, conversation_id, "current"))
            with self.sessions() as session:
                self.assertEqual(session.scalar(select(func.count()).select_from(Message).where(Message.role == "assistant")), 1)
                self.assertEqual(session.scalar(select(Message).where(Message.role == "assistant")).content, "current")


    def test_text_after_a_tool_call_is_a_new_paragraph_of_the_stored_reply(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "check")

        class TextAroundTools:
            async def stream(self, history):
                yield "Checking the sandbox."
                yield {"type": "tool.started", "tool": "bash", "call_id": "c1", "index": 0, "args": {}}
                yield {"type": "tool.completed", "tool": "bash", "call_id": "c1", "index": 0, "success": True, "result": "ok"}
                yield "Results:"
                yield " all good."

        self.run_worker(TextAroundTools())
        with self.sessions() as session:
            reply = session.scalar(select(Message.content).where(Message.role == "assistant"))
        self.assertEqual(reply, "Checking the sandbox.\n\nResults: all good.")

    # ── Approvals ────────────────────────────────────────────────────────────

    def run_worker(self, runtime):
        from backend import worker
        with patch.object(worker, "SessionLocal", self.sessions):
            self.assertTrue(asyncio.run(worker.process_one(runtime)))

    def events(self, task_id):
        with self.sessions() as session:
            return [(event.type, event.attempt, event.data) for event in session.scalars(select(WorkerTaskEvent).where(
                WorkerTaskEvent.worker_task_id == task_id).order_by(WorkerTaskEvent.sequence))]

    def pause_for_approval(self):
        """A run whose agent wants to run a command the user must approve."""
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "clean up")
        [task_id] = self.task_ids()
        runtime = AsksFirst()
        self.run_worker(runtime)
        return conversation_id, task_id, runtime

    def ask_question(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "set up the app")
        self.run_worker(AsksQuestions())
        [pending] = self.client.get("/approvals").json()
        self.assertEqual((pending["tool_name"], pending["label"], pending["args"]["questions"][0]["header"]),
                         ("ask_user", "Ask you questions", "Database"))
        return pending

    def stored_result(self):
        with self.sessions() as session:
            reply = session.scalar(select(Message).where(Message.role == "assistant"))
        return reply.content, reply.turn[1]["content"][0]

    def test_answering_a_question_resumes_the_run_with_the_answers(self):
        pending = self.ask_question()
        # The whole question reaches the chat, not a clipped preview.
        [requested] = [data for kind, _, data in self.events(pending["worker_task_id"]) if kind == "approval.requested"]
        self.assertFalse(requested["args_truncated"])
        self.assertEqual(self.client.post(f"/approvals/{pending['id']}/decision", json={"decision": "approve"}).status_code, 422)
        bad = self.client.post(f"/approvals/{pending['id']}/answer", json={"answers": {"db": {"selected": ["oracle"]}}})
        self.assertEqual(bad.status_code, 422)
        answered = self.client.post(f"/approvals/{pending['id']}/answer", json={"answers": {"db": {"selected": ["pg"]}}})
        self.assertEqual((answered.json()["status"], answered.json()["answer"]), ("answered", {"db": {"selected": ["pg"], "other": ""}}))
        decided = [data for kind, _, data in self.events(pending["worker_task_id"]) if kind == "approval.decided"]
        self.assertEqual(decided[-1], {"approval_id": pending["id"], "approved": True, "answered": True})
        self.run_worker(AsksQuestions(resumed=True))
        content, result = self.stored_result()
        self.assertEqual(content, "Got it.")
        self.assertEqual((result["result"], result["error"]), ("The user answered:\n- Database (Which database?): PostgreSQL", False))

    def test_skipping_questions_lets_the_agent_continue_on_assumptions(self):
        pending = self.ask_question()
        self.client.post(f"/approvals/{pending['id']}/decision", json={"decision": "reject"})
        self.run_worker(AsksQuestions(resumed=True))
        _, result = self.stored_result()
        self.assertIn("skipped these questions", result["result"])
        self.assertFalse(result["error"])
        self.assertEqual(self.client.post(f"/approvals/{pending['id']}/answer", json={"answers": {"db": {"selected": ["pg"]}}}).status_code, 409)

    def test_every_root_command_asks_even_when_bash_is_allowed(self):
        conversation_id = self.create_conversation()
        self.post_message(conversation_id, "fix permissions")
        runtime = RootTwice()
        self.run_worker(runtime)
        [first] = self.client.get("/approvals").json()
        self.assertEqual(first["args"], RootTwice.ROOT)
        self.client.post(f"/approvals/{first['id']}/decision", json={"decision": "approve"})
        self.run_worker(runtime.next_run())
        # The approved root call and the plain one ran; the second root call asks on its own.
        self.assertEqual(runtime.ran, [RootTwice.ROOT, RootTwice.PLAIN])
        [second] = self.client.get("/approvals").json()
        self.assertEqual(second["args"], RootTwice.AGAIN)
        self.client.post(f"/approvals/{second['id']}/decision", json={"decision": "reject"})
        self.run_worker(runtime.next_run())
        self.assertEqual(runtime.ran, [RootTwice.ROOT, RootTwice.PLAIN])
        with self.sessions() as session:
            reply = session.scalar(select(Message).where(Message.role == "assistant"))
        self.assertEqual(reply.content, "Done.")
        results = {item["id"]: item for item in reply.turn[1]["content"]}
        self.assertEqual((results["r1"]["error"], results["p1"]["error"], results["r2"]["error"]), (False, False, True))

    def test_a_run_pauses_for_approval_and_resumes_with_the_approved_call(self):
        conversation_id, task_id, runtime = self.pause_for_approval()
        with self.sessions() as session:
            task = session.get(WorkerTask, task_id)
            self.assertEqual((task.status, task.claim_token, task.attempts), ("waiting", None, 1))
            self.assertEqual(task.resume, {"turn": AsksFirst.paused_turn(), "text": "Let me check. "})
            self.assertIsNone(session.scalar(select(Message).where(Message.role == "assistant")))
        [pending] = self.client.get("/approvals").json()
        self.assertEqual((pending["tool_name"], pending["label"], pending["args"], pending["conversation_id"]),
                         ("bash", "Run commands", {"command": ["rm", "-rf", "build"]}, conversation_id))
        requested = [data for kind, _, data in self.events(task_id) if kind == "approval.requested"]
        self.assertEqual(requested[0]["approval_id"], pending["id"])
        # The chat cannot move on while the run waits.
        self.assertEqual(self.client.post(f"/conversations/{conversation_id}/messages", json={"content": "x"}).status_code, 409)

        decided = self.client.post(f"/approvals/{pending['id']}/decision", json={"decision": "approve"})
        self.assertEqual(decided.json()["status"], "approved", decided.text)
        self.assertEqual(self.client.post(f"/approvals/{pending['id']}/decision", json={"decision": "reject"}).status_code, 409)
        self.assertEqual(self.client.get("/approvals").json(), [])
        self.run_worker(runtime)

        self.assertEqual(runtime.ran, [("bash", {"command": ["rm", "-rf", "build"]})])
        with self.sessions() as session:
            task = session.get(WorkerTask, task_id)
            self.assertEqual((task.status, task.attempts, task.resume), ("done", 1, None))
            reply = session.scalar(select(Message).where(Message.role == "assistant"))
            self.assertEqual(reply.content, "Let me check. Cleaned.")
            call, result, final = reply.turn
            self.assertEqual(result["content"][0], {"type": "tool_result", "id": "c1", "result": "removed", "error": False})
            self.assertEqual(final, {"role": "assistant", "content": "Cleaned."})
        # The resumed model call saw the approved result, and the run kept its attempt.
        self.assertEqual(runtime.resumed_with[-1]["turn"][1]["content"][0]["result"], "removed")
        kinds = [(kind, attempt) for kind, attempt, _ in self.events(task_id)]
        self.assertEqual(kinds, [("attempt.started", 1), ("assistant.delta", 1), ("approval.requested", 1),
                                 ("approval.decided", 1), ("attempt.resumed", 1), ("tool.started", 1),
                                 ("tool.completed", 1), ("assistant.delta", 1), ("assistant.completed", 1)])

    def test_a_rejected_call_does_not_run_and_the_agent_is_told(self):
        _, task_id, runtime = self.pause_for_approval()
        [pending] = self.client.get("/approvals").json()
        self.client.post(f"/approvals/{pending['id']}/decision", json={"decision": "reject"})
        self.run_worker(runtime)
        self.assertEqual(runtime.ran, [])
        result = runtime.resumed_with[-1]["turn"][1]["content"][0]
        self.assertTrue(result["error"])
        self.assertIn("rejected", result["result"])
        with self.sessions() as session:
            self.assertEqual(session.get(WorkerTask, task_id).status, "done")

    def test_stopping_a_waiting_run_keeps_its_turn_and_drops_the_approval(self):
        _, task_id, _ = self.pause_for_approval()
        [pending] = self.client.get("/approvals").json()
        self.assertEqual(self.client.post(f"/worker-tasks/{task_id}/cancel").json()["status"], "cancelled")
        self.assertEqual(self.client.post(f"/approvals/{pending['id']}/decision", json={"decision": "approve"}).status_code, 409)
        self.assertEqual(self.client.get("/approvals?status=all").json()[0]["status"], "cancelled")
        with self.sessions() as session:
            reply = session.scalar(select(Message).where(Message.role == "assistant"))
            self.assertEqual((reply.content, reply.stopped, reply.turn), ("Let me check. ", True, AsksFirst.paused_turn()))

    def test_approvals_are_owner_scoped(self):
        self.pause_for_approval()
        [pending] = self.client.get("/approvals").json()
        with self.sessions.begin() as session:
            other = User(display_name="Other", email=f"{secrets.token_hex(6)}@example.org", password_hash="x")
            session.add(other)
            session.flush()
            other_id = other.id
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=other_id, display_name="Other", email="other@example.org", is_admin=False)
        self.assertEqual(self.client.get("/approvals").json(), [])
        self.assertEqual(self.client.post(f"/approvals/{pending['id']}/decision", json={"decision": "approve"}).status_code, 404)

    def test_tool_policies_are_saved_per_user_and_loaded_for_runs(self):
        tools = {tool["name"]: tool for tool in self.client.get("/tools").json()}
        self.assertEqual(tools["bash"]["policy"], "allow")
        changed = self.client.put("/tools/bash/policy", json={"policy": "ask"})
        self.assertEqual(changed.json()["policy"], "ask", changed.text)
        self.client.put("/tools/bash/policy", json={"policy": "deny"})
        self.assertEqual(self.client.put("/tools/nope/policy", json={"policy": "ask"}).status_code, 404)
        self.assertEqual(self.client.put("/tools/bash/policy", json={"policy": "maybe"}).status_code, 422)
        from backend.approvals.catalog import user_policies
        with self.sessions() as session:
            self.assertEqual(user_policies(session, self.user_id)["bash"], "deny")
            self.assertEqual(user_policies(session, self.user_id)["update_memory"], "allow")


class AsksQuestions:
    """A fake runtime: it asks the user a question, then answers with what it learned."""

    ASKED = {"questions": [{"id": "db", "header": "Database", "question": "Which database?",
                            "options": [{"id": "pg", "label": "PostgreSQL"}, {"id": "my", "label": "MySQL"}]}]}

    def __init__(self, resumed=False):
        from backend.integrations.engine.approval import PolicyMiddleware
        self.middleware, self.resumed, self.streamed = PolicyMiddleware({}), resumed, False

    def policy(self, name, args=None):
        return self.middleware.decide(name, args or {})

    async def run_tool(self, name, args):
        raise AssertionError("ask_user never runs as a tool")

    async def stream_events(self, history):
        from backend.integrations.engine.questions import normalize_questions
        self.streamed = True
        if not self.resumed:
            yield {"type": "approval.requested", "tool": "ask_user", "call_id": "q1", "args": normalize_questions(self.ASKED)}
            return
        yield "Got it."

    def turn_messages(self):
        if not self.streamed:
            return []
        if self.resumed:
            return [{"role": "assistant", "content": "Got it."}]
        return [
            {"role": "assistant", "content": [{"type": "tool_use", "id": "q1", "name": "ask_user", "args": self.ASKED}]},
            {"role": "user", "content": [{"type": "tool_result", "id": "q1", "result": "Tool execution cancelled by user.", "error": True}]},
        ]


class RootTwice:
    """A fake runtime whose bash is allowed: its step runs two root commands around a plain one."""

    ROOT, PLAIN, AGAIN = {"command": "chown -R phos .", "as_root": True}, {"command": "ls"}, {"command": "id", "as_root": True}

    def __init__(self, ran=None, resumed=False):
        # Like the worker, each run gets a new runtime; `ran` is shared to see every run's calls.
        from backend.integrations.engine.approval import PolicyMiddleware
        self.middleware = PolicyMiddleware({"bash": "allow"})
        self.ran, self.resumed, self.streamed = [] if ran is None else ran, resumed, False

    def policy(self, name, args=None):
        return self.middleware.decide(name, args or {})

    async def run_tool(self, name, args):
        self.ran.append(args)
        return "ok", False

    def next_run(self):
        return RootTwice(self.ran, resumed=True)

    async def stream_events(self, history):
        self.streamed = True
        if not self.resumed:
            yield {"type": "approval.requested", "tool": "bash", "call_id": "r1", "args": self.ROOT}
            return
        yield "Done."

    def turn_messages(self):
        if not self.streamed:
            return []
        if self.resumed:
            return [{"role": "assistant", "content": "Done."}]
        cancelled = "Tool execution cancelled by user."
        calls = [("r1", self.ROOT), ("p1", self.PLAIN), ("r2", self.AGAIN)]
        return [
            {"role": "assistant", "content": [{"type": "tool_use", "id": call_id, "name": "bash", "args": args} for call_id, args in calls]},
            {"role": "user", "content": [{"type": "tool_result", "id": call_id, "result": cancelled, "error": True} for call_id, _ in calls]},
        ]


class AsksFirst:
    """A fake runtime: first it wants a command approved; resumed, it finishes the reply."""

    @staticmethod
    def paused_turn():
        return [
            {"role": "assistant", "content": [{"type": "text", "text": "Let me check. "},
                                              {"type": "tool_use", "id": "c1", "name": "bash",
                                               "args": {"command": ["rm", "-rf", "build"]}}]},
            {"role": "user", "content": [{"type": "tool_result", "id": "c1", "result": "Tool execution cancelled by user.", "error": True}]},
        ]

    def __init__(self):
        self.ran, self.resumed_with, self.calls = [], [], 0

    def policy(self, name, args=None):
        return "ask"

    async def run_tool(self, name, args):
        self.ran.append((name, args))
        return "removed", False

    async def stream_events(self, history):
        self.calls += 1
        if self.calls == 1:
            yield "Let me check. "
            yield {"type": "approval.requested", "tool": "bash", "call_id": "c1", "args": {"command": ["rm", "-rf", "build"]}}
            return
        self.resumed_with.append(history[-1])
        yield "Cleaned."

    def turn_messages(self):
        return self.paused_turn() if self.calls == 1 else [{"role": "assistant", "content": "Cleaned."}]


if __name__ == "__main__":
    unittest.main()
