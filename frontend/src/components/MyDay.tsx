/**
 * "My day", on the boards page: the open cards assigned to me (and, by choice, those I watch or created), grouped by
 * my own days: overdue, due today, due in the coming days, and started (no due date that soon). What it shows is set in
 * Profile → My day (the gear). A tick marks one done (the board's first "done" status); it stays crossed out, with a
 * click to undo, until the list next reloads.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Check, ChevronDown, ChevronRight, Eye, PenLine, Settings, Star, Sun } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { api } from '../lib/api'
import { useMe } from '../lib/auth'
import { fmtDue, fmtStart, isDayEnd } from '../lib/dates'
import { fmtRelative, yearOffset } from '../lib/prefs'
import { MY_DAY_DAYS, MY_DAY_PER_GROUP, myDayPrefs, type MyDayPrefs, type User } from '../lib/types'
import { LabelChip } from './CardTile'
import { toastError, toastSuccess } from './toast'
import { Toggle } from './ui'

interface AgendaCard {
  id: string
  board_id: string
  board_name: string
  board_color: string
  list_name: string
  number: number
  title: string
  start_at: string | null
  due_at: string | null
  priority: number
  status_id: string | null
  status_name: string | null
  status_color: string | null
  labels: { name: string; color: string }[]
  done_status_id: string | null
  can_status: boolean
  /** why it's on the list */
  reason: 'assigned' | 'watching' | 'created'
}

type Bucket = 'overdue' | 'today' | 'week' | 'started'
const BUCKETS: Bucket[] = ['overdue', 'today', 'week', 'started']
const KEY = 'kanb.myday.collapsed'

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

/** which group a card goes in, by this browser's days (looking `days` days past today); null: not on the list */
function bucketOf(c: AgendaCard, now: Date, days: number): Bucket | null {
  const tomorrow = addDays(startOfDay(now), 1)
  const weekEnd = addDays(startOfDay(now), 1 + days)
  const due = c.due_at ? new Date(c.due_at) : null
  if (due && due < now) return 'overdue'
  if (due && due < tomorrow) return 'today'
  if (due && due < weekEnd) return 'week'
  if (c.start_at && new Date(c.start_at) < tomorrow) return 'started'
  return null
}

