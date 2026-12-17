/*
 * Agent-written HTML as a document for a sandboxed srcdoc frame.
 *
 * A srcdoc document resolves links against the app's address, so `href="#charts"` would
 * point the frame at this app instead of scrolling the report. A base of about:srcdoc
 * keeps fragment links inside the document.
 */

// Interactive reports embed their data: read them whole, up to this size.
export const MAX_HTML_BYTES = 25_000_000

const BASE = '<base href="about:srcdoc">'

export function htmlDocument(html: string) {
  const head = /<head(\s[^>]*)?>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + BASE + html.slice(head.index + head[0].length)
  return BASE + html
}
