/*
 * Math support for agent replies, loaded only when a reply contains `$`:
 * KaTeX and its stylesheet are large and most replies have no math.
 */
import 'katex/dist/katex.min.css'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'

export { rehypeKatex, remarkMath }
