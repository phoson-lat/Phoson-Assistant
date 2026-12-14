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
  notifications: { enabled: boolean; quiet_hours: QuietHours | null }
}

export type UserPreferencesPatch = {
  language?: string
  timezone?: string
  notifications?: { enabled?: boolean; quiet_hours?: QuietHours | null }
}

export const getPreferences = () => request<UserPreferences>('/users/me/preferences')

export const updatePreferences = (patch: UserPreferencesPatch) =>
  request<UserPreferences>('/users/me/preferences', { method: 'PATCH', body: JSON.stringify(patch) })

/** The profile photo, or null when none was uploaded. Needs the bearer token, so it cannot be a plain <img src>. */
export async function getAvatar(): Promise<Blob | null> {
  try {
    return await (await send('/users/me/avatar', { headers: { Accept: 'image/*' } })).blob()
  } catch (error) {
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

export type AttachmentView = { id: number; filename: string; mime_type: string; size_bytes: number }

export type ServerMessage = {
  id: number
  conversation_id: number
  role: 'user' | 'assistant' | string
  content: string
  created_at: string
  attachments?: AttachmentView[]
  /** Worker task answering this (user) message, when there is one. */
  task_id?: number | null
}

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed'

export type TaskInfo = { id: number; status: TaskStatus; attempts: number }

export const createConversation = (title: string | null) =>
  request<Conversation>('/conversations', { method: 'POST', body: JSON.stringify({ title }) })

export const listMessages = (conversationId: number, signal?: AbortSignal) =>
  request<ServerMessage[]>(`/conversations/${conversationId}/messages`, { signal })

/** Deletes a conversation with its messages; 409 while a reply is still being generated. */
export const deleteConversation = (conversationId: number) => request<null>(`/conversations/${conversationId}`, { method: 'DELETE' })

/** Queues the agent's reply as a task; 409 while an earlier reply is still pending. */
export const postMessage = (conversationId: number, content: string, attachmentIds: number[] = []) =>
  request<ServerMessage>(`/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: JSON.stringify(attachmentIds.length ? { content, attachment_ids: attachmentIds } : { content }),
  })

/** Uploads a file to a conversation (max 10 MB); link it by sending its id with the next message. */
export async function uploadAttachment(conversationId: number, file: File): Promise<AttachmentView> {
  const form = new FormData()
  form.append('file', file)
  const response = await send(`/conversations/${conversationId}/attachments`, { method: 'POST', body: form })
  return (await response.json()) as AttachmentView
}

/** An uploaded file's bytes, fetched with the bearer token (not a plain <img src>). */
export async function getAttachmentBlob(id: number): Promise<Blob> {
  return (await send(`/users/me/attachments/${id}`, { headers: { Accept: '*/*' } })).blob()
}

/* Pending interactions (sudo approvals and agent questions) */

export type ApprovalView = {
  id: number
  kind: string
  summary: string
  detail: string | null
  status: string
  task_id: number | null
  conversation_id: number | null
  created_at: string
  expires_at: string
}

export type QuestionOption = { id: string; label: string; description?: string }

export type QuestionDef = {
  id: string
  header: string
  question: string
  options: QuestionOption[]
  multi_select?: boolean
  allow_other?: boolean
}

export type QuestionView = {
  id: number
  payload: { title?: string; questions: QuestionDef[] }
  status: string
  task_id: number | null
  conversation_id: number | null
  created_at: string
  expires_at: string
}

export type PendingInteractions = { approvals: ApprovalView[]; questions: QuestionView[] }

export const getPendingInteractions = () => request<PendingInteractions>('/users/me/interactions/pending')

export const decideApproval = (id: number, decision: 'approved' | 'rejected') =>
  request<ApprovalView>(`/users/me/approvals/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision }) })

export const answerQuestion = (id: number, selections: Record<string, string[]>, other: Record<string, string>) =>
  request<QuestionView>(`/users/me/questions/${id}/answer`, { method: 'POST', body: JSON.stringify({ selections, other }) })

export const cancelQuestion = (id: number) => request<QuestionView>(`/users/me/questions/${id}/cancel`, { method: 'POST' })

/** Settled interactions for a conversation, rendered in place after a reload. */
export const getRecentInteractions = (conversationId: number) =>
  request<PendingInteractions>(`/users/me/interactions/recent?conversation_id=${conversationId}`)

/* Sandbox files (admin browser over the agent's home) */

export type SandboxEntry = { path: string; is_dir: boolean; size_bytes: number | null }

export const listSandboxFiles = (path: string) => request<{ entries: SandboxEntry[] }>(`/admin/sandbox/files?path=${encodeURIComponent(path)}`)

/** A sandbox file's bytes, fetched with the bearer token. */
export async function getSandboxFileBlob(path: string): Promise<Blob> {
  return (await send(`/admin/sandbox/files/download?path=${encodeURIComponent(path)}`, { headers: { Accept: '*/*' } })).blob()
}

/** Asks the worker to stop this reply at the next token/tool boundary (persisted, survives restarts). */
export const stopTask = (conversationId: number, messageId: number) =>
  request<{ id: number; status: string; stop_requested: boolean }>(`/conversations/${conversationId}/messages/${messageId}/task/stop`, { method: 'POST' })

