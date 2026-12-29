import type { ReasoningEffort } from '@/lib/reasoning'
import type { ReplyPart } from '@/features/chat/reply-parts'
/*
 * Minimal client for the Phoson server API. Requests go to `/api`, which Vite
 * proxies in development and the reverse proxy serves in production.
 */

const API_BASE = '/api'

/*
 * Session token from POST /auth/login, sent as `Authorization: Bearer`.
 * It lives in localStorage so a sign-in survives reloads and new tabs until it
 * expires (12 hours) or the user signs out.
 */
const TOKEN_KEY = 'phoson.session'

type StoredToken = { token: string; expiresAt: string }

// Fallback when storage is unavailable (private windows, blocked site data).
let memoryToken: StoredToken | null = null

const isLive = (stored: StoredToken | null): stored is StoredToken => Boolean(stored?.token) && Date.parse(stored!.expiresAt) > Date.now()

function readStored(): StoredToken | null {
  try {
    const stored = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? 'null') as StoredToken | null
    if (isLive(stored)) return stored
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Unreadable or unavailable storage counts as no stored session.
  }
  return null
}

function storeToken(token: string, expiresAt: string) {
  const stored = { token, expiresAt }
  memoryToken = null
  try {
    localStorage.setItem(TOKEN_KEY, JSON.stringify(stored))
  } catch {
    // Without storage the session still works until the page reloads. Storage
    // stays the source of truth otherwise, so signing out in another tab applies here too.
    memoryToken = stored
  }
}

export function clearToken() {
  memoryToken = null
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Nothing to clear.
  }
}

function currentToken(): StoredToken | null {
  const stored = readStored()
  if (stored) return stored
  return isLive(memoryToken) ? memoryToken : null
}

/** A failed API call. `fields` maps request body fields to validation messages (HTTP 422). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

type ValidationIssue = { loc?: (string | number)[]; msg?: string }

// FastAPI prefixes custom validator messages with "Value error, ".
const cleanMessage = (msg: string) => msg.replace(/^Value error, /, '')

// Lets the session react when the server rejects the stored token mid-use.
const unauthorizedListeners = new Set<() => void>()

/** Subscribe to "the server rejected our session"; returns the unsubscribe function. */
export function onUnauthorized(listener: () => void) {
  unauthorizedListeners.add(listener)
  return () => void unauthorizedListeners.delete(listener)
}

/** Sends an authenticated request and returns the successful response; throws ApiError otherwise. */
async function send(path: string, init?: RequestInit): Promise<Response> {
  const token = currentToken()?.token
  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        Accept: 'application/json',
        // FormData bodies set their own multipart boundary.
        ...(typeof init?.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init?.headers,
      },
    })
  } catch (error) {
    // A deliberate cancel (leaving a conversation mid-stream) is not a server problem.
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ApiError(0, 'Could not reach the server. Check that it is running and try again.')
  }
  if (response.ok) return response

  if (response.status === 401 && token) {
    // A rejected token is useless; forget it so the app falls back to sign-in.
    clearToken()
    unauthorizedListeners.forEach(listener => listener())
  }

  const body: unknown = await response.json().catch(() => null)
  const detail = (body as { detail?: unknown } | null)?.detail
  if (Array.isArray(detail)) {
    const fields: Record<string, string> = {}
    for (const issue of detail as ValidationIssue[]) {
      // loc looks like ["body", "<field>", ...]; keep the first message per top-level field.
      const field = issue.loc?.[0] === 'body' ? issue.loc[1] : undefined
      if (typeof field === 'string' && issue.msg && !fields[field]) fields[field] = cleanMessage(issue.msg)
    }
    throw new ApiError(response.status, 'Some fields are invalid.', fields)
  }
  throw new ApiError(response.status, typeof detail === 'string' ? detail : `Request failed with status ${response.status}.`)
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await send(path, init)
  if (response.status === 204) return null as T
  return (await response.json().catch(() => null)) as T
}

export type SetupStatus = { completed: boolean }

export type SetupRequest = {
  code: string
  display_name: string
  email: string
  password: string
  phone?: string | null
}

export type SetupResult = {
  id: number
  display_name: string
  email: string
  phone: string | null
  is_admin: boolean
}

export const getSetupStatus = () => request<SetupStatus>('/setup/status')

export const completeSetup = (payload: SetupRequest) =>
  request<SetupResult>('/setup/complete', { method: 'POST', body: JSON.stringify(payload) })

/* Authentication */

export type SessionUser = {
  id: number
  display_name: string
  email: string
  is_admin: boolean
  /** Not returned by /auth/me yet; filled in after a profile update. */
  phone?: string | null
}

