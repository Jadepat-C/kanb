/**
 * Obsidian-style "live preview" for CodeMirror 6: Markdown renders in place, and the raw syntax of an
 * element re-appears only while the cursor is inside it (block markers: while the cursor is on that line).
 * The document itself is always plain Markdown.
 */
import { syntaxTree } from '@codemirror/language'
import { EditorState, Facet, StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { copyText } from '../../lib/clipboard'
import i18n from '../../lib/i18n'
import { balancedHtml, safeStyle } from '../../lib/mdSafe'
import { Markdown } from '../Markdown'
import { parseMarkdown } from './tableModel'

/** inline HTML tags drawn as formatting (the tags hide while the cursor is away) */
const INLINE_HTML = new Set(['span', 'mark', 'u'])

class BreakWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    return document.createElement('br')
  }
}

class CheckboxWidget extends WidgetType {
  readonly checked: boolean
  readonly pos: number
  /** can't be ticked (viewers). Read from the editor's state, so it follows permission changes. */
  readonly locked: boolean
  constructor(checked: boolean, pos: number, locked: boolean) {
    super()
    this.checked = checked
    this.pos = pos
    this.locked = locked
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked && o.pos === this.pos && o.locked === this.locked
  }
  toDOM(view: EditorView) {
    const el = document.createElement('input')
    el.type = 'checkbox'
    el.checked = this.checked
    el.className = 'cm-lp-task'
    el.disabled = this.locked
    el.addEventListener('mousedown', (e) => e.preventDefault())
    el.addEventListener('click', (e) => {
      e.preventDefault()
      // a tick is not a click into the text: don't let it reach the editor's "click to focus" (which would show the
      // line's raw Markdown) and don't move the cursor
      e.stopPropagation()
      // asked again now: the state may have changed since the box was drawn
      if (view.state.readOnly && !view.state.facet(taskToggleWhenReadOnly)) return
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' } })
    })
    return el
  }
  ignoreEvent() {
    return true
  }
}

class ImageWidget extends WidgetType {
  readonly src: string
  readonly alt: string
  constructor(src: string, alt: string) {
    super()
    this.src = src
    this.alt = alt
  }
  eq(o: ImageWidget) {
    return o.src === this.src && o.alt === this.alt
  }
  toDOM(view: EditorView) {
    const img = document.createElement('img')
    // line heights were measured before the image loaded; re-measure so the layout doesn't leave gaps
    img.addEventListener('load', () => view.requestMeasure())
    // only same-origin attachments and http(s) images; never javascript:/data:
    if (/^(\/api\/files\/|https?:\/\/)/.test(this.src)) img.src = this.src
    img.alt = this.alt
    img.className = 'cm-lp-img'
    return img
  }
  ignoreEvent() {
    return false
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-lp-bullet'
    s.textContent = '•'
    return s
  }
}

const COPY_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>'
const CHECK_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'

/** "Copy" button at the top right of a fenced code block: copies the code without the fences. */
class CopyCodeWidget extends WidgetType {
  readonly from: number
  readonly to: number
  constructor(from: number, to: number) {
    super()
    this.from = from
    this.to = to
  }
  eq(o: CopyCodeWidget) {
    return o.from === this.from && o.to === this.to
  }
  toDOM(view: EditorView) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'cm-lp-copy'
    b.title = i18n.t('editor.copyCode')
    b.setAttribute('aria-label', b.title)
    b.innerHTML = COPY_ICON
    // no focus or cursor move: the cursor entering the block would show its fences
    b.addEventListener('mousedown', (e) => e.preventDefault())
    b.addEventListener('click', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      const code = view.state.sliceDoc(this.from, Math.min(this.to, view.state.doc.length))
      if (!(await copyText(code))) return
      b.innerHTML = CHECK_ICON
      b.title = i18n.t('editor.copied')
      b.dataset.done = '1'
      window.setTimeout(() => {
        b.innerHTML = COPY_ICON
        b.title = i18n.t('editor.copyCode')
        delete b.dataset.done
      }, 1500)
    })
    return b
  }
  ignoreEvent() {
    return true
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-lp-hr'
    return s
  }
}

/** Allow ticking checkboxes even when the text itself is read-only (not used by default). */
export const taskToggleWhenReadOnly = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) })

const hide = Decoration.replace({})
const line = (cls: string) => Decoration.line({ class: cls })
const mark = (cls: string, attrs?: Record<string, string>) => Decoration.mark({ class: cls, attributes: attrs })

