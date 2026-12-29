/**
 * GitHub-flavoured Markdown tables as data: read from Markdown, written back with the `|` escaped, and read from what other
 * programs put on the clipboard (an HTML table from Excel / Sheets / Word / a web page, tab- or comma-separated text).
 * Used by the editor's paste handler, its table renderer and the table grid editor.
 */

export type Align = '' | 'left' | 'center' | 'right'
export interface TableModel {
  header: string[]
  align: Align[]
  rows: string[][]
}

export const MAX_ROWS = 1000
export const MAX_COLS = 50

/**
 * Cells of one table row. Cells split on every `|` that is not escaped (also inside `code`, as GitHub does); `\|` is a
 * pipe in the text. Other escapes (`\\`, `\*`) are kept as written.
 */
export function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  const cells: string[] = []
  let cur = ''
  let endedOnPipe = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    endedOnPipe = false
    if (ch === '\\' && i + 1 < s.length) {
      cur += s[i + 1] === '|' ? '|' : ch + s[i + 1]
      i++
    } else if (ch === '|') {
      cells.push(cur.trim())
      cur = ''
      endedOnPipe = true
    } else cur += ch
  }
  if (!endedOnPipe) cells.push(cur.trim())
  return cells
}

const DELIM = /^:?-+:?$/
const alignOf = (c: string): Align => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : '')

/** A table from its Markdown source (header line, delimiter line, rows), or null if it isn't one. */
export function parseMarkdown(src: string): TableModel | null {
  const lines = src.split('\n').filter((l) => l.trim())
  if (lines.length < 2) return null
  const delim = splitRow(lines[1])
  if (!delim.length || !delim.every((c) => DELIM.test(c))) return null
  const header = splitRow(lines[0])
  const n = header.length
  const fit = (cells: string[]) => Array.from({ length: n }, (_, i) => cells[i] ?? '')
  return { header, align: fit(delim).map((c) => alignOf(c) as Align), rows: lines.slice(2).map((l) => fit(splitRow(l))) }
}

/** One cell as Markdown: line breaks become <br>; every `|` is escaped (a backslash before it is doubled, so it stays a backslash). */
export function escapeCell(text: string): string {
  return text
    .replace(/\r\n|\r|\n/g, '<br>')
    .replace(/\\(?=\|)/g, '\\\\')
    .replace(/\|/g, '\\|')
    .trim()
}

/** The table as Markdown source (no trailing newline). */
export function serialize(t: TableModel): string {
  const n = t.header.length
  const row = (cells: string[]) => `| ${Array.from({ length: n }, (_, i) => escapeCell(cells[i] ?? '')).join(' | ')} |`
  const delim = Array.from({ length: n }, (_, i) => {
    const a = t.align[i] ?? ''
    return a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---'
  })
  return [row(t.header), `| ${delim.join(' | ')} |`, ...t.rows.map(row)].join('\n')
}

/** Rows of equal length from a rectangular grid of cells (short rows padded). */
export function fromGrid(grid: string[][]): TableModel {
  const n = Math.max(1, ...grid.map((r) => r.length))
  const fit = (r: string[]) => Array.from({ length: n }, (_, i) => (r[i] ?? '').trim())
  const [head, ...rest] = grid.length ? grid : [[]]
  return { header: fit(head), align: Array(n).fill('') as Align[], rows: rest.map(fit) }
}

/**
 * Delimited text (RFC 4180 quoting: "a, b" and "" for a quote; a quoted field may span lines). Null when the rows don't all
 * have the same number of fields, so ordinary text with a few tabs or commas in it is left alone.
 */
export function parseDelimited(text: string, delim: string): string[][] | null {
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let quoted = false
  let wasQuoted = false
  const s = text.replace(/\r\n?/g, '\n')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cur += '"'
          i++
        } else quoted = false
      } else cur += ch
    } else if (ch === '"' && cur === '' && !wasQuoted) {
      quoted = true
      wasQuoted = true
    } else if (ch === delim) {
      row.push(cur)
      cur = ''
      wasQuoted = false
    } else if (ch === '\n') {
      row.push(cur)
      rows.push(row)
      row = []
      cur = ''
      wasQuoted = false
    } else cur += ch
  }
  if (quoted) return null
  if (cur !== '' || row.length) {
    row.push(cur)
    rows.push(row)
  }
  while (rows.length && rows[rows.length - 1].every((c) => !c.trim())) rows.pop()
  if (!rows.length) return null
  const n = rows[0].length
  return rows.every((r) => r.length === n) ? rows : null
}