export function MyDay() {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const prefs = myDayPrefs(useMe().data)
  const q = useQuery({ queryKey: ['agenda'], queryFn: () => api.get<AgendaCard[]>('/me/agenda'), refetchInterval: 5 * 60_000 })
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(KEY) === '1'
    } catch {
      return false
    }
  })
  const [open, setOpen] = useState<Set<Bucket>>(new Set()) // groups showing all their cards
  // ticked off here: card id → the status it had (for undo)
  const [finished, setFinished] = useState<Map<string, string | null>>(new Map())
  const [busy, setBusy] = useState<Set<string>>(new Set())

  const toggleCollapsed = () => {
    const v = !collapsed
    setCollapsed(v)
    try {
      localStorage.setItem(KEY, v ? '1' : '0')
    } catch {
      /* not kept: fine */
    }
  }

  const now = new Date()
  const groups = new Map<Bucket, AgendaCard[]>(BUCKETS.map((b) => [b, []]))
  for (const c of q.data ?? []) {
    const b = bucketOf(c, now, prefs.days)
    if (b && (b !== 'overdue' || prefs.overdue) && (b !== 'started' || prefs.started)) groups.get(b)!.push(c)
  }
  // started cards: the longest-running first
  groups.get('started')!.sort((x, y) => (x.start_at ?? '').localeCompare(y.start_at ?? ''))
  const left = (b: Bucket) => groups.get(b)!.filter((c) => !finished.has(c.id)).length
  const total = BUCKETS.reduce((n, b) => n + left(b), 0)

  const setStatus = async (c: AgendaCard, done: boolean) => {
    if (busy.has(c.id)) return
    setBusy((s) => new Set(s).add(c.id))
    try {
      const before = done ? c.status_id : (finished.get(c.id) ?? null)
      await api.patch(`/cards/${c.id}`, { status_id: done ? c.done_status_id : before })
      setFinished((m) => {
        const n = new Map(m)
        if (done) n.set(c.id, c.status_id)
        else n.delete(c.id)
        return n
      })
      // the boards and calendars showing it; this list keeps it (crossed out) until it next reloads
      qc.invalidateQueries({ queryKey: ['board', c.board_id] })
      qc.invalidateQueries({ queryKey: ['calendar'] })
      qc.invalidateQueries({ queryKey: ['boards'] })
    } catch (err) {
      toastError(err)
    } finally {
      setBusy((s) => {
        const n = new Set(s)
        n.delete(c.id)
        return n
      })
    }
  }

  const locale = i18n.language === 'th' ? 'th-TH' : 'en-GB'
  const today = now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })
  const when = (c: AgendaCard, b: Bucket): { text: string; title?: string } => {
    if (b === 'started' && c.start_at) return { text: t('myday.startedOn', { when: fmtRelative(c.start_at) }), title: fmtStart(c.start_at) }
    if (!c.due_at) return { text: '' }
    const d = new Date(c.due_at)
    const whole = isDayEnd(c.due_at)
    const time = whole ? '' : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
    if (b === 'overdue') return { text: t('myday.overdueSince', { when: fmtRelative(c.due_at) }), title: fmtDue(c.due_at) }
    if (b === 'today') return { text: whole ? t('myday.dueToday') : t('myday.dueAt', { time }) }
    const tomorrow = startOfDay(d).getTime() === addDays(startOfDay(now), 1).getTime()
    const day = tomorrow
      ? t('myday.tomorrow')
      : d.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' }).replace(String(d.getFullYear()), String(d.getFullYear() + yearOffset()))
    return { text: `${day} ${time}`.trim(), title: fmtDue(c.due_at) }
  }

  const groupName = (b: Bucket) => (b !== 'week' ? t(`myday.${b}`) : prefs.days === 1 ? t('myday.tomorrow') : t('myday.upcoming', { count: prefs.days }))
  const perGroup = prefs.per_group || Infinity

  if (q.isError || !prefs.show) return null
  return (
    <section className="mb-5 rounded-xl border border-line bg-surface shadow-sm" aria-label={t('myday.title')}>
      <div className="flex items-center">
      <button onClick={toggleCollapsed} aria-expanded={!collapsed} className="flex min-w-0 flex-1 items-center gap-2 py-3 pl-4 pr-2 text-left cursor-pointer">
        <Sun size={18} className="shrink-0 text-amber-500" />
        <span className="font-semibold">{t('myday.title')}</span>
        <span className="truncate text-sm text-muted">· {today}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs">
          {q.data &&
            BUCKETS.filter((b) => left(b) > 0).map((b) => (
              <span key={b} className={clsx('hidden rounded-full px-2 py-0.5 sm:inline', b === 'overdue' ? 'bg-red-500/10 font-medium text-red-600 dark:text-red-400' : 'bg-black/5 text-muted dark:bg-white/10')}>
                {t(`myday.n_${b}`, { count: left(b) })}
              </span>
            ))}
          {q.data && total > 0 && <span className="rounded-full bg-black/5 px-2 py-0.5 text-muted sm:hidden dark:bg-white/10">{total}</span>}
          {collapsed ? <ChevronRight size={16} className="text-muted" /> : <ChevronDown size={16} className="text-muted" />}
        </span>
      </button>
      <Link
        to="/profile?tab=myday"
        title={t('myday.settings')}
        aria-label={t('myday.settings')}
        className="mr-2 shrink-0 rounded-md p-1.5 text-muted hover:bg-black/5 hover:text-[var(--text)] dark:hover:bg-white/10"
      >
        <Settings size={16} />
      </Link>
      </div>
      {!collapsed && (
        <div className="border-t border-line px-2 pb-2 pt-1 sm:px-3">
          {q.isLoading && <p className="px-2 py-3 text-sm text-muted">{t('common.loading')}</p>}
          {q.data && BUCKETS.every((b) => groups.get(b)!.length === 0) && <p className="px-2 py-3 text-sm text-muted">{prefs.days === 0 ? t('myday.emptyToday') : t('myday.empty', { count: prefs.days })}</p>}
          {BUCKETS.map((b) => {
            const cards = groups.get(b)!
            if (!cards.length) return null
            const all = open.has(b)
            const shown = all ? cards : cards.slice(0, perGroup)
            return (
              <div key={b} className="mt-2">
                <h3 className={clsx('px-2 pb-1 text-xs font-semibold uppercase tracking-wide', b === 'overdue' ? 'text-red-600 dark:text-red-400' : 'text-muted')}>
                  {groupName(b)} <span className="font-normal">({cards.length})</span>
                </h3>
                <ul>
                  {shown.map((c) => {
                    const ticked = finished.has(c.id)
                    const canTick = !!c.done_status_id && c.can_status
                    const w = when(c, b)
                    return (
                      <li key={c.id} className="group flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-black/[0.03] dark:hover:bg-white/5">
                        {canTick ? (
                          <button
                            onClick={() => setStatus(c, !ticked)}
                            disabled={busy.has(c.id)}
                            role="checkbox"
                            aria-checked={ticked}
                            title={ticked ? t('myday.undo') : t('myday.markDone')}
                            aria-label={`${ticked ? t('myday.undo') : t('myday.markDone')}: ${c.title}`}
                            className={clsx(
                              'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 cursor-pointer disabled:opacity-50',
                              ticked ? 'border-done bg-done text-white' : 'border-line hover:border-done',
                            )}
                          >
                            {ticked && <Check size={12} strokeWidth={3} />}
                          </button>
                        ) : (
                          <span className="h-5 w-5 shrink-0" title={t('myday.cantTick')} />
                        )}
                        <Link to={`/b/${c.board_id}?card=${c.id}`} className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
                          <span className={clsx('flex min-w-0 items-center gap-1.5 text-sm', ticked && 'text-muted line-through')}>
                            <span className="shrink-0 text-xs text-muted">#{c.number}</span>
                            <span className="truncate group-hover:text-accent">{c.title}</span>
                            {c.reason !== 'assigned' && (
                              <span className="shrink-0 text-muted" title={c.reason === 'watching' ? t('myday.whyWatching') : t('myday.whyCreated')}>
                                {c.reason === 'watching' ? <Eye size={12} /> : <PenLine size={12} />}
                              </span>
                            )}
                            {c.priority > 0 && (
                              <span className="flex shrink-0 text-amber-500" title={t('card.priority')}>
                                {Array.from({ length: c.priority }, (_, i) => (
                                  <Star key={i} size={11} fill="currentColor" />
                                ))}
                              </span>
                            )}
                            {c.labels.slice(0, 2).map((l) => (
                              <LabelChip key={l.name} name={l.name} color={l.color} className="hidden shrink-0 px-1 text-[10px] sm:inline-block" />
                            ))}
                          </span>
                          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted sm:ml-auto sm:max-w-[45%]">
                            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: c.board_color }} />
                            <span className="truncate">
                              {c.board_name} · {c.list_name}
                            </span>
                            {c.status_name && (
                              <span className="flex shrink-0 items-center gap-1">
                                · <span className="h-1.5 w-1.5 rounded-full" style={{ background: c.status_color ?? undefined }} />
                                {c.status_name}
                              </span>
                            )}
                          </span>
                        </Link>
                        <span
                          className={clsx('shrink-0 text-right text-xs tabular-nums', b === 'overdue' ? 'font-medium text-red-600 dark:text-red-400' : 'text-muted')}
                          title={w.title}
                        >
                          {w.text}
                        </span>
                      </li>
                    )
                  })}
                </ul>
                {cards.length > perGroup && (
                  <button
                    onClick={() =>
                      setOpen((s) => {
                        const n = new Set(s)
                        if (!n.delete(b)) n.add(b)
                        return n
                      })
                    }
                    className="ml-9 mt-0.5 text-xs text-accent hover:underline cursor-pointer"
                  >
                    {all ? t('myday.less') : t('myday.more', { count: cards.length - perGroup })}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

/** Profile → My day: what the boards page's "My day" shows. Saved on the account, so it follows you to every device. */
export function MyDaySettings({ me }: { me: User }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const p = myDayPrefs(me)
  const save = (patch: Partial<MyDayPrefs>) =>
    api.patch<User>('/me', { my_day: { ...p, ...patch } }).then((u) => {
      qc.setQueryData(['me'], u)
      qc.invalidateQueries({ queryKey: ['agenda'] })
      toastSuccess(t('common.saved'))
    }, toastError)
  const row = (label: string, hint: string | null, control: ReactNode, disabled = false) => (
    <div className={clsx('flex items-center justify-between gap-4', disabled && 'opacity-50')}>
      <div className="min-w-0">
        <div className="text-sm">{label}</div>
        {hint && <div className="text-xs text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  )
  const select = (value: number, options: number[], name: (n: number) => string, onChange: (n: number) => void) => (
    <select
      value={value}
      disabled={!p.show}
      onChange={(e) => onChange(Number(e.target.value))}
      className="h-9 rounded-md border border-line bg-surface px-2 text-sm"
    >
      {options.map((n) => (
        <option key={n} value={n}>
          {name(n)}
        </option>
      ))}
    </select>
  )
  return (
    <section className="space-y-4 rounded-xl border border-line bg-surface p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <Sun size={17} className="text-amber-500" /> {t('myday.title')}
        </h2>
        <p className="mt-1 text-xs text-muted">{t('myday.settingsHint')}</p>
      </div>
      {row(t('myday.optShow'), t('myday.optShowHint'), <Toggle checked={p.show} onChange={(show) => save({ show })} />)}
      <div className="space-y-4 border-t border-line pt-4">
        {row(
          t('myday.optDays'),
          null,
          select(p.days, MY_DAY_DAYS, (n) => (n === 0 ? t('myday.daysToday') : n === 1 ? t('myday.daysTomorrow') : t('myday.upcoming', { count: n })), (days) => save({ days })),
          !p.show,
        )}
        {row(
          t('myday.optPerGroup'),
          t('myday.optPerGroupHint'),
          select(p.per_group, MY_DAY_PER_GROUP, (n) => (n === 0 ? t('myday.perGroupAll') : String(n)), (per_group) => save({ per_group })),
          !p.show,
        )}
      </div>
      <div className="space-y-4 border-t border-line pt-4">
        <h3 className="text-sm font-semibold">{t('myday.optGroups')}</h3>
        {row(t('myday.overdue'), t('myday.optOverdueHint'), <Toggle checked={p.overdue} disabled={!p.show} onChange={(overdue) => save({ overdue })} />, !p.show)}
        {row(t('myday.started'), t('myday.optStartedHint'), <Toggle checked={p.started} disabled={!p.show} onChange={(started) => save({ started })} />, !p.show)}
      </div>
      <div className="space-y-4 border-t border-line pt-4">
        <h3 className="text-sm font-semibold">{t('myday.optInclude')}</h3>
        {row(t('myday.optAssigned'), t('myday.optAssignedHint'), <Toggle checked disabled onChange={() => {}} />, !p.show)}
        {row(t('myday.optWatching'), t('myday.optWatchingHint'), <Toggle checked={p.watching} disabled={!p.show} onChange={(watching) => save({ watching })} />, !p.show)}
        {row(t('myday.optCreated'), t('myday.optCreatedHint'), <Toggle checked={p.created} disabled={!p.show} onChange={(created) => save({ created })} />, !p.show)}
      </div>
    </section>
  )
}
