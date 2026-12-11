/** Time tracking: the card's Timesheet tab (timer, estimate, entries, time entered by hand) and the running-timer chip
 * in the header. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Pencil, Play, Plus, Square, Timer, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { api } from '../lib/api'
import { useMe } from '../lib/auth'
import { fmtDate } from '../lib/prefs'
import { clock, fmtMinutes, parseDuration } from '../lib/time'
import { ask, askText } from './dialogs'
import { toast, toastError } from './toast'
import { Button, Input } from './ui'
import { PersonHover } from './PersonCard'

interface Entry {
  id: string
  user_id: string
  user_name: string | null
  started_at: string
  ended_at: string | null
  minutes: number
  note: string
}
interface CardTime {
  entries: Entry[]
  total_minutes: number
  estimate_minutes: number | null
  /** false: `entries` holds only my own */
  can_view_all: boolean
  can_log: boolean
  can_estimate: boolean
  can_manage: boolean
}
export interface RunningTimer {
  id: string
  card_id: string
  card_number: number
  card_title: string
  board_id: string
  board_name: string
  started_at: string
}

/** My running timer (one at most, on any board). */
export function useMyTimer() {
  return useQuery({ queryKey: ['my-timer'], queryFn: () => api.get<{ running: RunningTimer | null }>('/me/timer'), refetchOnWindowFocus: true })
}

/** Seconds since `since`, ticking every second (null = not running). */
function useElapsed(since: string | null | undefined) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!since) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [since])
  return since ? Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000)) : 0
}

/** Stopping a timer that ran for more than 12 hours asks for the real time first (forgotten overnight, say). */
function useStopTimer() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (r: RunningTimer) => {
      const minutes = Math.round((Date.now() - new Date(r.started_at).getTime()) / 60000)
      let body: { minutes?: number } = {}
      if (minutes > 12 * 60) {
        const typed = await askText({ title: t('time.longTitle'), label: t('time.longLabel', { time: fmtMinutes(minutes) }), defaultValue: fmtMinutes(minutes), confirmLabel: t('time.stop') })
        if (typed === null) return null
        const m = parseDuration(typed)
        if (!m) throw new Error(t('time.badDuration'))
        body = { minutes: m }
      }
      return api.post<{ card_id: string; minutes: number }>('/me/timer/stop', body)
    },
    onSuccess: (r) => {
      if (!r) return
      qc.invalidateQueries({ queryKey: ['my-timer'] })
      qc.invalidateQueries({ queryKey: ['time', r.card_id] })
      qc.invalidateQueries({ queryKey: ['board'] })
      toast(t('time.logged', { time: fmtMinutes(r.minutes) }), 'success')
    },
    onError: toastError,
  })
}

/** The header chip while my timer runs: elapsed time, the card (a link), and Stop. */
export function TimerChip() {
  const { t } = useTranslation()
  const r = useMyTimer().data?.running
  const secs = useElapsed(r?.started_at)
  const stop = useStopTimer()
  if (!r) return null
  return (
    <div className="flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 py-0.5 pl-2.5 pr-0.5 text-xs">
      <Timer size={13} className="shrink-0 text-accent" />
      <Link to={`/b/${r.board_id}?card=${r.card_id}`} className="flex min-w-0 items-center gap-1.5 hover:underline" title={`${r.board_name} · #${r.card_number} ${r.card_title}`}>
        <span className="font-mono tabular-nums">{clock(secs)}</span>
        <span className="hidden max-w-40 truncate text-muted lg:inline">#{r.card_number} {r.card_title}</span>
      </Link>
      <button
        className="rounded-full p-1 text-muted hover:bg-black/5 hover:text-[var(--text)] dark:hover:bg-white/10 cursor-pointer"
        title={t('time.stop')}
        aria-label={t('time.stop')}
        disabled={stop.isPending}
        onClick={() => stop.mutate(r)}
      >
        <Square size={12} fill="currentColor" />
      </button>
    </div>
  )
}

