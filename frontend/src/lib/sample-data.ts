/*
 * Local sample content for the frontend preview. Nothing here comes from or is
 * sent to the backend. Shapes loosely follow the entities in docs/proposal.md
 * (Agent, Task, TaskExecution, Approval, Policy, channel threads).
 */

/* ── Agents ──────────────────────────────────────────────────────────────── */

export type AgentStatus = 'Active' | 'Draft'
export type Agent = { id: string; name: string; description: string; status: AgentStatus; updated: string; tasks: string }

export const agents: Agent[] = [
  { id: 'support', name: 'Customer support', description: 'Answers common questions and helps customers find the right solution.', status: 'Active', updated: '2 hours ago', tasks: '128 conversations' },
  { id: 'writer', name: 'Content writer', description: 'Creates clear, on-brand copy for product pages, emails, and social posts.', status: 'Active', updated: 'Yesterday', tasks: '46 tasks completed' },
  { id: 'research', name: 'Research assistant', description: 'Turns broad questions into concise, well-organized research briefs.', status: 'Active', updated: '2 days ago', tasks: '32 reports created' },
  { id: 'notes', name: 'Meeting notes', description: 'Summarizes discussions and turns decisions into actionable next steps.', status: 'Draft', updated: '1 week ago', tasks: 'Not published' },
]

export const agentName = (id: string) => agents.find(agent => agent.id === id)?.name ?? id

/* ── Channels ────────────────────────────────────────────────────────────── */

export type ChannelId = 'web' | 'telegram'
export type ChannelKind = ChannelId | 'whatsapp' | 'slack' | 'email' | 'discord'

export const channelLabel: Record<ChannelKind, string> = {
  web: 'Web',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  slack: 'Slack',
  email: 'Email',
  discord: 'Discord',
}

/* ── Chat threads ────────────────────────────────────────────────────────── */

export type ToolCall = { name: string; detail: string; status: 'done' | 'error'; duration: string }
export type ApprovalRequest = { id: string; action: string; detail: string; risk: 'Medium' | 'High' }

export type ChatMessage =
  | { id: string; role: 'user'; text: string; time: string }
  | { id: string; role: 'agent'; text: string; time: string; tools?: ToolCall[]; approval?: ApprovalRequest; stopped?: boolean }

export type Thread = {
  id: string
  title: string
  channel: ChannelId
  agentId: string
  updated: string
  unread?: boolean
  messages: ChatMessage[]
}

export const threads: Thread[] = [
  {
    id: 'pr-review',
    title: 'Review open pull requests',
    channel: 'web',
    agentId: 'research',
    updated: '10 min ago',
    messages: [
      { id: 'm1', role: 'user', text: 'Can you review the open pull requests in phoson-engine and tell me which ones need attention first?', time: '09:12' },
      {
        id: 'm2',
        role: 'agent',
        time: '09:13',
        tools: [
          { name: 'GitHub', detail: 'list_pull_requests · phoson-engine', status: 'done', duration: '1.2s' },
          { name: 'GitHub', detail: 'get_pull_request_diff · #142', status: 'done', duration: '2.4s' },
          { name: 'Sandbox', detail: 'pytest tests/test_scheduler.py', status: 'done', duration: '18s' },
        ],
        text: 'There are 3 open pull requests. **#142 (scheduler retries)** should go first: it changes retry backoff and the tests pass, but it is missing a migration for the new `retry_after` column. #139 and #137 are small documentation fixes and can wait.',
      },
      { id: 'm3', role: 'user', text: 'Leave a review comment on #142 about the missing migration.', time: '09:15' },
      {
        id: 'm4',
        role: 'agent',
        time: '09:15',
        text: 'I drafted the comment. Posting to GitHub is an external action, so it needs your approval first.',
        approval: { id: 'ap-1', action: 'Post review comment on GitHub', detail: 'phoson-engine #142 · "The new retry_after column needs an Alembic migration before this can merge."', risk: 'Medium' },
      },
    ],
  },
  {
    id: 'daily-brief',
    title: 'Morning brief',
    channel: 'telegram',
    agentId: 'research',
    updated: '08:00',
    unread: true,
    messages: [
      {
        id: 'd1',
        role: 'agent',
        time: '08:00',
        tools: [
          { name: 'Google Calendar', detail: 'list_events · today', status: 'done', duration: '0.8s' },
          { name: 'Gmail', detail: 'search · is:unread label:important', status: 'done', duration: '1.1s' },
        ],
        text: 'Good morning. You have 2 meetings today (10:00 design review, 15:30 vendor call) and 4 important unread emails. The vendor sent a revised quote that is 8% lower than last week.',
      },
      { id: 'd2', role: 'user', text: 'Thanks. Draft a reply to the vendor accepting the new quote.', time: '08:04' },
      {
        id: 'd3',
        role: 'agent',
        time: '08:05',
        text: 'Draft ready. Sending external email requires approval.',
        approval: { id: 'ap-2', action: 'Send email', detail: 'To: sales@vendor.example · "Re: Revised quote — accepted"', risk: 'High' },
      },
    ],
  },
  {
    id: 'support-faq',
    title: 'Update support FAQ',
    channel: 'web',
    agentId: 'support',
    updated: 'Yesterday',
    messages: [
      { id: 's1', role: 'user', text: 'Add an entry to the FAQ explaining how to reset two-factor authentication.', time: '17:40' },
      {
        id: 's2',
        role: 'agent',
        time: '17:41',
        tools: [{ name: 'Sandbox', detail: 'edit docs/faq.md', status: 'done', duration: '0.4s' }],
        text: 'Added a "Resetting two-factor authentication" section to `docs/faq.md` with the recovery-code flow and a link to the support form.',
      },
    ],
  },
  {
    id: 'launch-copy',
    title: 'Launch announcement copy',
    channel: 'telegram',
    agentId: 'writer',
    updated: 'Mon',
    messages: [
      { id: 'l1', role: 'user', text: 'Write three short options for the launch tweet.', time: '11:02' },
      { id: 'l2', role: 'agent', time: '11:02', text: '1. Your agents now keep working when you log off.\n2. Persistent, proactive agents — self-hosted.\n3. Meet the assistant that follows up for you.' },
    ],
  },
]

