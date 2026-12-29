import { useEffect, useSyncExternalStore } from 'react'

import { listMcpServers, type McpServer } from '@/lib/api'

/* The icons of the connected MCP servers by name, shared by the chat and Integrations. */

// Without a prototype: a server may be called "constructor".
const none = (): Record<string, string> => Object.create(null)
let icons = none()
let asked = false
// Bumped by every newer list and by sign-out, so an older answer still on its way is dropped.
let generation = 0
const listeners = new Set<() => void>()

function replace(next: Record<string, string>) {
  if (Object.keys(next).length === Object.keys(icons).length && Object.entries(next).every(([name, icon]) => icons[name] === icon)) return
  icons = Object.assign(none(), next)
  listeners.forEach(listener => listener())
}

/** `servers` is the whole list: a server no longer in it loses its icon. */
export function rememberServerIcons(servers: Pick<McpServer, 'name' | 'icon'>[]) {
  generation += 1
  replace(Object.fromEntries(servers.flatMap(server => (server.icon ? [[server.name, server.icon]] : []))))
}

/** One server changed; the rest of the list is as it was. */
export function rememberServerIcon({ name, icon }: Pick<McpServer, 'name' | 'icon'>) {
  generation += 1
  // A list still on its way is now old, so it may be asked for again.
  asked = false
  const next = { ...icons }
  if (icon) next[name] = icon
  else delete next[name]
  replace(next)
}

export function forgetServerIcons() {
  generation += 1
  asked = false
  replace({})
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Asked for once a session, and only where an MCP tool is shown (`wanted`). */
export function useServerIcons(wanted: boolean): Record<string, string> {
  useEffect(() => {
    if (!wanted || asked) return
    asked = true
    const mine = generation
    listMcpServers()
      .then(servers => {
        if (mine === generation) rememberServerIcons(servers)
      })
      // Only an administrator may list them; without icons the rows still read.
      .catch(() => {
        if (mine === generation) asked = false
      })
  }, [wanted])
  return useSyncExternalStore(subscribe, () => icons)
}

export const ICON_SIZE = 64

/** The chosen file as a small square PNG, keeping its proportions. */
export async function readIcon(file: File): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = ICON_SIZE
    const [width, height] = [image.naturalWidth || ICON_SIZE, image.naturalHeight || ICON_SIZE]
    const scale = ICON_SIZE / Math.max(width, height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No canvas')
    context.drawImage(image, (ICON_SIZE - width * scale) / 2, (ICON_SIZE - height * scale) / 2, width * scale, height * scale)
    return canvas.toDataURL('image/png')
  } finally {
    URL.revokeObjectURL(url)
  }
}
