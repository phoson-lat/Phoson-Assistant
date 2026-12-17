/**
 * Fine-grained Shiki highlighter, ported from Phoson-Desktop.
 *
 * Importing `codeToHtml` from "shiki" would pull every language and theme
 * (~1.2 MB) into the main bundle. Instead this uses `createHighlighterCore` with
 * the JavaScript regex engine and loads each language on demand (each is its own
 * chunk). Only the light and dark themes load up front.
 *
 * The JavaScript engine also avoids Oniguruma's WASM binary (~600 KB); `forgiving`
 * skips grammars it cannot handle instead of throwing. Shiki itself loads with the
 * first code block, so replies without code never download it.
 */

import type { HighlighterCore, LanguageInput } from 'shiki/core'

type Loader = () => Promise<{ default: unknown }>

/** Supported languages, each loaded on demand. */
const LANG_LOADERS: Record<string, Loader> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  dockerfile: () => import('shiki/langs/dockerfile.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  lua: () => import('shiki/langs/lua.mjs'),
  r: () => import('shiki/langs/r.mjs'),
  nginx: () => import('shiki/langs/nginx.mjs'),
  make: () => import('shiki/langs/make.mjs'),
  latex: () => import('shiki/langs/latex.mjs'),
}

/** Aliases and alternative names → Shiki's canonical id. */
const ALIASES: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  sh: 'bash',
  zsh: 'bash',
  shell: 'shellscript',
  console: 'shellscript',
  ps1: 'powershell',
  yml: 'yaml',
  md: 'markdown',
  htm: 'html',
  'c++': 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  h: 'c',
  cs: 'csharp',
  'c#': 'csharp',
  docker: 'dockerfile',
  golang: 'go',
  kt: 'kotlin',
  svg: 'xml',
  tex: 'latex',
  gql: 'graphql',
  postgres: 'sql',
  postgresql: 'sql',
  makefile: 'make',
}

let corePromise: Promise<HighlighterCore> | null = null

/** Highlighter singleton: themes loaded, languages on demand. */
function getHighlighter(): Promise<HighlighterCore> {
  corePromise ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
    createHighlighterCore({
      themes: [import('shiki/themes/github-dark.mjs'), import('shiki/themes/github-light.mjs')],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    }),
  )
  return corePromise
}

const normalize = (lang: string | undefined) => {
  const id = (lang ?? '').trim().toLowerCase()
  if (!id || id === 'text' || id === 'txt' || id === 'plain' || id === 'plaintext') return 'text'
  return ALIASES[id] ?? id
}

/**
 * Highlighted HTML, or null when the language is not supported (the caller
 * falls back to plain text). `dark` picks the default colors.
 */
export async function highlight(code: string, lang: string | undefined, dark: boolean): Promise<string | null> {
  const core = await getHighlighter()
  const id = normalize(lang)
  if (id !== 'text' && !core.getLoadedLanguages().includes(id)) {
    const loader = LANG_LOADERS[id]
    if (!loader) return null
    try {
      await core.loadLanguage(loader as unknown as LanguageInput)
    } catch {
      return null
    }
  }
  return core.codeToHtml(code, {
    lang: id,
    themes: { dark: 'github-dark', light: 'github-light' },
    defaultColor: dark ? 'dark' : 'light',
  })
}

/** A highlighted token with its light and dark colors. */
export type CodeToken = { content: string; offset: number; light?: string; dark?: string }

/** The language id Shiki knows for a fence or file extension, or 'text'. */
export function languageId(lang: string | undefined): string {
  const id = normalize(lang)
  return id === 'text' || LANG_LOADERS[id] ? id : 'text'
}

/**
 * Per-line tokens with both theme colors, for components that render the spans
 * themselves; null when the language is not supported.
 */
export async function highlightTokens(code: string, lang: string | undefined): Promise<CodeToken[][] | null> {
  const id = languageId(lang)
  if (id === 'text') return null
  const core = await getHighlighter()
  if (!core.getLoadedLanguages().includes(id)) {
    try {
      await core.loadLanguage(LANG_LOADERS[id] as unknown as LanguageInput)
    } catch {
      return null
    }
  }
  return core
    .codeToTokensWithThemes(code, { lang: id, themes: { light: 'github-light', dark: 'github-dark' } })
    .map(line => line.map(token => ({ content: token.content, offset: token.offset, light: token.variants.light?.color, dark: token.variants.dark?.color })))
}
