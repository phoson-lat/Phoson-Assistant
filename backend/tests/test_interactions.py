"""Broker polling behaviour with a fake session factory (no database)."""
import threading
import time
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from backend import interactions
from backend.api.interactions import _validate_answer
from backend.schemas.interaction import QuestionAnswer


class FakeSession:
    store = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    @classmethod
    def begin(cls):
        return cls()

    def add(self, row):
        row.id = 1
        FakeSession.store.append(row)

    def flush(self):
        pass

    def get(self, model, key):
        return FakeSession.store[0] if FakeSession.store else None


class BrokerTests(unittest.TestCase):
    def setUp(self):
        FakeSession.store = []

    def _run_waiting(self, call):
        result = {}
        thread = threading.Thread(target=lambda: result.update(value=call()), daemon=True)
        thread.start()
        for _ in range(200):
            if FakeSession.store:
                break
            time.sleep(0.01)
        self.assertTrue(FakeSession.store)
        return thread, result

    def test_sudo_approval_waits_for_decision(self):
        broker = interactions.DbInteractionBroker(user_id=1, task_id=1, conversation_id=1)
        with patch.object(interactions, "SessionLocal", FakeSession):
            thread, result = self._run_waiting(lambda: broker.request_sudo_approval("rm -rf /tmp/x"))
            self.assertEqual(FakeSession.store[0].summary, "rm -rf /tmp/x")
            FakeSession.store[0].status = "approved"
            thread.join(timeout=5)
        self.assertTrue(result["value"])

    def test_sudo_approval_times_out_as_expired(self):
        broker = interactions.DbInteractionBroker(user_id=1, task_id=1, conversation_id=1)
        with patch.object(interactions, "SessionLocal", FakeSession), patch.object(
            interactions, "APPROVAL_TIMEOUT_SECONDS", 0.2
        ), patch.object(interactions, "POLL_INTERVAL_SECONDS", 0.05):
            self.assertFalse(broker.request_sudo_approval("id"))
        self.assertEqual(FakeSession.store[0].status, "expired")

    def test_questions_return_the_answer(self):
        broker = interactions.DbInteractionBroker(user_id=1, task_id=1, conversation_id=1)
        questions = [{"id": "q1", "header": "Auth", "question": "Which?", "options": [{"id": "a", "label": "Token", "description": ""}], "multi_select": False, "allow_other": True}]
        with patch.object(interactions, "SessionLocal", FakeSession):
            thread, result = self._run_waiting(lambda: broker.ask_questions(questions, title="Pick"))
            FakeSession.store[0].status = "answered"
            FakeSession.store[0].answer = {"selections": {"q1": ["a"]}, "other": {}}
            thread.join(timeout=5)
        self.assertEqual(result["value"], {"selections": {"q1": ["a"]}, "other": {}})


class StopSignalTests(unittest.TestCase):
    def setUp(self):
        FakeSession.store = []

    def test_check_stop_raises_when_task_stop_requested(self):
        from datetime import datetime, timezone
        import types

        FakeSession.store = [types.SimpleNamespace(stop_requested_at=datetime.now(timezone.utc))]
        broker = interactions.DbInteractionBroker(user_id=1, task_id=7, conversation_id=1)
        with patch.object(interactions, "SessionLocal", FakeSession):
            with self.assertRaisesRegex(RuntimeError, "stopped"):
                broker.check_stop()

    def test_sudo_wait_aborts_when_task_stopped(self):
        broker = interactions.DbInteractionBroker(user_id=1, task_id=7, conversation_id=1)
        with patch.object(interactions, "SessionLocal", FakeSession):
            result = {}
            thread = threading.Thread(target=lambda: result.update(value=broker.request_sudo_approval("id")), daemon=True)
            thread.start()
            for _ in range(200):
                if FakeSession.store:
                    break
                time.sleep(0.01)
            self.assertTrue(FakeSession.store)
            from datetime import datetime, timezone

            FakeSession.store[0].stop_requested_at = datetime.now(timezone.utc)
            thread.join(timeout=5)
        self.assertFalse(result["value"])


class AnswerValidationTests(unittest.TestCase):
    def test_unknown_option_and_single_choice_enforced(self):
        payload = {"questions": [{"id": "q1", "options": [{"id": "a"}], "multi_select": False}]}
        with self.assertRaises(HTTPException):
            _validate_answer(payload, QuestionAnswer(selections={"q1": ["nope"]}))
        with self.assertRaises(HTTPException):
            _validate_answer(payload, QuestionAnswer(selections={"q1": ["a", "a"]}))
        _validate_answer(payload, QuestionAnswer(selections={"q1": ["a"]}))


if __name__ == "__main__":
    unittest.main()