function build(view: EditorView): DecorationSet {
  const { state } = view
  // <span style="…">…</span>, <mark>, <u>: the opening tags waiting for their closing one, per surrounding block
  const htmlOpen = new Map<number, { name: string; from: number; to: number; style: string | null }[]>()
  const focused = view.hasFocus
  const sel = state.selection.ranges
  const touches = (from: number, to: number) => focused && sel.some((r) => r.from <= to && r.to >= from)
  const activeLine = (pos: number) => {
    if (!focused) return false
    const l = state.doc.lineAt(pos)
    return sel.some((r) => r.from <= l.to && r.to >= l.from)
  }
  const out: Range<Decoration>[] = []
  const lineClassAt = (pos: number, cls: string) => out.push(line(cls).range(state.doc.lineAt(pos).from))
  const eachLine = (from: number, to: number, cls: string) => {
    for (let p = from; p <= to; ) {
      const l = state.doc.lineAt(p)
      out.push(line(cls).range(l.from))
      p = l.to + 1
    }
  }

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const n = node.name
        // ----- headings -----
        const h = /^ATXHeading(\d)$/.exec(n)
        if (h) {
          lineClassAt(node.from, `cm-lp-h cm-lp-h${h[1]}`)
          if (!activeLine(node.from)) {
            const m = node.node.getChild('HeaderMark')
            if (m) {
              const end = state.sliceDoc(m.to, m.to + 1) === ' ' ? m.to + 1 : m.to
              out.push(hide.range(m.from, end))
            }
          }
          return
        }
        switch (n) {
          case 'Emphasis':
          case 'StrongEmphasis':
          case 'Strikethrough':
          case 'InlineCode': {
            const cls = { Emphasis: 'cm-lp-em', StrongEmphasis: 'cm-lp-strong', Strikethrough: 'cm-lp-strike', InlineCode: 'cm-lp-code' }[n]
            if (node.to > node.from) out.push(mark(cls).range(node.from, node.to))
            if (!touches(node.from, node.to)) {
              const markName = n === 'InlineCode' ? 'CodeMark' : n === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark'
              for (const c of node.node.getChildren(markName)) out.push(hide.range(c.from, c.to))
            }
            return
          }
          case 'Link': {
            const marks = node.node.getChildren('LinkMark')
            const url = node.node.getChild('URL')
            if (marks.length >= 2 && !touches(node.from, node.to)) {
              const textFrom = marks[0].to
              const textTo = marks[1].from
              if (textTo > textFrom) {
                const href = url ? state.sliceDoc(url.from, url.to) : ''
                out.push(mark('cm-lp-link', { 'data-href': href, title: `${href} — Ctrl+click` }).range(textFrom, textTo))
                out.push(hide.range(node.from, textFrom))
                out.push(hide.range(textTo, node.to))
              }
            } else if (node.to > node.from) {
              out.push(mark('cm-lp-link-src').range(node.from, node.to))
            }
            return false
          }
          case 'URL': {
            // bare autolinks (GFM)
            if (node.node.parent?.name !== 'Link' && node.node.parent?.name !== 'Image') {
              const href = state.sliceDoc(node.from, node.to)
              out.push(mark('cm-lp-link', { 'data-href': href, title: `${href} — Ctrl+click` }).range(node.from, node.to))
            }
            return
          }
          case 'Image': {
            if (!touches(node.from, node.to)) {
              const url = node.node.getChild('URL')
              const marks = node.node.getChildren('LinkMark')
              const alt = marks.length >= 2 ? state.sliceDoc(marks[0].to, marks[1].from) : ''
              if (url) out.push(Decoration.replace({ widget: new ImageWidget(state.sliceDoc(url.from, url.to), alt) }).range(node.from, node.to))
            }
            return false
          }
          case 'HTMLTag': {
            const text = state.sliceDoc(node.from, node.to)
            const tag = /^<(\/)?([a-zA-Z][a-zA-Z0-9-]*)/.exec(text)
            const name = tag?.[2].toLowerCase() ?? ''
            if (tag && name === 'br' && !tag[1]) {
              // <br> is a line break while the cursor is away from it
              if (!touches(node.from, node.to)) out.push(Decoration.replace({ widget: new BreakWidget() }).range(node.from, node.to))
              return
            }
            if (!tag || !INLINE_HTML.has(name)) return
            const key = node.node.parent?.from ?? -1
            const open = htmlOpen.get(key) ?? []
            htmlOpen.set(key, open)
            if (!tag[1]) {
              if (text.endsWith('/>')) return
              const sm = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(text)
              open.push({ name, from: node.from, to: node.to, style: sm ? (sm[1] ?? sm[2]) : null })
              return
            }
            const start = open.pop()
            if (!start || start.name !== name) {
              open.length = 0
              return
            }
            const style = safeStyle(start.style)
            // a <span> needs a valid colour style, else it stays as written (so a mistake is visible)
            if ((name === 'span' && !style) || touches(start.from, node.to)) return
            out.push(hide.range(start.from, start.to), hide.range(node.from, node.to))
            if (node.from > start.to) out.push(mark(`cm-lp-html cm-lp-html-${name}`, style ? { style } : undefined).range(start.to, node.from))
            return
          }
          case 'Blockquote': {
            eachLine(node.from, node.to, 'cm-lp-quote')
            return
          }
          case 'QuoteMark': {
            if (!activeLine(node.from)) {
              const end = state.sliceDoc(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to
              out.push(hide.range(node.from, end))
            }
            return
          }
          case 'FencedCode':
          case 'CodeBlock': {
            eachLine(node.from, node.to, 'cm-lp-codeblock')
            if (n === 'FencedCode') {
              lineClassAt(node.from, 'cm-lp-codeblock-first')
              lineClassAt(node.to, 'cm-lp-codeblock-last')
              // fences (and the language tag) only show while the cursor is inside the block
              const editing = touches(node.from, node.to)
              const info = node.node.getChild('CodeInfo')
              for (const c of node.node.getChildren('CodeMark')) out.push((editing ? mark('cm-lp-fence') : hide).range(c.from, c.to))
              if (info) out.push((editing ? mark('cm-lp-fence') : mark('cm-lp-lang')).range(info.from, info.to))
              const code = node.node.getChild('CodeText')
              // after the language tag in the document, so it floats to the tag's left
              if (code) out.push(Decoration.widget({ widget: new CopyCodeWidget(code.from, code.to), side: 1 }).range(state.doc.lineAt(node.from).to))
            }
            return false
          }
          case 'ListMark': {
            const item = node.node.parent
            const task = item?.getChild('Task')
            const inBullet = item?.parent?.name === 'BulletList'
            if (activeLine(node.from)) return
            if (task) {
              // "- [ ] x": hide "- ", the checkbox widget replaces "[ ]"
              const end = state.sliceDoc(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to
              out.push(hide.range(node.from, end))
            } else if (inBullet) {
              out.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to))
            }
            return
          }
          case 'TaskMarker': {
            const checked = /\[[xX]\]/.test(state.sliceDoc(node.from, node.to))
            if (!touches(node.from, node.to)) {
              out.push(Decoration.replace({ widget: new CheckboxWidget(checked, node.from, state.readOnly && !state.facet(taskToggleWhenReadOnly)) }).range(node.from, node.to))
            }
            if (checked) {
              const l = state.doc.lineAt(node.from)
              if (node.to + 1 < l.to) out.push(mark('cm-lp-done').range(node.to + 1, l.to))
            }
            return
          }
          case 'HorizontalRule': {
            if (!activeLine(node.from)) out.push(Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to))
            return
          }
          case 'Table': {
            eachLine(node.from, node.to, 'cm-lp-table')
            return false
          }
        }
      },
    })
  }
  // Leading spaces/tabs on text lines are drawn half an em per column, so a 4-space indent is 2em wide (as in
  // Obsidian) instead of four narrow spaces in a proportional font. Code and tables keep their own spacing.
  for (const { from, to } of view.visibleRanges) {
    for (let p = from; p <= to; ) {
      const l = state.doc.lineAt(p)
      p = l.to + 1
      const m = /^[ \t]+(?=\S)/.exec(l.text)
      if (!m) continue
      let inCode = false
      for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(l.from + m[0].length, 1); n; n = n.parent) {
        if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'Table' || n.name === 'HTMLBlock') {
          inCode = true
          break
        }
      }
      if (inCode) continue
      let cols = 0
      for (const ch of m[0]) cols += ch === '\t' ? 4 : 1
      out.push(Decoration.mark({ class: 'cm-lp-indent', attributes: { style: `width:${cols * 0.5}em` } }).range(l.from, l.from + m[0].length))
    }
  }
  return Decoration.set(out, true)
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = build(view)
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = build(u.view)
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    eventHandlers: {
      // Ctrl/Cmd+click opens rendered links (a plain click places the cursor so the link can be edited)
      mousedown(e) {
        const a = (e.target as HTMLElement).closest('[data-href]') as HTMLElement | null
        if (a && (e.ctrlKey || e.metaKey)) {
          const href = a.dataset.href ?? ''
          if (/^(https?:|mailto:|\/)/.test(href)) window.open(href, '_blank', 'noopener')
          e.preventDefault()
          return true
        }
        return false
      },
    },
  },
)

