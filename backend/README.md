# Backend development

The development stack is started from the repository root:

```sh
docker compose -f docker-compose.dev.yml up --build
```

Open <http://localhost:8080/> for the Vite frontend and <http://localhost:8080/api/health> for the FastAPI health check. Source changes are mounted into the containers for development reload. Rebuild the images after changing dependencies.

PostgreSQL runs in a separate container with its own persistent development volume. `PORT`, `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` can be configured in the environment. Defaults are for local development only. The agent worker is optional and uses the `agent` Compose profile.

## Initial setup

Apply migrations explicitly and issue a setup code from a trusted terminal:

```sh
docker compose -f docker-compose.dev.yml exec server alembic upgrade head
docker compose -f docker-compose.dev.yml exec server python -m backend.cli
```

The code expires after one hour by default. It is sensitive: do not share it or save it in logs. Use it with `POST /api/setup/complete`; `GET /api/setup/status` reports whether setup is complete. API documentation is available at <http://localhost:8080/api/docs>.

## Agent worker

Configure `PHOSON_CREDENTIAL_KEY` in an ignored local `.env` file before starting server and worker. Generate it once with `python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'` in an environment with cryptography installed. Keep it secret, back it up securely, and use the same value for both processes: losing it makes stored provider credentials unrecoverable. Never commit the key or provider credentials.

Apply migrations, create a provider connection using the authenticated API, and select its model with `PUT /api/users/me/agent/model` before sending a message. For Ollama, set `PHOSON_OLLAMA_ALLOWLIST` to an exact, administrator-trusted base URL reachable from both containers (comma-separated if needed). This is a trusted configuration, not a DNS-rebinding defense; enforce network egress restrictions. Hosted provider URLs are fixed.

```sh
docker compose -f docker-compose.dev.yml exec server alembic upgrade head
docker compose -f docker-compose.dev.yml --profile agent up -d --build worker
```

Authenticated clients can create a conversation with `POST /api/conversations`, send a message using `POST /api/conversations/{id}/messages`, and poll `GET /api/conversations/{id}/messages` for the response. A message and its task are committed together. Use `GET /api/conversations/{id}/messages/{message_id}/task` to inspect task status. Only one response can be pending per conversation; failures are retried up to three times. Processing is at-least-once: retries may incur duplicate model calls. The worker has no agent tools unless the sandbox is enabled; the development Compose stack starts the sandbox by default and enables `sandbox_exec` for the worker. The worker container itself is not a security sandbox. The in-memory EventManager is not involved in this persistent path.

## Provider connections

Authenticated clients can query `GET /api/providers/catalog`, manage `GET/POST /api/users/me/provider-connections` and `PATCH/DELETE /api/users/me/provider-connections/{id}`, test a connection with `POST .../{id}/test`, and discover models with `GET .../{id}/models`. Supported providers are OpenAI, Anthropic, OpenRouter, Ollama, vLLM, and ChatGPT (created through device authorization, see below). API keys are write-only and encrypted in the database; omitting `api_key` on PATCH preserves it. The test and model-list endpoints query the upstream service and can fail independently. Deleting the selected connection clears the model selection. A provider test is not a guarantee that a selected model can be used.

## ChatGPT device authorization

ChatGPT uses the Codex subscription device authorization flow, not an OpenAI API key. With credential encryption configured, call `POST /api/users/me/provider-connections/chatgpt/device/start` with an optional `name`, show the returned `user_code` and `verification_uri`, and poll `POST /api/users/me/provider-connections/chatgpt/device/poll/{authorization_id}` at the returned interval. Poll returns `pending`, `complete` with `provider_connection_id`, or `expired`; 429 means polling too quickly. Tokens remain encrypted on the server and are refreshed by the worker. ChatGPT model discovery uses the signed-in subscription's Codex model catalogue; connection testing remains unimplemented. Provider compatibility and authorization have only been tested with mocked upstream responses; validate upstream availability and terms before deployment.

## Streaming and reconnection

