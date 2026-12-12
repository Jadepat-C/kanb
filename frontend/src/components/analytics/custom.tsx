/** A custom chart: its spec is sent to POST /boards/{id}/analytics/query and drawn with the shared chart parts. */
import { useQuery } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import type { TFunction } from 'i18next'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/prefs'
import { fmtMinutes } from '../../lib/time'
import { Spinner } from '../ui'
import { Bars, days, Donut, Empty, foldSeries, HStacked, Lines, NumbersTable, seriesColor, VColumns } from './parts'
import type { Bucket, ChartSpec, Dim, KeyInfo, Measure, QueryResult } from './types'

export const TIME_DIMS: Dim[] = ['created', 'finished', 'due', 'logged']
export const MULTI_DIMS: Dim[] = ['label', 'assignee']
const RANKED: Dim[] = ['label', 'assignee', 'owner', 'creator', 'person']
const MAX_GROUPS = 25

export const emptyFilters = () => ({ columns: [], statuses: [], labels: [], assignees: [], priorities: [] })

export function fmtValue(m: Measure): (v: number) => string {
  if (m === 'estimate' || m === 'time') return (v) => fmtMinutes(Math.round(v))
  if (m === 'lead_time') return (v) => days(v)
  return (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1))
}

function bucketName(iso: string, b: Bucket, t: TFunction) {
  if (b === 'month') {
    const d = new Date(iso + 'T00:00:00')
    return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
  }
  return b === 'week' ? t('analytics.weekOfShort', { date: fmtDate(iso).slice(0, 5) }) : fmtDate(iso).slice(0, 5)
}

/** How a key of a dimension is shown. */
export function keyName(dim: Dim, k: KeyInfo, bucket: Bucket, t: TFunction): string {
  if (k.key == null) {
    if (k.none === 'others') return t('analytics.otherPeople')
    return t(`analytics.none.${dim}`)
  }
  if (dim === 'priority') return k.key === '0' ? t('analytics.noPriority') : '★'.repeat(Number(k.key))
  if (TIME_DIMS.includes(dim)) return bucketName(k.key, bucket, t)
  return k.name ?? t('analytics.deleted')
}

export function dimLabel(d: Dim, t: TFunction) {
  return t(`analytics.dim.${d}`)
}

/** "Open cards by assignee", "Time logged per week by label"… */
export function autoTitle(s: ChartSpec, t: TFunction) {
  const what =
    s.measure === 'cards' ? t(`analytics.what.cards_${s.set}`)
    : s.measure === 'estimate' ? t(`analytics.what.estimate_${s.set}`)
    : s.measure === 'time' ? t('analytics.what.time')
    : t('analytics.what.lead_time')
  const by = TIME_DIMS.includes(s.group) ? t(`analytics.per.${s.bucket}`, { dim: dimLabel(s.group, t).toLowerCase() }) : t('analytics.by', { dim: dimLabel(s.group, t).toLowerCase() })
  const split = s.split ? ' ' + t('analytics.andBy', { dim: dimLabel(s.split, t).toLowerCase() }) : ''
  return `${what} ${by}${split}`
}

export function useChartQuery(boardId: string, spec: ChartSpec, period: number) {
  return useQuery({
    queryKey: ['analytics-query', boardId, period, JSON.stringify(spec)],
    queryFn: () => api.post<QueryResult>(`/boards/${boardId}/analytics/query`, { spec, days: period }),
    placeholderData: (prev) => prev,
    retry: false,
  })
}

