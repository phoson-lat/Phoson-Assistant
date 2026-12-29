# Changelog

All notable changes to Phoson Assistant are documented in this file.

## [0.1.25] - 2026-12-29

### Changed
- When you send a message it moves near the top and the reply is read from its start; the view follows while you stay at the end, and a button takes you back after scrolling up.
- Folded tool calls show readable names, such as "Linear: list issues", instead of their ids.

## [0.1.24] - 2026-12-29

### Changed
- The notice of a new release sits at the foot of the sidebar, with a button that opens where to update; it no longer covers the top of the page.
- Telegram conversations are read-only in the web app: you answer them in Telegram.

## [0.1.23] - 2026-12-29

### Added
- Background checks can read the services you choose: turn on each one in Settings → Proactivity.
- A morning brief at the hour you choose, on Telegram, optionally also as a voice note.
- Your agent keeps pending notes that its checks follow up on; see and delete them in Settings → Proactivity.

### Changed
- The time zone is taken from your device until you choose one; before, it stayed on UTC.

### Fixed
- The sidebar lists your conversations from the server, so those from other browsers, Telegram and the agent's own runs show up.

### Removed
- Settings → Data, which was a mock-up: its export and delete buttons did nothing.

## [0.1.22] - 2026-12-29

### Added
- Agent memory by topics: agents keep the details of a project or a person apart and open them when needed. Read, edit and delete them from the agent's memory.
- A history of memory changes, with undo.
- The agent learns from your conversations on its own once you have been quiet for a while, and tidies its memory at night. Turn it off in Settings → Autonomy & safety.

## [0.1.21] - 2026-12-28

### Added
- Settings → Autonomy & safety warns when agents run commands directly on the server instead of in the sandbox.
- Watch the agent's browser while it works: a view beside the chat shows each step, with what it is about to click or type marked.

### Changed
- Tools of connected MCP servers are loaded on demand when they would take much of the model's context: the agent finds them with `discover`, so each request is far smaller.

### Fixed
- Installations that run commands on the server no longer keep an old sandbox container running, with the network access it was created with.

## [0.1.20] - 2026-12-28

### Added
- Google Workspace: Docs, Sheets, Slides, Tasks, Chat (it cannot send, but can mark messages as read) and Contacts, next to Gmail, Calendar and Drive. Pick them on the Google card.
- Google Classroom, for accounts enrolled in Google's developer preview.
- Each MCP server has an icon, taken from its site or an image you upload, and the chat shows it when an agent uses its tools.

### Changed
- Calendar and Drive now use Google's variant for assistants, which cannot delete events or share files. Reconnect Google to move to it.
- The setup steps say to mark the OAuth client as used by an AI agent; without it Google rejects the token.

### Fixed
- With some providers, such as OpenAI, a reply failed when a connected MCP server had a tool with a regular expression they do not accept, such as Dokploy's.

## [0.1.19] - 2026-12-28

### Security
- In the production setup the sandbox shared a network with the database and the server, so the agent's commands could reach them. It now has its own networks, shared only with the worker, and runs locked down like in development (read-only system, no capabilities, 2 GB of memory). `SANDBOX_OFFLINE=true` now really cuts its internet.

### Added
- Sign in to any MCP server that asks for it, such as Dokploy: add it in Integrations without a token and Phoson offers to sign in, showing where you are sent.
- A browser for agents, in the sandbox: they open sites that need JavaScript, click and fill in forms, and send you a video of what they did. It is not signed in anywhere, never types passwords or card numbers, and only reaches public addresses. The sandbox image is larger.
- Skills: procedures your agents follow, in the SKILL.md format. Ask the agent to write one, or import one from a public GitHub repository, from the chat or the new Skills page.
- Nothing is used until you read the whole text and approve it. A change to a skill in use waits for you while the approved version stays.
- A skill brings the whole folder: references and scripts, pinned to the commit you imported. You review every file, and agents run the scripts only in the sandbox. Skills with files that cannot be read, such as archives or images, are not imported.

## [0.1.18] - 2026-12-28