Authenticated clients can stream a worker task with `GET /api/worker-tasks/{task_id}/events` using `Authorization: Bearer <token>`. The response uses Server-Sent Events. Events are persisted and ordered by their per-task `id`; reconnect with `Last-Event-ID` set to the last fully processed ID to replay subsequent events. In browsers, use `fetch` streaming rather than native `EventSource` so the bearer header can be sent without putting credentials in a URL. Internal worker jobs use the `WorkerTask` model (`worker_tasks`) and are distinct from the user-facing delegated tasks below.

Events include `attempt.started`, `assistant.delta` (`content`), `tool.composing` (`tool`), `tool.started` (`tool`, `call_id`), `tool.completed` (`tool`, `call_id`, `success`), `attempt.failed`, `assistant.completed` (`content`), and `task.failed`. Tool events carry bounded previews of arguments, results, and errors; full tool data is not stored. Each event's JSON data includes `attempt`. Clear the partial output on a new `attempt.started`: retries are separate model calls. The stream ends after all stored events for a completed or failed task are delivered. Only the owning user can access the stream. Streaming currently stores every delta in PostgreSQL and has no retention policy; avoid production use until buffering, retention, and capacity limits are designed. Model reasoning is not exposed.

## Delegated tasks

User-facing tasks have their own durable record (`DelegatedTask`, table `delegated_tasks`), linked one-to-one to a `Conversation` used as the task conversation, and an assigned subagent stored as a name and instructions. Creating a task is atomic with its conversation and, for manual tasks, its first user message and worker job. Authenticated owners can manage them with:

- `GET /api/tasks`, `POST /api/tasks`, `GET /api/tasks/{id}`, `PATCH /api/tasks/{id}` (`enabled` false/true to pause/resume), `DELETE /api/tasks/{id}` (409 while pending)
- `GET/POST /api/tasks/{id}/messages` for the task conversation; unlike ordinary chats, follow-up messages queue after the current turn
- `GET /api/worker-tasks/{worker_task_id}/events` for the latest worker job's stream

Task status is derived from the conversation's worker jobs and trigger: `queued`, `running`, `completed`, `failed`, `paused`, `scheduled` (cron), or `listening` (webhook). Pausing stops scheduled runs and makes webhook triggers return 410; resuming a schedule recomputes `next_run_at` from now. Paused tasks also reject new follow-up messages. The worker loop also acts as the scheduler: each tick it enqueues one run for due `schedule` tasks using `schedule_cron` and `schedule_timezone` (croniter, user timezone by default) and advances `next_run_at`. Webhook tasks return a one-time capability URL (`/api/webhooks/tasks/{token}`); only its SHA-256 digest is stored. Triggers accept a bounded JSON body, include the payload in the user message marked as untrusted data, and require no bearer header. Webhooks, schedules, and task creation have no rate limiting or retention yet; keep the deployment private until those controls exist. The worker must be running for scheduled and webhook runs to execute. The primary agent also gets a `create_task` tool (manual or cron triggers only, never webhook) when `AGENT_TASK_CREATION_ENABLED` is not false (default enabled); it enforces the owner's `user_id`, caps active tasks at five per user, and is not exposed in delegated task conversations so subagents cannot create further tasks.

## Authentication

After setup, `POST /api/auth/login` accepts email and password and returns a bearer token valid for 12 hours. Send it in the `Authorization: Bearer <token>` header to `GET /api/auth/me`; `POST /api/auth/logout` revokes that session. Tokens are sensitive credentials. Only their digests are stored in the database.

Profile photo upload is implemented (`POST/GET /api/users/me/avatar`). Rate limiting is not implemented, and authentication is not production-ready without abuse protection and TLS.

## Tests

Run the backend tests from `backend/`:

```sh
uv sync
uv run pytest
```

Integration tests require a disposable PostgreSQL database and are skipped when `TEST_DATABASE_URL` is unset:

```sh
TEST_DATABASE_URL=postgresql://phoson:change-me@localhost:5432/phoson_test uv run pytest
```

Run the frontend tests from `frontend/`:

```sh
npm ci
npm test
```

Stop the stack with `docker compose -f docker-compose.dev.yml down`. This is a local development scaffold without TLS or complete authentication and must not be exposed to the internet or used in production. Production design must preserve the single public port 443 with TLS requirement.
