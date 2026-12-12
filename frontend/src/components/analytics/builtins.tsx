/** The ready-made Analytics charts. Each takes the board's analytics data (GET /boards/{id}/analytics). */
import { AlertTriangle, Clock, Hourglass, Link2, Timer } from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { fmtDate } from '../../lib/prefs'
import { avatarUrl } from '../../lib/user'
import { fmtMinutes } from '../../lib/time'
import { Avatar } from '../ui'
import { PersonHover } from '../PersonCard'
import {
  Axis, Bars, days, Empty, foldSeries, Key, Legend, Lines, NumbersTable, niceMax, PAD, SERIES, seriesColor, Tile, Tip, VColumns, W, H,
} from './parts'
import type { Builtin, CardRef, Data } from './types'

/** Created vs finished per week: grouped columns, the week is the hit target. */
function Throughput({ weeks }: { weeks: Data['weeks'] }) {
  const { t } = useTranslation()
  const [hover, setHover] = useState<number | null>(null)
  const max = niceMax(Math.max(1, ...weeks.flatMap((w) => [w.created, w.finished])))
  const band = (W - PAD.l - PAD.r) / weeks.length
  const bar = Math.max(1, Math.min(12, (band - 4) / 2))
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max)
  const every = Math.ceil(weeks.length / 6)
  const series = [
    { key: 'finished' as const, name: t('analytics.sFinished'), color: 'var(--series-1)' },
    { key: 'created' as const, name: t('analytics.sCreated'), color: 'var(--series-2)' },
  ]
  return (
    <div>
      <Legend items={series.map((s) => ({ name: s.name, color: s.color }))} />
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={t('analytics.throughput')}>
          <Axis max={max} />
          {weeks.map((w, i) => {
            const cx = PAD.l + band * i + band / 2
            return (
              <g key={w.week}>
                {series.map((s, j) => {
                  const v = w[s.key]
                  if (!v) return null
                  const x = cx - bar - 1 + j * (bar + 2)
                  const top = y(v)
                  const h = y(0) - top
                  const r = Math.min(4, bar / 2, h)
                  return (
                    <path
                      key={s.key}
                      d={`M${x},${y(0)} V${top + r} Q${x},${top} ${x + r},${top} H${x + bar - r} Q${x + bar},${top} ${x + bar},${top + r} V${y(0)} Z`}
                      fill={s.color}
                      opacity={hover == null || hover === i ? 1 : 0.55}
                    />
                  )
                })}
                {i % every === 0 && (
                  <text x={cx} y={H - 6} textAnchor="middle" fontSize={10} fill="var(--muted)">
                    {fmtDate(w.week).slice(0, 5)}
                  </text>
                )}
                <rect
                  x={PAD.l + band * i}
                  y={PAD.t}
                  width={band}
                  height={H - PAD.t - PAD.b}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${fmtDate(w.week)}: ${series.map((s) => `${s.name} ${w[s.key]}`).join(', ')}`}
                  onPointerEnter={() => setHover(i)}
                  onPointerLeave={() => setHover(null)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                />
              </g>
            )
          })}
        </svg>
        {hover != null && (
          <Tip x={((PAD.l + band * hover + band / 2) / W) * 100}>
            <div className="mb-1 text-muted">{t('analytics.weekOf', { date: fmtDate(weeks[hover].week) })}</div>
            {series.map((s) => (
              <div key={s.key} className="flex items-center gap-2">
                <Key color={s.color} line />
                <span className="font-semibold tabular-nums">{weeks[hover][s.key]}</span>
                <span className="text-muted">{s.name}</span>
              </div>
            ))}
          </Tip>
        )}
      </div>
      <NumbersTable
        head={[t('analytics.week'), ...series.map((s) => s.name)]}
        rows={weeks.map((w) => [fmtDate(w.week), w.finished, w.created])}
      />
    </div>
  )
}

/** Cards per column, day by day (stacked areas, from the daily snapshots). Past 7 columns the rest fold into "Other". */
function Flow({ flow, columns }: { flow: Data['flow']; columns: Data['columns'] }) {
  const { t } = useTranslation()
  const [hover, setHover] = useState<number | null>(null)
  const ref = useRef<SVGSVGElement>(null)
  const { daysList, series, stacks, max } = useMemo(() => {
    const daysList = [...new Set(flow.map((f) => f.day))].sort()
    const ids = columns.map((c) => c.id)
    const shown = ids.slice(0, ids.length > SERIES ? SERIES - 1 : SERIES)
    const series = shown.map((id, i) => ({ id, name: columns.find((c) => c.id === id)!.name, color: `var(--series-${i + 1})` }))
    if (ids.length > shown.length) series.push({ id: 'other', name: t('analytics.other'), color: `var(--series-${SERIES})` })
    const at = new Map(flow.map((f) => [`${f.day}|${f.list_id}`, f.cards]))
    const stacks = daysList.map((day) => {
      const vals = series.map((s) =>
        s.id === 'other'
          ? ids.slice(shown.length).reduce((n, id) => n + (at.get(`${day}|${id}`) ?? 0), 0)
          : (at.get(`${day}|${s.id}`) ?? 0),
      )
      return vals
    })
    const max = niceMax(Math.max(1, ...stacks.map((v) => v.reduce((a, b) => a + b, 0))))
    return { daysList, series, stacks, max }
  }, [flow, columns, t])
  if (daysList.length < 2)
    return (
      <p className="py-6 text-center text-sm text-muted">
        {t('analytics.flowStarts', { date: daysList[0] ? fmtDate(daysList[0]) : fmtDate(new Date().toISOString()) })}
      </p>
    )
  const x = (i: number) => PAD.l + ((W - PAD.l - PAD.r) * i) / (daysList.length - 1)
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max)
  // bottom-up: series 0 at the bottom
  const tops = stacks.map((vals) => vals.reduce<number[]>((acc, v, i) => [...acc, (acc[i - 1] ?? 0) + v], []))
  const every = Math.ceil(daysList.length / 6)
  const move = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (daysList.length - 1))
    setHover(Math.max(0, Math.min(daysList.length - 1, i)))
  }
  return (
    <div>
      <Legend items={series} />
      <div className="relative">
        <svg
          ref={ref}
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full"
          role="img"
          aria-label={t('analytics.flow')}
          onPointerMove={move}
          onPointerLeave={() => setHover(null)}
        >
          <Axis max={max} />
          {series.map((s, si) => {
            const upper = daysList.map((_, i) => `${x(i)},${y(tops[i][si])}`)
            const lower = daysList.map((_, i) => `${x(i)},${y(si ? tops[i][si - 1] : 0)}`).reverse()
            return (
              <g key={s.id}>
                <polygon points={[...upper, ...lower].join(' ')} fill={s.color} opacity={0.85} />
                {/* the 2px surface gap between layers */}
                <polyline points={upper.join(' ')} fill="none" stroke="var(--surface)" strokeWidth={2} strokeLinejoin="round" />
              </g>
            )
          })}
          {daysList.map((day, i) =>
            i % every === 0 || i === daysList.length - 1 ? (
              <text
                key={day}
                x={x(i)}
                y={H - 6}
                textAnchor={i === 0 ? 'start' : i === daysList.length - 1 ? 'end' : 'middle'}
                fontSize={10}
                fill="var(--muted)"
              >
                {fmtDate(day).slice(0, 5)}
              </text>
            ) : null,
          )}
          {hover != null && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} stroke="var(--muted)" strokeWidth={1} />}
        </svg>
        {hover != null && (
          <Tip x={(x(hover) / W) * 100}>
            <div className="mb-1 text-muted">{fmtDate(daysList[hover])}</div>
            {[...series].reverse().map((s) => (
              <div key={s.id} className="flex items-center gap-2">
                <Key color={s.color} />
                <span className="font-semibold tabular-nums">{stacks[hover][series.indexOf(s)]}</span>
                <span className="truncate text-muted">{s.name}</span>
              </div>
            ))}
          </Tip>
        )}
      </div>
      <NumbersTable head={[t('analytics.day'), ...series.map((s) => s.name)]} rows={daysList.map((d, i) => [fmtDate(d), ...stacks[i]])} />
    </div>
  )
}

function People({ rows, unassigned }: { rows: Data['people']; unassigned: number }) {
  const { t } = useTranslation()
  if (rows.length === 0) return <Empty />
  return (
    <div className="max-h-80 overflow-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="py-1 font-medium">{t('analytics.person')}</th>
            <th className="py-1 text-right font-medium">{t('analytics.open')}</th>
            <th className="py-1 text-right font-medium">{t('analytics.overdue')}</th>
            <th className="py-1 text-right font-medium">{t('analytics.finished')}</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((p) => (
            <tr key={p.user_id} className="border-t border-line">
              <td className="py-1.5">
                <PersonHover userId={p.user_id} className="max-w-full gap-2">
                  <Avatar name={p.name} color={p.color} src={avatarUrl(p.avatar_id)} size={22} tip={false} />
                  <span className="truncate">{p.name}</span>
                </PersonHover>
              </td>
              <td className="py-1.5 text-right">{p.open}</td>
              <td className="py-1.5 text-right">
                {p.overdue > 0 ? (
                  <span className="inline-flex items-center gap-1">
                    <AlertTriangle size={12} style={{ color: 'var(--status-critical)' }} /> {p.overdue}
                  </span>
                ) : (
                  0
                )}
              </td>
              <td className="py-1.5 text-right">{p.finished}</td>
            </tr>
          ))}
          <tr className="border-t border-line text-muted">
            <td className="py-1.5">{t('analytics.unassigned')}</td>
            <td className="py-1.5 text-right">{unassigned}</td>
            <td />
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function CardList({ cards, onOpen, metric }: { cards: CardRef[]; onOpen: (id: string) => void; metric: (c: CardRef) => string }) {
  if (cards.length === 0) return <Empty />
  return (
    <ul className="divide-y divide-[var(--border)]">
      {cards.map((c) => (
        <li key={c.id}>
          <button
            onClick={() => onOpen(c.id)}
            className="flex w-full items-center gap-2 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <span className="text-xs text-muted">#{c.number}</span>
            <span className="min-w-0 flex-1 truncate">{c.title}</span>
            <span className="hidden max-w-28 truncate text-xs text-muted sm:inline">{c.list}</span>
            <span className="whitespace-nowrap text-xs tabular-nums">{metric(c)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The number tiles across the top. */
function Kpis({ d }: { d: Data }) {
  const { t } = useTranslation()
  const o = d.overview
  const onTime = o.finished_with_due ? Math.round((o.on_time / o.finished_with_due) * 100) : null
  return (
    <div>
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label={t('analytics.open')} value={o.open} />
        <Tile label={t('analytics.finished')} value={o.finished} sub={t('analytics.createdN', { count: o.created })} />
        <Tile label={t('analytics.overdue')} value={o.overdue} status={o.overdue > 0 ? 'critical' : undefined} />
        <Tile
          label={t('analytics.onTime')}
          value={onTime == null ? '—' : `${onTime}%`}
          sub={onTime == null ? t('analytics.noDueFinished') : t('analytics.ofN', { count: o.finished_with_due })}
        />
        <Tile label={t('analytics.lead')} value={days(d.times.lead_median)} sub={t('analytics.p85', { v: days(d.times.lead_p85) })} icon={<Timer size={13} />} />
        <Tile
          label={t('analytics.cycle')}
          value={days(d.times.cycle_median)}
          sub={d.times.cycle_n ? t('analytics.p85', { v: days(d.times.cycle_p85) }) : t('analytics.noCycle')}
          icon={<Hourglass size={13} />}
        />
        <Tile label={t('analytics.blocked')} value={o.blocked} status={o.blocked > 0 ? 'warning' : undefined} icon={<Link2 size={13} />} />
        <Tile label={t('analytics.stale')} value={o.stale} status={o.stale > 0 ? 'warning' : undefined} icon={<Clock size={13} />} />
      </section>
      <p className="mt-2 text-xs text-muted">{t('analytics.dueSummary', { week: o.due_week, noDue: o.no_due, unassigned: o.unassigned })}</p>
    </div>
  )
}

/** Burn-up: running totals of cards created (the scope) and finished; the gap between them is work still open. */
function Burnup({ d }: { d: Data }) {
  const { t } = useTranslation()
  let created = d.created_before
  let finished = d.finished_before
  const x: string[] = []
  const scope: number[] = []
  const done: number[] = []
  for (const w of d.weeks) {
    created += w.created
    finished += w.finished
    x.push(fmtDate(w.week).slice(0, 5))
    scope.push(created)
    done.push(finished)
  }
  return (
    <Lines
      label={t('analytics.burnup')}
      x={x}
      series={[
        { key: 'scope', name: t('analytics.sScope'), color: seriesColor(1), values: scope },
        { key: 'done', name: t('analytics.sFinished'), color: seriesColor(0), values: done },
      ]}
    />
  )
}

/** Open cards by when they're due: overdue, the next 8 weeks, later, no due date. */
function Forecast({ d }: { d: Data }) {
  const { t } = useTranslation()
  const at = new Map(d.forecast.buckets.map((b) => [b.key, b.cards]))
  const start = new Date(d.forecast.this_week + 'T00:00:00')
  const weeks = Array.from({ length: 8 }, (_, i) => {
    const w = new Date(start)
    w.setDate(w.getDate() + i * 7)
    const p = (n: number) => String(n).padStart(2, '0')
    return `${w.getFullYear()}-${p(w.getMonth() + 1)}-${p(w.getDate())}`
  })
  const x = [t('analytics.overdue'), ...weeks.map((w, i) => (i === 0 ? t('analytics.thisWeek') : fmtDate(w).slice(0, 5))), t('analytics.later'), t('analytics.noDue')]
  const values = [at.get('overdue') ?? 0, ...weeks.map((w) => at.get(w) ?? 0), at.get('later') ?? 0, at.get('none') ?? 0]
  if (values.every((v) => !v)) return <Empty />
  return (
    <>
      <VColumns
        label={t('analytics.forecast')}
        x={x}
        series={[{ key: 'cards', name: t('analytics.sCards'), color: seriesColor(0), values }]}
        pointColors={['var(--status-critical)', ...weeks.map(() => undefined), undefined, 'var(--viz-axis)']}
      />
      {values[0] > 0 && (
        <p className="mt-1 flex items-center gap-1 text-xs text-muted">
          <AlertTriangle size={12} style={{ color: 'var(--status-critical)' }} /> {t('analytics.overdueN', { count: values[0] })}
        </p>
      )}
    </>
  )
}

const AGE_BUCKETS = ['< 1d', '1–3d', '3–7d', '1–2w', '2–4w', '1–3mo', '3mo+']

/** Open cards by age, stacked by column. */
function Aging({ d }: { d: Data }) {
  const { t } = useTranslation()
  const series = useMemo(() => {
    const ids = d.columns.map((c) => c.id)
    const all = ids.map((id) => ({
      key: id,
      name: d.columns.find((c) => c.id === id)!.name,
      values: AGE_BUCKETS.map((_, b) => d.aging.find((a) => a.list_id === id && a.bucket === b)?.cards ?? 0),
    }))
    return foldSeries(all.filter((s) => s.values.some(Boolean)), t('analytics.other'))
  }, [d, t])
  if (!series.length) return <Empty />
  return <VColumns label={t('analytics.aging')} x={AGE_BUCKETS} series={series} stacked />
}

/** Finished cards per week, stacked by assignee (colours by name order, so they don't move when numbers change). */
function PerPerson({ d }: { d: Data }) {
  const { t } = useTranslation()
  const series = useMemo(() => {
    const names = new Map(d.people.map((p) => [p.user_id, p.name]))
    const ids = [...new Set(d.per_person.map((r) => r.user_id ?? ''))]
    ids.sort((a, b) => (a === '' ? 1 : b === '' ? -1 : (names.get(a) ?? '').localeCompare(names.get(b) ?? '')))
    const all = ids.map((id) => ({
      key: id || '__none',
      name: id ? (names.get(id) ?? '?') : t('analytics.unassigned'),
      values: d.weeks.map((w) => d.per_person.find((r) => (r.user_id ?? '') === id && r.week === w.week)?.cards ?? 0),
    }))
    return foldSeries(all, t('analytics.other'))
  }, [d, t])
  if (!series.length) return <Empty />
  return <VColumns label={t('analytics.perPerson')} x={d.weeks.map((w) => fmtDate(w.week).slice(0, 5))} series={series} stacked />
}

/** Each finished card as a dot: when it finished, and how long it took; dashed lines at the median and p85. */
function Scatter({ d, onOpenCard }: { d: Data; onOpenCard: (id: string) => void }) {
  const { t } = useTranslation()
  const [which, setWhich] = useState<'cycle' | 'lead'>(d.times.cycle_n ? 'cycle' : 'lead')
  const [hover, setHover] = useState<number | null>(null)
  const ref = useRef<SVGSVGElement>(null)
  const pts = d.scatter.filter((p) => (which === 'cycle' ? p.cycle != null && p.cycle >= 0 : true))
  const val = (p: (typeof pts)[number]) => (which === 'cycle' ? p.cycle! : p.lead)
  const med = which === 'cycle' ? d.times.cycle_median : d.times.lead_median
  const p85 = which === 'cycle' ? d.times.cycle_p85 : d.times.lead_p85
  const end = new Date(d.generated_at).getTime()
  const start = end - d.days * 86400000
  const max = niceMax(Math.max(1, ...pts.map(val), p85 ?? 0))
  const x = (iso: string) => PAD.l + ((W - PAD.l - PAD.r) * (new Date(iso).getTime() - start)) / (end - start)
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max)
  const ticks = Array.from({ length: 5 }, (_, i) => start + ((end - start) * i) / 4)
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted">
        <div className="inline-flex overflow-hidden rounded-md border border-line" role="group">
          {(['cycle', 'lead'] as const).map((k) => (
            <button
              key={k}
              onClick={() => setWhich(k)}
              aria-pressed={which === k}
              className={which === k ? 'bg-accent px-2 py-0.5 text-white' : 'px-2 py-0.5 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer'}
            >
              {k === 'cycle' ? t('analytics.cycle') : t('analytics.lead')}
            </button>
          ))}
        </div>
        <span className="flex items-center gap-1.5">
          <Key color="var(--text)" line /> {t('analytics.median')} {days(med)}
        </span>
        <span className="flex items-center gap-1.5">
          <Key color="var(--muted)" line /> p85 {days(p85)}
        </span>
      </div>
      {pts.length === 0 ? (
        <Empty />
      ) : (
        <div className="relative">
          <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={t('analytics.scatter')}>
            <Axis max={max} fmt={(v) => days(v)} />
            {med != null && <line x1={PAD.l} x2={W - PAD.r} y1={y(med)} y2={y(med)} stroke="var(--text)" strokeWidth={1} strokeDasharray="4 3" />}
            {p85 != null && <line x1={PAD.l} x2={W - PAD.r} y1={y(p85)} y2={y(p85)} stroke="var(--muted)" strokeWidth={1} strokeDasharray="4 3" />}
            {ticks.map((tk, i) => (
              <text key={i} x={PAD.l + ((W - PAD.l - PAD.r) * i) / 4} y={H - 6} textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'} fontSize={10} fill="var(--muted)">
                {fmtDate(new Date(tk).toISOString()).slice(0, 5)}
              </text>
            ))}
            {pts.map((p, i) => (
              <circle
                key={p.id}
                cx={x(p.done_at)}
                cy={y(val(p))}
                r={hover === i ? 6 : 4}
                fill="var(--series-1)"
                fillOpacity={0.8}
                stroke="var(--surface)"
                strokeWidth={2}
                tabIndex={0}
                className="cursor-pointer"
                aria-label={`#${p.number} ${p.title}: ${days(val(p))}`}
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onClick={() => onOpenCard(p.id)}
              />
            ))}
          </svg>
          {hover != null && pts[hover] && (
            <Tip x={(x(pts[hover].done_at) / W) * 100}>
              <div className="truncate font-medium">
                #{pts[hover].number} {pts[hover].title}
              </div>
              <div className="text-muted">
                {t('analytics.finishedOn', { date: fmtDate(pts[hover].done_at) })} · <span className="font-semibold text-[var(--text)]">{days(val(pts[hover]))}</span>
              </div>
            </Tip>
          )}
        </div>
      )}
      <NumbersTable
        head={['#', t('analytics.card'), t('analytics.finished'), which === 'cycle' ? t('analytics.cycle') : t('analytics.lead')]}
        rows={pts.map((p) => [p.number, p.title, fmtDate(p.done_at), days(val(p))])}
      />
    </div>
  )
}

