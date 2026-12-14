# Repository guidelines

- Write all project documentation in English, including README files, architecture proposals, code comments, docstrings, and user-facing technical documentation.
- Write commit messages, pull request titles and descriptions, issue text, and other repository collaboration materials in English.
- Write identifiers, log messages, and technical error messages in English. Product-facing copy and localization may use other languages when explicitly required.
- When modifying existing non-English documentation, translate the affected content into English; migrate the remaining material as part of a dedicated documentation change.
- Do not commit credentials, secrets, local environment files, generated caches, or build artifacts.
- Treat the current Docker Compose setup as a local development scaffold, not a production-ready deployment. Preserve the documented single-public-port TLS requirement in production designs.

## Project status (2026-12-14, end of day)

### Branch and commits

- Active branch: `chore/p0-baseline-and-sandbox` — 21 commits ahead of `main`
  (`5aca6b6`), **not pushed yet**. Working tree clean; dev stack stopped
  (`docker compose -f docker-compose.dev.yml --profile sandbox-experimental down`,
  volumes preserved).
- Commit themes: test baseline + LF normalization; sandbox user rename to
  `phos` and opt-in root; admin server settings + connector persistence;
  phoson-cli-compatible sandbox tools; sandbox privilege-drop fixes;
  sudo/question interactions, attachments, sandbox file browser;
  in-thread settled interaction cards; shared attachments volume;
  persisted task stop.

### Implemented

- Chat MVP core: onboarding (single admin, setup code), bearer auth,
  conversations/messages persisted in PostgreSQL, worker with leases/retries
  (at-least-once), replayable SSE with token streaming and tool
  composing/running/completed rendering in the thread.
- Providers from the UI: OpenAI, Anthropic, OpenRouter, Ollama, vLLM and
  ChatGPT (device flow); per-user connections with encrypted write-only
  keys, connection tests, model discovery, agent-model selection + chat
  model picker. Hosted base URLs are fixed in code; Ollama/vLLM URLs must
  exactly match an allowlist (private/loopback IP literals only).
- Settings → Server (admin): Ollama/vLLM allowlists, version repository,
  sandbox enable/root toggles with live sandbox status. DB settings are
  seeded from env on first read; afterwards the DB wins.
- Connectors with real persistence: integrations, channels, tool
  policies and autonomy settings (encrypted secrets). OAuth handshakes are
  **not** implemented — token/manual credential configuration only.
- Agent tools with phoson-cli names/schemas executed **inside the
  sandbox**: `bash`, `read_file`, `write_file`, `patch_file`, `list_dir`,
  `grep`, `glob`, `view_image` (multimodal), plus `web_search`/`web_fetch`
  reused from phoson-cli (SSRF-pinned transport), the raw `sandbox_exec`
  tool, and a `questions` tool (1–4 multiple-choice + free text).
  Deferred: memory tools, subagents (`agent`/`agents`, needs the
  delegated-task domain), `skill`, bash background mode.
- Sandbox: Debian + Python 3.12 + essential tooling (git, jq, ripgrep,
  fd-find, ffmpeg/ffprobe, ImageMagick, sqlite3, archives). The server
  starts as root only to drop to `phos` (uid 10001) per command.
  Internal network only (no egress); server + worker join that network,
  the sandbox stays off `default`. Persistent home `/home/phos` volume,
  shared by all conversations (single sandbox instance for now).
- Interactions in the thread: per-command sudo approvals (90 s) and agent
  questions (120 s) via a polling DB broker; cards render in-thread
  (beUI ToolApproval/ApprovalCard anatomy, neutral frame, settled results
  anchored after their user message and persisted across reloads).
- Attachments: upload (≤10 MB, drag & drop + paste + paperclip), linked
  to the user message, copied into the sandbox home by the worker each
  turn; sandbox file browser with preview/download in the chat header.
