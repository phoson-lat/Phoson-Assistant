import { useEffect, useSyncExternalStore } from 'react'

import { listMcpServers, type McpServer } from '@/lib/api'

/* The icons of the connected MCP servers by name, shared by the chat and Integrations. */

let icons: Record<string, string> = {}
let asked = false
const listeners = new Set<() => void>()

export function rememberServerIcons(servers: Pick<McpServer, 'name' | 'icon'>[]) {
  const next = { ...icons }
  for (const server of servers) {
    if (server.icon) next[server.name] = server.icon
    else delete next[server.name]
  }
  if (Object.keys(next).length === Object.keys(icons).length && Object.entries(next).every(([name, icon]) => icons[name] === icon)) return
  icons = next
  listeners.forEach(listener => listener())
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Asked for once, and only where an MCP tool is shown (`wanted`). */
export function useServerIcons(wanted: boolean): Record<string, string> {
  useEffect(() => {
    if (!wanted || asked) return
    asked = true
    listMcpServers()
      .then(rememberServerIcons)
      // Only an administrator may list them; without icons the rows still read.
      .catch(() => (asked = false))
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