/** "1h 30m of 4h" with a bar, for the card's sidebar. */
function Progress({ logged, estimate }: { logged: number; estimate: number | null }) {
  const { t } = useTranslation()
  const pct = estimate ? Math.min(100, (logged / estimate) * 100) : 0
  const over = !!estimate && logged > estimate
  return (
    <div className="space-y-1">
      <div className="text-sm">
        <span className="font-medium">{fmtMinutes(logged)}</span>
        {estimate ? <span className="text-muted"> {t('time.ofEstimate', { time: fmtMinutes(estimate) })}</span> : <span className="text-muted"> {t('time.loggedWord')}</span>}
      </div>
      {!!estimate && (
        <div className="flex h-1.5 overflow-hidden rounded-full bg-black/5 dark:bg-white/10" role="meter" aria-valuenow={logged} aria-valuemax={estimate} aria-label={t('time.title')}>
          <div className={clsx('rounded-full', over ? 'bg-red-500' : 'bg-accent')} style={{ width: `${pct}%` }} />
        </div>
      )}
      {over && <div className="text-xs text-red-600 dark:text-red-400">{t('time.over', { time: fmtMinutes(logged - estimate!) })}</div>}
    </div>
  )
}

/** The card's time, shared by the sidebar summary and the Timesheet tab. */
export function useCardTime(cardId: string) {
  return useQuery({ queryKey: ['time', cardId], queryFn: () => api.get<CardTime>(`/cards/${cardId}/time`) })
}

function useTimeRefresh(cardId: string) {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['time', cardId] })
    qc.invalidateQueries({ queryKey: ['my-timer'] })
    qc.invalidateQueries({ queryKey: ['board'] })
  }
}

/** Start/stop the timer on this card (stopping first asks for the real time when it ran very long). */
function TimerButton({ cardId }: { cardId: string }) {
  const { t } = useTranslation()
  const refresh = useTimeRefresh(cardId)
  const running = useMyTimer().data?.running
  const here = running?.card_id === cardId ? running : null
  const secs = useElapsed(here?.started_at)
  const stop = useStopTimer()
  const start = useMutation({
    mutationFn: () => api.post<{ stopped: { minutes: number } | null }>(`/cards/${cardId}/time/start`),
    onSuccess: (r) => {
      if (r.stopped) toast(t('time.switched', { time: fmtMinutes(r.stopped.minutes) }))
      refresh()
    },
    onError: (e) => (refresh(), toastError(e)),
  })
  return here ? (
    <Button size="sm" variant="primary" disabled={stop.isPending} onClick={() => stop.mutate(here)}>
      <Square size={12} fill="currentColor" /> <span className="font-mono tabular-nums">{clock(secs)}</span> {t('time.stop')}
    </Button>
  ) : (
    <Button size="sm" disabled={start.isPending} onClick={() => start.mutate()} title={running ? t('time.switchHint', { card: `#${running.card_number}` }) : undefined}>
      <Play size={12} /> {t('time.start')}
    </Button>
  )
}

/** A running entry's time so far, ticking. */
function RunningFor({ since }: { since: string }) {
  const secs = useElapsed(since)
  return <span className="font-mono tabular-nums text-accent">{clock(secs)}</span>
}