/** In read-only mode (viewers), plain clicks open links. */
export const readOnlyLinks = EditorView.domEventHandlers({
  click(e, view) {
    if (!view.state.readOnly) return false
    const a = (e.target as HTMLElement).closest('[data-href]') as HTMLElement | null
    if (!a) return false
    const href = a.dataset.href ?? ''
    if (/^(https?:|mailto:|\/)/.test(href)) window.open(href, '_blank', 'noopener')
    return true
  },
})


// ---------- tables ----------
// A rendered table spans several lines, and CodeMirror only accepts such (block) replacements from a
// StateField, not from a view plugin. The field also needs to know whether the editor has focus.

const setFocus = StateEffect.define<boolean>()
const focusField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setFocus)) v = e.value
    return v
  },
})

const SAFE_URL = /^(https?:|mailto:|\/)/i
const INLINE =
  /(`[^`]+`)|(!\[[^\]]*\]\([^)\s]+\))|(\[[^\]]+\]\([^)\s]+\))|(\*\*[^*]+\*\*|__[^_]+__)|(~~[^~]+~~)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(<br\s*\/?>)|(<(span|mark|u)(?:\s[^<>]*)?>[\s\S]*?<\/\9>)/i

/** Minimal inline Markdown for table cells, built as DOM nodes (never innerHTML). */
function renderInline(text: string, parent: HTMLElement) {
  let rest = text
  while (rest) {
    const m = INLINE.exec(rest)
    if (!m) {
      parent.append(rest)
      break
    }
    if (m.index > 0) parent.append(rest.slice(0, m.index))
    const tok = m[0]
    if (m[1]) {
      const c = document.createElement('code')
      c.className = 'cm-lp-code'
      c.textContent = tok.slice(1, -1)
      parent.append(c)
    } else if (m[2]) {
      const [, alt, url] = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(tok)!
      if (/^(\/api\/files\/|https?:\/\/)/.test(url)) {
        const img = document.createElement('img')
        img.src = url
        img.alt = alt
        img.className = 'cm-lp-tableimg'
        parent.append(img)
      } else parent.append(alt)
    } else if (m[3]) {
      const [, label, url] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!
      const a = document.createElement('span')
      a.className = 'cm-lp-link'
      if (SAFE_URL.test(url)) {
        a.dataset.href = url
        a.title = `${url} — Ctrl+click`
      }
      renderInline(label, a)
      parent.append(a)
    } else if (m[7]) {
      parent.append(document.createElement('br'))
    } else if (m[8]) {
      // <span style="color:…">, <mark>, <u> around text: formatted, only with a safe style
      const [, open, inner] = /^(<[^>]*>)([\s\S]*)<\/[a-z]+>$/i.exec(tok)!
      const name = m[9].toLowerCase()
      const style = safeStyle(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(open)?.slice(1, 3).find(Boolean))
      if (name === 'span' && !style) parent.append(tok)
      else {
        const el = document.createElement(name)
        if (style) el.setAttribute('style', style)
        el.className = `cm-lp-html cm-lp-html-${name}`
        renderInline(inner, el)
        parent.append(el)
      }
    } else {
      const el = document.createElement(m[4] ? 'strong' : m[5] ? 's' : 'em')
      renderInline(tok.slice(m[4] || m[5] ? 2 : 1, m[4] || m[5] ? -2 : -1), el)
      parent.append(el)
    }
    rest = rest.slice(m.index + tok.length)
  }
}

/** Called when a rendered table is clicked: open the table grid for the Markdown between from and to (the editor provides it). */
export const tableEditor = Facet.define<(range: { from: number; to: number }, source: string) => void, ((range: { from: number; to: number }, source: string) => void) | null>({
  combine: (v) => v[0] ?? null,
})

class TableWidget extends WidgetType {
  readonly source: string
  constructor(source: string) {
    super()
    this.source = source
  }
  eq(o: TableWidget) {
    return o.source === this.source
  }
  toDOM(view: EditorView) {
    const model = parseMarkdown(this.source)
    const head = model?.header ?? []
    const align = model?.align ?? []
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-tablewrap'
    const table = document.createElement('table')
    table.className = 'cm-lp-tablerender'
    const thead = table.createTHead().insertRow()
    head.forEach((h, i) => {
      const th = document.createElement('th')
      if (align[i]) th.style.textAlign = align[i]
      renderInline(h, th)
      thead.append(th)
    })
    const tbody = table.createTBody()
    for (const cells of model?.rows ?? []) {
      const tr = tbody.insertRow()
      head.forEach((_, i) => {
        const td = tr.insertCell()
        if (align[i]) td.style.textAlign = align[i]
        renderInline(cells[i] ?? '', td)
      })
    }
    wrap.append(table)
    // click → edit the Markdown source (Ctrl+click on a link opens it instead)
    wrap.addEventListener('mousedown', (e) => {
      const link = (e.target as HTMLElement).closest('[data-href]') as HTMLElement | null
      if (link && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        window.open(link.dataset.href, '_blank', 'noopener')
        return
      }
      if (view.state.readOnly) return
      e.preventDefault()
      const pos = view.posAtDOM(wrap)
      const edit = view.state.facet(tableEditor)
      if (edit) {
        edit({ from: pos, to: pos + this.source.length }, this.source)
        return
      }
      view.dispatch({ selection: { anchor: pos } })
      view.focus()
    })
    return wrap
  }
  ignoreEvent() {
    return true
  }
}

function tableDecorations(state: EditorState): DecorationSet {
  const focused = state.field(focusField)
  const sel = state.selection.ranges
  const out: Range<Decoration>[] = []
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name !== 'Table') return
      const from = state.doc.lineAt(node.from).from
      const to = state.doc.lineAt(node.to).to
      const editing = focused && sel.some((r) => r.from <= to && r.to >= from)
      if (!editing) out.push(Decoration.replace({ widget: new TableWidget(state.sliceDoc(from, to)), block: true }).range(from, to))
      return false
    },
  })
  return Decoration.set(out, true)
}

const tableField = StateField.define<DecorationSet>({
  create: tableDecorations,
  update(deco, tr) {
    if (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setFocus)) || syntaxTree(tr.startState) !== syntaxTree(tr.state)) {
      return tableDecorations(tr.state)
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})

/** GFM tables render as real tables; the Markdown source shows while the cursor is inside the table. */
export const liveTables = [focusField, EditorView.focusChangeEffect.of((_s, focusing) => setFocus.of(focusing)), tableField]

// ---------- HTML blocks ----------
// A block of HTML (<div>, <details>, <table> …) is drawn by the same renderer as everywhere else (same sanitizing); its
// source shows while the cursor is inside. A block whose tags don't open and close properly is left as source.

class HtmlBlockWidget extends WidgetType {
  readonly source: string
  constructor(source: string) {
    super()
    this.source = source
  }
  eq(o: HtmlBlockWidget) {
    return o.source === this.source
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-htmlblock md-host'
    const root = createRoot(wrap)
    roots.set(wrap, root)
    root.render(createElement(Markdown, { source: this.source }))
    // the height is only known once React has drawn it
    requestAnimationFrame(() => view.requestMeasure())
    setTimeout(() => view.requestMeasure(), 150)
    // a <details> opens and closes in place: its summary (and links) are not "click to edit the source"
    const interactive = (e: Event) => !!(e.target as HTMLElement).closest('summary, a')
    wrap.addEventListener('click', (e) => interactive(e) && e.stopPropagation()) // the editor's "click to focus" must not see it
    wrap.addEventListener('toggle', () => view.requestMeasure(), true) // it changes height
    wrap.addEventListener('mousedown', (e) => {
      if (interactive(e)) return
      if (view.state.readOnly) return
      e.preventDefault()
      view.dispatch({ selection: { anchor: view.posAtDOM(wrap) } })
      view.focus()
    })
    return wrap
  }
  destroy(dom: HTMLElement) {
    const root = roots.get(dom)
    roots.delete(dom)
    // not while the editor is in the middle of an update
    queueMicrotask(() => root?.unmount())
  }
  ignoreEvent() {
    return true
  }
}
const roots = new WeakMap<HTMLElement, Root>()

function htmlBlockDecorations(state: EditorState): DecorationSet {
  const focused = state.field(focusField)
  const sel = state.selection.ranges
  const out: Range<Decoration>[] = []
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name !== 'HTMLBlock') return
      const from = state.doc.lineAt(node.from).from
      const to = state.doc.lineAt(node.to).to
      const src = state.sliceDoc(from, to)
      const editing = focused && sel.some((r) => r.from <= to && r.to >= from)
      if (!editing && balancedHtml(src)) out.push(Decoration.replace({ widget: new HtmlBlockWidget(src), block: true }).range(from, to))
      return false
    },
  })
  return Decoration.set(out, true)
}

const htmlBlockField = StateField.define<DecorationSet>({
  create: htmlBlockDecorations,
  update(deco, tr) {
    if (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setFocus)) || syntaxTree(tr.startState) !== syntaxTree(tr.state)) {
      return htmlBlockDecorations(tr.state)
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})

export const liveHtmlBlocks = [htmlBlockField]
