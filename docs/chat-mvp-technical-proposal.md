# Primary Chat, Task Subagents, and Peers: MVP Proposal

**Status:** Draft for discussion; proposed behavior is not yet implemented.  
**Scope:** A primary assistant chat, task-specific subagents and conversations, and an evaluation of Phoson Peers for agent-to-agent communication.

## Product experience

The primary chat is the user's entry point. The primary agent can propose or delegate work to a subagent, while the user follows the task and can talk directly to that subagent in a task-specific conversation. The primary agent receives relevant results, decisions, and blockers and can incorporate them into its response; it does not need to receive every message automatically.

For example, a user asks for a product launch proposal. The primary agent delegates a cost analysis to a subagent. In the task conversation, the user adds a budget constraint. The subagent updates its analysis and reports the relevant constraint and outcome to the primary agent. The user can inspect the task and its conversation throughout.

A **task** is the durable unit of work; a **subagent** is an actor assigned to work on it; a **task conversation** is the user-visible thread with that subagent. These concepts should remain distinct even if the first version supports only one subagent per task. Internal worker jobs may also be called tasks in the current implementation; the domain design must distinguish them from user-facing delegated tasks.

## Current baseline

- The authenticated frontend already uses the backend for chat and some settings, while the Agents and Tasks pages use example data and preview actions.
- FastAPI persists conversations and messages in PostgreSQL. Sending a message creates a message and a worker task together. The current API allows only one pending response per conversation.
- The worker uses leases and retries, persists task events, and provides model responses. Processing is at-least-once, so retries can duplicate model calls. The persistent worker currently runs without agent tools; it is not a security sandbox.
- Authenticated clients can consume replayable task events over SSE. Every streamed delta is currently persisted without a retention policy.
- The existing worker task is associated with a chat message; it is not yet the user-facing delegated task and subagent model proposed here. There is no established Assistant integration with Phoson Peers.
- The Compose setup is a local development scaffold, not a production deployment. See [backend development](../backend/README.md) for operational details and current limitations.

## Proposed architecture

```text
User ── primary chat ── primary agent
                           │ delegates and receives outcomes
                           ▼
                     delegated task
                           │
User ── task conversation ── subagent ◄──► other agents
                                             optional Peers adapter

Assistant: ownership, durable state, conversations, execution and audit
```

Assistant should own authorization, task and conversation history, execution state, and the user-visible record. The agent-to-agent transport should sit behind an interface rather than define the data model. A task conversation must be explicitly linked to its task and assigned subagent, not merely be an undifferentiated private chat. Whether to reuse the existing conversation and message tables is an implementation decision that requires a migration and ownership design.

For an initial version, use one subagent per delegated task, at most one delegation level, explicit time and resource limits, and narrowly scoped context and capabilities. Delegation must not automatically grant new permissions. Store the assignment and meaningful outcomes in Assistant. Define what context was shared with the child and what is reported back to the parent; make this visible to the user where practical.

If the user writes while a subagent is executing, the proposed behavior is to persist the message and process it after the current turn. It must not be silently discarded or represented as having interrupted the current turn. Cancellation and changes to an in-flight operation require a separate, tested design.

## Phoson Peers evaluation

The local sibling project `phoson-engine-minimal` contains `phoson_plugin_peers`; the following describes its documented behavior, not an existing Assistant integration. Its README and source are the authoritative reference for the specific engine version used during implementation.

- Peers connects named, independent Phoson CLI sessions in the same team. Each session retains its own context, tools, and permission policy. It does not automatically turn internal subagents into peers.
- `peer_list` discovers active teammates. `peer_send` sends asynchronously and can queue for an offline recipient. `peer_ask` requires an active recipient and waits for its final turn response; it does not stream partial responses. A busy recipient handles the message after its current turn.
- The current transport uses filesystem mailboxes in a shared team directory and presence heartbeats. It requires a shared filesystem; it is not a general network transport. Mailboxes are transport state, not a replacement for Assistant's durable conversation and task history.
- Peer messages are untrusted. The team namespace is not a per-agent access-control list; agents with access to the shared team directory can message one another. Each recipient applies its own permission policy. Forwarding-depth and deadlock checks are useful safeguards, not security isolation.

