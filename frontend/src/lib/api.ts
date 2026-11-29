/*
 * Minimal client for the Phoson server API. Requests go to `/api`, which Vite
 * proxies in development and the reverse proxy serves in production.
 */

const API_BASE = '/api'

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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check that it is running and try again.')
  }

  const body: unknown = await response.json().catch(() => null)
  if (response.ok) return body as T

  const detail = (body as { detail?: unknown } | null)?.detail
  if (Array.isArray(detail)) {
    const fields: Record<string, string> = {}
    for (const issue of detail as ValidationIssue[]) {
      // loc looks like ["body", "<field>"]; keep the first message per field.
      const field = issue.loc?.[0] === 'body' ? issue.loc[1] : undefined
      if (typeof field === 'string' && issue.msg && !fields[field]) fields[field] = cleanMessage(issue.msg)
    }
    throw new ApiError(response.status, 'Some fields are invalid.', fields)
  }
  throw new ApiError(response.status, typeof detail === 'string' ? detail : `Request failed with status ${response.status}.`)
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