/* ── Tasks ───────────────────────────────────────────────────────────────── */

export type TaskState = 'Executing' | 'WaitingApproval' | 'Scheduled' | 'Completed' | 'Failed' | 'Paused'
export type Trigger = { kind: 'schedule' | 'webhook' | 'channel' | 'manual'; label: string }
export type Execution = { id: string; started: string; duration: string; status: 'Completed' | 'Failed' | 'Running' | 'Cancelled'; note: string }

export type Task = {
  id: string
  title: string
  agentId: string
  state: TaskState
  trigger: Trigger
  lastRun: string
  nextRun?: string
  executions: Execution[]
}

export const tasks: Task[] = [
  {
    id: 't-brief',
    title: 'Morning brief',
    agentId: 'research',
    state: 'Scheduled',
    trigger: { kind: 'schedule', label: 'Weekdays at 08:00' },
    lastRun: 'Today 08:00',
    nextRun: 'Tomorrow 08:00',
    executions: [
      { id: 'e1', started: 'Today 08:00', duration: '24s', status: 'Completed', note: 'Sent to Telegram' },
      { id: 'e2', started: 'Yesterday 08:00', duration: '31s', status: 'Completed', note: 'Sent to Telegram' },
    ],
  },
  {
    id: 't-pr',
    title: 'Review new pull requests',
    agentId: 'research',
    state: 'WaitingApproval',
    trigger: { kind: 'webhook', label: 'GitHub · pull_request.opened' },
    lastRun: '10 min ago',
    executions: [{ id: 'e3', started: '10 min ago', duration: '—', status: 'Running', note: 'Waiting for approval to post review comment' }],
  },
  {
    id: 't-inbox',
    title: 'Triage support inbox',
    agentId: 'support',
    state: 'Executing',
    trigger: { kind: 'schedule', label: 'Every 30 minutes' },
    lastRun: 'Running now',
    nextRun: 'In 30 min',
    executions: [
      { id: 'e4', started: 'Just now', duration: '—', status: 'Running', note: 'Classifying 6 new emails' },
      { id: 'e5', started: '30 min ago', duration: '42s', status: 'Completed', note: '3 emails labeled, 1 draft reply' },
    ],
  },
  {
    id: 't-faq',
    title: 'Update support FAQ',
    agentId: 'support',
    state: 'Completed',
    trigger: { kind: 'channel', label: 'Web chat' },
    lastRun: 'Yesterday 17:41',
    executions: [{ id: 'e6', started: 'Yesterday 17:41', duration: '9s', status: 'Completed', note: 'Edited docs/faq.md in sandbox' }],
  },
  {
    id: 't-report',
    title: 'Weekly metrics report',
    agentId: 'writer',
    state: 'Failed',
    trigger: { kind: 'schedule', label: 'Mondays at 09:00' },
    lastRun: 'Mon 09:00',
    nextRun: 'Next Mon 09:00',
    executions: [
      { id: 'e7', started: 'Mon 09:02', duration: '1m 10s', status: 'Failed', note: 'Postgres integration timed out (retry 2 of 2)' },
      { id: 'e8', started: 'Mon 09:00', duration: '1m 05s', status: 'Failed', note: 'Postgres integration timed out' },
    ],
  },
  {
    id: 't-notes',
    title: 'Summarize weekly planning call',
    agentId: 'notes',
    state: 'Paused',
    trigger: { kind: 'manual', label: 'Manual' },
    lastRun: 'Last week',
    executions: [{ id: 'e9', started: 'Last week', duration: '1m 40s', status: 'Completed', note: 'Summary sent to Web chat' }],
  },
]