Peers is a candidate for agent-to-agent messaging, but its host wake loop, lifecycle, process model, shared storage, failure semantics, and compatibility with Assistant's runtime must be tested before adoption. In particular, the Assistant worker currently has no tools in its persistent path. Do not assume that simply enabling the plugin supplies independent managed agents, reliable exactly-once delivery, user chat streaming, authentication, or distributed deployment.

## Reliability and security requirements

- Authenticate and authorize every task, subagent conversation, event stream, and operation using the owning user's access rules. Never use a peer name or team alone as an authorization boundary.
- Treat user content, model outputs, tool results, and peer messages as untrusted. Scope credentials, tools, shared context, and filesystem access to the minimum required; require user approval for consequential actions.
- Enforce budgets for subagent count, depth, execution time, model usage, message size, retries, and event volume. Prevent uncontrolled agent-to-agent loops.
- Persist user messages, task state, relevant inter-agent messages or summaries, outcomes, and audit metadata in Assistant as appropriate. Define how pending messages and outcomes are reconciled after process failure; test duplication, timeouts, offline peers, and ordering rather than assuming delivery guarantees.
- Define behavior for cancellation, active tasks when a conversation is deleted, data retention, and sensitive information in logs and events. Avoid exposing credentials in model context or events.
- Keep development Compose private. Production design must preserve the single public HTTPS port 443 and add appropriate abuse protection, isolation, and other deployment controls.

## Suggested delivery stages

1. **Validate the existing primary chat.** Run the application and its test suites; verify onboarding, provider configuration, a complete streamed turn, refresh, failure handling, and ownership isolation. Make test setup reproducible and reconcile outdated documentation.
2. **Define the domain and user flow.** Decide how a delegated task, subagent, execution, and task conversation relate to existing worker tasks and conversations. Specify approval, state transitions, context sharing, and user messages received while busy.
3. **Build a narrow vertical slice.** Persist one delegated task and one assigned subagent, expose authenticated task and conversation APIs, and let the user read and send task-conversation messages. Connect the Tasks UI to real data. Start with a controlled delegation trigger; automatic model-driven delegation is a separate capability.
4. **Evaluate Peers with a focused proof of concept.** Run a primary agent and a subagent with distinct identities and a shared filesystem; test asynchronous messaging, replies, busy/offline behavior, restart, timeouts, and persistence in Assistant. Compare the result with a simpler in-process adapter before committing to a transport.
5. **Add bounded orchestration.** Integrate the chosen transport and runtime, surface results and blockers to the primary agent, enforce budgets and permission boundaries, and cover failure, recovery, duplicate handling, and cross-user isolation in tests.
6. **Harden operations.** Design event retention and capacity limits, observability, abuse controls, deployment security, and isolation before broader or internet-facing use.

A first vertical slice is complete when an authenticated user can follow a real delegated task, exchange persistent messages with its assigned subagent, see a result or failure after refresh, and no other user can access that data. Peers is an integration choice to validate, not a prerequisite for claiming that basic task conversations work.

## Open decisions

1. Should delegation happen automatically within predefined limits, or should the user approve a proposed plan first?
2. Is a subagent created for one task or reusable across tasks? What happens to it after completion?
3. Which task-conversation messages and results are shared with the primary agent, and when?
4. How should new user instructions, cancellation, and approval requests interact with a running turn?
5. Which data is the source of truth at each delivery step, and what guarantees are required after a crash or duplicate delivery?
6. Is the filesystem-based Peers host lifecycle suitable for the intended deployment, or should a different adapter be used?