type LoginResponse = { access_token: string; token_type: string; expires_at: string; user: SessionUser }

/** The signed-in user, or null without a valid session. Throws only when the server is unreachable. */
export async function getSession(): Promise<SessionUser | null> {
  if (!currentToken()) return null
  try {
    return await request<SessionUser>('/auth/me')
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null
    throw error
  }
}

export async function login(email: string, password: string): Promise<{ user: SessionUser; expiresAt: string }> {
  const result = await request<LoginResponse>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) })
  storeToken(result.access_token, result.expires_at)
  return { user: result.user, expiresAt: result.expires_at }
}

/** Revokes the session on the server; the local token is dropped even if that fails. */
export async function logout() {
  try {
    if (currentToken()) await request<null>('/auth/logout', { method: 'POST' })
  } catch {
    // Already expired or revoked, or the server is down: signing out locally is enough.
  } finally {
    clearToken()
  }
}

/** When the stored session expires, or null without one. */
export const sessionExpiresAt = () => currentToken()?.expiresAt ?? null

/* Account */

export type UserProfile = { display_name: string; email: string; phone: string | null }

/** Partial update: omitted fields stay unchanged; `phone: null` removes the number. */
export const updateProfile = (patch: Partial<UserProfile>) =>
  request<UserProfile>('/users/me', { method: 'PATCH', body: JSON.stringify(patch) })

/** Succeeds with no body. The server then revokes every session, including this one. */
export const changePassword = (currentPassword: string, newPassword: string) =>
  request<null>('/users/me/password', {
    method: 'POST',
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  })

export type QuietHours = { start: string; end: string }

export type UserPreferences = {
  language: string
  timezone: string
  timezone_confirmed?: boolean
  notifications: { enabled: boolean; quiet_hours: QuietHours | null }
}

export type UserPreferencesPatch = {
  language?: string
  timezone?: string
  /** Applied by the server only while no zone has been chosen. */
  device_timezone?: string
  notifications?: { enabled?: boolean; quiet_hours?: QuietHours | null }
}

export const getPreferences = () => request<UserPreferences>('/users/me/preferences')

export const updatePreferences = (patch: UserPreferencesPatch) =>
  request<UserPreferences>('/users/me/preferences', { method: 'PATCH', body: JSON.stringify(patch) })

