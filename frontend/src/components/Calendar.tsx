import {
  DndContext,
  DragOverlay,
  pointerWithin,
  useDraggable,
  useDroppable,
  type DragEndEvent,
} from '@dnd-kit/core'
import { useDragSensors, useMedia } from '../lib/dnd'
import clsx from 'clsx'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { useContext, createContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CardGlimpse, type GlimpseInfo } from './CardTile'
import { endOfDayIso, isDayEnd, startOfWeek } from '../lib/dates'
import { fmtDate } from '../lib/prefs'
import { Button, Popover } from './ui'

export interface CalItem {
  id: string
  title: string
  number: number
  due: string | null
  /** left accent (status colour on a board, board colour on the global calendar) */
  color?: string | null
  /** extra line in the tooltip, e.g. "Board · Column" */
  sub?: string
  priority: number
  canMove: boolean
  /** finished: shown struck through, never overdue */
  done?: boolean
  /** shown under the title, e.g. the board on the cross-board calendar */
  badge?: { label: string; color: string }
}

type ItemMenu = (item: CalItem, trigger: ReactElement) => ReactElement
type DayMenu = (due: string, trigger: ReactElement) => ReactElement

type Mode = 'month' | 'week'

const pad = (n: number) => String(n).padStart(2, '0')
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
export function visibleRange(cursor: Date, mode: Mode): { start: Date; days: number } {
  if (mode === 'week') return { start: startOfWeek(cursor), days: 7 }
  return { start: startOfWeek(new Date(cursor.getFullYear(), cursor.getMonth(), 1)), days: 42 }
}

/** New due date on `day`, keeping the card's time of day; a card without one stays a whole-day due. */
function moveTo(day: Date, previous: string | null) {
  if (!previous || isDayEnd(previous)) return endOfDayIso(dayKey(day))
  const p = new Date(previous)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), p.getHours(), p.getMinutes()).toISOString()
}

