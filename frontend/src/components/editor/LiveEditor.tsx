import { autocompletion, type CompletionContext } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab, undo } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { codeFolding, foldAll, foldGutter, foldKeymap, indentUnit, LanguageDescription, StreamLanguage, syntaxHighlighting, syntaxTree, unfoldAll } from '@codemirror/language'
import { classHighlighter } from '@lezer/highlight'
import { Compartment, EditorSelection, EditorState, Prec, type Text } from '@codemirror/state'
import { drawSelection, EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view'
import clsx from 'clsx'
import {
  Bold,
  Code,
  Heading,
  Highlighter,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Palette,
  Quote,
  ChevronsDownUp,
  ChevronsUpDown,
  SquareCode,
  Strikethrough,
  Table,
} from 'lucide-react'
import { forwardRef, Fragment, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { fileUrl } from '../../lib/api'
import { toast, toastError } from '../toast'
import { applyColor, HIGHLIGHT_COLORS, TEXT_COLORS, type ColorKind } from './htmlFormat'
import { liveHtmlBlocks, livePreview, liveTables, readOnlyLinks, tableEditor } from './livePreview'
import { TableGrid } from './TableGrid'
import { fromClipboard, parseMarkdown, serialize, type TableModel } from './tableModel'

export type Uploader = (file: File, inline: boolean, onProgress: (pct: number) => void) => Promise<{ id: string; filename: string }>

export interface LiveEditorHandle {
  focus: () => void
  getValue: () => string
  setValue: (v: string) => void
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']

/** A toolbar button that opens a small palette: pick a colour, or none to take it off. */
function ColorMenu({ kind, icon, title, none, colors, apply }: {
  kind: ColorKind
  icon: ReactNode
  title: string
  none: string
  colors: readonly { key: string; value: string }[]
  apply: (value: string | null) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  const pick = (v: string | null) => {
    apply(v)
    setOpen(false)
  }
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        title={title}
        aria-haspopup="true"
        aria-expanded={open}
        data-testid={`editor-${kind}`}
        onMouseDown={(e) => e.preventDefault() /* keep the editor's selection */}
        onClick={() => setOpen((o) => !o)}
        className="rounded p-1.5 text-muted hover:bg-black/5 hover:text-[var(--text)] dark:hover:bg-white/10 cursor-pointer"
      >
        {icon}
      </button>
      {open && (
        <div role="menu" className="absolute left-0 top-full z-20 mt-1 flex items-center gap-1.5 rounded-lg border border-line bg-surface p-1.5 shadow-lg" onMouseDown={(e) => e.preventDefault()}>
          {colors.map((c) => (
            <button
              key={c.key}
              type="button"
              role="menuitem"
              title={t(`editor.colors.${c.key}`)}
              aria-label={t(`editor.colors.${c.key}`)}
              data-testid={`editor-${kind}-${c.key}`}
              onClick={() => pick(c.value)}
              className="grid h-6 w-6 cursor-pointer place-items-center rounded-full border border-line text-[11px] font-semibold"
              style={kind === 'color' ? { background: c.value } : { background: c.value, color: 'var(--text)' }}
            >
              {kind === 'highlight' ? 'A' : ''}
            </button>
          ))}
          <button type="button" role="menuitem" title={none} aria-label={none} data-testid={`editor-${kind}-none`} onClick={() => pick(null)} className="grid h-6 w-6 cursor-pointer place-items-center rounded-full border border-line text-muted">
            ⃠
          </button>
        </div>
      )}
    </div>
  )
}

// ---------- formatting commands (used by toolbar + shortcuts) ----------

function wrap(view: EditorView, marker: string) {
  view.dispatch(
    view.state.changeByRange((r) => {
      const text = view.state.sliceDoc(r.from, r.to)
      const before = view.state.sliceDoc(r.from - marker.length, r.from)
      const after = view.state.sliceDoc(r.to, r.to + marker.length)
      if (before === marker && after === marker) {
        // already wrapped -> unwrap
        return {
          changes: [
            { from: r.from - marker.length, to: r.from, insert: '' },
            { from: r.to, to: r.to + marker.length, insert: '' },
          ],
          range: EditorSelection.range(r.from - marker.length, r.to - marker.length),
        }
      }
      return {
        changes: { from: r.from, to: r.to, insert: marker + text + marker },
        range: EditorSelection.range(r.from + marker.length, r.to + marker.length),
      }
    }),
  )
  view.focus()
  return true
}

/** Toggle a line prefix ("- ", "> ", "1. " …) on every selected line. Headings cycle # → ## → ### → none. */
function prefix(view: EditorView, p: string | 'heading') {
  const { state } = view
  const changes: { from: number; to?: number; insert: string }[] = []
  const seen = new Set<number>()
  for (const r of state.selection.ranges) {
    for (let pos = r.from; pos <= r.to; ) {
      const line = state.doc.lineAt(pos)
      pos = line.to + 1
      if (seen.has(line.from)) continue
      seen.add(line.from)
      if (p === 'heading') {
        const m = /^(#{1,6}) /.exec(line.text)
        const level = m ? m[1].length : 0
        const next = level >= 3 ? '' : '#'.repeat(level + 1) + ' '
        changes.push({ from: line.from, to: line.from + (m ? m[0].length : 0), insert: next })
        continue
      }
      const existing = /^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+[.)] |> )/.exec(line.text)
      if (existing && existing[2] === p) changes.push({ from: line.from + existing[1].length, to: line.from + existing[0].length, insert: '' })
      else if (existing) changes.push({ from: line.from + existing[1].length, to: line.from + existing[0].length, insert: p })
      else changes.push({ from: line.from, insert: p })
    }
  }
  view.dispatch({ changes })
  view.focus()
  return true
}

function insertBlock(view: EditorView, text: string, cursorOffset: number) {
  const r = view.state.selection.main
  const line = view.state.doc.lineAt(r.from)
  const lead = line.text.trim() ? '\n' : ''
  const sel = view.state.sliceDoc(r.from, r.to)
  const body = text.replace('$SEL', sel)
  view.dispatch({
    changes: { from: r.from, to: r.to, insert: lead + body },
    selection: { anchor: r.from + lead.length + cursorOffset + sel.length },
  })
  view.focus()
  return true
}

// ---------- pasting a table ----------

/** A pasted table that was turned into Markdown: Ctrl+Z puts back the text as it was pasted, before undoing anything else. */
/**
 * Shell blocks: the stock shell mode colours only the first digits of a word ("6" in 6.9G, "80" in 80%), which looks
 * broken in command output and file listings, and the rendered view colours no numbers in shell. So numbers stay plain.
 */
const quietShell = StreamLanguage.define({
  ...shell,
  token(stream, state) {
    const type = shell.token(stream, state)
    return type === 'number' ? null : type
  },
})
function codeLanguage(info: string) {
  if (/^(bash|sh|shell|zsh|console)$/i.test(info.trim().split(/\s/)[0] ?? '')) return quietShell
  return LanguageDescription.matchLanguageName(languages, info, true)
}

/** The arrow in the left margin: shown on hover while open, always while folded. */
function foldMarker(open: boolean) {
  const el = document.createElement('span')
  el.className = `cm-lp-fold ${open ? 'open' : 'closed'}`
  el.textContent = open ? '⌄' : '›'
  el.title = open ? 'Fold' : 'Unfold'
  return el
}
function foldPlaceholder(_view: EditorView, onclick: (e: Event) => void) {
  const el = document.createElement('span')
  el.className = 'cm-lp-folded'
  el.textContent = '…'
  el.title = 'Unfold'
  el.onclick = onclick
  return el
}
const pastedTables = new WeakMap<EditorView, { at: number; replaced: string; from: number; to: number; table: string; plain: string }>()

const inCode = (state: EditorState, pos: number) => {
  for (let n: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent as typeof n) {
    if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'InlineCode') return true
  }
  return false
}

const lineEmpty = (doc: Text, n: number) => n < 1 || n > doc.lines || !doc.line(n).text.trim()

/** Replaces the selection with the table, as its own block with a blank line around it. */
function pasteTable(view: EditorView, model: TableModel, plain: string) {
  return placeTable(view, model, view.state.selection.main.from, view.state.selection.main.to, plain)
}

/** Writes the table over [from, to) as its own block with a blank line around it; `plain` (what was pasted) enables Ctrl+Z to restore it. */
function placeTable(view: EditorView, model: TableModel, from: number, to: number, plain?: string) {
  const { state } = view
  const r = { from, to }
  const first = state.doc.lineAt(r.from)
  const last = state.doc.lineAt(r.to)
  const before = state.sliceDoc(first.from, r.from).trim()
  const after = state.sliceDoc(r.to, last.to).trim()
  const lead = before ? '\n\n' : lineEmpty(state.doc, first.number - 1) ? '' : '\n'
  const table = serialize(model)
  const tail = after ? '\n\n' : '\n'
  const insert = lead + table + tail
  if (plain !== undefined) pastedTables.set(view, { at: r.from, replaced: state.sliceDoc(r.from, r.to), from: r.from + lead.length, to: r.from + lead.length + table.length, table, plain })
  view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: { anchor: r.from + insert.length }, userEvent: plain !== undefined ? 'input.paste.table' : 'input', scrollIntoView: true })
  view.focus()
  return true
}