/** The profile photo, or null when none was uploaded. Needs the bearer token, so it cannot be a plain <img src>. */
export async function getAvatar(): Promise<Blob | null> {
  try {
    const response = await send('/users/me/avatar', { headers: { Accept: 'image/*' } })
    return response.status === 204 ? null : await response.blob()
  } catch (error) {
    // Older servers answer 404 when there is no photo.
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

/** Expects a JPEG, PNG or WebP of at most 5 MB and 4096 px; use renderCrop() to produce one. */
export async function uploadAvatar(file: File) {
  const form = new FormData()
  form.append('file', file)
  await send('/users/me/avatar', { method: 'POST', body: form })
}

/* Conversations */

export type Conversation = { id: number; title: string | null; created_at: string }

export type ServerMessage = {
  id: number
  conversation_id: number
  role: 'user' | 'assistant' | string
  content: string
  created_at: string
  /** The user stopped this reply; it keeps what the agent did and wrote until then. */
  stopped?: boolean
  /** Why the reply failed partway; it keeps what the agent did and wrote until then. */
  failure?: string | null
  /** For replies that used tools: text and tool calls in order. */
  parts?: ReplyPart[] | null
  /** Files the user attached to this message. */
  attachments?: Attachment[]
  /** For replies: the tokens and estimated cost of the run that wrote it. */
  usage?: MessageUsage | null
}

export type Attachment = {
  id: number
  filename: string
  mime_type: string
  size_bytes: number
  /** For files the agent shared: the sandbox path they came from, as replies name them. */
  source_path?: string | null
}

/** The most a single attachment may weigh, and how many one message can carry (the server's limits). */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_ATTACHMENTS = 10

/**
 * "cancelling": the user stopped it and its worker is saving what it produced.
 * "waiting": paused until the user approves or rejects a tool call.
 */
export type TaskStatus = 'queued' | 'running' | 'cancelling' | 'waiting' | 'done' | 'failed' | 'cancelled'

// A failed run also says why.
export type TaskInfo = { id: number; status: TaskStatus; attempts: number; reason?: string; detail?: string }

export const createConversation = (title: string | null) =>
  request<Conversation>('/conversations', { method: 'POST', body: JSON.stringify({ title }) })

export const listMessages = (conversationId: number, signal?: AbortSignal) =>
  request<ServerMessage[]>(`/conversations/${conversationId}/messages`, { signal })

/** Deletes a conversation with its messages; 409 while a reply is still being generated. */
/** The last thing the agent's browser showed: JPEG frames in base64, oldest first. */
export type BrowserView = { url: string; title: string; frames: string[] }

export const getBrowserView = (conversationId: number, signal?: AbortSignal) =>
  request<BrowserView | null>(`/conversations/${conversationId}/browser`, { signal })

export type ConversationSummary = { id: number; title: string | null; created_at: string; updated_at: string; channel: 'web' | 'telegram' | 'auto' }
export const getConversation = (id: number) => request<ConversationSummary>(`/conversations/${id}`)

export const listConversations = () => request<ConversationSummary[]>('/conversations')

export const deleteConversation = (conversationId: number) => request<null>(`/conversations/${conversationId}`, { method: 'DELETE' })

/** Queues the agent's reply as a task; 409 while an earlier reply is still pending. */
export const postMessage = (conversationId: number, content: string, attachmentIds: number[] = []) =>
  request<ServerMessage>(`/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: JSON.stringify(attachmentIds.length ? { content, attachment_ids: attachmentIds } : { content }),
  })

/** Uploads a file to a conversation; send its id with the next message to attach it. */
export async function uploadAttachment(conversationId: number, file: File): Promise<Attachment> {
  const form = new FormData()
  form.append('file', file)
  return (await (await send(`/conversations/${conversationId}/attachments`, { method: 'POST', body: form })).json()) as Attachment
}

/** Uploads the files, then sends the message with them. */
export async function postMessageWithFiles(conversationId: number, content: string, files: File[] = []) {
  const uploaded: Attachment[] = []
  for (const file of files) uploaded.push(await uploadAttachment(conversationId, file))
  return postMessage(conversationId, content, uploaded.map(item => item.id))
}

/** An attachment's bytes, fetched with the session token (a plain <img src> would not send it). */
export const getAttachmentBlob = async (id: number) => (await send(`/users/me/attachments/${id}`, { headers: { Accept: '*/*' } })).blob()

/** The task answering a user message. Needed for its id: postMessage does not return it. */
/* ── Tool policies and approvals ─────────────────────────────────────────── */

export type ToolPolicy = 'allow' | 'ask' | 'deny'

export type AgentTool = {
  name: string
  label: string
  description: string
  group: string
  policy: ToolPolicy
  default: ToolPolicy
  /** Always asks; its policy cannot change. */
  locked: boolean
}

export type Approval = {
  id: number
  status: 'pending' | 'approved' | 'rejected' | 'answered' | 'cancelled'
  tool_name: string
  label: string
  args: Record<string, unknown>
  /** For questions: per question id, the chosen option ids and any written answer. */
  answer?: Record<string, { selected: string[]; other: string }> | null
  created_at: string
  decided_at: string | null
  worker_task_id: number
  conversation_id: number
  task_id: number | null
  title: string | null
  agent_name: string | null
}

export const listTools = () => request<AgentTool[]>('/tools')

export const setToolPolicy = (name: string, policy: ToolPolicy) =>
  request<AgentTool>(`/tools/${encodeURIComponent(name)}/policy`, { method: 'PUT', body: JSON.stringify({ policy }) })

export type Skill = {
  id: number
  name: string
  description: string
  enabled: boolean
  /** Whether a version has ever been approved, and whether one is waiting. */
  approved: boolean
  pending: boolean
  source: string
  updated_at: string
}

export type SkillDetail = Skill & {
  instructions: string
  files: Record<string, string>
  proposed_files: Record<string, string> | null
  proposed_description: string | null
  proposed_instructions: string | null
  proposed_source: string | null
  revision: number
}

export const listSkills = () => request<Skill[]>('/skills')
export const getSkill = (id: number) => request<SkillDetail>(`/skills/${id}`)
export const importSkill = (url: string) => request<SkillDetail>('/skills/import', { method: 'POST', body: JSON.stringify({ url }) })
export const approveSkill = (id: number, revision: number) => request<SkillDetail>(`/skills/${id}/approve`, { method: 'POST', body: JSON.stringify({ revision }) })
export const rejectSkill = (id: number, revision: number) => request<null>(`/skills/${id}/reject`, { method: 'POST', body: JSON.stringify({ revision }) })
export const setSkillEnabled = (id: number, enabled: boolean) => request<SkillDetail>(`/skills/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) })
export const deleteSkill = (id: number) => request<null>(`/skills/${id}`, { method: 'DELETE' })

export const listApprovals = () => request<Approval[]>('/approvals')

