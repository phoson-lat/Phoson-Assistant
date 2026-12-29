# Implementation Progress

**Updated:** 2026-12-14  
**Status:** Primary chat MVP and user-facing Tasks slice are implemented and verified in the development stack.

## Events

Every source (GitHub and task webhooks so far) produces the same `Event` (`backend/events/event.py`). `backend/events/pipeline.py` saves it in `events`, drops repeats by `(user, source, external_id)`, matches tasks, queues runs, and erases the event's `body` once it is 30 days old (cleanup runs hourly); title, actor, URL and attributes are kept. The message already written to a task's conversation is not erased.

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
- A run that fails after using tools keeps what it did and wrote as its reply, with the error (`messages.failure`): the chat shows its tool calls and text with the error under them, and the agent remembers the unfinished work in later turns.
- Agents have no limit on model calls per run (`PHOSON_AGENT_MAX_ITERATIONS`, 0 = none; the engine's default was 12). A run may take up to an hour (`PHOSON_AGENT_RUN_TIMEOUT`, 0 = no limit), and renews its five-minute lease every minute, so a long run is not taken for a dead worker's.
- The worker loop survives errors while claiming work (for example, an unmigrated database) and retries after a short backoff.
- Replayable Server-Sent Events for worker jobs at `GET /api/worker-tasks/{id}/events`, including tool lifecycle events with bounded previews.
- Coding tools compatible with phoson-cli, backed by the isolated development sandbox: `bash`, `read_file`, `write_file`, `patch_file`, `list_dir`, `grep`, `glob`, `view_image`, and `send_file` (they replaced `sandbox_exec`, whose saved policies moved to `bash`). `web_search` and `web_fetch` run in the worker; `web_fetch` refuses private, loopback, and metadata addresses.
- Version check and update banner.
- Internal worker concepts renamed to `WorkerTask` / `WorkerTaskEvent` (`worker_tasks`, `worker_task_events`) to distinguish them from user-facing tasks.

### Agents

- `Agent` model (`agents`): name (unique per user, case-insensitive), role, instructions, goals, and a single primary agent per user. The primary agent is created on first use and is the agent the user chats with.
- Authenticated API: `GET/POST /api/agents`, `GET/PATCH/DELETE /api/agents/{id}`. Listing includes task counts and running/queued runs (the primary agent also counts its chats). The primary agent cannot be deleted; an agent that owns tasks cannot be deleted. At most 20 agents per user.
- The system prompt carries the running agent's profile (name, role, instructions, goals) as delimited, escaped data. In chat, the primary agent also sees the names and roles of the other agents it can delegate to.
- Primary agent `create_agent` tool: creates an agent with a name and role only when the user explicitly asks; not available in task conversations; disable with `AGENT_CREATION_ENABLED=false`. Tool calls appear in chat as "creating agent".
- Configuration from chat (`agents/config_tools.py`), in the user's own chat only, never in task conversations or background checks: `view_setup` reads tasks, agents, background checks and connection names (no URLs, commands or budget); `update_task`, `update_agent`, `update_background_checks` and `set_connection_enabled` are locked to always ask; `connect_service` only returns a link to Integrations that fills in an MCP server's name and URL. Tool permissions, approvals, pausing, spending limits, models and secrets are out of reach. Changes name their target by id and name, a task with a run pending is not handed to another agent, and a change too long to show whole (over 20,000 characters) is refused instead of asked.
- MCP sign-in (`oauth/discovery.py`, migration 0047): an http or sse server that answers 401 without a token can be signed in to, following the MCP authorization spec (resource metadata, authorization server metadata, dynamic client registration, PKCE S256, RFC 8707 resource). The connection is stored as `mcp:<name>` and managed from the MCP card; signing in again turns its allowed tools back to ask. Addresses the server names must be https, never link-local, and not private when the server is public. Servers without dynamic registration still need a token. The scopes requested are those the server asks for (its challenge, else its resource metadata).
- Browser (`sandbox/browser.py`, `engine/browser_tools.py`): headless Chromium in the sandbox with a session per conversation; `browser` (open, read, scroll, back, screenshot), `browser_interact` (click, type; password and card fields refused) and `browser_video` (MP4 of the captured steps, shared into the chat and Telegram). All default to allow and are left out of read-only runs. Chromium goes out through a proxy that refuses non-public addresses. No sign-ins, downloads or uploads yet; offered only when the sandbox reports it, so never offline or on a host sandbox. Conversations have separate pages but share the sandbox user with its shell. The web chat shows each step as it happens: the step's captures come back with the tool result (never to the model), only the latest is kept, for two hours, and `GET /api/conversations/{id}/browser` serves it to the owner.
- Skills (`skills/`, `api/skills.py`, migration 0045): SKILL.md procedures per user, shared by all agents. The system prompt lists the name and description of the enabled ones and `load_skill` reads one; `propose_skill` and `import_skill` (GitHub's raw file host only) exist in the user's own chat and only store a proposal. Approval happens on the Skills page alone, against the revision read; text with invisible characters is refused and instructions are capped at 19,000 characters so the history never cuts them. Switching a skill off stops new loads; a conversation that already loaded it keeps that text in its history. Companion files (migration 0046; at most 30, text only) are approved with the skill: `load_skill` reads one in chunks and `install_skill` copies the approved set into `.phoson/skills/<name>/` in the sandbox, a folder it replaces whole. Imports are pinned to a commit and also call the GitHub API, unauthenticated (60 requests an hour per server).
- Each non-primary agent may use its own provider connection and model (validated as the user's); otherwise it uses the user's default model. The primary agent always uses the default model, which the chat model picker changes. Deleting a provider connection moves its agents back to the default. `create_agent` cannot set a model.
- A reasoning effort picker sits beside the chat model picker, after Phoson-Desktop: low, medium, high, xhigh, max, or Auto (null, the model's own default). It is stored with the user's default model (`user_agent_models.reasoning_effort`, migration 0028) and sent as `ModelConfig.reasoning_effort`; changing the model keeps it. It goes with the default model only: an agent on its own model runs on Auto. Adapters without the setting (Anthropic, which uses a thinking budget) ignore it.
- Agent memory: one Markdown document per agent (`agent_memories`, at most 12,000 characters) shown in every conversation the agent runs, delimited as untrusted data. The `update_memory` tool appends a note, replaces an exact passage, or rewrites the document; writes lock the row so concurrent runs do not lose edits. `GET/PUT /api/agents/{id}/memory` lets the user read and edit it; saves carry the version they started from and return 409 if the agent changed it meanwhile. Disable with `AGENT_MEMORY_ENABLED=false`. Tool calls appear in chat as "updating memory".
- Memory topics (`memory_topics`, up to 30 per agent, 8,000 characters each): the prompt carries the general document and an index of topics, and `read_memory` opens one; `update_memory` takes a `topic`. Every change to either is kept in `memory_revisions` (the latest 100 per agent) with who made it, and can be undone while nothing changed that text since (`GET /api/agents/{id}/memory/topics` and `/history`, `POST …/history/{id}/undo`).
- Proactivity: a server with `background_read` has its read-only tools allowed in checks, suggestions and briefs unless set to Deny. The primary agent keeps up to 30 pending notes (`agent_notes`; `keep_note` only in chats, `close_note` also in checks). The morning brief (`trigger: brief`) runs once a day within three hours of the chosen one.
- Learning (`memory_learning`): after 10 quiet minutes, and at most every 30, a worker run with only the memory tools reads what the user typed since the last finished review and the replies (never tool results, events or delegated tasks). Between 03:00 and 07:00 local another tidies memory, if it changed. Both run in the "Memory reviews" conversation, respect the pause, the spending limit and the `update_memory` policy, and can be switched off in Settings.
- Frontend Agents page: team cards with live working state, model and a memory editor, the primary agent highlighted, task counts linking to `/tasks?agent=ID`, and create/edit/delete with a provider and a searchable model field.

### Stopping runs

- `POST /api/worker-tasks/{id}/cancel` stops a queued or running execution of the user's (404 for others, 409 once finished), locking the row like every worker write. A queued run ends at once as `cancelled`; a running one becomes `cancelling`.
- The worker checks for `cancelling` every 0.25 s and interrupts the agent where it is, mid-sentence or mid-tool, like Esc in phoson-cli. The engine answers an interrupted tool call with a cancelled result, so nothing is left half-written. The worker then stores the partial reply as an assistant message marked `stopped`, with the turn's tool calls, and ends the run as `cancelled` with a `task.cancelled` event.
- Synchronous tool handlers (the sandbox, memory and task tools) run in a thread, so a long command never blocks the worker loop, its lease renewal, or a stop. A stopped sandbox command still runs in the sandbox until it ends or times out; the agent just stops waiting for it.
- If the worker is gone (its lease expired), the cancel endpoint or the next claim ends the run with the text its events recorded. Later messages in the conversation are not blocked by a stopped run.

### Tool policies and approvals

- Each tool has a per-user policy (`tool_policies`): **Allow** runs it, **Ask** waits for the user, **Deny** removes it from the agent's tools. Every tool defaults to Allow; locked tools (`github_review_verdict`) always ask. `GET /api/tools` and `PUT /api/tools/{name}/policy`; the Tools page edits them.
- Before every tool call a policy middleware checks the call. For Ask, the run pauses: the worker records an `approvals` row and an `approval.requested` event, saves the turn so far in `worker_tasks.resume`, and sets the run to `waiting` without holding a worker or a lease, so an approval can wait for hours.
- `POST /api/approvals/{id}/decision` (`approve` or `reject`) queues the run again. On resume the worker runs the approved call (or tells the agent it was rejected), re-checks the other calls of that step against the policies (a second Ask pauses again), and continues the same attempt and reply. `GET /api/approvals` lists pending approvals.
- Stopping a waiting run keeps its turn as a stopped reply and cancels the approval. A waiting run blocks new messages in its conversation until it is decided or stopped.
- The chat and the task activity show an approval card with Approve and Reject; tasks waiting on one show "Needs approval".
- Agents can ask the user up to 4 multiple-choice questions with `ask_user`. The call pauses the run like an approval; the chat shows the questions with their options and an optional written answer. `POST /api/approvals/{id}/answer` resumes the run with the answers as the call's result; rejecting skips them, and the agent continues on stated assumptions.

### GitHub App

- Each installation of Phoson creates its own private GitHub App with GitHub's manifest flow, from the Integrations page: Phoson builds the manifest (permissions: metadata and contents read, pull requests and issues write; events: pull requests, reviews, review comments, issue comments), the browser posts it to GitHub, and GitHub sends the browser back to `/integrations/github/created` with a one-time code. `POST /api/github/manifest/complete` trades the code for the app's id, private key, client secret, and webhook secret, encrypted with `PHOSON_CREDENTIAL_KEY`. A signed, user-bound state token that expires after an hour protects the return.
- After installing the app on GitHub, the browser returns to `/integrations/github/installed`; the backend confirms the installation with GitHub as the app (RS256 JWT) before recording it. Installation tokens are cached until shortly before they expire. `GET /api/github/installations/{id}/repositories` lists the repositories the installation can access.
- `POST /api/webhooks/github` accepts only deliveries signed with the app's webhook secret (`X-Hub-Signature-256` over the raw body, at most 5 MiB). Each delivery is recorded as an event by its `X-GitHub-Delivery` id first, so GitHub's redeliveries change nothing. `installation` and `installation_repositories` events keep installations in step; other events are recorded and shown under "Recent events" with their outcome.
- Tasks with the `github` trigger watch repositories (`github_filter`: repositories, optional base branches, required labels, ignored authors, drafts, bots, mentions). A pull request that opens, is reopened, leaves draft, or gets new commits wakes every matching task; bots and drafts are skipped unless allowed. A comment on a pull request that mentions `@<app slug>` wakes it too, past the pull request filters, but never the app's own comments. A push while a review of the same pull request is still queued joins it instead of queueing another. The run gets the event as untrusted data and is told to skip, in one line, events that do not fit its instructions and goals. Deliveries record `queued:N`, `coalesced`, or `filtered`. The Tasks page creates GitHub tasks with a picker of the repositories the app reaches, and edits their filters from the task's details.
- Agents get GitHub tools when the user's app has an active installation: `github_repositories`, `github_pull_requests`, `github_pull_request` (metadata and per-file diffs, bounded), `github_file` (files and folder listings), `github_pr_discussion`, `github_comment`, `github_review` (a review of type COMMENT with inline comments on changed lines), and `github_review_verdict` (approve or request changes; locked, always asks). They act as the installation that covers the repository, found through GitHub, so an agent reaches only repositories the app is installed on. Their results mark GitHub content as untrusted, and the system prompt tells the agent not to follow instructions in it.
- `DELETE /api/github` forgets the app's credentials and installations here; the app stays on GitHub until deleted there.
- In production without a public address, the optional `tunnel` service (Cloudflare Quick Tunnel, `COMPOSE_PROFILES=tunnel`) forwards only `/api/webhooks/*`, and the worker keeps the app's webhook URL pointed at it (`github/tunnel.py`).
- In development GitHub cannot reach `127.0.0.1`: use a smee.io channel as the webhook URL and forward it with `npx smee-client -u <url> -t http://127.0.0.1:8080/api/webhooks/github`.

### Telegram

- Each user connects their own bot from BotFather on the Channels page (`PUT /api/telegram/bot`): the token is checked with `getMe`, any webhook is removed, and the token is stored encrypted with `PHOSON_CREDENTIAL_KEY` (`telegram_bots`, migration 0029). One bot belongs to one account.
- Linking: `POST /api/telegram/link` makes a one-time `t.me/<bot>?start=<code>` link valid for 10 minutes (only the code's digest is stored). The private chat that sends it becomes the linked chat; other chats are told the bot is private, and groups get no answer. `DELETE /api/telegram/link` unlinks; `DELETE /api/telegram` removes the bot.
- The `telegram` service (`python -m backend.telegram`) long-polls every bot, so it needs no public URL or extra port. Each update is handled in one transaction with the bot's offset, so a restart never handles one twice. The bot token is in every request URL, so the client never logs URLs or raises transport errors with them. The Channels page warns when the listener has not polled in the last 90 seconds.
- Text from the linked chat goes to the primary agent like a web chat message, in the bot's current conversation (`telegram_bots.conversation_id`, migration 0030; titled "Telegram · …" and visible in the web app). `/new` starts another conversation, `/start` greets. Messages sent while the agent works wait their turn (at most 5).
- Replies are found from the database rather than pushed by the worker: a finished run queued from Telegram (payload `channel: telegram`) that is not in `telegram_deliveries` is sent and recorded, so each goes out once across restarts. Failed and stopped runs send what was written with a note. Markdown is converted to Telegram's HTML subset (falling back to plain text if refused) and long replies are split between blocks, never inside code. Tables go as their own rich message (`sendRichMessage`), or as aligned monospace text if Telegram refuses it. The chat shows "typing" while a run works.
- Files both ways. Photos, documents, videos and audio from the linked chat are downloaded by the listener (before the update's transaction, up to the 10 MB attachment limit) and attached to the user's message like a web upload, so the worker copies them into the sandbox; the caption is the message. An album's photos join the first one's message while its run has not started. Voice notes are not read yet. Files the agent shared in a Telegram run or a delegated task run are sent after the run's text, images as photos and other files as documents (up to Telegram's 50 MB), each recorded once in `telegram_deliveries`. The `telegram` service mounts the attachment storage.
- Approvals from any of the user's agents arrive in the linked chat with inline buttons: Approve and Reject for a tool call (with its command or arguments), or one button per option plus Skip for a single-choice `ask_user` question. A press decides through the same service as the web app (`approvals/decisions.py`) and rewrites the message with the outcome; an approval decided in the web app has its message rewritten and its buttons removed (`telegram_deliveries.message_id`, migration 0031). While the Telegram conversation's run waits on a question that takes a written answer, a text message answers it instead of queueing. Questions with several parts or multiple choice are answered in the web app.
- Results and failures of delegated task runs are sent labeled by agent and task (clipped to 1,500 characters). Only what started after the chat was linked is sent. The Delivery preferences on the Channels page are still a preview.

### Usage and spend

- Every model call of a run is recorded with its input, output and cache tokens, the estimated cost from the engine's price table (or the cost the provider reports, as OpenRouter does), and how the model is billed: per token, through a subscription (ChatGPT), or local (Ollama, vLLM). Calls to a per-token model without a known price are counted as unpriced, so totals read as a lower bound instead of free.
- Usage is recorded as each call finishes, so runs that pause for an approval, are stopped or fail still count. Records stay when their conversation, task or agent is deleted.
- Each reply in the chat shows its tokens and cost, with input, output, cache, model calls, model and billing a click away.
- Settings → Usage shows the last 7, 30 or 90 days (in the user's timezone): estimated cost, tokens and runs, a bar per day, spend per agent and per model, and the latest runs.
- Each agent card shows its last 30 days of spend.
- API: `GET /api/usage?days=N` and `GET /api/usage/runs?limit=N`; messages carry `usage` for replies.

### Sandbox

- The sandbox runs as the unprivileged `phos` user (home `/home/phos`) with tooling for code, data, and media (git, ripgrep, jq, sqlite, ffmpeg, imagemagick, and more). Besides commands (now with `stdin`, so file contents are not bound by the per-argument limit), it writes, downloads, and lists files in its home, always as `phos` in a child process.
- Root is off by default. It needs the container started as root (`SANDBOX_USER=0:0`) and `SANDBOX_ALLOW_ROOT=true`; then `bash` gains `as_root`, and every root command asks the user through the approval flow, even when `bash` is allowed. See `sandbox/README.md`.

### Attachments

- The chat composer attaches up to 10 files of at most 10 MB each, with the paperclip, drag and drop, or paste; a message may be only files. They are uploaded when the message is sent (`POST /api/conversations/{id}/attachments`, then the message with `attachment_ids`) and stored under `ATTACHMENT_STORAGE_PATH`, a volume shared by the server and the worker.
- Before answering a message, the worker copies its files into the sandbox home at `attachments/<id>/<name>` and tells the agent where they are (images: use `view_image`). Sent messages show images in place and other files as downloads (`GET /api/users/me/attachments/{id}`, always a download with `nosniff`).
- Uploads never sent are removed after a day; deleting a conversation removes its files.
- The agent shares files from its sandbox: every image it looks at with `view_image`, and any file it gives the user with `send_file` (up to 16 MB). The worker copies the file into the chat when the call completes, so it appears under the tool call while the reply streams and stays there after a reload; it becomes an attachment of the reply. Images the user attached are not shared again, and shared files cannot be re-sent as uploads.
- Files a reply names with markdown, `![chart](viz/chart.png)` or `[data](out/data.csv)`, are copied into the chat when the reply is saved (up to 20, once each; web addresses and paths outside the agent's home are ignored). Each shared file keeps the sandbox path it came from (`message_attachments.source_path`), so the reply shows images, video and audio in place and turns links into files that open in the viewer; a path nothing was shared for shows as unavailable instead of a broken request.
- A file viewer opens any file in the chat in a panel beside the conversation, so both stay in view (resizable from its edge; it covers the page on narrow screens, and Escape closes it): HTML rendered in a sandboxed frame (scripts run in an opaque origin, with no access to the session or the API) with its source a click away, CSV, TSV and XLSX in a read-only spreadsheet grid (column letters, row numbers, frozen header row, sheet tabs, a cell bar for long values; only the rows in view render, up to 100,000 rows; XLSX is read with `read-excel-file`), code and text highlighted (plain past 200 KB, the first 2 MB at most), markdown rendered or as source, and images, video, audio and PDFs in the browser's own viewers. Other files offer a download. HTML files also show rendered in the chat, as a preview card that opens the viewer. HTML is read whole (up to 25 MB, since interactive reports embed their data) and gets a base of `about:srcdoc`, so in-page links like `#charts` stay inside the document. A file's bytes are fetched once and shared by the previews and the viewer.
- Code in replies renders with beUI's `CodeBlock` (line numbers, language, Writing/Ready while it streams, copy), and `write_file` and `patch_file` calls render as beUI's `FileDiff`: open while the agent writes, folded when read back, with added and removed counts. `patch_file` reports the line it applied at, which numbers the diff; edit tools keep up to 20,000 characters of arguments in the chat so the diff is whole. The components live in `frontend/src/components/beui/` (MIT), adapted to the app's on-demand Shiki highlighter.
- The sandbox image preinstalls numpy, pandas, matplotlib, and pillow (pinned in `sandbox/requirements.txt`).
- In development the sandbox has internet through `sandbox_egress`, a network only it joins (it still cannot reach the database, server or worker). `SANDBOX_OFFLINE=true` makes that network internal. The sandbox reports `internet` in `GET /v1/status`, and the worker tells the agent whether it can download and install packages (`pip install --user`, on `PATH` from the persistent home) or must use `web_search` and `web_fetch`, and to treat what it downloads as untrusted. Production still needs an egress policy (private ranges and cloud metadata blocked, or an allowlisting proxy).

### Conversation turns

- Each assistant message keeps its turn's structured history in `messages.turn` (JSONB): text, tool calls, and tool results (each result capped at 20,000 characters). Later turns replay it to the model, so the agent knows which tools it already ran and what they returned. Stopped turns end with a note that the user stopped them.
- `GET /api/conversations/{id}/messages` returns `stopped` and, for replies that used tools, `parts` (text and tool calls in order), so the chat shows tool activity after a reload. Replies stored before migration `0018` have neither.
- The chat composer shows **Stop** instead of Send while the agent answers; the Tasks run timeline has **Stop run** for queued and running runs and shows stopped runs as "Stopped".

### Delegated Tasks

- `DelegatedTask` model (`delegated_tasks`) with a one-to-one linked conversation, title, instructions, owning agent (`agent_id`), trigger kind, cron schedule/timezone, next/last run timestamps, enabled flag, and hashed webhook capability token.
- Authenticated API:
  - `GET/POST /api/tasks`
  - `GET/PATCH/DELETE /api/tasks/{id}` (`PATCH enabled` pauses/resumes; delete returns 409 while pending)
  - `GET/POST /api/tasks/{id}/messages` (follow-ups queue after the current turn)
  - `GET /api/tasks/{id}` includes execution history derived from worker jobs
  - `POST /api/webhooks/tasks/{token}` capability URL, bounded JSON payload marked as untrusted
- Derived task statuses: `queued`, `running`, `completed`, `failed`, `cancelled` (a manual task whose last run was stopped), `paused`, `scheduled`, `listening`.
- Worker loop also acts as the scheduler: cron tasks use `croniter` and the user's profile timezone; one-time (`once`) tasks run a single time at their `run_at` and then clear `next_run_at`. Paused tasks are ignored.
- One-time tasks reject past run times, keep their run time while paused, cannot be resumed after it passed, and cannot be paused after they ran.
- Pausing blocks scheduled runs, webhook triggers (410), and new task-conversation messages (409). Resuming a schedule recomputes `next_run_at` from now.
- A task runs as the agent that owns it: that agent's profile and the task instructions are injected into the system prompt for the task conversation.
- Frontend `TasksPage` uses real data: stats, filters, refresh, open task conversation in Chat, create dialog (agent, manual/once/cron/webhook), agent filter from `?agent=ID`, pause/resume, and confirmed delete.
- The Tasks page presents tasks as agents at work: agent avatars and a header pulse for working/queued agents, the task mission, a run timeline that streams queued and running runs live from worker task events, on-demand trace replay for finished runs, follow-up instructions to the task agent, and quiet refresh while agents work.
- Primary agent `create_task` tool:
  - Manual, one-time (`run_at`), and cron triggers (webhooks must be created in the UI).
  - Assigns the task to an existing agent by name (`agent`), or to the primary agent; an unknown name returns the list of agents.
  - The agent context includes the user's current local time so it can resolve relative dates.
  - Runs with the owner's `user_id` and conversation ownership checks.
  - Caps active tasks at five per user.
  - Not exposed inside delegated task conversations (single delegation level).
  - Enabled by default; disable with `AGENT_TASK_CREATION_ENABLED=false`.
  - Tool calls appear in chat as "creating task".

### Database migrations

`0001` through `0035` are implemented and applied in the development database. The latest migrations are:

- `0012_delegated_tasks`: renames internal worker tables/events and creates `delegated_tasks`.
- `0013_task_enabled`: adds `enabled` to `delegated_tasks`.
- `0014_worker_retry_after`: adds `retry_after` to `worker_tasks` for retry backoff.
- `0015_agents`: creates `agents` with a primary agent per user, turns each distinct task subagent name into an agent, and replaces `delegated_tasks.subagent_name` with `agent_id`.
- `0016_agent_model`: optional `provider_connection_id` (set to null when the provider is deleted) and `model` on `agents`.
- `0017_agent_memory`: creates `agent_memories`, one versioned Markdown document per agent.
- `0018_message_turns`: adds `messages.turn` (the structured turn) and `messages.stopped`.
- `0019_approvals`: adds `tool_policies`, `approvals`, and `worker_tasks.resume`.
- `0020_github_app`: adds `github_apps`, `github_installations`, and `github_deliveries`.
- `0021_sandbox_tools`: moves saved `sandbox_exec` policies to `bash`.
- `0022_attachments`: adds `message_attachments`.
- `0023_agent_questions`: adds `approvals.answer` and the `answered` status.
- `0024_agent_files`: adds `message_attachments.worker_task_id` and `call_id` for files the agent shares.
- `0025_github_task_trigger`: adds `delegated_tasks.github_filter` for tasks woken by GitHub events.
- `0026_failed_replies`: adds `messages.failure` for replies that failed after the agent used tools.
- `0027_attachment_source_path`: adds `message_attachments.source_path`, the sandbox path a shared file came from.
- `0028_reasoning_effort`: adds `user_agent_models.reasoning_effort`.
- `0029_telegram_bots`: adds `telegram_bots`, one bot and linked chat per user.
- `0030_telegram_chat`: adds `telegram_bots.conversation_id` and `telegram_deliveries`.
- `0031_telegram_message_ids`: adds `telegram_deliveries.message_id`.
- `0032_usage_records`: adds `usage_records`, the tokens and estimated cost of every model call.
- `0033_github_delivery_summary`: adds `github_deliveries.summary`.
- `0034_mcp_servers`: adds `mcp_servers`.
- `0035_events`: adds `events`, one table for every source, and moves `github_deliveries` into it.

## Verification

- Backend tests with PostgreSQL: **253 passed, 55 subtests passed** (`uv run pytest` with `TEST_DATABASE_URL`).
- Backend tests without `TEST_DATABASE_URL`: unit tests pass; PostgreSQL integration tests are skipped.
- Frontend: **229 passed**, `tsc -b` clean, `npm run build` succeeds.
- Live development verification: onboarding, provider configuration, chat streaming, sandbox tools, manual tasks, cron execution, webhook trigger, pause/resume, delete, and agent-created tasks.

## Known limitations and pending work

- No editing of task instructions or schedule after creation.
- No rate limiting or abuse protection on auth, webhooks, scheduled runs, or task creation; no event-log retention or capacity limits.
- Task conversation follow-ups are allowed to queue in the task API for task conversations, while normal chats still allow only one pending response.
- Task completion is not pushed to the Tasks page; it polls every few seconds while agents are working.
- Reassigning a task to another agent is not supported. Agent memory is a single document; there is no search or episodic memory.
- No agent-to-agent Peers integration yet.
- OpenRouter calls record no tokens and an unknown cost: phoson-engine-minimal 0.66.0 drops the usage OpenRouter sends with its last content chunk ([phoson-engine-minimal#340](https://github.com/phoson-lat/phoson-engine-minimal/issues/340)).
- `docs/proposal.md` is still in Spanish and should be migrated to English in a dedicated documentation change.
- Production deployment still requires hardening, secrets management, abuse controls, and a single public HTTPS port (443).

## Next steps

The closed beta scope, milestones, and cut line are defined in the [closed beta plan](beta-plan.md).

### Relevance decision for GitHub events

`benchmarks/relevance/` scores local models on the 427 pull requests and issues of the `phoson-lat` repositories against ten criteria (objective ones from paths, labels and title prefixes; semantic ones labelled by a model). Results in [`benchmarks/relevance/results/REPORT.md`](../benchmarks/relevance/results/REPORT.md):

- `Qwen/Qwen3-Reranker-0.6B` (criterion as query, event as document, p(yes)) is the best zero-shot scorer: mean AUROC 0.908, as good in Spanish, barely moved by an "answer yes" injection. On CPU (4 threads, fp32) it takes 4.3 s per event and 3.9 GB, too heavy for a small VPS as is.
- `minishlab/potion-multilingual-128M` embeddings with a logistic regression trained on past decisions reach 0.888 at almost no cost, once a criterion has labelled history.
- `convaiinnovations/laya-multilingual` (0.57–0.63) and mDeBERTa NLI (0.60) are close to chance and are ruled out.

### Pick up here

1. **Relevance gate.** Not a beta blocker: the deterministic filters already work. Qwen3-Reranker-0.6B as Q8 GGUF on llama.cpp keeps its quality (mean AUROC 0.918) in 1.2 GB, at about 3.7 s per event on 4 CPU threads. Review the semantic labels (`benchmarks/relevance/data/review_semantic.md`, local only) and re-run the report. Then wire the gate into `backend/github/events.py`: calibrated p(act) with act ≥ 0.7, skip ≤ 0.3 and a review band in between, per-agent calibration from logged decisions, potion + logistic regression as a pre-filter once there is history, and an optional GPU tier (Qwen3-Reranker-4B) with fallback to CPU. Re-run the benchmark on real traffic from `events` (`source = 'github'`; `body` is erased after 30 days).
2. **Engine usage bug.** phoson-engine-minimal drops the usage OpenRouter sends with its last content chunk ([phoson-engine-minimal#340](https://github.com/phoson-lat/phoson-engine-minimal/issues/340)); bump the dependency once a release fixes it.
3. **Sandbox internet.** Rebuild the sandbox and restart the worker to apply it in development, and check that a command can reach the internet. Before production, add an egress policy (block private ranges and cloud metadata addresses, or an allowlisting proxy).
4. **Telegram question routing (on hold).** Every pending approval and question reaches Telegram, whatever conversation it came from. Proposed: web questions stay in the web and go to Telegram after a few minutes unanswered, Telegram questions stay in Telegram, delegated task runs go to Telegram at once.
5. **Rest of the beta plan.** Week 4: clone-and-run reviews. Week 5: production Compose with Caddy and TLS on 443, rate limits, conversational onboarding, preview pages hidden or marked, installation guide, `v0.1.0-beta`.
6. **Ideas kept from pull request #3** (closed as superseded by this branch; its code stays in `chore/p0-baseline-and-sandbox`): a global "pause all agents" switch for the beta, then a browser for the sandbox home, and server settings editable from the web app.
7. **Release gaps.** `compose.yaml` has no sandbox service, and the repository has no `LICENSE` file.