/* ── Tools and policies ──────────────────────────────────────────────────── */

export type Policy = 'allow' | 'ask' | 'deny'
export type ToolGroup = 'Sandbox' | 'Web' | 'Communication' | 'Memory' | 'Integrations'

export type Tool = { id: string; name: string; description: string; group: ToolGroup; policy: Policy; source?: string; locked?: boolean }

export const tools: Tool[] = [
  { id: 'shell', name: 'Run commands', description: 'Execute shell commands inside the Docker sandbox.', group: 'Sandbox', policy: 'allow' },
  { id: 'files', name: 'Read and write files', description: 'Modify files in the isolated sandbox filesystem.', group: 'Sandbox', policy: 'allow' },
  { id: 'packages', name: 'Install dependencies', description: 'Install packages from approved registries in the sandbox.', group: 'Sandbox', policy: 'ask' },
  { id: 'search', name: 'Web search', description: 'Search public information on the web.', group: 'Web', policy: 'allow' },
  { id: 'browser', name: 'Browser', description: 'Open and interact with web pages in a headless browser.', group: 'Web', policy: 'allow' },
  { id: 'purchase', name: 'Make purchases', description: 'Complete checkouts or payments on websites.', group: 'Web', policy: 'ask', locked: true },
  { id: 'notify', name: 'Notify you', description: 'Send messages to your linked channels.', group: 'Communication', policy: 'allow' },
  { id: 'email', name: 'Send external email', description: 'Send email to recipients outside your account.', group: 'Communication', policy: 'ask' },
  { id: 'memory-read', name: 'Read memory', description: 'Recall shared and agent memory.', group: 'Memory', policy: 'allow' },
  { id: 'memory-delete', name: 'Delete memory', description: 'Remove stored memories permanently.', group: 'Memory', policy: 'ask' },
  { id: 'gh-comment', name: 'Comment on pull requests', description: 'Post review comments on GitHub.', group: 'Integrations', policy: 'ask', source: 'GitHub' },
  { id: 'gh-merge', name: 'Merge pull requests', description: 'Merge pull requests into protected branches.', group: 'Integrations', policy: 'deny', source: 'GitHub' },
  { id: 'cal-create', name: 'Create calendar events', description: 'Add events to your calendar.', group: 'Integrations', policy: 'ask', source: 'Google Calendar' },
  { id: 'pg-write', name: 'Write to database', description: 'Run INSERT, UPDATE or DELETE statements.', group: 'Integrations', policy: 'deny', source: 'Postgres' },
]

/* ── Third-party integrations ────────────────────────────────────────────── */

export type IntegrationCategory = 'Productivity' | 'Development' | 'Communication' | 'Data'
export type Integration = {
  id: string
  name: string
  description: string
  category: IntegrationCategory
  auth: 'OAuth' | 'API token' | 'MCP server'
  connected?: { account: string; since: string; scopes: string[] }
}

export const integrations: Integration[] = [
  { id: 'gmail', name: 'Gmail', description: 'Read, label and draft email.', category: 'Communication', auth: 'OAuth', connected: { account: 'admin@example.com', since: 'Nov 20', scopes: ['Read mail', 'Create drafts', 'Send (approval)'] } },
  { id: 'google-calendar', name: 'Google Calendar', description: 'See your schedule and create events.', category: 'Productivity', auth: 'OAuth', connected: { account: 'admin@example.com', since: 'Nov 20', scopes: ['Read events', 'Create events (approval)'] } },
  { id: 'github', name: 'GitHub', description: 'Pull requests, issues and repository events.', category: 'Development', auth: 'OAuth', connected: { account: 'phoson-org', since: 'Nov 22', scopes: ['Read repositories', 'Comment (approval)', 'Webhooks'] } },
  { id: 'postgres', name: 'Postgres', description: 'Query a database you control.', category: 'Data', auth: 'MCP server', connected: { account: 'analytics (read-only)', since: 'Nov 24', scopes: ['SELECT'] } },
  { id: 'google-drive', name: 'Google Drive', description: 'Search and read documents and files.', category: 'Productivity', auth: 'OAuth' },
  { id: 'notion', name: 'Notion', description: 'Read and update pages and databases.', category: 'Productivity', auth: 'OAuth' },
  { id: 'linear', name: 'Linear', description: 'Create and track issues.', category: 'Development', auth: 'API token' },
  { id: 'slack', name: 'Slack', description: 'Read channels and post messages.', category: 'Communication', auth: 'OAuth' },
  { id: 'brave-search', name: 'Brave Search', description: 'Private web search API.', category: 'Data', auth: 'API token' },
  { id: 'filesystem', name: 'Filesystem', description: 'Reference MCP server for local files.', category: 'Development', auth: 'MCP server' },
]