/** 409 when it was already decided, or the run was stopped meanwhile. */
/** Answers an agent's questions: per question id, the chosen option ids and any written answer. */
export const answerQuestions = (id: number, answers: Record<string, { selected: string[]; other?: string }>) =>
  request<Approval>(`/approvals/${id}/answer`, { method: 'POST', body: JSON.stringify({ answers }) })

export const decideApproval = (id: number, decision: 'approve' | 'reject') =>
  request<Approval>(`/approvals/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision }) })

/** Stops a queued or running execution; 409 when it already finished. */
export const cancelWorkerTask = (taskId: number) =>
  request<{ id: number; status: TaskStatus }>(`/worker-tasks/${taskId}/cancel`, { method: 'POST' })

export const getMessageTask = (conversationId: number, messageId: number, signal?: AbortSignal) =>
  request<TaskInfo>(`/conversations/${conversationId}/messages/${messageId}/task`, { signal })

/** Opens the worker task's Server-Sent Events stream; `lastEventId` resumes after that event. */
export const openTaskEvents = (taskId: number, lastEventId: string | undefined, signal: AbortSignal) =>
  send(`/worker-tasks/${taskId}/events`, {
    signal,
    headers: { Accept: 'text/event-stream', ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}) },
  })

/* Agents */

/** A persistent agent. Every user has one primary agent, the one they chat with. */
export type Agent = {
  id: number
  name: string
  role: string
  instructions: string
  goals: string
  is_primary: boolean
  /** The agent's own provider and model; all null when it uses the default model. */
  provider_connection_id: number | null
  provider_connection_name: string | null
  provider: ProviderId | null
  model: string | null
  task_count: number
  running_count: number
  queued_count: number
  created_at: string
  updated_at: string
}

export type AgentInput = {
  name: string
  role: string
  instructions: string
  goals: string
  /** Set both, or both null to use the default model. The primary agent always uses the default. */
  provider_connection_id?: number | null
  model?: string | null
}

export const listAgents = (signal?: AbortSignal) => request<Agent[]>('/agents', { signal })

export const createAgent = (payload: AgentInput) => request<Agent>('/agents', { method: 'POST', body: JSON.stringify(payload) })

export const updateAgent = (agentId: number, payload: Partial<AgentInput>) =>
  request<Agent>(`/agents/${agentId}`, { method: 'PATCH', body: JSON.stringify(payload) })

export const deleteAgent = (agentId: number) => request<null>(`/agents/${agentId}`, { method: 'DELETE' })

/** An agent's Markdown memory. `version` changes on every write, by the agent or the user. */
export type AgentMemory = { content: string; version: number; updated_at: string | null; limit: number }

export const getAgentMemory = (agentId: number, signal?: AbortSignal) => request<AgentMemory>(`/agents/${agentId}/memory`, { signal })

/** 409 when the memory changed since `version` was read. */
export const saveAgentMemory = (agentId: number, content: string, version: number) =>
  request<AgentMemory>(`/agents/${agentId}/memory`, { method: 'PUT', body: JSON.stringify({ content, version }) })

export type MemoryTopic = { name: string; content: string; version: number; updated_at: string; limit: number }
export type MemoryChange = { id: number; topic: string | null; before: string; after: string; author: 'agent' | 'user'; created_at: string }

export const getMemoryTopics = (agentId: number, signal?: AbortSignal) => request<MemoryTopic[]>(`/agents/${agentId}/memory/topics`, { signal })

/** `version` 0 creates the topic; empty content deletes it. */
export const saveMemoryTopic = (agentId: number, name: string, content: string, version: number) =>
  request<MemoryTopic[]>(`/agents/${agentId}/memory/topics`, { method: 'PUT', body: JSON.stringify({ name, content, version }) })

export const getMemoryHistory = (agentId: number, signal?: AbortSignal) => request<MemoryChange[]>(`/agents/${agentId}/memory/history`, { signal })

export const undoMemoryChange = (agentId: number, changeId: number) =>
  request<null>(`/agents/${agentId}/memory/history/${changeId}/undo`, { method: 'POST' })

/* Delegated tasks */

export type TaskTriggerKind = 'manual' | 'schedule' | 'once' | 'webhook' | 'github'

/** Which pull request events wake a GitHub task. Empty lists mean any. */
export type GitHubFilter = {
  repositories: string[]
  base_branches: string[]
  labels: string[]
  ignore_authors: string[]
  include_drafts: boolean
  ignore_bots: boolean
  /** Wake on comments on a pull request that mention the app. */
  mentions: boolean
}
export type DelegatedTaskStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'scheduled' | 'listening' | 'paused'

export type TaskExecution = {
  id: number
  status: TaskStatus
  attempts: number
  created_at: string
  finished_at: string | null
  prompt_preview: string
}

export type DelegatedTask = {
  id: number
  title: string
  instructions: string
  agent_id: number
  agent_name: string
  trigger_kind: TaskTriggerKind
  schedule_cron: string | null
  schedule_timezone: string | null
  next_run_at: string | null
  last_run_at: string | null
  enabled: boolean
  status: DelegatedTaskStatus
  conversation_id: number
  webhook_configured: boolean
  github_filter?: GitHubFilter | null
  created_at: string
  updated_at: string
}

export type DelegatedTaskDetail = DelegatedTask & { executions: TaskExecution[] }

export type DelegatedTaskCreateResult = DelegatedTask & {
  webhook_token: string | null
  webhook_path: string | null
}

export type DelegatedTaskCreate = {
  title: string
  instructions: string
  /** Owner of the task; the primary agent when omitted. */
  agent_id?: number
  trigger_kind: TaskTriggerKind
  schedule_cron?: string | null
  schedule_timezone?: string | null
  /** One-time run for `once` tasks; without an offset the server reads it in the profile timezone. */
  run_at?: string | null
  github_filter?: GitHubFilter | null
}

export const listTasks = (signal?: AbortSignal) => request<DelegatedTask[]>('/tasks', { signal })

export const getTask = (taskId: number, signal?: AbortSignal) =>
  request<DelegatedTaskDetail>(`/tasks/${taskId}`, { signal })

export const createTask = (payload: DelegatedTaskCreate, suggestionId?: number) =>
  request<DelegatedTaskCreateResult>(suggestionId ? `/tasks?suggestion_id=${suggestionId}` : '/tasks', { method: 'POST', body: JSON.stringify(payload) })

export const updateTask = (taskId: number, payload: { enabled?: boolean; github_filter?: GitHubFilter }) =>
  request<DelegatedTask>(`/tasks/${taskId}`, { method: 'PATCH', body: JSON.stringify(payload) })

/** Queues a follow-up message in the task conversation after the current turn. */
export const postTaskMessage = (taskId: number, content: string) =>
  request<ServerMessage>(`/tasks/${taskId}/messages`, { method: 'POST', body: JSON.stringify({ content }) })

export const deleteTask = (taskId: number) => request<null>(`/tasks/${taskId}`, { method: 'DELETE' })

/* Model providers */

export type ProviderId = 'openai' | 'anthropic' | 'openrouter' | 'ollama' | 'chatgpt'

export type ProviderCatalogEntry = { id: ProviderId; name: string; requires_api_key: boolean; requires_base_url: boolean }

/**
 * A saved provider account. Credentials are never returned, only whether one is stored
 * (`has_api_key`); for ChatGPT that credential is an OAuth sign-in, not an API key.
 */
export type ProviderConnection = {
  id: number
  name: string
  provider: ProviderId
  base_url: string
  has_api_key: boolean
  created_at: string
  updated_at: string
}

export type ProviderConnectionCreate = { name: string; provider: ProviderId; api_key?: string; base_url?: string }

/** Omit `api_key` to keep the stored key; sending one replaces it. */
export type ProviderConnectionUpdate = { name?: string; api_key?: string; base_url?: string }

export type ProviderModel = { id: string; name: string }

export type AgentModel = {
  provider_connection_id: number
  provider_connection_name: string
  provider: ProviderId
  model: string
  /** low…max, or null for the model's own default. */
  reasoning_effort?: ReasoningEffort | null
}

export const getProviderCatalog = () => request<ProviderCatalogEntry[]>('/providers/catalog')

export const listProviderConnections = () => request<ProviderConnection[]>('/users/me/provider-connections')

export const createProviderConnection = (payload: ProviderConnectionCreate) =>
  request<ProviderConnection>('/users/me/provider-connections', { method: 'POST', body: JSON.stringify(payload) })

export const updateProviderConnection = (id: number, patch: ProviderConnectionUpdate) =>
  request<ProviderConnection>(`/users/me/provider-connections/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })

