"""Worker task statuses shared by the worker, the task API and the event stream."""

# A worker task in one of these statuses never runs again.
FINISHED = frozenset({"done", "failed", "cancelled"})
# "cancelling": the user stopped a running run and its worker is saving what it produced.
# "waiting": paused until the user approves or rejects a tool call.
PENDING = ("queued", "running", "cancelling", "waiting")