export function Calendar({
  items,
  unscheduled,
  onOpen,
  onMove,
  onCreate,
  onRange,
  toolbar,
  itemMenu,
  dayMenu,
  onNewAt,
  glimpse,
}: {
  items: CalItem[]
  unscheduled?: CalItem[]
  onOpen: (id: string) => void
  onMove?: (id: string, due: string | null) => void
  onCreate?: (due: string, title: string) => Promise<unknown> | void
  onRange?: (from: Date, to: Date) => void
  toolbar?: ReactNode
  /** right-click menu for a card chip */
  itemMenu?: ItemMenu
  /** right-click menu for an empty spot on a day */
  dayMenu?: DayMenu
  /** double-click on a day */
  onNewAt?: (due: string) => void
  /** hover preview for a chip (same as on the board) */
  glimpse?: (item: CalItem) => GlimpseInfo | null
}) {
  const { t, i18n } = useTranslation()
  const loc = i18n.language === 'th' ? 'th-TH' : 'en-GB'
  const [cursor, setCursor] = useState(() => new Date())
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem('calendar-mode') as Mode) || 'month')
  const [override, setOverride] = useState<Record<string, string | null>>({})
  const [dragging, setDragging] = useState<CalItem | null>(null)
  const sensors = useDragSensors(5)
  // Phones: too narrow for titles in a 7-column grid. Days show dots; the picked day's cards are listed below.
  const narrow = useMedia('(max-width: 639px)')
  const [picked, setPicked] = useState(() => dayKey(new Date()))

  const { start, days } = visibleRange(cursor, mode)
  useEffect(() => {
    onRange?.(start, addDays(start, days))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start.getTime(), days])
  // fresh data from the server replaces optimistic moves
  useEffect(() => setOverride({}), [items, unscheduled])
  useEffect(() => {
    try {
      localStorage.setItem('calendar-mode', mode)
    } catch {
      /* ignore */
    }
  }, [mode])

  const all = useMemo(() => [...items, ...(unscheduled ?? [])].map((i) => (i.id in override ? { ...i, due: override[i.id] } : i)), [items, unscheduled, override])
  const byDay = useMemo(() => {
    const m = new Map<string, CalItem[]>()
    for (const i of all) if (i.due) {
      const k = dayKey(new Date(i.due))
      if (!m.has(k)) m.set(k, [])
      m.get(k)!.push(i)
    }
    for (const v of m.values()) v.sort((a, b) => (a.due! < b.due! ? -1 : a.due! > b.due! ? 1 : b.priority - a.priority))
    return m
  }, [all])
  const noDue = all.filter((i) => !i.due)

  const title =
    mode === 'month'
      ? cursor.toLocaleDateString(loc, { month: 'long', year: 'numeric' })
      : `${fmtDate(start.toISOString())} – ${fmtDate(addDays(start, 6).toISOString())}`
  const step = (n: number) => {
    const next = mode === 'month' ? new Date(cursor.getFullYear(), cursor.getMonth() + n, 1) : addDays(startOfWeek(cursor), 7 * n)
    setCursor(next)
    setPicked(dayKey(next))
  }

  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null)
    if (!e.over || !onMove) return
    const id = String(e.active.id).slice(5)
    const item = all.find((i) => i.id === id)
    if (!item) return
    const target = String(e.over.id).slice(4)
    const due = target === 'none' ? null : moveTo(new Date(`${target}T00:00`), item.due)
    if (due === item.due || (due && item.due && dayKey(new Date(due)) === dayKey(new Date(item.due)))) return
    setOverride((o) => ({ ...o, [id]: due }))
    onMove(id, due)
  }

  const weekdays = Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(new Date()), i).toLocaleDateString(loc, { weekday: 'short' }))
  const today = dayKey(new Date())

  return (
    <GlimpseCtx.Provider value={glimpse}>
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin /* the day under the mouse, not the one the chip overlaps most */}
      onDragStart={(e) => setDragging(all.find((i) => `item:${i.id}` === e.active.id) ?? null)}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDragging(null)}
    >
      <div className="flex h-full min-h-0 gap-3 p-3 sm:p-4">
        <div className={clsx('flex min-w-0 flex-1 flex-col', narrow && 'overflow-y-auto')}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => (setCursor(new Date()), setPicked(dayKey(new Date())))}>
              {t('calendar.today')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => step(-1)} aria-label="previous">
              <ChevronLeft size={16} />
            </Button>
            <Button size="sm" variant="ghost" onClick={() => step(1)} aria-label="next">
              <ChevronRight size={16} />
            </Button>
            <h2 className="text-base font-semibold sm:text-lg">{title}</h2>
            <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
              {toolbar}
              <div className="flex rounded-md border border-line p-0.5">
                {(['month', 'week'] as Mode[]).map((m) => (
                  <button
                    key={m}
                    onClick={() => setMode(m)}
                    className={clsx('rounded px-2.5 py-0.5 text-xs cursor-pointer', mode === m ? 'bg-accent text-white' : 'text-muted hover:bg-black/5 dark:hover:bg-white/10')}
                  >
                    {t(`calendar.${m}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-7 border-l border-t border-line text-xs font-medium text-muted">
            {weekdays.map((w, i) => (
              <div key={i} className="border-b border-r border-line bg-surface px-2 py-1.5">
                {w}
              </div>
            ))}
          </div>
          <div className={clsx('grid grid-cols-7 border-l border-line', !narrow && 'min-h-0 flex-1', !narrow && (mode === 'month' ? 'auto-rows-fr' : 'grid-rows-1'))}>
            {Array.from({ length: days }, (_, i) => {
              const d = addDays(start, i)
              const k = dayKey(d)
              return (
                <Day
                  key={k}
                  date={d}
                  dayKey_={k}
                  isToday={k === today}
                  outside={mode === 'month' && d.getMonth() !== cursor.getMonth()}
                  weekend={d.getDay() === 0 || d.getDay() === 6}
                  items={byDay.get(k) ?? []}
                  limit={mode === 'month' ? 3 : Infinity}
                  onOpen={onOpen}
                  onCreate={onCreate ? (title) => onCreate(moveTo(d, null), title) : undefined}
                  draggable={!!onMove}
                  itemMenu={itemMenu}
                  dayMenu={dayMenu}
                  onNewAt={onNewAt ? () => onNewAt(moveTo(d, null)) : undefined}
                  due={moveTo(d, null)}
                  compact={narrow}
                  picked={narrow && k === picked}
                  onPick={() => setPicked(k)}
                />
              )
            })}
          </div>
          {narrow && (
            <DayList
              date={new Date(`${picked}T00:00`)}
              items={byDay.get(picked) ?? []}
              onOpen={onOpen}
              draggable={!!onMove}
              itemMenu={itemMenu}
              onNewAt={onNewAt ? () => onNewAt(moveTo(new Date(`${picked}T00:00`), null)) : undefined}
            />
          )}
        </div>
        {unscheduled && (
          <Unscheduled items={noDue} onOpen={onOpen} draggable={!!onMove} itemMenu={itemMenu} />
        )}
      </div>
      <DragOverlay dropAnimation={null}>{dragging ? <Chip item={dragging} ghost /> : null}</DragOverlay>
    </DndContext>
    </GlimpseCtx.Provider>
  )
}

function Day({
  date,
  dayKey_,
  isToday,
  outside,
  weekend,
  items,
  limit,
  onOpen,
  onCreate,
  draggable,
  itemMenu,
  dayMenu,
  onNewAt,
  due,
  compact,
  picked,
  onPick,
}: {
  compact?: boolean
  picked?: boolean
  onPick?: () => void
  itemMenu?: ItemMenu
  dayMenu?: DayMenu
  onNewAt?: () => void
  due: string
  date: Date
  dayKey_: string
  isToday: boolean
  outside: boolean
  weekend: boolean
  items: CalItem[]
  limit: number
  onOpen: (id: string) => void
  onCreate?: (title: string) => Promise<unknown> | void
  draggable: boolean
}) {
  const { t } = useTranslation()
  const { setNodeRef, isOver } = useDroppable({ id: `day:${dayKey_}` })
  const [adding, setAdding] = useState(false)
  const shown = items.slice(0, limit)
  const rest = items.length - shown.length
  if (compact) {
    const dot = (
      <button
        ref={setNodeRef}
        type="button"
        onClick={onPick}
        aria-pressed={picked}
        className={clsx(
          'flex h-14 min-w-0 flex-col items-center gap-1 border-b border-r border-line pt-1.5 cursor-pointer',
          picked ? 'bg-accent/10' : weekend ? 'bg-surface-2' : 'bg-surface',
          outside && 'opacity-50',
          isOver && 'ring-2 ring-inset ring-accent',
        )}
      >
        <span
          className={clsx(
            'flex h-6 min-w-6 items-center justify-center rounded-full text-xs',
            isToday ? 'bg-accent font-semibold text-white' : picked ? 'font-semibold text-accent' : 'text-muted',
          )}
        >
          {date.getDate()}
        </span>
        <span className="flex items-center gap-0.5">
          {items.slice(0, 3).map((i) => (
            <span key={i.id} className={clsx('h-1.5 w-1.5 rounded-full', i.done && 'opacity-40')} style={{ background: i.color ?? 'var(--muted)' }} />
          ))}
          {items.length > 3 && <span className="text-[9px] leading-none text-muted">+</span>}
        </span>
      </button>
    )
    // a long press on a day: the same menu as right-clicking a day on a computer
    return dayMenu ? dayMenu(due, dot) : dot
  }
  const cell = (
    <div
      ref={setNodeRef}
      onDoubleClick={(e) => {
        // only on the day itself, not on a card chip
        if (onNewAt && !(e.target as HTMLElement).closest('button, input')) onNewAt()
      }}
      className={clsx(
        'group/day flex min-h-24 min-w-0 flex-col gap-1 overflow-hidden border-b border-r border-line p-1',
        weekend ? 'bg-surface-2' : 'bg-surface',
        outside && 'opacity-50',
        isOver && 'ring-2 ring-inset ring-accent',
      )}
    >
      <div className="flex items-center justify-between px-1">
        <span
          className={clsx(
            'flex h-6 min-w-6 items-center justify-center rounded-full text-xs',
            isToday ? 'bg-accent font-semibold text-white' : 'text-muted',
          )}
        >
          {date.getDate()}
        </span>
        {onCreate && !adding && (
          <button
            onClick={() => setAdding(true)}
            className="rounded p-0.5 text-muted opacity-30 hover:bg-black/5 group-hover/day:opacity-100 cursor-pointer dark:hover:bg-white/10"
            title={t('calendar.addCard')}
          >
            <Plus size={14} />
          </button>
        )}
      </div>
      {adding && onCreate && (
        <input
          autoFocus
          placeholder={t('board.cardTitle')}
          className="w-full rounded border border-line bg-surface px-1.5 py-0.5 text-xs outline-none focus:ring-2 focus:ring-accent/60"
          onBlur={() => setAdding(false)}
          onKeyDown={async (e) => {
            if (e.key === 'Escape') setAdding(false)
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              const v = e.currentTarget.value.trim()
              if (v) await onCreate(v)
              setAdding(false)
            }
          }}
        />
      )}
      <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
        {shown.map((i) => (
          <DraggableChip key={i.id} item={i} onOpen={onOpen} draggable={draggable && i.canMove} itemMenu={itemMenu} />
        ))}
      </div>
      {rest > 0 && (
        <Popover
          trigger={<button className="px-1 text-left text-[11px] text-muted hover:underline cursor-pointer">{t('calendar.more', { count: rest })}</button>}
        >
          <div className="mb-1 text-xs font-medium">{fmtDate(date.toISOString())}</div>
          <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
            {items.map((i) => (
              <Chip key={i.id} item={i} onClick={() => onOpen(i.id)} />
            ))}
          </div>
        </Popover>
      )}
    </div>
  )
  return dayMenu ? dayMenu(due, cell) : cell
}

/** Phones: the cards due on the picked day, full width under the grid. Long-press one to drag it onto another day. */
function DayList({
  date,
  items,
  onOpen,
  draggable,
  itemMenu,
  onNewAt,
}: {
  date: Date
  items: CalItem[]
  onOpen: (id: string) => void
  draggable: boolean
  itemMenu?: ItemMenu
  onNewAt?: () => void
}) {
  const { t, i18n } = useTranslation()
  const loc = i18n.language === 'th' ? 'th-TH' : 'en-GB'
  return (
    <section className="mt-3 space-y-1.5">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">
          {date.toLocaleDateString(loc, { weekday: 'long' })} {fmtDate(date.toISOString())}
        </h3>
        {onNewAt && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onNewAt}>
            <Plus size={14} /> {t('menu.newCardOnDay')}
          </Button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="py-3 text-center text-sm text-muted">{t('calendar.nothingDue')}</p>
      ) : (
        <div className="flex flex-col gap-1 [&_button]:py-2 [&_button]:text-sm">
          {items.map((i) => (
            <DraggableChip key={i.id} item={i} onOpen={onOpen} draggable={draggable && i.canMove} itemMenu={itemMenu} />
          ))}
        </div>
      )}
    </section>
  )
}

function Unscheduled({ items, onOpen, draggable, itemMenu }: { items: CalItem[]; onOpen: (id: string) => void; draggable: boolean; itemMenu?: ItemMenu }) {
  const { t } = useTranslation()
  const { setNodeRef, isOver } = useDroppable({ id: 'day:none' })
  return (
    <aside
      ref={setNodeRef}
      className={clsx('hidden w-56 shrink-0 flex-col rounded-xl bg-column p-2 lg:flex', isOver && 'ring-2 ring-accent')}
    >
      <div className="mb-1 px-1 text-sm font-semibold">
        {t('calendar.unscheduled')} <span className="font-normal text-muted">{items.length}</span>
      </div>
      <p className="mb-2 px-1 text-[11px] text-muted">{t('calendar.dragHint')}</p>
      <div className="flex min-h-0 flex-col gap-1 overflow-y-auto">
        {items.map((i) => (
          <DraggableChip key={i.id} item={i} onOpen={onOpen} draggable={draggable && i.canMove} itemMenu={itemMenu} />
        ))}
      </div>
    </aside>
  )
}

const GlimpseCtx = createContext<((item: CalItem) => GlimpseInfo | null) | undefined>(undefined)

function DraggableChip({ item, onOpen, draggable, itemMenu }: { item: CalItem; onOpen: (id: string) => void; draggable: boolean; itemMenu?: ItemMenu }) {
  const glimpse = useContext(GlimpseCtx)
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `item:${item.id}`, disabled: !draggable })
  const el = (
    <div ref={setNodeRef} {...attributes} aria-disabled={undefined} {...listeners} className={clsx(isDragging && 'opacity-30')}>
      <Chip item={item} onClick={() => onOpen(item.id)} />
    </div>
  )
  const info = glimpse?.(item)
  if (info) return <CardGlimpse info={info} suppress={isDragging} wrap={itemMenu ? (tr) => itemMenu(item, tr) : undefined}>{el}</CardGlimpse>
  return itemMenu ? itemMenu(item, el) : el
}

function Chip({ item, onClick, ghost }: { item: CalItem; onClick?: () => void; ghost?: boolean }) {
  const { i18n } = useTranslation()
  const due = item.due ? new Date(item.due) : null
  const time = due && !isDayEnd(item.due!) && (due.getHours() || due.getMinutes()) ? due.toLocaleTimeString(i18n.language === 'th' ? 'th-TH' : 'en-GB', { hour: '2-digit', minute: '2-digit' }) : ''
  const overdue = !item.done && due && due < new Date()
  return (
    <button
      type="button"
      onClick={onClick}
      title={[`#${item.number} ${item.title}`, item.sub].filter(Boolean).join('\n')}
      className={clsx(
        'flex w-full min-w-0 items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-left text-[12px] leading-tight shadow-sm hover:border-accent/50 cursor-pointer',
        ghost && 'w-48 rotate-2 shadow-lg',
      )}
      style={{ borderLeft: `3px solid ${item.color ?? 'var(--border)'}` }}
    >
      {time && <span className={clsx('shrink-0 self-start tabular-nums', overdue ? 'text-red-600 dark:text-red-400' : 'text-muted')}>{time}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1">
          <span className={clsx('min-w-0 flex-1 truncate', item.done && 'text-muted line-through')}>{item.title}</span>
          {item.priority > 0 && <span className="shrink-0 text-[10px] text-amber-500">{'★'.repeat(item.priority)}</span>}
        </span>
        {item.badge && (
          <span className="flex min-w-0 items-center gap-1 text-[10px] text-muted">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: item.badge.color }} />
            <span className="truncate">{item.badge.label}</span>
          </span>
        )}
      </span>
    </button>
  )
}