/** Also clears the agent's model when it used this connection. */
export const deleteProviderConnection = (id: number) => request<null>(`/users/me/provider-connections/${id}`, { method: 'DELETE' })

/** Calls the provider now; 502 when it rejects the key or cannot be reached. */
export const testProviderConnection = (id: number) => request<{ ok: true }>(`/users/me/provider-connections/${id}/test`, { method: 'POST' })

/** Asks the provider for its current model list; can fail even for a saved connection. */
export const listProviderModels = (id: number, signal?: AbortSignal) => request<ProviderModel[]>(`/users/me/provider-connections/${id}/models`, { signal })

/** The agent's model, or null when none was chosen yet (404). */
export async function getAgentModel(): Promise<AgentModel | null> {
  try {
    return await request<AgentModel>('/users/me/agent/model')
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

/** Leaving reasoningEffort out keeps the current level; null hands it back to the model. */
export const setAgentModel = (connectionId: number, model: string, reasoningEffort?: ReasoningEffort | null) =>
  request<AgentModel>('/users/me/agent/model', {
    method: 'PUT',
    body: JSON.stringify({ provider_connection_id: connectionId, model, ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }) }),
  })

/*
 * ChatGPT sign-in with a device code. The server holds the OAuth tokens; the browser
 * only shows the code and polls. Connections made this way cannot be tested or list
 * models yet (501).
 */