/** The task answering a user message. Needed for its id: postMessage does not return it. */
export const getMessageTask = (conversationId: number, messageId: number, signal?: AbortSignal) =>
  request<TaskInfo>(`/conversations/${conversationId}/messages/${messageId}/task`, { signal })

/** Opens the task's Server-Sent Events stream; `lastEventId` resumes after that event. */
export const openTaskEvents = (taskId: number, lastEventId: string | undefined, signal: AbortSignal) =>
  send(`/tasks/${taskId}/events`, {
    signal,
    headers: { Accept: 'text/event-stream', ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}) },
  })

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

export type AgentModel = { provider_connection_id: number; provider_connection_name: string; provider: ProviderId; model: string }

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

export const setAgentModel = (connectionId: number, model: string) =>
  request<AgentModel>('/users/me/agent/model', { method: 'PUT', body: JSON.stringify({ provider_connection_id: connectionId, model }) })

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

/* Admin server settings (Settings → Server; administrator only) */

export type AppSettings = {
  ollama_allowlist: string[]
  vllm_allowlist: string[]
  version_repo: string
  sandbox_enabled: boolean
  sandbox_allow_root: boolean
  updated_at: string | null
}

/** Changing `sandbox_allow_root` requires `current_password`; enabling it also requires `confirm_allow_root`. */
export type AppSettingsPatch = {
  ollama_allowlist?: string[]
  vllm_allowlist?: string[]
  version_repo?: string
  sandbox_enabled?: boolean
  sandbox_allow_root?: boolean
  current_password?: string
  confirm_allow_root?: boolean
}

export type SandboxStatus = {
  enabled: boolean
  allow_root: boolean
  /** The sandbox service's own kill-switch (SANDBOX_ALLOW_ROOT there); null when unknown. */
  sandbox_allow_root: boolean | null
  url_configured: boolean
  secret_configured: boolean
  reachable: boolean | null
}

export const getAppSettings = () => request<AppSettings>('/admin/settings')

export const patchAppSettings = (patch: AppSettingsPatch) =>
  request<AppSettings>('/admin/settings', { method: 'PATCH', body: JSON.stringify(patch) })

export const getSandboxStatus = () => request<SandboxStatus>('/admin/sandbox/status')

/* Connectors: integrations, channels, tool policies, autonomy */

export type Connector = {
  id: number
  kind: string
  name: string
  enabled: boolean
  has_secret: boolean
  status: string
  config: Record<string, unknown>
  created_at: string
  updated_at: string
}

export type ConnectorCreate = {
  kind: string
  name: string
  enabled?: boolean
  secret?: Record<string, string>
  config?: Record<string, unknown>
}

export type ConnectorPatch = { name?: string; enabled?: boolean; secret?: Record<string, string> | null; config?: Record<string, unknown> }

export type IntegrationCatalogEntry = { id: string; name: string; description: string; category: string; auth: string }

export type ChannelCatalogEntry = { id: string; name: string; description: string }

export const getIntegrationCatalog = () => request<IntegrationCatalogEntry[]>('/users/me/integrations/catalog')
export const listIntegrations = () => request<Connector[]>('/users/me/integrations')
export const createIntegration = (payload: ConnectorCreate) =>
  request<Connector>('/users/me/integrations', { method: 'POST', body: JSON.stringify(payload) })
export const patchIntegration = (id: number, patch: ConnectorPatch) =>
  request<Connector>(`/users/me/integrations/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
export const deleteIntegration = (id: number) => request<null>(`/users/me/integrations/${id}`, { method: 'DELETE' })

export const getChannelCatalog = () => request<ChannelCatalogEntry[]>('/users/me/channels/catalog')
export const listChannels = () => request<Connector[]>('/users/me/channels')
export const createChannel = (payload: ConnectorCreate) =>
  request<Connector>('/users/me/channels', { method: 'POST', body: JSON.stringify(payload) })
export const patchChannel = (id: number, patch: ConnectorPatch) =>
  request<Connector>(`/users/me/channels/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
export const deleteChannel = (id: number) => request<null>(`/users/me/channels/${id}`, { method: 'DELETE' })

export type ToolPolicy = 'allow' | 'ask' | 'deny'

export type ToolWithPolicy = {
  id: string
  name: string
  description: string
  group: string
  policy: ToolPolicy
  source?: string
  locked?: boolean
}

export const listTools = () => request<ToolWithPolicy[]>('/users/me/tools')

export const patchToolPolicy = (toolId: string, policy: ToolPolicy) =>
  request<ToolWithPolicy>(`/users/me/tools/${toolId}`, { method: 'PATCH', body: JSON.stringify({ policy }) })

export type AutonomySettings = {
  default_level: number
  require_approval_sensitive: boolean
  paused_all: boolean
  monthly_token_budget: number | null
  monthly_cost_limit_usd: number | null
}

export const getAutonomy = () => request<AutonomySettings>('/users/me/autonomy')

export const patchAutonomy = (patch: Partial<AutonomySettings>) =>
  request<AutonomySettings>('/users/me/autonomy', { method: 'PATCH', body: JSON.stringify(patch) })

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
