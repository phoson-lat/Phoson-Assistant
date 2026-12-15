# Implementation Progress

**Updated:** 2026-12-14  
**Status:** Primary chat MVP and user-facing Tasks slice are implemented and verified in the development stack.

## Implemented

### Platform and developer workflow

- FastAPI backend, PostgreSQL, worker, nginx proxy, and Vite frontend run together through Docker Compose.
- Root `compose.yaml` repaired: uses `backend/Dockerfile.dev`, runs the worker as `backend.worker`, includes credential, Ollama, and vLLM settings, and persists avatars.
- Development Compose provides valid development-only defaults for credential encryption and sandbox authentication, and starts the sandbox by default with a healthcheck.
- CI workflow (`.github/workflows/ci.yml`) runs backend tests with a PostgreSQL service and frontend tests plus production build.
- Backend test setup is reproducible: `pytest` is a development dependency and integration tests run with `TEST_DATABASE_URL`.
- `FastAPI(root_path="/api")` deprecation removed; uvicorn now receives `--root-path /api` in `Dockerfile.dev`.

### Authentication, setup, and account

- First-run setup code CLI, onboarding completion, login/logout, 12-hour bearer sessions, and ownership checks.
- User profile, preferences, password change, and avatar upload/download.
- Provider connections for OpenAI, Anthropic, OpenRouter, Ollama, vLLM, and ChatGPT device authorization; API keys are encrypted at rest with `PHOSON_CREDENTIAL_KEY`.
- Agent model selection and provider discovery/testing.

### Chat and agent runtime

- Persistent conversations and messages; sending a message creates a worker job atomically.
- Durable worker with leases, retries (three attempts, waiting 10 s and then 60 s between them), and fencing tokens.
- A failed attempt records a reason code and a short, secret-redacted error detail in its events and logs; the web app shows them.
- An attempt that already ran tools is never retried automatically, after an error or an expired lease, so tool effects are not repeated; a failed run no longer blocks later messages in its conversation.
- The worker loop survives errors while claiming work (for example, an unmigrated database) and retries after a short backoff.
- Replayable Server-Sent Events for worker jobs at `GET /api/worker-tasks/{id}/events`, including tool lifecycle events with bounded previews.
- Opt-in `sandbox_exec` tool backed by the isolated development sandbox.
- Version check and update banner.
- Internal worker concepts renamed to `WorkerTask` / `WorkerTaskEvent` (`worker_tasks`, `worker_task_events`) to distinguish them from user-facing tasks.

### Delegated Tasks

- `DelegatedTask` model (`delegated_tasks`) with a one-to-one linked conversation, title, instructions, assigned subagent name, trigger kind, cron schedule/timezone, next/last run timestamps, enabled flag, and hashed webhook capability token.
- Authenticated API:
  - `GET/POST /api/tasks`
  - `GET/PATCH/DELETE /api/tasks/{id}` (`PATCH enabled` pauses/resumes; delete returns 409 while pending)
  - `GET/POST /api/tasks/{id}/messages` (follow-ups queue after the current turn)
  - `GET /api/tasks/{id}` includes execution history derived from worker jobs
  - `POST /api/webhooks/tasks/{token}` capability URL, bounded JSON payload marked as untrusted
- Derived task statuses: `queued`, `running`, `completed`, `failed`, `paused`, `scheduled`, `listening`.
- Worker loop also acts as the scheduler: cron tasks use `croniter` and the user's profile timezone; one-time (`once`) tasks run a single time at their `run_at` and then clear `next_run_at`. Paused tasks are ignored.
- One-time tasks reject past run times, keep their run time while paused, cannot be resumed after it passed, and cannot be paused after they ran.
- Pausing blocks scheduled runs, webhook triggers (410), and new task-conversation messages (409). Resuming a schedule recomputes `next_run_at` from now.
- Subagent name and task instructions are injected into the system prompt for the task conversation.
- Frontend `TasksPage` uses real data: stats, filters, refresh, open task conversation in Chat, create dialog (manual/once/cron/webhook), pause/resume, and confirmed delete.
- The Tasks page presents tasks as agents at work: agent avatars and a header pulse for working/queued agents, the task mission, a run timeline that streams queued and running runs live from worker task events, on-demand trace replay for finished runs, follow-up instructions to the task agent, and quiet refresh while agents work.
- Primary agent `create_task` tool:
  - Manual, one-time (`run_at`), and cron triggers (webhooks must be created in the UI).
  - The agent context includes the user's current local time so it can resolve relative dates.
  - Runs with the owner's `user_id` and conversation ownership checks.
  - Caps active tasks at five per user.
  - Not exposed inside delegated task conversations (single delegation level).
  - Enabled by default; disable with `AGENT_TASK_CREATION_ENABLED=false`.
  - Tool calls appear in chat as "creating task".
- Agents section removed from frontend navigation, routes, and code; `/agents` falls back to `/chat`.

### Database migrations

`0001` through `0014` are implemented and applied in the development database. The latest migrations are:

- `0012_delegated_tasks`: renames internal worker tables/events and creates `delegated_tasks`.
- `0013_task_enabled`: adds `enabled` to `delegated_tasks`.
- `0014_worker_retry_after`: adds `retry_after` to `worker_tasks` for retry backoff.

## Verification

- Backend tests with PostgreSQL: **114 passed, 32 subtests passed** (`uv run pytest` with `TEST_DATABASE_URL`).
- Backend tests without `TEST_DATABASE_URL`: unit tests pass; PostgreSQL integration tests are skipped.
- Frontend: **154 passed**, `tsc -b` clean, `npm run build` succeeds.
- Live development verification: onboarding, provider configuration, chat streaming, sandbox tools, manual tasks, cron execution, webhook trigger, pause/resume, delete, and agent-created tasks.

## Known limitations and pending work

- No actions for cancelling an in-flight execution, approvals, or editing task instructions/schedule after creation.
- No rate limiting or abuse protection on auth, webhooks, scheduled runs, or task creation; no event-log retention or capacity limits.
- Task conversation follow-ups are allowed to queue in the task API for task conversations, while normal chats still allow only one pending response.
- Task completion is not pushed to the Tasks page; it polls every few seconds while agents are working.
- No independent reusable subagents entity; subagent identity is stored per task.
- No agent-to-agent Peers integration yet.
- `docs/proposal.md` is still in Spanish and should be migrated to English in a dedicated documentation change.
- Production deployment still requires hardening, secrets management, abuse controls, and a single public HTTPS port (443).

## Next steps

The closed beta scope, milestones, and cut line are defined in the [closed beta plan](beta-plan.md).
