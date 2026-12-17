/*
 * Paths in agent replies that point at files in the sandbox, like ![chart](viz/chart.png).
 * Mirrors the worker's reply_file_paths, which copies those files into the chat.
 */

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const TARGET = /!?\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g

/** The sandbox path, relative to the agent's home, a markdown target names; null for web addresses and the like. */
export function localPath(target: string | null | undefined): string | null {
  if (!target) return null
  let path = target.trim().split('#', 1)[0].split('?', 1)[0]
  if (!path || SCHEME.test(path) || path.startsWith('//')) return null
  if (path.startsWith('/') && !path.startsWith('/home/phos/')) return null
  for (const prefix of ['/home/phos/', '~/', './']) {
    if (path.startsWith(prefix)) path = path.slice(prefix.length)
  }
  try {
    path = decodeURIComponent(path)
  } catch {
    // Keep it as written.
  }
  if (!path || path.split('/').includes('..')) return null
  return path
}

/** Every sandbox path a reply's markdown images and links name. */
export function referencedPaths(text: string): Set<string> {
  const paths = new Set<string>()
  for (const match of text.matchAll(TARGET)) {
    const path = localPath(match[1])
    if (path) paths.add(path)
  }
  return paths
}
