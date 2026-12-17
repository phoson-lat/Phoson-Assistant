import unittest
from datetime import datetime, timezone

from pydantic import ValidationError

from backend.models.delegated_task import DelegatedTask
from backend.models.worker_task import WorkerTask
from backend.schemas.delegated_task import DelegatedTaskCreate
from backend.tasks.scheduling import next_run_at, normalize_timezone, resolve_run_at, valid_cron
from backend.tasks.service import derive_status, token_digest


class SchedulingUnitTests(unittest.TestCase):
    def test_cron_validation(self):
        self.assertTrue(valid_cron("0 8 * * 1-5"))
        self.assertTrue(valid_cron("*/30 * * * *"))
        self.assertFalse(valid_cron(""))
        self.assertFalse(valid_cron("not a cron"))
        self.assertFalse(valid_cron("1 " * 200))

    def test_next_run_uses_timezone(self):
        after = datetime(2026, 1, 5, 12, 0, tzinfo=timezone.utc)  # Monday, 06:00 in Mexico City
        upcoming = next_run_at("0 8 * * 1-5", "America/Mexico_City", after=after)
        # 08:00 in UTC-6 on the same Monday is 14:00 UTC.
        self.assertEqual(upcoming, datetime(2026, 1, 5, 14, 0, tzinfo=timezone.utc))

    def test_timezone_normalization_rejects_unknown(self):
        self.assertEqual(normalize_timezone(None), "UTC")
        self.assertEqual(normalize_timezone("America/Mexico_City"), "America/Mexico_City")
        with self.assertRaises(ValueError):
            normalize_timezone("Mars/Olympus")


class RunAtTests(unittest.TestCase):
    def test_naive_run_at_is_read_in_the_task_timezone(self):
        resolved = resolve_run_at(datetime(2026, 12, 24, 9, 0), "America/Mexico_City")
        self.assertEqual(resolved, datetime(2026, 12, 24, 15, 0, tzinfo=timezone.utc))

    def test_run_at_with_offset_keeps_its_instant(self):
        aware = datetime.fromisoformat("2026-12-24T09:00:00+01:00")
        self.assertEqual(resolve_run_at(aware, "America/Mexico_City"), datetime(2026, 12, 24, 8, 0, tzinfo=timezone.utc))


class DelegatedTaskSchemaTests(unittest.TestCase):
    def test_once_requires_run_at_and_accepts_timezone(self):
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="T", instructions="I", trigger_kind="once")
        payload = DelegatedTaskCreate(title="T", instructions="I", trigger_kind="once",
                                      run_at="2026-12-24T09:00", schedule_timezone="America/Mexico_City")
        self.assertEqual(payload.run_at, datetime(2026, 12, 24, 9, 0))

    def test_run_at_and_cron_are_exclusive_to_their_triggers(self):
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="T", instructions="I", trigger_kind="manual", run_at="2026-12-24T09:00")
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="T", instructions="I", trigger_kind="once", run_at="2026-12-24T09:00",
                                schedule_cron="0 8 * * *")

    def test_manual_task_trims_values(self):
        payload = DelegatedTaskCreate(title="  Review PRs  ", instructions="  Check them  ")
        self.assertEqual(payload.title, "Review PRs")
        self.assertEqual(payload.instructions, "Check them")
        self.assertIsNone(payload.agent_id)
        self.assertEqual(payload.trigger_kind, "manual")

    def test_schedule_requires_valid_cron(self):
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="T", instructions="I", trigger_kind="schedule")
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="T", instructions="I", trigger_kind="schedule", schedule_cron="nope")
        payload = DelegatedTaskCreate(title="T", instructions="I", trigger_kind="schedule",
                                      schedule_cron="  0   8 * * *  ", schedule_timezone="UTC")
        self.assertEqual(payload.schedule_cron, "0 8 * * *")

    def test_schedule_fields_rejected_for_other_triggers(self):
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="T", instructions="I", trigger_kind="manual", schedule_cron="0 8 * * *")
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="T", instructions="I", trigger_kind="webhook", schedule_timezone="UTC")

    def test_blank_values_and_extra_fields_rejected(self):
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="   ", instructions="I")
        with self.assertRaises(ValidationError):
            DelegatedTaskCreate(title="T", instructions="I", unexpected="x")


class DelegatedTaskStatusTests(unittest.TestCase):
    def task(self, trigger_kind="manual", enabled=True, next_run_at=None):
        return DelegatedTask(id=1, user_id=1, conversation_id=1, title="T", instructions="I",
                             agent_id=1, trigger_kind=trigger_kind, enabled=enabled,
                             next_run_at=next_run_at)

    def worker_task(self, status):
        return WorkerTask(id=1, conversation_id=1, message_id=1, status=status, attempts=1, payload={})

    def test_pending_statuses_take_priority(self):
        self.assertEqual(derive_status(self.task("schedule"), [self.worker_task("done"), self.worker_task("running")]), "running")
        self.assertEqual(derive_status(self.task("manual"), [self.worker_task("queued")]), "queued")

    def test_failure_is_surfaced_for_scheduled_tasks(self):
        self.assertEqual(derive_status(self.task("schedule"), [self.worker_task("failed")]), "failed")

    def test_scheduled_and_webhook_wait_for_next_trigger(self):
        self.assertEqual(derive_status(self.task("schedule"), [self.worker_task("done")]), "scheduled")
        self.assertEqual(derive_status(self.task("webhook"), [self.worker_task("done")]), "listening")
        self.assertEqual(derive_status(self.task("webhook"), []), "listening")

    def test_manual_task_reports_latest_outcome(self):
        self.assertEqual(derive_status(self.task("manual"), [self.worker_task("done")]), "completed")
        # A cancelled run ends a manual task; scheduled tasks keep waiting for their next run.
        self.assertEqual(derive_status(self.task("manual"), [self.worker_task("cancelled")]), "cancelled")
        self.assertEqual(derive_status(self.task("schedule"), [self.worker_task("cancelled")]), "scheduled")
        self.assertEqual(derive_status(self.task("manual"), [self.worker_task("failed")]), "failed")

    def test_disabled_task_is_paused_unless_an_execution_is_pending(self):
        self.assertEqual(derive_status(self.task("schedule", enabled=False), [self.worker_task("done")]), "paused")
        self.assertEqual(derive_status(self.task("webhook", enabled=False), []), "paused")
        self.assertEqual(derive_status(self.task("schedule", enabled=False), [self.worker_task("running")]), "running")
        self.assertEqual(derive_status(self.task("manual", enabled=False), [self.worker_task("queued")]), "queued")

    def test_once_task_waits_then_reports_its_outcome(self):
        upcoming = datetime(2026, 12, 24, 15, 0, tzinfo=timezone.utc)
        self.assertEqual(derive_status(self.task("once", next_run_at=upcoming), []), "scheduled")
        self.assertEqual(derive_status(self.task("once", enabled=False, next_run_at=upcoming), []), "paused")
        self.assertEqual(derive_status(self.task("once"), [self.worker_task("done")]), "completed")
        self.assertEqual(derive_status(self.task("once"), [self.worker_task("failed")]), "failed")

    def test_token_digest_is_stable_sha256(self):
        digest = token_digest("secret-token")
        self.assertEqual(len(digest), 64)
        self.assertEqual(digest, token_digest("secret-token"))
        self.assertNotEqual(digest, token_digest("other-token"))


if __name__ == "__main__":
    unittest.main()