function TimeLogged({ d, onOpenCard }: { d: Data; onOpenCard: (id: string) => void }) {
  const { t } = useTranslation()
  if (!d.time || (d.time.total_minutes === 0 && d.time.estimated.cards === 0)) return <Empty />
  return (
    <>
      <Bars fmt={fmtMinutes} rows={d.time.people.map((p) => ({ key: p.user_id, label: p.name, value: p.minutes }))} />
      {d.time.estimated.cards > 0 && (
        <p className="mt-3 text-sm">
          {t('analytics.estimateVsLogged', {
            count: d.time.estimated.cards,
            est: fmtMinutes(d.time.estimated.estimate_minutes),
            logged: fmtMinutes(d.time.estimated.logged_minutes),
            pct: Math.round((d.time.estimated.logged_minutes / Math.max(1, d.time.estimated.estimate_minutes)) * 100),
          })}
        </p>
      )}
      {d.time.cards.length > 0 && (
        <ul className="mt-3 divide-y divide-[var(--border)] border-t border-line">
          {d.time.cards.map((c) => (
            <li key={c.id}>
              <button onClick={() => onOpenCard(c.id)} className="flex w-full items-center gap-2 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer">
                <span className="text-xs text-muted">#{c.number}</span>
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                <span className="whitespace-nowrap text-xs tabular-nums">
                  {fmtMinutes(c.minutes)}
                  {c.estimate_minutes ? <span className="text-muted"> / {fmtMinutes(c.estimate_minutes)}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

/** Title and hint of each ready-made chart (also listed in "Add chart"). */
export function builtinInfo(b: Builtin, t: TFunction, d?: Data): { title: string; hint?: string } {
  switch (b) {
    case 'kpis': return { title: t('analytics.kpis'), hint: t('analytics.definitions') }
    case 'throughput': return { title: t('analytics.throughput'), hint: t('analytics.throughputHint') }
    case 'burnup': return { title: t('analytics.burnup'), hint: t('analytics.burnupHint') }
    case 'flow': return { title: t('analytics.flow'), hint: t('analytics.flowHint') }
    case 'forecast': return { title: t('analytics.forecast'), hint: t('analytics.forecastHint') }
    case 'columns': return { title: t('analytics.columns'), hint: t('analytics.columnsHint') }
    case 'aging': return { title: t('analytics.aging'), hint: t('analytics.agingHint') }
    case 'people': return { title: t('analytics.people'), hint: t('analytics.peopleHint') }
    case 'per_person': return { title: t('analytics.perPerson'), hint: t('analytics.perPersonHint') }
    case 'scatter': return { title: t('analytics.scatter'), hint: t('analytics.scatterHint') }
    case 'time': return { title: t('analytics.timeTitle'), hint: d?.time ? t('analytics.timeHint', { total: fmtMinutes(d.time.total_minutes) }) : t('analytics.timeHintShort') }
    case 'labels': return { title: t('analytics.labels') }
    case 'status_priority': return { title: t('analytics.statusPriority') }
    case 'stale': return { title: t('analytics.staleTitle'), hint: t('analytics.staleHint') }
    case 'blocked': return { title: t('analytics.blockedTitle'), hint: t('analytics.blockedHint') }
  }
}

export const ALL_BUILTINS: Builtin[] = [
  'kpis', 'throughput', 'burnup', 'flow', 'forecast', 'columns', 'aging', 'people', 'per_person', 'scatter', 'time', 'labels', 'status_priority', 'stale', 'blocked',
]

/** The body of a ready-made chart. */
export function BuiltinBody({ b, d, onOpenCard }: { b: Builtin; d: Data; onOpenCard: (id: string) => void }): ReactNode {
  const { t } = useTranslation()
  switch (b) {
    case 'kpis': return <Kpis d={d} />
    case 'throughput': return <Throughput weeks={d.weeks} />
    case 'burnup': return <Burnup d={d} />
    case 'flow': return <Flow flow={d.flow} columns={d.columns} />
    case 'forecast': return <Forecast d={d} />
    case 'columns':
      return (
        <Bars
          rows={d.columns.map((c) => ({
            key: c.id,
            label: c.name,
            value: c.open,
            note: c.avg_age_days != null ? t('analytics.avgAge', { v: days(c.avg_age_days) }) : undefined,
            limit: c.wip_limit,
          }))}
        />
      )
    case 'aging': return <Aging d={d} />
    case 'people': return <People rows={d.people} unassigned={d.overview.unassigned} />
    case 'per_person': return <PerPerson d={d} />
    case 'scatter': return <Scatter d={d} onOpenCard={onOpenCard} />
    case 'time': return <TimeLogged d={d} onOpenCard={onOpenCard} />
    case 'labels':
      return d.labels.length === 0 ? (
        <Empty />
      ) : (
        <Bars rows={d.labels.map((l) => ({ key: l.id, label: l.name, dot: l.color, value: l.open, note: t('analytics.finishedN', { count: l.finished }) }))} />
      )
    case 'status_priority':
      return (
        <>
          <Bars rows={d.statuses.map((s) => ({ key: s.key, label: s.name, dot: s.color, value: s.open }))} />
          <div className="mt-4 border-t border-line pt-3">
            <Bars
              rows={[3, 2, 1, 0].map((p) => ({
                key: String(p),
                label: p ? '★'.repeat(p) : t('analytics.noPriority'),
                value: d.priority.find((x) => x.key === String(p))?.open ?? 0,
              }))}
            />
          </div>
        </>
      )
    case 'stale': return <CardList cards={d.stale} onOpen={onOpenCard} metric={(c) => t('analytics.idle', { v: days(c.idle_days) })} />
    case 'blocked': return <CardList cards={d.blocked} onOpen={onOpenCard} metric={(c) => t('analytics.age', { v: days(c.age_days) })} />
  }
}