const sane = (grid: string[][]) => grid.length <= MAX_ROWS && (grid[0]?.length ?? 0) <= MAX_COLS

/** Tab-separated (what Excel / Sheets / Numbers put on the clipboard as text) or comma-separated text that is clearly a table. */
export function fromText(text: string): TableModel | null {
  if (/^\s*\|/.test(text)) return null // already Markdown
  const tsv = text.includes('\t')
  const grid = parseDelimited(text, tsv ? '\t' : ',')
  if (!grid || grid.length < 2 || !sane(grid)) return null
  // comma-separated text needs more evidence than tabs (a sentence with a comma is not a table)
  if (grid[0].length < (tsv ? 2 : 3)) return null
  // a header with an empty cell is indented text or code, not a table
  if (grid[0].some((c) => !c.trim())) return null
  return fromGrid(grid)
}

// ---------- HTML tables ----------

const BLOCKS = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE'])

/** The text of one cell: line breaks kept, a lone link as [text](url), no other formatting. */
function cellText(cell: Element): string {
  const parts: string[] = []
  const walk = (n: Node) => {
    if (n.nodeType === 3) parts.push((n.textContent ?? '').replace(/\s+/g, ' '))
    else if (n.nodeType === 1) {
      const el = n as Element
      if (el.tagName === 'BR') parts.push('\n')
      else if (el.tagName === 'A' && /^https?:\/\//i.test(el.getAttribute('href') ?? '') && el.textContent?.trim()) {
        parts.push(`[${el.textContent.replace(/\s+/g, ' ').trim().replace(/[[\]]/g, '')}](${el.getAttribute('href')})`)
      } else {
        const block = BLOCKS.has(el.tagName)
        if (block) parts.push('\n')
        el.childNodes.forEach(walk)
        if (block) parts.push('\n')
      }
    }
  }
  cell.childNodes.forEach(walk)
  return parts
    .join('')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
}

/** The one HTML table in `html` if the table is (about) all of it, as a grid; merged cells become empty cells. */
export function gridFromHtml(html: string): string[][] | null {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  // Google Sheets puts a <style> inside the body, Word and Excel put one in too: not text of the page
  doc.querySelectorAll('style, script, title, meta, link, noscript, template').forEach((e) => e.remove())
  const tables = doc.querySelectorAll('table')
  const t = tables[0]
  if (!t || tables.length !== 1) return null
  const squash = (s: string | null) => (s ?? '').replace(/\s+/g, '')
  // a table with text around it (a web page, an email) is pasted the usual way
  if (squash(doc.body.textContent).length > squash(t.textContent).length) return null
  const grid: string[][] = []
  const carry: number[] = [] // rows still covered by a cell merged from above, per column
  for (const tr of Array.from(t.rows)) {
    const row: string[] = []
    let c = 0
    const skip = () => {
      while (carry[c] > 0) {
        carry[c]--
        row[c++] = ''
      }
    }
    for (const cell of Array.from(tr.cells)) {
      skip()
      const cs = Math.max(1, cell.colSpan || 1)
      const rs = Math.max(1, cell.rowSpan || 1)
      const text = cellText(cell)
      for (let k = 0; k < cs; k++) {
        row[c + k] = k === 0 ? text : ''
        if (rs > 1) carry[c + k] = rs - 1
      }
      c += cs
    }
    skip()
    grid.push(Array.from(row, (x) => x ?? ''))
  }
  if (!grid.length || !sane(grid)) return null
  const n = Math.max(...grid.map((r) => r.length))
  if (grid.length === 1 && n === 1) return null // a single cell is just text
  return grid
}

/** What to turn into a table, if anything, from the clipboard's HTML and plain text. */
export function fromClipboard(html: string, text: string): TableModel | null {
  if (/<table[\s>]/i.test(html)) {
    const grid = gridFromHtml(html)
    return grid ? fromGrid(grid) : null
  }
  // text copied from a program that gives formatted text too (a web page, an editor) is left as it is
  return html.trim() ? null : fromText(text)
}