- Persisted stop: `tasks.stop_requested_at` + terminal `cancelled`
  status. Checked at token/tool boundaries, during broker waits, and
  before sandbox executions; queued stopped tasks never run; partial
  replies are persisted; failures carry bounded reasons. A sandbox
  command already executing is **not** killed mid-flight (≤120 s cap).
- Tests: backend 74 unit passed (28 integration skipped without
  `TEST_DATABASE_URL`; 100 total passed when run against an ephemeral
  Postgres in an earlier round), frontend 148 passed + production build,
  sandbox 10 passed. Migrations validated up/down/up on fresh Postgres;
  dev DB is at `0016_task_stop (head)`.

### Key decisions

- Launch scope: v0.1 is the single-admin self-hosted **web chat**;
  delegated tasks/subagents, Telegram, and the proactive/multi-agent
  roadmap (`docs/proposal.md`) are post-MVP. Agents/Tasks pages are still
  sample-data previews — decide next: build the delegated-task domain
  (docs/chat-mvp-technical-proposal.md stages 2–3) or hide them from the
  signed-in nav for launch.
- Configure everything possible from the UI, but secrets/infrastructure
  stay in env by design: `DATABASE_URL`, `POSTGRES_*`, `PORT`,
  `PHOSON_CREDENTIAL_KEY`, `SANDBOX_INTERNAL_SECRET`, `SANDBOX_URL`,
  `ATTACHMENT_STORAGE_PATH`. Local dev `.env` (gitignored, never commit)
  currently defines `PHOSON_CREDENTIAL_KEY`, `SANDBOX_INTERNAL_SECRET`
  and `SANDBOX_ALLOW_ROOT=true`; losing the credential key makes stored
  provider keys unrecoverable.
- Root execution needs **both** gates: the admin UI toggle (password
  re-authentication + explicit confirmation, audit-logged) and the
  sandbox service env kill-switch `SANDBOX_ALLOW_ROOT`. The UI status
  reports both and warns on mismatch.
- Tool policies: `deny` removes tools; `ask` does not yet open an
  approval flow for non-root tools (root commands always approve).
  Autonomy `paused_all` is enforced; level/budgets are stored, not yet
  enforced.
- Frontend/backend test runs are reliable on a native filesystem copy
  (`/tmp/opencode/...`); on `/mnt/c` Vitest workers time out during
  startup. Node 25 works but emits engine warnings (prefer 22/24).

### Known limitations / next steps (launch blockers first)

- Push the branch, open the PR, add CI (no `.github/workflows` yet;
  include Postgres-backed integration tests). Publish a GitHub Release
  `v0.1.0` (version-check needs a release to ever fire) and add a
  `LICENSE` file.
- Run a full E2E on a clean instance with a real provider (fresh setup →
  provider → streamed turn → refresh/reconnect → failure handling →
  ownership isolation). ChatGPT device flow is only mock-tested upstream.
- Production hardening: single public 443/HTTPS, fail-fast secrets
  (Compose defaults are `change-me`), login/setup rate limiting, SSE
  event retention/caps (every delta is persisted today), backups/ops
  documentation, observability beyond `/health`.
- Production Compose lacks the sandbox service and `SANDBOX_*` wiring
  (dev-only today, experimental profile); decide launch posture.
- Decide Agents/Tasks preview fate; then connectors OAuth handshakes,
  memory/subagent tools, approval flow for `ask` policies, allowlist
  audit UI, admin roles if multi-user ever arrives (today every user is
  admin by DB constraint).
- Translate `docs/proposal.md` (still Spanish) or archive it as history.

### Resume tomorrow

```sh
docker compose -f docker-compose.dev.yml --profile sandbox-experimental up -d --build
# http://localhost:8080/  (worker now starts by default; sandbox needs the profile)
curl http://localhost:8080/api/health

cd backend && uv run pytest tests -q            # add TEST_DATABASE_URL for integration tests
cd frontend && npm ci && npm test && npm run build
python3 -m unittest discover -s sandbox -v
```