export type ChatGPTDeviceStart = {
  authorization_id: number
  user_code: string
  verification_uri: string
  /** Seconds until the code expires. */
  expires_in: number
  /** Minimum seconds between polls. */
  interval: number
}

export type ChatGPTDevicePoll =
  | { status: 'pending'; provider_connection_id: null }
  | { status: 'complete'; provider_connection_id: number }
  | { status: 'expired'; provider_connection_id: null }

export const startChatGPTDevice = (name?: string) =>
  request<ChatGPTDeviceStart>('/users/me/provider-connections/chatgpt/device/start', { method: 'POST', body: JSON.stringify(name ? { name } : {}) })

/** 429 means the poll came before the interval elapsed: wait longer. */
export const pollChatGPTDevice = (authorizationId: number) =>
  request<ChatGPTDevicePoll>(`/users/me/provider-connections/chatgpt/device/poll/${authorizationId}`, { method: 'POST' })

/* Version */

export type VersionInfo = {
  current: string
  latest: string | null
  update_available: boolean
  release_url: string | null
  notes: string | null
}

export const getVersion = () => request<VersionInfo>('/version')

export const forceVersionCheck = () => request<VersionInfo>('/version/check', { method: 'POST' })

export type UpdateStatus = {
  /** Whether the server's host can install releases on request. */
  supported: boolean
  state: 'idle' | 'requested' | 'running' | 'succeeded' | 'failed'
  version: string | null
  message: string | null
  updated_at: string | null
}

export const getUpdateStatus = () => request<UpdateStatus>('/version/update')

export const startUpdate = () => request<UpdateStatus>('/version/update', { method: 'POST' })

/* ── GitHub App ──────────────────────────────────────────────────────────── */

export type GitHubApp = {
  app_id: number
  slug: string
  name: string
  html_url: string
  owner_login: string
  webhook_url: string
  install_url: string
  created_at: string
}

export type GitHubInstallation = {
  id: number
  account_login: string
  account_type: string
  repository_selection: 'all' | 'selected' | string
  suspended: boolean
  settings_url: string
}

export type GitHubDelivery = {
  delivery_id: string
  event: string
  action: string | null
  repository: string | null
  outcome: string
  received_at: string
}

export type GitHubStatus = { app: GitHubApp | null; installations: GitHubInstallation[]; deliveries: GitHubDelivery[]; tunnel_webhook_url?: string | null }

export type GitHubRepository = { full_name: string; private: boolean; default_branch: string | null; html_url: string }

export type GitHubManifestStart = { action: string; manifest: string; warning: string | null }

export const getGitHub = (signal?: AbortSignal) => request<GitHubStatus>('/github', { signal })

export const startGitHubManifest = (payload: { origin: string; webhook_url: string; organization?: string | null; name?: string | null }) =>
  request<GitHubManifestStart>('/github/manifest', { method: 'POST', body: JSON.stringify(payload) })

export const completeGitHubManifest = (code: string, state: string) =>
  request<GitHubStatus>('/github/manifest/complete', { method: 'POST', body: JSON.stringify({ code, state }) })

export const syncGitHubInstallation = (installationId: number) =>
  request<GitHubStatus>(`/github/installations/${installationId}/sync`, { method: 'POST' })

export const listGitHubRepositories = (installationId: number, signal?: AbortSignal) =>
  request<GitHubRepository[]>(`/github/installations/${installationId}/repositories`, { signal })

export const disconnectGitHub = () => request<null>('/github', { method: 'DELETE' })

/* ── Telegram ────────────────────────────────────────────────────────────── */

export type TelegramStatus = {
  bot: { username: string; name: string; url: string } | null
  chat: { name: string; linked_at: string } | null
  /** Whether the listener heard from Telegram recently: without it nothing arrives. */
  listening: boolean
}

/* ── Safety ──────────────────────────────────────────────────────────────── */