export function CustomChart({ boardId, spec, period }: { boardId: string; spec: ChartSpec; period: number }) {
  const { t } = useTranslation()
  const q = useChartQuery(boardId, spec, period)
  const r = q.data
  const shaped = useMemo(() => (r ? shape(r, t) : null), [r, t])
  if (q.isError) return <p className="py-6 text-center text-sm text-muted">{t('analytics.chartError')}</p>
  if (!r || !shaped) return <div className="flex justify-center py-6"><Spinner /></div>
  const fmt = fmtValue(r.spec.measure)
  const label = autoTitle(r.spec, t)
  const notes: string[] = []
  if (r.filters_gone) notes.push(t('analytics.filtersGone'))
  else if (r.filters_dropped) notes.push(t('analytics.filtersDropped'))
  if (r.multi) notes.push(t('analytics.multiNote'))
  if (r.time_others) notes.push(t('analytics.othersNote'))
  const { x, series } = shaped
  let body
  if (!r.rows.length) body = <Empty />
  else if (r.spec.chart === 'donut')
    body = <Donut label={label} fmt={fmt} items={x.map((name, i) => ({ key: String(i), name, color: seriesColor(Math.min(i, 7)), value: series[0].values[i] }))} />
  else if (r.spec.chart === 'line') body = <Lines label={label} x={x} series={series} fmt={fmt} />
  else if (r.spec.chart === 'column') body = <VColumns label={label} x={x} series={series} fmt={fmt} />
  else if (r.spec.chart === 'stacked') body = <VColumns label={label} x={x} series={series} fmt={fmt} stacked />
  else if (r.spec.chart === 'bar')
    body =
      series.length === 1 ? (
        <Bars fmt={fmt} rows={x.map((name, i) => ({ key: String(i), label: name, value: series[0].values[i] }))} />
      ) : (
        <HStacked rows={x} series={series} fmt={fmt} />
      )
  else
    body = (
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-sm tabular-nums">
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="py-1 font-medium">{dimLabel(r.spec.group, t)}</th>
              {series.map((s) => (
                <th key={s.key} className="py-1 text-right font-medium">{series.length > 1 ? s.name : t(`analytics.measure.${r.spec.measure}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {x.map((name, i) => (
              <tr key={i} className="border-t border-line">
                <td className="py-1.5">{name}</td>
                {series.map((s) => (
                  <td key={s.key} className="py-1.5 text-right">{fmt(s.values[i] || 0)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  return (
    <div className={q.isFetching ? 'opacity-70 transition-opacity' : undefined}>
      {body}
      {r.spec.chart === 'donut' && r.rows.length > 0 && (
        <NumbersTable head={[dimLabel(r.spec.group, t), t(`analytics.measure.${r.spec.measure}`)]} rows={x.map((name, i) => [name, fmt(series[0].values[i])])} />
      )}
      {notes.map((n) => (
        <p key={n} className="mt-2 flex items-start gap-1 text-xs text-muted">
          <Info size={12} className="mt-0.5 shrink-0" /> {n}
        </p>
      ))}
    </div>
  )
}

/** Turns the query result into categories (x) and series, folding past the colour slots and very long axes. */
function shape(r: QueryResult, t: TFunction) {
  const s = r.spec
  const avg = s.measure === 'lead_time'
  const val = new Map(r.rows.map((row) => [`${row.k1}|${row.k2}`, row]))
  let groups = r.groups
  const splits: KeyInfo[] = r.splits ?? [{ key: null }]
  const cell = (g: KeyInfo, sp: KeyInfo) => val.get(`${g.key}|${sp.key}`)
  const groupTotal = (g: KeyInfo) => splits.reduce((n, sp) => n + (cell(g, sp)?.value ?? 0), 0)
  // biggest first for "who / which label" charts (never for the donut: its colours follow the entity)
  if (RANKED.includes(s.group) && s.chart !== 'donut' && s.chart !== 'line') {
    groups = [...groups].sort((a, b) => (a.key == null ? 1 : b.key == null ? -1 : groupTotal(b) - groupTotal(a)))
  }
  let other: KeyInfo[] = []
  const limit = s.chart === 'donut' ? 8 : MAX_GROUPS
  if (!TIME_DIMS.includes(s.group) && groups.length > limit) {
    const keep = new Set([...groups].sort((a, b) => groupTotal(b) - groupTotal(a)).slice(0, limit - 1))
    other = groups.filter((g) => !keep.has(g))
    groups = groups.filter((g) => keep.has(g))
  }
  const x = groups.map((g) => keyName(s.group, g, s.bucket, t))
  if (other.length) x.push(t('analytics.other'))
  const rawSeries = splits.map((sp) => {
    const values = groups.map((g) => cell(g, sp)?.value ?? 0)
    const weights = groups.map((g) => cell(g, sp)?.n ?? 0)
    if (other.length) {
      const cells = other.map((g) => cell(g, sp))
      const w = cells.reduce((n, c) => n + (c?.n ?? 0), 0)
      values.push(avg ? (w ? cells.reduce((n, c) => n + (c?.value ?? 0) * (c?.n ?? 0), 0) / w : 0) : cells.reduce((n, c) => n + (c?.value ?? 0), 0))
      weights.push(w)
    }
    return {
      key: sp.key ?? '__none',
      name: r.splits ? keyName(s.split!, sp, s.bucket, t) : t(`analytics.measure.${s.measure}`),
      values,
      weights,
    }
  })
  return { x, series: foldSeries(rawSeries, t('analytics.other'), avg) }
}
