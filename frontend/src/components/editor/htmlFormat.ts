import { syntaxTree } from '@codemirror/language'
import { EditorSelection } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { balancedHtml } from '../../lib/mdSafe'

/** Text colours and highlight colours offered by the toolbar (plain values the sanitizer accepts, see lib/mdSafe.ts). */
export const TEXT_COLORS = [
  { key: 'red', value: '#e03131' },
  { key: 'orange', value: '#e8590c' },
  { key: 'green', value: '#2f9e44' },
  { key: 'blue', value: '#1971c2' },
  { key: 'purple', value: '#9c36b5' },
  { key: 'gray', value: '#868e96' },
] as const
export const HIGHLIGHT_COLORS = [
  { key: 'yellow', value: 'rgba(255,212,0,0.35)' },
  { key: 'green', value: 'rgba(34,197,94,0.30)' },
  { key: 'blue', value: 'rgba(59,130,246,0.30)' },
  { key: 'pink', value: 'rgba(236,72,153,0.30)' },
  { key: 'orange', value: 'rgba(249,115,22,0.30)' },
] as const

export type ColorKind = 'color' | 'highlight'

const open = (kind: ColorKind, value: string) => (kind === 'color' ? `<span style="color:${value}">` : `<mark style="background-color:${value}">`)
const close = (kind: ColorKind) => (kind === 'color' ? '</span>' : '</mark>')
/** a colour wrapper around a whole segment, either kind */
const WRAPPERS: { kind: ColorKind; re: RegExp }[] = [
  { kind: 'color', re: /^<span style="color:[^"<>]*">([\s\S]*)<\/span>$/ },
  { kind: 'highlight', re: /^<mark(?: style="[^"<>]*")?>([\s\S]*)<\/mark>$/ },
]

/** The wrappers around a segment (outermost first) and what is inside them. "<span>a</span> b <span>c</span>" is not one wrapper. */
function peel(text: string): { layers: { kind: ColorKind; open: string }[]; inner: string } {
  const layers: { kind: ColorKind; open: string }[] = []
  let inner = text
  for (;;) {
    const hit = WRAPPERS.map((w) => ({ w, m: w.re.exec(inner) })).find((x) => x.m && balancedHtml(x.m[1]))
    if (!hit?.m) return { layers, inner }
    layers.push({ kind: hit.w.kind, open: inner.slice(0, inner.indexOf('>') + 1) })
    inner = hit.m[1]
  }
}

/** The segment with its `kind` colour set to `value` (or taken off for null); the other kind is kept. Highlight goes outside, colour inside. */
export function recolor(text: string, kind: ColorKind, value: string | null): string {
  const { layers, inner } = peel(text)
  const keep = (k: ColorKind) => layers.find((l) => l.kind === k)?.open
  const openFor = (k: ColorKind) => (k === kind ? (value === null ? undefined : open(k, value)) : keep(k))
  const hl = openFor('highlight')
  const col = openFor('color')
  return (hl ?? '') + (col ?? '') + inner + (col ? close('color') : '') + (hl ? close('highlight') : '')
}

/** list / quote / heading markers a line starts with: the colour goes after them, so the Markdown keeps working */
const LINE_PREFIX = /^\s*(?:(?:[-*+] (?:\[[ xX]\] )?|\d+[.)] |> |#{1,6} ))*/

/**
 * Colour (or highlight) the selection; `value` null takes the colour off. Each selected line is wrapped on its own, after
 * its list/heading markers, so lists, quotes and headings keep working; a colour of the same kind already on it is
 * replaced rather than nested. Code blocks, inline code and table rows are left alone.
 */
export function applyColor(view: EditorView, kind: ColorKind, value: string | null): boolean {
  const { state } = view
  const tree = syntaxTree(state)
  const inCode = (pos: number) => {
    for (let n: { name: string; parent: unknown } | null = tree.resolveInner(pos, 1); n; n = n.parent as typeof n) {
      if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'InlineCode') return true
    }
    return false
  }
  view.dispatch(
    state.changeByRange((r) => {
      let from = r.from
      let to = r.to
      if (from === to) {
        const word = state.wordAt(from)
        if (!word) {
          // nothing to colour yet: an empty pair with the cursor inside, ready to type
          if (value === null) return { range: r }
          const o = open(kind, value)
          return { changes: { from, insert: o + close(kind) }, range: EditorSelection.cursor(from + o.length) }
        }
        from = word.from
        to = word.to
      }
      const changes: { from: number; to: number; insert: string }[] = []
      for (let pos = from; pos <= to; ) {
        const line = state.doc.lineAt(pos)
        pos = line.to + 1
        let a = Math.max(from, line.from)
        const b = Math.min(to, line.to)
        if (b <= a) continue
        if (a === line.from) {
          if (line.text.trimStart().startsWith('|')) continue // a table row
          a += LINE_PREFIX.exec(line.text)![0].length
        }
        const text = state.sliceDoc(a, b)
        const lead = text.length - text.trimStart().length
        const inner = text.trim()
        if (!inner || a + lead >= b || inCode(a + lead)) continue
        changes.push({ from: a + lead, to: a + lead + inner.length, insert: recolor(inner, kind, value) })
      }
      if (!changes.length) return { range: r }
      const mapped = state.changes(changes)
      return { changes, range: EditorSelection.range(mapped.mapPos(from, -1), mapped.mapPos(to, 1)) }
    }),
  )
  view.focus()
  return true
}
