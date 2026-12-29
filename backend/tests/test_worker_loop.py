import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from backend import worker


class _Stop(BaseException):
    """Ends the worker loop from inside a test."""


class WorkerLoopTests(unittest.TestCase):
    def test_loop_survives_errors_while_claiming_work(self):
        # For example: the worker starts before migrations have created its tables.
        process_one = AsyncMock(side_effect=[RuntimeError('relation "worker_tasks" does not exist'), _Stop()])
        with patch.object(worker, "process_one", process_one), \
                patch.object(worker, "enqueue_due_tasks", return_value=0), \
                patch.object(worker.proactivity, "enqueue_due_checks", return_value=0), \
                patch.object(worker.memory_learning, "enqueue_due", return_value=0), \
                patch.object(worker, "_erase_old_event_bodies", return_value=0), \
                patch.object(worker, "LOOP_ERROR_BACKOFF", 0.01), \
                self.assertLogs(worker.logger, level="ERROR") as logs:
            with self.assertRaises(_Stop):
                asyncio.run(worker.run_worker(poll_interval=0.01))
        self.assertEqual(process_one.await_count, 2)
        self.assertIn("Worker loop failed", logs.output[0])

    def test_failure_detail_is_bounded_and_redacts_secrets(self):
        detail = worker._failure_detail(RuntimeError("bad key sk-live1234567890abcd and Bearer abc.def " + "x" * 500))
        self.assertNotIn("sk-live", detail)
        self.assertNotIn("abc.def", detail)
        self.assertIn("[redacted]", detail)
        self.assertLessEqual(len(detail), worker.FAILURE_DETAIL_CHARS)
        self.assertEqual(worker._failure_detail(TimeoutError()), "TimeoutError")


if __name__ == "__main__":
    unittest.main()