### Added
- Set things up from the chat: ask the agent to edit, pause or resume tasks, change an agent's name, role, instructions or goals, adjust background checks, or turn a connection on or off. Every change waits for your approval.
- To connect a service, the agent gives you a link to Integrations, with the server's name and address filled in. Tokens and keys are only typed there, never in the chat.

The agent cannot change tool permissions, approvals, pausing, spending limits or models.

## [0.1.17] - 2026-12-28

### Changed
- Approval requests are laid out by what they do: commands, file diffs, GitHub comments and reviews with their line comments, and emails or messages. Every argument is still shown, and "Show exact arguments" gives the call as it was sent.
- Tool results that are structured data read as labelled fields and lists, with the raw text one click away.

### Fixed
- The "as root" warning on approvals was gray instead of red.

## [0.1.16] - 2026-12-26

### Added
- Suggestions: your agent proposes up to three things worth doing, once a day while Proactivity is on, or when you press "Suggest something" on an empty chat. Accept or dismiss them there or on Telegram. Nothing is done until you accept; automations open the task form for you to review and save.

### Changed
- Background checks no longer add a proposal to their messages; suggestions replace that.

## [0.1.15] - 2026-12-23

### Added
- Settings → Autonomy & safety now works: pause all your agents, which also stops what is running, and set a monthly spending limit that is checked before each run.
- Settings → Voice: with OpenRouter, the speech model and its Spanish and English voices can be chosen. Speed also applies to models that have no speed control of their own.

### Removed
- The preview autonomy levels, token budget and approval note in that section, which were never saved or applied.

## [0.1.14] - 2026-12-23

### Changed
- Voice settings moved from the Telegram card to Settings → Voice. They apply to the web chat and Telegram, can be changed without a Telegram bot and are kept when the bot is disconnected. Current choices are carried over.

### Fixed
- Dictation in the web chat used the default transcription model instead of the one chosen.

## [0.1.13] - 2026-12-23

### Added
- Web chat: a microphone to dictate messages (needs HTTPS or localhost) and a button to read a reply aloud. They use the voices and services chosen on the Telegram card.
- The transcription model of OpenRouter or Groq can be chosen.
- Proactivity (Settings → Proactivity): your agent checks on its own what you ask it to watch, new events and recent requests, and tells you on Telegram only when something deserves it. It can also suggest new things. Checks only read, respect active and quiet hours, and have a daily spending limit. Off by default.

### Fixed
- A voice note longer than it declares is refused before it is sent to an outside service, and a reply without a transcript falls back to this server.
- Changing another voice setting no longer discards a Groq key being typed.

## [0.1.12] - 2026-12-23

### Added
- Voice notes can be transcribed with OpenRouter or Groq, and replies spoken with OpenRouter, chosen on the Telegram card. This server stays the default and takes over if the service fails. Audio and reply text are sent to the service chosen.

## [0.1.11] - 2026-12-23

### Added
- Voice settings on the Telegram card: whether voice notes are understood, when replies are spoken, the Spanish and English voices and the speaking speed (1.15× by default). Agents can change the replies and speed when asked.

### Changed
- Long replies, and ones that are mostly code or tables, are only written. Replies that will be spoken are asked to be short.
- Voice is faster: models load at start, transcription searches fewer alternatives, and both are timed in the `telegram` logs.
- `PHOSON_TTS_VOICE_ES` and `PHOSON_TTS_VOICE_EN` are replaced by the settings in the web app.

## [0.1.10] - 2026-12-22

### Added
- Telegram voice notes: they are transcribed on your server (Whisper) and answered like written messages. The speech model is downloaded on the first one.
- A voice note in Spanish or English is also answered with a voice note, synthesized on your server (Supertonic 3 and Kokoro).

## [0.1.9] - 2026-12-22

### Added
- Tool calls of known services show their logo, and ClickUp, Jira and Confluence have theirs.

## [0.1.8] - 2026-12-22

### Added
- Connect Notion, Linear, Jira and Confluence, ClickUp, Slack and Google Workspace by signing in (OAuth). Each adds its hosted MCP tools, which ask for approval until allowed in Tools.

### Changed
- Events from GitHub and task webhooks share one shape, one table (`events`) and one path to the tasks they wake. The migration moves the GitHub delivery history into it.
- The text of a stored event is erased after 30 days; the rest stays as history.

