# Closed Beta Plan

**Status:** Agreed scope, in progress  
**Updated:** 2026-12-14  
**Target:** closed beta in 4–6 weeks (late January 2027)  
**Audience:** 1–5 developers who self-host Phoson Assistant on their own Linux VPS with Docker Compose and a domain

This plan turns the [MVP proposal](proposal.md) and the [chat MVP technical proposal](chat-mvp-technical-proposal.md) into a concrete closed beta. See [implementation progress](progress.md) for what is already built.

## Beta goal

A tester installs Phoson Assistant on a VPS, creates a **persistent agent that reviews GitHub pull requests**, and works with it from the web app and Telegram:

1. When a pull request is opened or updated in a connected repository, the agent decides whether it is relevant, reviews it, and posts its review.
2. Approving the pull request or requesting changes waits for the user's approval, which can be given from Telegram.
3. The agent keeps notes about each repository's conventions and the feedback it receives, and uses them in later reviews.
4. The user can talk to the primary agent from Telegram, which can delegate work to other agents and reports results, failures, and pending approvals.
5. The server can restart at any point without losing agents, tasks, pending approvals, or runs.

## Scope decisions

| Area | Decision |
|---|---|
| Agent model | An **agent** is a persistent entity with identity, role, goals, memory, tools, and permissions. **Agents own tasks**: a task is work assigned to an agent with its triggers (manual, cron, once, webhook, GitHub event). Existing per-task subagent fields migrate to agents. |
| Models | Several provider connections per installation. **Each agent may use its own provider and model**; agents without one use the user's default model. Deleting a provider moves its agents back to the default. |
| Onboarding | After the provider form, a **welcome chat** where the primary agent learns its name and personality and offers integrations. **Secrets never go through the chat**: the agent offers an integration as a card whose button opens the regular setup form. Skippable, with the agent form as the fallback. |
| Memory | Per-agent persistent **Markdown notes** the agent reads and updates through tools. The full episodic/semantic memory system is out of scope. |
| GitHub access | A **GitHub App** per installation, created with the GitHub App manifest flow. Webhooks are verified with the app's secret; the agent acts with the app's bot identity. |
| Review depth | Diff and related files through the GitHub API by default. **Cloning the repository and running tests or linters in the sandbox is opt-in per repository.** |
| Autonomy | The agent may **post review comments without approval**. Approving a pull request, requesting changes, or any write to the repository requires user approval. |
| Event relevance | **Deterministic filters first** (repository, branch, draft state, labels, author), then the model judges the remaining events against the agent's goals (Kriterion v0). |
| Telegram | **Full channel.** The user chats with the **primary agent**, which delegates to other agents. Notifications and approval requests from every agent arrive in the same chat, labeled by agent. Each installation uses its own bot token. |
| Spend | **Visibility only**: tokens and estimated cost per run and per agent, from `phoson_llm` usage events and pricing. No automatic caps. |
| Deployment | Production Compose with **Caddy** terminating TLS automatically on the single public port **443**. A Dokploy template and an install script come after the beta. |
| Accounts | One administrator per installation, as today. No multi-user hosting. |

## Milestones

Each milestone ends with its acceptance criteria covered by tests and verified in the development stack.

### Week 1 — Reliability and persistent agents

- Fix the worker failures seen in development: the lease-recovery query error and execution `RuntimeError`s.
- Cancel a queued or running execution from the web app.
- `Agent` entity with API and the Agents section back in the web app.
- Migrate existing delegated tasks to agents; tasks reference their agent.
- Per-agent provider and model, falling back to the user's default model, chosen in the agent form.
- Agent memory notes: tools to read and update them, visible and editable in the web app.

**Done when:** a user creates an agent with its own model, assigns it a scheduled task, cancels a run, and the agent's notes persist across runs and restarts.

### Week 2 — GitHub and approvals

- GitHub App manifest flow, installation, and repository selection.
- Signed webhook endpoint: event → filters → model relevance decision → run.
- Tools to read pull request metadata, diff, and files, and to post a review comment.
- **Approval system:** an action that needs approval is persisted as pending; the user approves or rejects it in the web app; the run resumes or stops accordingly.

**Done when:** opening a pull request in a connected repository produces a review comment, and an approve/request-changes action waits for and honors the user's decision.

### Week 3 — Telegram

- Bot setup with the user's BotFather token and secure linking of the user's Telegram chat.
- Conversations per channel with shared agent memory; the primary agent answers in Telegram.
- Notifications for results and failures, and approval requests with inline buttons.

**Done when:** the user asks the primary agent in Telegram to check a pull request, receives the result there, and approves a pending action with a button.

### Week 4 — Clone-and-run reviews and spend visibility

- Per-repository option to clone into the sandbox and run tests or linters, with time and resource limits.
- Token usage and estimated cost per run and per agent in the web app.

**Done when:** an opted-in repository gets a review informed by its test results, and the user can see what each agent run cost.

### Week 5 — Release readiness

- Production Compose with Caddy, production images, migrations on start, and startup refusal without user-provided secrets.
- Rate limiting for login, webhooks (GitHub, Telegram, task), and task creation.
- Conversational onboarding: after connecting a provider, a welcome chat sets the primary agent's name and personality through a tool limited to its own profile, and offers GitHub and Telegram as cards that open their setup forms.
- Hide or clearly mark preview-only pages (Channels, Integrations, Tools, Settings sections).
- Installation guide for a VPS with a domain, known limitations, and how to report issues.
- Tagged release `v0.1.0-beta`.

**Done when:** a tester following only the guide installs the beta on a fresh VPS over HTTPS and completes the beta goal.

## Cut line

If the schedule slips, cut in this order and ship the rest:

1. Clone-and-run reviews move after the beta; diff-based reviews remain.
2. Conversational onboarding moves after the beta; the agent form remains.
3. Telegram starts with notifications and approvals; chatting with the primary agent follows in week 6.

## Out of scope for the beta

- Multi-user hosting, MFA, and per-user sandbox isolation.
- Automatic spend caps.
- Agent-to-agent collaboration beyond the primary agent delegating tasks; Phoson Peers.
- Full memory system (episodic, semantic, procedural, consolidation).
- Execution outside the sandbox on the host.
- Dokploy template and install script.
- Backups; the installation guide documents what to back up.
