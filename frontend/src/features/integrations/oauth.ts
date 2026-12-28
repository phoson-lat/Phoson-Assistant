import type { OAuthProviderId } from '@/lib/api'

export const CALLBACK_PATH = '/integrations/oauth/callback'

/**
 * Where the service sends the browser back. Services accept HTTPS with a domain name, or this
 * computer; anywhere else gets a localhost address whose page does not load, to be pasted here.
 */
export function returnAddress(location: Pick<Location, 'protocol' | 'hostname' | 'origin'>): { uri: string; paste: boolean } {
  const { protocol, hostname, origin } = location
  const local = hostname === 'localhost' || hostname === '127.0.0.1'
  const domain = protocol === 'https:' && hostname.includes('.') && !/^[\d.]+$/.test(hostname)
  return local || domain ? { uri: origin + CALLBACK_PATH, paste: false } : { uri: `http://localhost${CALLBACK_PATH}`, paste: true }
}

/** The code and state in the address the service sent the browser to, or why they are missing. */
export function readReturn(address: string): { code: string; state: string } | { error: string } {
  let params: URLSearchParams
  try {
    params = new URL(address.trim()).searchParams
  } catch {
    return { error: 'Paste the whole address, starting with http.' }
  }
  const code = params.get('code')
  const state = params.get('state')
  if (code && state) return { code, state }
  const refused = params.get('error')
  return { error: refused ? `The sign-in was not approved (${refused}).` : 'That address has no sign-in code.' }
}

export const SERVICES: { id: OAuthProviderId; name: string; description: string; setup?: { url: string; steps: string[]; secretOptional?: boolean }; products?: { id: string; label: string; optional?: boolean }[] }[] = [
  { id: 'notion', name: 'Notion', description: 'Read and update pages and databases.' },
  { id: 'linear', name: 'Linear', description: 'Create and track issues.' },
  { id: 'atlassian', name: 'Jira and Confluence', description: 'Track issues in Jira and read or write Confluence pages.' },
  { id: 'clickup', name: 'ClickUp', description: 'Track tasks, lists and docs.' },
  {
    id: 'slack', name: 'Slack', description: 'Search and read conversations, and post messages.',
    setup: {
      url: 'https://api.slack.com/apps',
      secretOptional: true,
      steps: [
        'Create an app for your workspace and keep it internal (not distributed).',
        'In Agents & AI Apps, turn on Model Context Protocol.',
        'In OAuth & Permissions, add the redirect URL below and the user token scopes you want agents to have. For a localhost address, also enable PKCE (it cannot be turned off later).',
        'Copy the client ID and secret from Basic Information.',
      ],
    },
  },
  {
    id: 'google', name: 'Google Workspace', description: 'Gmail (drafts only), Calendar, Drive, Docs, Sheets and more.',
    setup: {
      url: 'https://console.cloud.google.com/apis/credentials',
      steps: [
        'In a Google Cloud project, enable the API and the MCP service of each product you pick below (for Gmail: gmail.googleapis.com and gmailmcp.googleapis.com).',
        'Set up the consent screen. Internal (Google Workspace) needs no review; an External app in testing signs out every 7 days.',
        'Create an OAuth client of type Web application with the redirect URI below, and turn on “Use this client for an AI-powered agent”. Without it Google rejects the token.',
        'Classroom is a developer preview: first join the Google Workspace Developer Preview Program with a Workspace or Education account and this project.',
        'Copy its client ID and secret.',
      ],
    },
    products: [
      { id: 'gmail', label: 'Gmail' }, { id: 'calendar', label: 'Calendar' }, { id: 'drive', label: 'Drive' },
      { id: 'docs', label: 'Docs', optional: true }, { id: 'sheets', label: 'Sheets', optional: true },
      { id: 'slides', label: 'Slides', optional: true }, { id: 'tasks', label: 'Tasks', optional: true },
      { id: 'chat', label: 'Chat (no sending)', optional: true }, { id: 'contacts', label: 'Contacts', optional: true },
      { id: 'classroom', label: 'Classroom (preview)', optional: true },
    ],
  },
]