export type Safety = { paused: boolean; monthly_limit_usd: number | null; spent_usd: number; unpriced: boolean; commands?: 'sandbox' | 'host' | 'other' | 'off'; learn?: boolean }

export const getSafety = () => request<Safety>('/safety')
export const saveSafety = (change: { paused?: boolean; learn?: boolean; monthly_limit_usd?: number | null }) => request<Safety>('/safety', { method: 'PATCH', body: JSON.stringify(change) })

/* ── Voice ───────────────────────────────────────────────────────────────── */

export type VoiceSettings = {
  input: boolean
  replies: 'never' | 'when_spoken' | 'always'
  voice_es: string
  voice_en: string
  speed: number
  transcriber: 'local' | 'openrouter' | 'groq'
  speaker: 'local' | 'openrouter'
  openrouter: boolean
  groq_key: boolean
  transcription_model: string
  speech_model: string
  speech_voice_es: string
  speech_voice_en: string
}

export type SpeechModel = { id: string; voices: string[] }
export const speechModels = () => request<SpeechModel[]>('/voice/speech-models')

// What can be changed; a Groq key is only ever sent, never read back.
export type VoiceChange = Partial<Omit<VoiceSettings, 'openrouter' | 'groq_key'>> & { groq_key?: string }

export const getVoiceSettings = () => request<VoiceSettings>('/voice/settings')
export const saveVoiceSettings = (change: VoiceChange) => request<VoiceSettings>('/voice/settings', { method: 'PATCH', body: JSON.stringify(change) })

export type TelegramLink = { url: string; expires_at: string }

export const getTelegram = (signal?: AbortSignal) => request<TelegramStatus>('/telegram', { signal })

export const connectTelegramBot = (token: string) => request<TelegramStatus>('/telegram/bot', { method: 'PUT', body: JSON.stringify({ token }) })

export const startTelegramLink = () => request<TelegramLink>('/telegram/link', { method: 'POST' })

export const unlinkTelegramChat = () => request<TelegramStatus>('/telegram/link', { method: 'DELETE' })

export const disconnectTelegram = () => request<null>('/telegram', { method: 'DELETE' })

/* Usage */

/** How the user pays for a model: per token, through a subscription, or not at all. */
export type Billing = 'api' | 'subscription' | 'local'

export type UsageTotals = {
  calls: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  tokens: number
  cost_usd: number
  /** Calls to per-token models with no known price; their cost is not in cost_usd. */
  unpriced_calls: number
}

export type MessageUsage = UsageTotals & { model: string; billing: Billing | string }

export type AgentUsage = UsageTotals & { agent_id: number | null; name: string | null; runs: number }

export type ModelUsage = UsageTotals & { provider: string; model: string; billing: Billing | string }

export type UsageSummary = {
  days: number
  since: string
  timezone: string
  runs: number
  totals: UsageTotals
  agents: AgentUsage[]
  models: ModelUsage[]
  daily: { date: string; tokens: number; cost_usd: number }[]
}

export type RunUsage = UsageTotals & {
  worker_task_id: number | null
  conversation_id: number | null
  title: string | null
  agent_id: number | null
  agent_name: string | null
  task_id: number | null
  task_title: string | null
  model: string
  billing: Billing | string
  started_at: string
}

export const getUsage = (days: number, signal?: AbortSignal) => request<UsageSummary>(`/usage?days=${days}`, { signal })
export const getUsageRuns = (limit = 20, signal?: AbortSignal) => request<RunUsage[]>(`/usage/runs?limit=${limit}`, { signal })

/* ── MCP servers ── */

export type McpTransport = 'http' | 'sse' | 'stdio'

export type McpServer = {
  integration?: boolean
  id: number
  name: string
  transport: McpTransport
  url: string
  command: string
  enabled: boolean
  has_secrets: boolean
  tools: string[]
  created_at: string
  /** Added by hand and signed in to. */
  signed_in?: boolean
  /** A data URL: the site's favicon or the user's own image. */
  icon?: string | null
}

export const listMcpServers = (signal?: AbortSignal) => request<McpServer[]>('/mcp/servers', { signal })

export type McpConnection =
  | { name: string; transport: 'http' | 'sse'; url: string; token: string | null; header?: string }
  | { name: string; transport: 'stdio'; command: string; env: Record<string, string> }

export const connectMcpServer = (body: McpConnection) =>
  request<McpServer>('/mcp/servers', { method: 'POST', body: JSON.stringify(body) })

export const refreshMcpServer = (id: number) => request<McpServer>(`/mcp/servers/${id}/refresh`, { method: 'POST' })

