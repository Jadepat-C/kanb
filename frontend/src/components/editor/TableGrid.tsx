import { AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowRightToLine, Minus, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ConfirmDialog } from '../ConfirmDialog'
import { Button, Dialog } from '../ui'
import { type Align, MAX_COLS, MAX_ROWS, type TableModel } from './tableModel'

const toEdit = (c: string) => c.replace(/<br\s*\/?>/gi, '\n')
const NEXT: Record<Align, Align> = { '': 'left', left: 'center', center: 'right', right: '' }

/**
 * A grid for editing a table without touching its Markdown: type in the cells, add or remove rows and columns, set a
 * column's alignment. `|` and line breaks are escaped when it is written back (see tableModel.serialize).
 */
export function TableGrid({
  title,
  initial,
  error,
  onSave,
  onMarkdown,
  onInsertAtCursor,
  onClose,
}: {
  title: string
  initial: TableModel
  /** set when saving failed (the text changed meanwhile): the dialog stays open */
  error?: string | null
  onSave: (m: TableModel) => void
  /** edit the Markdown source instead (existing tables only) */
  onMarkdown?: () => void
  /** put this table at the cursor instead (when the original is gone) */
  onInsertAtCursor?: (m: TableModel) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [header, setHeader] = useState(() => initial.header.map(toEdit))
  const [align, setAlign] = useState<Align[]>(() => initial.header.map((_, i) => initial.align[i] ?? ''))
  const [rows, setRows] = useState(() => initial.rows.map((r) => initial.header.map((_, i) => toEdit(r[i] ?? ''))))
  const cells = useRef(new Map<string, HTMLTextAreaElement>())
  const cols = header.length
  const model = (): TableModel => ({ header, align, rows })
  // closing (Esc, a click outside, Cancel) with unsaved changes asks first
  const start = useRef(JSON.stringify({ header, align, rows }))
  const dirty = JSON.stringify({ header, align, rows }) !== start.current
  const [asking, setAsking] = useState(false)
  const close = () => (dirty ? setAsking(true) : onClose())
  // typing starts in the first cell (the dialog would otherwise focus its close button)
  useEffect(() => {
    const id = setTimeout(() => {
      // unless a cell already has it (someone clicked into one straight away)
      if (![...cells.current.values()].includes(document.activeElement as HTMLTextAreaElement)) cells.current.get('0:0')?.focus()
    }, 80)
    return () => clearTimeout(id)
  }, [])

  // at once when the cell exists (moving between cells), after the render when it is new
  const focus = (r: number, c: number) => {
    const el = cells.current.get(`${r}:${c}`)
    if (el) el.focus()
    else requestAnimationFrame(() => cells.current.get(`${r}:${c}`)?.focus())
  }
  const setCell = (r: number, c: number, v: string) => {
    if (r === 0) setHeader((h) => h.map((x, i) => (i === c ? v : x)))
    else setRows((all) => all.map((row, ri) => (ri === r - 1 ? row.map((x, i) => (i === c ? v : x)) : row)))
  }
  const addRow = (at = rows.length) => {
    if (rows.length >= MAX_ROWS) return
    setRows((all) => [...all.slice(0, at), Array(cols).fill(''), ...all.slice(at)])
    focus(at + 1, 0)
  }
  const addCol = (at = cols) => {
    if (cols >= MAX_COLS) return
    const ins = <T,>(a: T[], v: T) => [...a.slice(0, at), v, ...a.slice(at)]
    setHeader((h) => ins(h, ''))
    setAlign((a) => ins<Align>(a, ''))
    setRows((all) => all.map((r) => ins(r, '')))
    focus(0, at)
  }
  const delRow = (i: number) => setRows((all) => all.filter((_, ri) => ri !== i))
  const delCol = (c: number) => {
    if (cols <= 1) return
    const drop = <T,>(a: T[]) => a.filter((_, i) => i !== c)
    setHeader(drop)
    setAlign(drop)
    setRows((all) => all.map(drop))
  }

  const cell = (r: number, c: number, v: string) => (
    <textarea
      ref={(el) => {
        if (el) cells.current.set(`${r}:${c}`, el)
        else cells.current.delete(`${r}:${c}`)
      }}
      value={v}
      rows={Math.max(1, v.split('\n').length)}
      data-testid={`cell-${r}-${c}`}
      aria-label={r === 0 ? `${t('editor.tableHeader')} ${c + 1}` : `${r}, ${c + 1}`}
      onChange={(e) => setCell(r, c, e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation() // not the card's shortcuts
        // Enter: the cell below (a new row from the last one); Shift+Enter: a line break inside the cell
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault()
          if (r === rows.length) addRow()
          else focus(r + 1, c)
        }
      }}
      className={`block w-full min-w-[7.5rem] resize-none rounded border border-transparent bg-transparent px-2 py-1 text-sm outline-none focus:border-accent/70 focus:bg-surface ${r === 0 ? 'font-semibold' : ''}`}
      style={{ textAlign: align[c] || undefined }}
    />
  )
  const small = 'grid h-6 w-6 cursor-pointer place-items-center rounded text-muted hover:bg-black/5 hover:text-[var(--text)] disabled:cursor-default disabled:opacity-30 dark:hover:bg-white/10'
  const AlignIcon = (a: Align) => (a === 'center' ? <AlignCenter size={14} /> : a === 'right' ? <AlignRight size={14} /> : <AlignLeft size={14} />)
  const alignName = (a: Align) => t(`editor.align.${a || 'none'}`)

  return (
    <>
    <Dialog open onOpenChange={(o) => !o && close()} title={title} wide>
      {/* a click or key in here must not reach the editor / card behind (React events pass through portals) */}
      <div className="p-4" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="max-h-[60dvh] overflow-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-sm" data-testid="table-grid">
            <thead>
              <tr>
                {header.map((h, c) => (
                  <th key={c} className="border-b border-r border-line bg-black/[0.03] p-0 align-top last:border-r-0 dark:bg-white/[0.04]">
                    <div className="flex items-center justify-end gap-0.5 px-1 pt-1">
                      <button type="button" tabIndex={-1} className={small} title={`${t('editor.align.label')}: ${alignName(align[c])}`} data-testid={`align-${c}`} onClick={() => setAlign((a) => a.map((x, i) => (i === c ? NEXT[x] : x)))}>
                        {AlignIcon(align[c])}
                      </button>
                      <button type="button" tabIndex={-1} className={small} title={t('editor.addColumnAfter')} onClick={() => addCol(c + 1)}>
                        <ArrowRightToLine size={14} />
                      </button>
                      <button type="button" tabIndex={-1} className={small} title={t('editor.deleteColumn')} data-testid={`delcol-${c}`} disabled={cols <= 1} onClick={() => delCol(c)}>
                        <Minus size={14} />
                      </button>
                    </div>
                    {cell(0, c, h)}
                  </th>
                ))}
                <th className="w-14 border-b border-line bg-black/[0.03] dark:bg-white/[0.04]" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className="even:bg-black/[0.02] dark:even:bg-white/[0.03]">
                  {row.map((v, c) => (
                    <td key={c} className="border-r border-t border-line p-0 align-top">
                      {cell(ri + 1, c, v)}
                    </td>
                  ))}
                  <td className="border-t border-line px-1 align-top">
                    <div className="flex items-center pt-1">
                      <button type="button" tabIndex={-1} className={small} title={t('editor.addRowBelow')} onClick={() => addRow(ri + 1)}>
                        <ArrowDownToLine size={14} />
                      </button>
                      <button type="button" tabIndex={-1} className={small} title={t('editor.deleteRow')} data-testid={`delrow-${ri}`} onClick={() => delRow(ri)}>
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" data-testid="add-row" onClick={() => addRow()} disabled={rows.length >= MAX_ROWS}>
            <Plus size={14} /> {t('editor.addRow')}
          </Button>
          <Button size="sm" variant="ghost" data-testid="add-col" onClick={() => addCol()} disabled={cols >= MAX_COLS}>
            <Plus size={14} /> {t('editor.addColumn')}
          </Button>
          <span className="text-xs text-muted">{t('editor.tableHint')}</span>
        </div>
        {error && (
          <div role="alert" className="mt-3 rounded-lg border border-red-300 bg-red-50 p-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {error}
            {onInsertAtCursor && (
              <Button size="sm" variant="ghost" className="ml-2" onClick={() => onInsertAtCursor(model())}>
                {t('editor.insertAtCursor')}
              </Button>
            )}
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {onMarkdown && (
            <Button variant="ghost" className="mr-auto" data-testid="edit-markdown" onClick={onMarkdown}>
              {t('editor.editMarkdown')}
            </Button>
          )}
          <Button variant="ghost" onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" data-testid="table-save" onClick={() => onSave(model())}>
            {t('common.save')}
          </Button>
        </div>
      </div>
    </Dialog>
    {asking && (
      // its form must not submit anything behind (React submit events pass through portals)
      <div onSubmit={(e) => e.stopPropagation()}>
        <ConfirmDialog title={t('editor.discardTitle')} message={t('editor.discardTable')} confirmLabel={t('editor.discard')} onConfirm={onClose} onClose={() => setAsking(false)} />
      </div>
    )}
    </>
  )
}