### Removed
- The unused in-memory event manager.

## [0.1.7] - 2026-12-22

### Changed
- The system prompt carries the date only, and a message sent a day or more after the previous one says when, so the provider's prompt cache survives between turns.
- Agents read the clock with a new `current_time` tool, used for relative scheduling.
- Requests send the conversation as the cache session, and identify as `phoson-assistant` to OpenRouter and ChatGPT.

### Fixed
- Pasting a URL or other text with a colon into the MCP token header field no longer splits it.

## [0.1.6] - 2026-12-22

### Changed
- Integration cards are full width: content no longer overflows them, repeated GitHub events are grouped and MCP tools show as tags.
- Tools are grouped in collapsible cards with a search, per-group totals and a control to set a whole group at once. Allowing all of an MCP server's tools asks to confirm.

### Fixed
- The MCP form says which field was refused, and accepts a token or header pasted with its `Bearer` prefix.
- A malformed tool definition from one MCP server no longer removes every MCP tool from a run.

## [0.1.5] - 2026-12-22

### Added
- MCP servers over HTTP, SSE and stdio: connect them in Integrations, with a Linear quick start. Their tools ask for approval until allowed. See `docs/mcp.md`.
- An `mcp-runner` service that runs stdio MCP servers apart from Phoson's secrets and data.

## [0.1.4] - 2026-12-21

### Changed
- Answers to a GitHub mention start by mentioning the commenter and quoting their question.

### Fixed
- The worker's informational messages, such as the webhook address it registers with GitHub, are now logged.
- A failed update leaves the installation's checkout on its branch, not detached, so `git pull` keeps working.

## [0.1.3] - 2026-12-21

### Added
- Optional `tunnel` service: servers without a public address receive GitHub webhooks through a Cloudflare Quick Tunnel, and the GitHub App's webhook URL is updated automatically.

## [0.1.2] - 2026-12-21

### Fixed
- Agents can list the repositories and pull requests the GitHub App reaches, and browse folders. Before, every GitHub tool needed a repository already named, so agents searched the sandbox for GitHub credentials.

## [0.1.1] - 2026-12-21

### Added
- Settings -> About checks for new releases and lets the administrator install them. A new `updater` service backs up the database, pulls the release's images and restarts the stack.
- Releases publish `backend`, `web`, `sandbox` and `updater` images to GHCR for amd64 and arm64.

### Fixed
- The production Compose stack and the installer's host-sandbox mode now start the `telegram` service, so linked bots receive and answer messages.
- Markdown tables in replies are sent to Telegram as native tables (Bot API 10.1 rich messages), falling back to aligned monospace text.

## [0.1.0] - 2026-12-21

### Added
- Persistent agents with per-agent provider/model overrides and versioned Markdown memory notes.
- Delegated tasks with manual, cron, one-time, webhook, and GitHub pull request triggers.
- GitHub App manifest setup, installation sync, signed webhooks, delivery summaries, and PR review tools.
- Telegram bot integration for chat, file sharing, notifications, and inline approval/question buttons.
- Approval system for sensitive tool calls and in-thread agent questions.
- Spend visibility: token usage and estimated cost tracking per call, run, and agent.
- Isolated sandbox container with internet access and optional host-sandbox mode (`SANDBOX_HOST_MODE=true`).
- Production Docker Compose stack with Caddy automatic TLS on port 443, automatic Alembic migrations on startup, production `backend/Dockerfile`, and required secret checks.
- In-memory sliding-window rate limiting on login, webhooks, and task creation.
- Migration graph unit test and PostgreSQL round-trip integration test (`test_migrations.py`, `test_migrations_integration.py`).
- Colored interactive CLI (`backend.cli`) and `install.sh` installer using the Phoson-Web braille ASCII logo and violet palette.
- MIT `LICENSE` and deployment guide (`docs/deployment.md`).

### Changed
- Bumped `phoson-engine-minimal` from `0.66.0` to `0.74.0` (resolving OpenRouter usage reporting).
- Removed mock delivery settings and upcoming-channel placeholders from `ChannelsPage`; cleared `PREVIEW_SECTIONS`.
- Kept existing loggers enabled in Alembic `fileConfig` (`disable_existing_loggers=False`).