/** The card's estimate: editable with "Set estimates", read-only otherwise. */
function EstimateField({ value, canEdit, onSave }: { value: number | null; canEdit: boolean; onSave: (m: number | null) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState<string | null>(null)
  const save = () => {
    if (text === null) return
    const m = text.trim() ? parseDuration(text, 1_000_000) : null
    setText(null)
    if (text.trim() && !m) return toast(t('time.badDuration'), 'error')
    if (m !== value) onSave(m)
  }
  return (
    <label className="flex items-center gap-2 text-xs text-muted">
      <span className="shrink-0">{t('time.estimate')}</span>
      <Input
        className="h-8 !w-24 text-sm"
        value={text ?? (value ? fmtMinutes(value) : '')}
        placeholder={canEdit ? t('time.estimatePlaceholder') : '—'}
        disabled={!canEdit}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </label>
  )
}

/** Resizable columns: widths in px, remembered in this browser. The note column takes the rest. */
type ColKey = 'day' | 'who' | 'dur'
const COL_MIN = 64
const COL_MAX = 480
/** phones get narrower defaults (so "How long" shows without scrolling) and remember their own widths */
const narrow = () => window.matchMedia('(max-width: 639px)').matches
function useColumnWidths() {
  const [small] = useState(narrow)
  const defaults: Record<ColKey, number> = small ? { day: 92, who: 120, dur: 76 } : { day: 120, who: 170, dur: 100 }
  const key = small ? 'kanb.timesheet.cols.narrow' : 'kanb.timesheet.cols'
  const [w, setW] = useState<Record<ColKey, number>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
      return { ...defaults, ...Object.fromEntries(Object.entries(saved).filter(([k, v]) => k in defaults && typeof v === 'number')) }
    } catch {
      return { ...defaults }
    }
  })
  const set = (k: ColKey, px: number) =>
    setW((cur) => {
      const next = { ...cur, [k]: Math.round(Math.min(COL_MAX, Math.max(COL_MIN, px))) }
      localStorage.setItem(key, JSON.stringify(next))
      return next
    })
  return { w, set, defaults, noteMin: small ? 100 : 140 }
}