/** Ctrl+Z straight after such a paste: undo it and paste the text as it was, so a table you didn't want costs one keystroke. */
function undoTablePaste(view: EditorView) {
  const p = pastedTables.get(view)
  pastedTables.delete(view)
  if (!p || view.state.sliceDoc(p.from, p.to) !== p.table) return false
  undo(view)
  view.dispatch({ changes: { from: p.at, to: p.at + p.replaced.length, insert: p.plain }, selection: { anchor: p.at + p.plain.length }, userEvent: 'input.paste' })
  return true
}

function insertLink(view: EditorView) {
  const r = view.state.selection.main
  const text = view.state.sliceDoc(r.from, r.to)
  const isUrl = /^https?:\/\//.test(text)
  const insert = isUrl ? `[](${text})` : `[${text}](https://)`
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    selection: isUrl ? { anchor: r.from + 1 } : { anchor: r.from + text.length + 3, head: r.from + insert.length - 1 },
  })
  view.focus()
  return true
}

// ---------- component ----------

export const LiveEditor = forwardRef<
  LiveEditorHandle,
  {
    value: string
    onChange?: (v: string) => void
    onSubmit?: () => void
    onEscape?: () => boolean
    onBlur?: () => void
    upload?: Uploader
    readOnly?: boolean
    placeholder?: string
    autoFocus?: boolean
    minHeight?: number
    toolbar?: boolean
    toolbarExtra?: ReactNode
    className?: string
    /** people that can be @mentioned (board members) */
    mentions?: { username: string; display_name: string }[]
    /** true while there are edits not saved yet: a newer copy from the server must not overwrite them */
    holdExternal?: () => boolean
  }