export const setMcpServerEnabled = (id: number, enabled: boolean) =>
  request<McpServer>(`/mcp/servers/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) })

export const setMcpServerIcon = (id: number, icon: string | null) =>
  request<McpServer>(`/mcp/servers/${id}/icon`, { method: 'PUT', body: JSON.stringify({ icon }) })

export const fetchMcpServerIcon = (id: number) => request<McpServer>(`/mcp/servers/${id}/icon`, { method: 'POST' })

export const disconnectMcpServer = (id: number) => request<null>(`/mcp/servers/${id}`, { method: 'DELETE' })

/** Signing in to an MCP server added by hand; `completeOAuth` finishes it. */
export const startMcpSignIn = (body: { name: string; transport: McpTransport; url: string; redirect_uri: string }) =>
  request<{ authorize_url: string }>('/integrations/oauth/mcp/start', { method: 'POST', body: JSON.stringify(body) })

export type OAuthProviderId = 'notion' | 'linear' | 'atlassian' | 'clickup' | 'slack' | 'google'

export type OAuthConnection = {
  /** A provider id, or `mcp:<name>` for a server added by hand. */
  provider: OAuthProviderId | `mcp:${string}`
  connected: boolean
  client_id: string
  servers: { name: string; tools: string[]; enabled: boolean }[]
  failed?: string[]
}

export type OAuthStart = { redirect_uri: string; client_id?: string; client_secret?: string | null; servers?: string[] }

export const listOAuthConnections = (signal?: AbortSignal) => request<OAuthConnection[]>('/integrations/oauth', { signal })
export const startOAuth = (provider: OAuthProviderId, body: OAuthStart) =>
  request<{ authorize_url: string }>(`/integrations/oauth/${provider}/start`, { method: 'POST', body: JSON.stringify(body) })
export const completeOAuth = (body: { state: string; code: string }) =>
  request<OAuthConnection>('/integrations/oauth/complete', { method: 'POST', body: JSON.stringify(body) })
export const disconnectOAuth = (provider: OAuthProviderId) => request<null>(`/integrations/oauth/${provider}`, { method: 'DELETE' })

export type ProactivitySettings = {
  enabled: boolean
  watch: string
  suggestions: boolean
  interval_minutes: number
  start_hour: number
  end_hour: number
  daily_budget_usd: number
  brief_enabled?: boolean
  brief_hour?: number
  brief_voice?: boolean
  background_sources?: number[]
}

export type Proactivity = ProactivitySettings & {
  last_check_at: string | null
  conversation_id: number | null
  telegram: boolean
  sources?: { id: number; name: string; icon: string | null; read_tools: number }[]
  notes?: { id: number; content: string; created_at: string }[]
}

export const getProactivity = () => request<Proactivity>('/proactivity')
export const saveProactivity = (settings: ProactivitySettings) => request<Proactivity>('/proactivity', { method: 'PUT', body: JSON.stringify(settings) })
export const briefNow = () => request<Proactivity>('/proactivity/brief', { method: 'POST' })
export const deleteNote = (id: number) => request<null>(`/proactivity/notes/${id}`, { method: 'DELETE' })
export const checkNow = () => request<Proactivity>('/proactivity/check', { method: 'POST' })

export const transcriptionModels = (provider: 'openrouter' | 'groq') => request<string[]>(`/voice/models?provider=${provider}`)

/* Voice in the web chat */

export const transcribeAudio = (recording: Blob) => {
  const form = new FormData()
  form.append('file', recording, recording.type.includes('mp4') ? 'voice.mp4' : 'voice.webm')
  return request<{ text: string; language: string }>('/voice/transcribe', { method: 'POST', body: form })
}

/** One part of a reply as audio; `audio` is null when there is nothing to say. */
export const speakText = async (text: string, part: number) => {
  const response = await send('/voice/speak', { method: 'POST', body: JSON.stringify({ text: text.slice(0, 20_000), part }) })
  return { parts: Number(response.headers.get('X-Voice-Parts') ?? 0), audio: response.status === 204 ? null : await response.blob() }
}

/* Suggestions */

export type Suggestion = { id: number; title: string; reason: string; kind: 'action' | 'automation'; request: string; cron: string }
export type Suggestions = { items: Suggestion[]; generating: boolean; failed?: boolean }

export const listSuggestions = () => request<Suggestions>('/suggestions')
export const generateSuggestions = () => request<Suggestions>('/suggestions/generate', { method: 'POST' })
export const acceptSuggestion = (id: number) => request<{ conversation_id: number }>(`/suggestions/${id}/accept`, { method: 'POST' })
export const dismissSuggestion = (id: number) => request<null>(`/suggestions/${id}/dismiss`, { method: 'POST' })