/** The drag handle on a header's right edge: drag (mouse or touch), arrow keys, double-click to reset. */
function ColResizer({ label, width, onWidth, onReset }: { label: string; width: number; onWidth: (px: number) => void; onReset: () => void }) {
  const { t } = useTranslation()
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={t('time.resize', { column: label })}
      aria-valuenow={width}
      aria-valuemin={COL_MIN}
      aria-valuemax={COL_MAX}
      tabIndex={0}
      title={t('time.resizeHint')}
      className="group/rs absolute -right-1.5 top-0 z-10 flex h-full w-3 cursor-col-resize touch-none justify-center outline-none"
      onPointerDown={(e) => {
        e.preventDefault()
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        const x0 = e.clientX
        const w0 = width
        const move = (ev: PointerEvent) => onWidth(w0 + ev.clientX - x0)
        const up = () => {
          el.removeEventListener('pointermove', move)
          el.removeEventListener('pointerup', up)
          el.removeEventListener('pointercancel', up)
        }
        el.addEventListener('pointermove', move)
        el.addEventListener('pointerup', up)
        el.addEventListener('pointercancel', up)
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          onWidth(width + (e.key === 'ArrowRight' ? 16 : -16))
        }
      }}
    >
      <span className="h-full w-0.5 bg-[var(--border)] group-hover/rs:bg-accent group-focus-visible/rs:bg-accent group-active/rs:bg-accent" />
    </span>
  )
}

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** The Timesheet tab: the timer, the estimate, every time entry (resizable columns; fix or delete entries), logging by hand. */
export function Timesheet({ cardId, patch }: { cardId: string; patch: (p: Record<string, unknown>) => void }) {
  const { t } = useTranslation()
  const { data: me } = useMe()
  const q = useCardTime(cardId)
  const refresh = useTimeRefresh(cardId)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const { w, set: setW, defaults, noteMin } = useColumnWidths()
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/time/${id}`), onSuccess: refresh, onError: toastError })
  const d = q.data
  if (!d) return <div className="py-6 text-center text-sm text-muted">…</div>
  const first = (n: string | null) => (n ?? '').split(' · ')[0] || '—'
  // per person, most time first
  const people = [...d.entries.reduce((m, e) => m.set(e.user_id, { name: first(e.user_name), minutes: (m.get(e.user_id)?.minutes ?? 0) + (e.ended_at ? e.minutes : 0) }), new Map<string, { name: string; minutes: number }>()).values()].sort(
    (a, b) => b.minutes - a.minutes,
  )
  const editingEntry = d.entries.find((e) => e.id === editing)
  const canChange = (e: Entry) => d.can_manage || (e.user_id === me?.id && d.can_log)
  const head = (k: ColKey, label: string, right = false) => (
    <th className={clsx('relative px-3 py-2 font-medium', right && 'text-right')} style={{ width: w[k] }}>
      <span className="block truncate">{label}</span>
      <ColResizer label={label} width={w[k]} onWidth={(px) => setW(k, px)} onReset={() => setW(k, defaults[k])} />
    </th>
  )
  return (
    <div className="space-y-3" data-testid="timesheet">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-48 flex-1">
          <Progress logged={d.total_minutes} estimate={d.estimate_minutes} />
        </div>
        <EstimateField value={d.estimate_minutes} canEdit={d.can_estimate} onSave={(m) => patch({ estimate_minutes: m })} />
        {d.can_log && (
          <div className="flex flex-wrap gap-1.5">
            <TimerButton cardId={cardId} />
            <Button size="sm" variant={adding ? 'ghost' : 'outline'} onClick={() => (setEditing(null), setAdding(!adding))}>
              <Plus size={13} /> {t('time.log')}
            </Button>
          </div>
        )}
      </div>
      {adding && <EntryForm cardId={cardId} onDone={() => (setAdding(false), refresh())} onCancel={() => setAdding(false)} />}
      {editingEntry && (
        <EntryForm key={editingEntry.id} cardId={cardId} entry={editingEntry} onDone={() => (setEditing(null), refresh())} onCancel={() => setEditing(null)} />
      )}
      {!d.can_view_all && <p className="text-xs text-muted">{t('time.onlyMine')}</p>}
      {d.can_view_all && people.length > 1 && (
        <div className="flex flex-wrap gap-1.5 text-xs" aria-label={t('time.byPerson')}>
          {people.map((p) => (
            <span key={p.name} className="rounded-full bg-black/5 px-2 py-0.5 dark:bg-white/10">
              {p.name} <span className="font-medium tabular-nums">{fmtMinutes(p.minutes)}</span>
            </span>
          ))}
        </div>
      )}
      {d.entries.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-sm text-muted">{t('time.none')}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full table-fixed text-sm" style={{ minWidth: w.day + w.who + w.dur + 64 + noteMin }}>
            <thead className="bg-black/[0.03] text-left text-xs text-muted dark:bg-white/5">
              <tr>
                {head('day', t('time.day'))}
                {head('who', t('time.who'))}
                {head('dur', t('time.duration'), true)}
                <th className="px-3 py-2 font-medium">{t('time.note')}</th>
                <th className="sticky right-0 w-16 bg-[var(--surface-2)]" aria-label={t('time.actions')} />
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {d.entries.map((e) => (
                  <tr key={e.id} className={clsx('group align-top', editing === e.id && 'bg-accent/10')} aria-current={editing === e.id || undefined}>
                    <td className="truncate px-3 py-2 text-muted">{fmtDate(e.started_at)}</td>
                    <td className="truncate px-3 py-2">
                      <PersonHover userId={e.user_id} className="max-w-full">
                        <span className="truncate">{first(e.user_name)}</span>
                      </PersonHover>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums">
                      {e.ended_at ? fmtMinutes(e.minutes) : <RunningFor since={e.started_at} />}
                    </td>
                    <td className="px-3 py-2 text-muted [overflow-wrap:anywhere]">{e.note}</td>
                    <td className="sticky right-0 whitespace-nowrap bg-[var(--surface)] px-1 py-1.5 text-right">
                      {canChange(e) && (
                        <span className="inline-flex opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                          <button
                            className="rounded p-1 text-muted hover:text-[var(--text)] cursor-pointer"
                            title={t('common.edit')}
                            aria-label={`${t('common.edit')}: ${e.ended_at ? fmtMinutes(e.minutes) : t('time.running')} ${first(e.user_name)}`}
                            onClick={() => (setAdding(false), setEditing(e.id))}
                          >
                            <Pencil size={13} />
                          </button>
                          {e.ended_at && (
                            <button
                              className="rounded p-1 text-muted hover:text-red-600 cursor-pointer"
                              title={t('common.delete')}
                              aria-label={`${t('common.delete')}: ${fmtMinutes(e.minutes)} ${first(e.user_name)}`}
                              onClick={async () =>
                                (await ask({ title: t('time.deleteTitle'), message: t('time.deleteMsg', { time: fmtMinutes(e.minutes), who: first(e.user_name) }), confirmLabel: t('common.delete'), danger: true })) &&
                                remove.mutate(e.id)
                              }
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/** Time entered by hand, or an entry being fixed: how long ("1h 30m", "1.5", "90m", "1:30"), which day, and a note.
 * A running timer's entry only takes a note. */
function EntryForm({ cardId, entry, onDone, onCancel }: { cardId: string; entry?: Entry; onDone: () => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const today = new Date()
  const running = !!entry && !entry.ended_at
  const startDay = entry ? isoDay(new Date(entry.started_at)) : isoDay(today)
  const [dur, setDur] = useState(entry && !running ? fmtMinutes(entry.minutes) : '')
  const [day, setDay] = useState(startDay)
  const [note, setNote] = useState(entry?.note ?? '')
  const minutes = running ? null : parseDuration(dur)
  const save = useMutation({
    mutationFn: () => {
      const [y, m, dd] = day.split('-').map(Number)
      if (entry) {
        const body: Record<string, unknown> = {}
        if (note !== entry.note) body.note = note
        if (!running) {
          if (minutes !== entry.minutes) body.minutes = minutes
          if (day !== startDay) {
            // same time of day, on the new day
            const s = new Date(entry.started_at)
            body.started_at = new Date(y, m - 1, dd, s.getHours(), s.getMinutes()).toISOString()
          }
        }
        return Object.keys(body).length ? api.patch(`/time/${entry.id}`, body) : Promise.resolve(null)
      }
      // that day at 09:00 local time, or "just now" for today
      const started = day === isoDay(today) ? undefined : new Date(y, m - 1, dd, 9, 0).toISOString()
      return api.post(`/cards/${cardId}/time`, { minutes, started_at: started, note })
    },
    onSuccess: () => {
      toast(entry ? t('time.updated') : t('time.logged', { time: fmtMinutes(minutes ?? 0) }), 'success')
      onDone()
    },
    onError: toastError,
  })
  const ok = running || !!minutes
  return (
    <form
      className="space-y-1.5 rounded-md border border-line bg-[var(--surface)] p-2"
      aria-label={entry ? t('time.editEntry') : t('time.log')}
      onSubmit={(e) => {
        e.preventDefault()
        if (ok) save.mutate()
      }}
      data-esc-closes
      onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onCancel())}
    >
      <div className="flex flex-wrap gap-1.5">
        <Input
          className="h-8 min-w-32 flex-1 text-sm"
          value={running ? t('time.running') : dur}
          disabled={running}
          onChange={(e) => setDur(e.target.value)}
          placeholder={t('time.durationPlaceholder')}
          autoFocus={!running}
          aria-label={t('time.duration')}
        />
        <Input className="h-8 w-36 text-sm" type="date" value={day} max={isoDay(today)} disabled={running} onChange={(e) => setDay(e.target.value)} aria-label={t('time.day')} />
      </div>
      <Input className="h-8 text-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('time.notePlaceholder')} maxLength={500} autoFocus={running} aria-label={t('time.note')} />
      {!running && dur && !minutes && <p className="text-xs text-red-600">{t('time.badDuration')}</p>}
      <div className="flex gap-1.5">
        <Button size="sm" variant="primary" disabled={!ok || save.isPending}>
          {entry ? t('common.save') : t('time.save')}
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}