>(function LiveEditor(props, ref) {
  const { t } = useTranslation()
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  // the table grid: editing the table at [from, to) (whose Markdown was `source`), or a new table (no range)
  const [grid, setGrid] = useState<{ from?: number; to?: number; source?: string; model: TableModel } | null>(null)
  const [gridError, setGridError] = useState<string | null>(null)
  // `focusEditor`: only when the editor is where you carry on typing ("Edit as Markdown", insert at the cursor); after a plain
  // save or cancel the editor must not take focus, or a table at the cursor's position would show its source again
  const closeGrid = (focusEditor = false) => {
    setGrid(null)
    setGridError(null)
    // after the dialog has given focus back to where it was
    if (focusEditor) setTimeout(() => viewRef.current?.focus(), 60)
  }
  const newTable = (): TableModel => ({
    header: [1, 2, 3].map((n) => `${t('editor.column')} ${n}`),
    align: ['', '', ''],
    rows: [['', '', ''], ['', '', '']],
  })
  const saveGrid = (model: TableModel) => {
    const view = viewRef.current
    if (!view || !grid) return
    if (grid.from === undefined || grid.to === undefined || grid.source === undefined) {
      placeTable(view, model, view.state.selection.main.from, view.state.selection.main.to)
      return closeGrid(true)
    }
    // the text may have changed while the grid was open (someone else's edit, or yours): find the table again, never overwrite other text
    let { from, to } = grid
    if (view.state.sliceDoc(from, to) !== grid.source) {
      const doc = view.state.doc.toString()
      let best = -1
      for (let i = doc.indexOf(grid.source); i >= 0; i = doc.indexOf(grid.source, i + 1)) if (best < 0 || Math.abs(i - from) < Math.abs(best - from)) best = i
      if (best < 0) return setGridError(t('editor.tableChanged'))
      from = best
      to = best + grid.source.length
    }
    view.dispatch({ changes: { from, to, insert: serialize(model) }, userEvent: 'input' })
    closeGrid()
  }
  const propsRef = useRef(props)
  propsRef.current = props
  const roCompartment = useRef(new Compartment())

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    getValue: () => viewRef.current?.state.doc.toString() ?? '',
    setValue: (v: string) => {
      const view = viewRef.current
      if (view && view.state.doc.toString() !== v) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v } })
    },
  }))

  // create once
  useEffect(() => {
    const insertFiles = (view: EditorView, files: File[], at?: number) => {
      const up = propsRef.current.upload
      if (!up) {
        toast(t('errors.forbidden'), 'error')
        return true
      }
      for (const file of files) {
        const isImage = IMAGE_TYPES.includes(file.type)
        const name =
          file.name && file.name !== 'image.png' ? file.name : `pasted-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`
        const marker = `![${t('card.uploading', { name, pct: 0 })}]()`
        // images are blocks: never split the current line (or its formatting), go below it instead
        const line = view.state.doc.lineAt(at ?? view.state.selection.main.head)
        const pos = line.text.trim() ? line.to : line.from
        const lead = line.text.trim() ? '\n' : ''
        view.dispatch({ changes: { from: pos, insert: lead + marker + '\n' }, selection: { anchor: pos + lead.length + marker.length + 1 } })
        const replace = (insert: string) => {
          const i = view.state.doc.toString().indexOf(marker)
          if (i >= 0) view.dispatch({ changes: { from: i, to: i + marker.length, insert } })
        }
        up(new File([file], name, { type: file.type }), isImage, () => {})
          .then((a) => {
            const safe = a.filename.replace(/[[\]()]/g, '')
            replace(isImage ? `![${safe}](${fileUrl(a.id)})` : `[📎 ${safe}](${fileUrl(a.id)}?download=1)`)
          })
          .catch((e) => {
            replace('')
            toastError(e)
          })
      }
      return true
    }

    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          history(),
          drawSelection(),
          EditorView.lineWrapping,
          // GFM; Enter continues lists, Backspace removes markers; code blocks are coloured by their language (loaded when needed)
          // (indented code is off: a line you indent with Tab is text or a nested bullet, never a grey code block)
          markdown({ base: markdownLanguage, codeLanguages: codeLanguage, extensions: [{ remove: ['IndentedCode'] }] }),
          // fold a heading's section or a bullet's children, as in Obsidian (arrows in the left margin, Ctrl+Shift+[ / ])
          ...(props.readOnly ? [] : [codeFolding({ placeholderDOM: foldPlaceholder }), foldGutter({ markerDOM: foldMarker }), keymap.of(foldKeymap)]),
          syntaxHighlighting(classHighlighter),
          // @mention suggestions (listed first so its Enter/Escape win over the editor's own keys)
          autocompletion({
            override: [
              (ctx: CompletionContext) => {
                const people = propsRef.current.mentions
                if (!people?.length) return null
                const m = ctx.matchBefore(/(?:^|[\s(])@[\p{L}\p{N}._-]*$/u)
                if (!m) return null
                const from = m.from + m.text.indexOf('@')
                return {
                  from,
                  options: people.map((p) => ({ label: `@${p.username}`, detail: p.display_name, apply: `@${p.username} ` })),
                  validFor: /^@[\p{L}\p{N}._-]*$/u,
                }
              },
            ],
            icons: false,
          }),
          // Tab indents by 4 columns, as in Obsidian (tab characters that are already in the text also show 4 wide)
          indentUnit.of('    '),
          EditorState.tabSize.of(4),
          livePreview,
          liveTables,
          liveHtmlBlocks,
          tableEditor.of((range, source) => {
            const model = parseMarkdown(source)
            if (model) setGrid({ ...range, source, model })
          }),
          readOnlyLinks,
          cmPlaceholder(props.placeholder ?? ''),
          roCompartment.current.of([EditorState.readOnly.of(!!props.readOnly), EditorView.editable.of(!props.readOnly)]),
          Prec.highest(
            keymap.of([
              { key: 'Mod-Enter', run: () => (propsRef.current.onSubmit?.(), !!propsRef.current.onSubmit) },
              { key: 'Escape', run: () => propsRef.current.onEscape?.() ?? false },
              { key: 'Mod-b', run: (v) => wrap(v, '**') },
              { key: 'Mod-i', run: (v) => wrap(v, '*') },
              { key: 'Mod-e', run: (v) => wrap(v, '`') },
              { key: 'Mod-k', run: insertLink },
              { key: 'Mod-Shift-x', run: (v) => wrap(v, '~~') },
            ]),
          ),
          Prec.high(keymap.of([{ key: 'Mod-z', run: undoTablePaste }])),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => {
            // any other edit ends the "undo gives the plain text" offer
            if (u.docChanged && !u.transactions.some((tr) => tr.isUserEvent('input.paste.table'))) pastedTables.delete(u.view)
            if (u.docChanged) propsRef.current.onChange?.(u.state.doc.toString())
            if (u.focusChanged && !u.view.hasFocus) propsRef.current.onBlur?.()
          }),
          EditorView.domEventHandlers({
            paste(e, view) {
              if (view.state.readOnly) return false
              // a table from a spreadsheet, a document or a web page (checked first: Excel also puts a picture of it on the clipboard)
              const cd = e.clipboardData
              const plain = cd?.getData('text/plain') ?? ''
              const model = cd && !inCode(view.state, view.state.selection.main.from) ? fromClipboard(cd.getData('text/html'), plain) : null
              if (model) {
                e.preventDefault()
                return pasteTable(view, model, plain)
              }
              const files = [...(e.clipboardData?.files ?? [])]
              if (files.length === 0) return false
              e.preventDefault()
              return insertFiles(view, files)
            },
            drop(e, view) {
              const files = [...(e.dataTransfer?.files ?? [])]
              if (files.length === 0 || view.state.readOnly) return false
              e.preventDefault()
              return insertFiles(view, files, view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? undefined)
            },
          }),
        ],
      }),
    })
    viewRef.current = view
    if (props.autoFocus) view.focus()
    return () => view.destroy()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // read-only can change (permissions update live)
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: roCompartment.current.reconfigure([EditorState.readOnly.of(!!props.readOnly), EditorView.editable.of(!props.readOnly)]),
    })
  }, [props.readOnly])

  // Adopt external changes (someone else edited) only while the user isn't typing here.
  useEffect(() => {
    const view = viewRef.current
    if (view && !view.hasFocus && !propsRef.current.holdExternal?.() && view.state.doc.toString() !== props.value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: props.value } })
    }
  }, [props.value])

  const run = (f: (v: EditorView) => boolean) => () => viewRef.current && f(viewRef.current)
  const tools: { id?: string; icon: ReactNode; title: string; run: () => void }[] = [
    { icon: <Heading size={15} />, title: `${t('editor.heading')}`, run: run((v) => prefix(v, 'heading')) },
    { icon: <Bold size={15} />, title: `${t('editor.bold')} (Ctrl+B)`, run: run((v) => wrap(v, '**')) },
    { icon: <Italic size={15} />, title: `${t('editor.italic')} (Ctrl+I)`, run: run((v) => wrap(v, '*')) },
    { id: 'strike', icon: <Strikethrough size={15} />, title: `${t('editor.strike')} (Ctrl+Shift+X)`, run: run((v) => wrap(v, '~~')) },
    { icon: <Code size={15} />, title: `${t('editor.code')} (Ctrl+E)`, run: run((v) => wrap(v, '`')) },
    { icon: <Link size={15} />, title: `${t('editor.link')} (Ctrl+K)`, run: run(insertLink) },
    { icon: <List size={15} />, title: t('editor.bullets'), run: run((v) => prefix(v, '- ')) },
    { icon: <ListOrdered size={15} />, title: t('editor.numbers'), run: run((v) => prefix(v, '1. ')) },
    { icon: <ListChecks size={15} />, title: t('editor.tasks'), run: run((v) => prefix(v, '- [ ] ')) },
    { icon: <Quote size={15} />, title: t('editor.quote'), run: run((v) => prefix(v, '> ')) },
    { icon: <SquareCode size={15} />, title: t('editor.codeBlock'), run: run((v) => insertBlock(v, '```\n$SEL\n```\n', 4)) },
    { icon: <Minus size={15} />, title: t('editor.rule'), run: run((v) => insertBlock(v, '\n---\n', 5)) },
    {
      icon: <Table size={15} />,
      title: t('editor.table'),
      run: () => setGrid({ model: newTable() }),
    },
    { icon: <ChevronsDownUp size={15} />, title: `${t('editor.foldAll')} (Ctrl+Alt+[)`, run: run(foldAll) },
    { icon: <ChevronsUpDown size={15} />, title: `${t('editor.unfoldAll')} (Ctrl+Alt+])`, run: run(unfoldAll) },
  ]

  return (
    <div className={clsx('lp-editor rounded-lg', !props.readOnly && 'border border-line focus-within:border-accent/70', props.className)}>
      {props.toolbar && !props.readOnly && (
        <div className="flex flex-wrap items-center gap-0.5 border-b border-line px-1.5 py-1">
          {tools.map((tool) => (
            <Fragment key={tool.title}>
              <button
                type="button"
                title={tool.title}
                onMouseDown={(e) => e.preventDefault() /* keep the editor's selection */}
                onClick={tool.run}
                className="rounded p-1.5 text-muted hover:bg-black/5 hover:text-[var(--text)] dark:hover:bg-white/10 cursor-pointer"
              >
                {tool.icon}
              </button>
              {/* text colour and highlight sit right after strikethrough */}
              {tool.id === 'strike' && (
                <>
                  <ColorMenu kind="color" icon={<Palette size={15} />} title={t('editor.textColor')} none={t('editor.noColor')} colors={TEXT_COLORS} apply={(v) => viewRef.current && applyColor(viewRef.current, 'color', v)} />
                  <ColorMenu kind="highlight" icon={<Highlighter size={15} />} title={t('editor.highlight')} none={t('editor.noHighlight')} colors={HIGHLIGHT_COLORS} apply={(v) => viewRef.current && applyColor(viewRef.current, 'highlight', v)} />
                </>
              )}
            </Fragment>
          ))}
          <div className="ml-auto flex items-center gap-2 pr-1 text-xs text-muted">{props.toolbarExtra}</div>
        </div>
      )}
      <div ref={host} className={clsx(!props.readOnly && 'px-3 py-2')} style={{ minHeight: props.minHeight }} onClick={() => !props.readOnly && viewRef.current?.focus()} />
      {grid && (
        <TableGrid
          title={grid.source === undefined ? t('editor.tableNew') : t('editor.tableTitle')}
          initial={grid.model}
          error={gridError}
          onSave={saveGrid}
          onClose={() => closeGrid()}
          onMarkdown={
            grid.source === undefined
              ? undefined
              : () => {
                  const view = viewRef.current
                  if (view && grid.from !== undefined) view.dispatch({ selection: { anchor: grid.from } })
                  closeGrid(true)
                }
          }
          onInsertAtCursor={(m) => {
            const view = viewRef.current
            if (view) placeTable(view, m, view.state.selection.main.from, view.state.selection.main.to)
            closeGrid(true)
          }}
        />
      )}
    </div>
  )
})
