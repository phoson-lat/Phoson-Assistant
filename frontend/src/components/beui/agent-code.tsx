// Adapted from beui.dev/components/agents (MIT, see README.md): tokens come from the
// app's on-demand Shiki highlighter instead of the full `shiki` bundle, and any
// language it supports can be used.

import { type CSSProperties, Fragment, useEffect, useState } from 'react'

import { highlightTokens, type CodeToken } from '@/lib/highlighter'
import { cn } from '@/lib/utils'

/** A Shiki language id or alias (ts, py, sh…); unknown ones render as plain text. */
export type AgentCodeLanguage = string

export type AgentCodeToken = CodeToken
export type AgentCodeTokenLines = AgentCodeToken[][]

// Streamed code changes on every chunk, and each version is a new key, so the
// cache keeps only the most recently used entries.
const TOKEN_CACHE_LIMIT = 50
const tokenCache = new Map<string, AgentCodeTokenLines>()

function readTokens(key: string) {
  const lines = tokenCache.get(key)
  if (lines) {
    tokenCache.delete(key)
    tokenCache.set(key, lines)
  }
  return lines
}

function storeTokens(key: string, lines: AgentCodeTokenLines) {
  tokenCache.delete(key)
  tokenCache.set(key, lines)
  while (tokenCache.size > TOKEN_CACHE_LIMIT) {
    const oldest = tokenCache.keys().next().value
    if (oldest === undefined) break
    tokenCache.delete(oldest)
  }
}

export function useAgentCodeTokens(code: string, language: AgentCodeLanguage) {
  const key = `${language}\u0000${code}`
  const cached = tokenCache.get(key)
  const [result, setResult] = useState<{ key: string; code: string; language: string; lines: AgentCodeTokenLines } | null>(
    cached ? { key, code, language, lines: cached } : null,
  )

  useEffect(() => {
    const current = readTokens(key)
    if (current) {
      setResult({ key, code, language, lines: current })
      return
    }
    let cancelled = false
    highlightTokens(code, language).then(
      lines => {
        if (cancelled || !lines) return
        storeTokens(key, lines)
        setResult({ key, code, language, lines })
      },
      () => {
        // Highlighting is decoration: the code still renders as plain text.
      },
    )
    return () => {
      cancelled = true
    }
  }, [code, key, language])

  if (result?.key === key) return result.lines
  // While code streams, keep the last colors until the new ones arrive.
  if (result?.language === language && code.startsWith(result.code)) return result.lines
  return null
}

export function AgentCodeLine({ code, tokens, className }: { code: string; tokens?: AgentCodeToken[]; className?: string }) {
  // While code streams, the tokens can lag a few characters behind the line.
  // Keep the coloured part and show the new characters plain after it.
  const tokenText = tokens?.map(token => token.content).join('') ?? ''
  const usable = tokens && code.startsWith(tokenText) ? tokens : undefined
  const rest = usable ? code.slice(tokenText.length) : ''
  return (
    <span className={className}>
      {usable
        ? usable.map(token => (
            <span
              key={`${token.offset}-${token.content}`}
              style={{ '--agent-code-light': token.light ?? 'currentColor', '--agent-code-dark': token.dark ?? token.light ?? 'currentColor' } as CSSProperties}
              className="text-[var(--agent-code-light)] dark:text-[var(--agent-code-dark)]"
            >
              {token.content}
            </span>
          ))
        : code}
      {rest}
    </span>
  )
}

export function AgentCode({ code, language = 'bash', className }: { code: string; language?: AgentCodeLanguage; className?: string }) {
  const tokens = useAgentCodeTokens(code, language)
  const lines = code.split('\n')
  return (
    <pre className={cn('m-0 overflow-x-auto font-mono text-xs leading-5 whitespace-pre text-foreground/85', className)}>
      <code>
        {lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity of their own
          <Fragment key={index}>
            <AgentCodeLine code={line} tokens={tokens?.[index]} />
            {index < lines.length - 1 ? '\n' : null}
          </Fragment>
        ))}
      </code>
    </pre>
  )
}
