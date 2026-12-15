"""Worker task statuses shared by the worker, the task API and the event stream."""

# A worker task in one of these statuses never runs again.
FINISHED = frozenset({"done", "failed", "cancelled"})
PENDING = ("queued", "running")
