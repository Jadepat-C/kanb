import { defaultSchema, type Options as Schema } from 'rehype-sanitize'

/**
 * What HTML a description, comment or card may contain, for both the rendered view (Markdown.tsx) and the editor.
 * Raw HTML is accepted like in Obsidian (colours, highlights, <u>, <br>, <details> …) but only this set of tags; any
 * other tag stays visible as text (so "Vec<Uuid>" or "<name>" still read as written), and everything is sanitized:
 * no scripts, handlers, classes or arbitrary styles.
 */

/** tags that are allowed (the sanitizer's own list plus <mark> and <u>) */
export const HTML_TAGS = new Set([...(defaultSchema.tagNames ?? []), 'mark', 'u'])
/** tags without a closing tag */
export const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'source'])

const COLOR = String.raw`(?:#[0-9a-f]{3,8}|[a-z]{3,24}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:\d{1,3}%|\d*\.?\d{1,3})\s*)?\)|hsla?\(\s*\d{1,3}(?:deg)?\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%\s*(?:,\s*(?:\d{1,3}%|\d*\.?\d{1,3})\s*)?\))`
const DECL = String.raw`(?:color|background-color|background)\s*:\s*${COLOR}`
/** the only inline styles accepted: text colour and background colour, as plain colour values (never url(), var(), !important …) */
export const STYLE_RE = new RegExp(String.raw`^\s*${DECL}\s*(?:;\s*${DECL}\s*)*;?\s*$`, 'i')

/** The style if it is safe, else null. */
export const safeStyle = (s: string | null | undefined): string | null => (s && s.length <= 300 && STYLE_RE.test(s) ? s.trim() : null)

export const schema: Schema = {
  ...defaultSchema,
  tagNames: [...HTML_TAGS],
  attributes: {
    ...defaultSchema.attributes,
    span: [...(defaultSchema.attributes?.span ?? []), ['style', STYLE_RE]],
    mark: [['style', STYLE_RE]],
  },
}

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] }

const TAG = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*)?\/?>/g

/** Every tag in `html` is one we accept (and there is at least one tag or comment). */
export function onlyKnownTags(html: string): boolean {
  let found = false
  for (const m of html.matchAll(TAG)) {
    found = true
    if (!HTML_TAGS.has(m[1].toLowerCase())) return false
  }
  // a "<" that begins a tag but never closes (a cut-off excerpt) isn't HTML
  return found || /^\s*<!--/.test(html)
}

/** Raw HTML that has tags we don't accept is turned back into plain text before it is parsed, so it stays visible. */
export function rehypeVisibleUnknownHtml() {
  return (tree: HastNode) => {
    const walk = (n: HastNode) => {
      n.children?.forEach((c, i) => {
        if (c.type === 'raw' && typeof c.value === 'string' && !onlyKnownTags(c.value)) n.children![i] = { type: 'text', value: c.value }
        else walk(c)
      })
    }
    walk(tree)
  }
}

/** The tags in `html` open and close in order (void tags aside): safe to draw as a block. */
export function balancedHtml(html: string): boolean {
  const stack: string[] = []
  for (const m of html.matchAll(TAG)) {
    const name = m[1].toLowerCase()
    if (!HTML_TAGS.has(name)) return false
    if (VOID_TAGS.has(name) || m[0].endsWith('/>')) continue
    if (m[0].startsWith('</')) {
      if (stack.pop() !== name) return false
    } else stack.push(name)
  }
  return stack.length === 0
}
