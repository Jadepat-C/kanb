/** The chart builder: pick what to measure, how to group and split it, the chart type and filters, with a live preview. */
import clsx from 'clsx'
import { BarChart3, BarChartHorizontal, ChartColumnStacked, ChartLine, ChartPie, Table2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useBoard } from '../../lib/board'
import { Button, Dialog, Input } from '../ui'
import { autoTitle, CustomChart, dimLabel, emptyFilters, MULTI_DIMS, TIME_DIMS } from './custom'
import { Card } from './parts'
import type { Bucket, CardSet, ChartSpec, ChartType, Dim, Filters, Item, Measure } from './types'

const MEASURES: Measure[] = ['cards', 'estimate', 'time', 'lead_time']
const SETS: CardSet[] = ['open', 'created', 'finished', 'all']
const BUCKETS: Bucket[] = ['day', 'week', 'month']
const CHARTS: { type: ChartType; icon: ReactNode }[] = [
  { type: 'bar', icon: <BarChartHorizontal size={16} /> },
  { type: 'column', icon: <BarChart3 size={16} /> },
  { type: 'stacked', icon: <ChartColumnStacked size={16} /> },
  { type: 'line', icon: <ChartLine size={16} /> },
  { type: 'donut', icon: <ChartPie size={16} /> },
  { type: 'table', icon: <Table2 size={16} /> },
]

export function groupsFor(m: Measure): Dim[] {
  return m === 'time'
    ? ['person', 'logged', 'column', 'status', 'label', 'assignee', 'owner', 'priority']
    : ['column', 'status', 'label', 'assignee', 'owner', 'creator', 'priority', 'created', 'finished', 'due']
}

export function chartsFor(s: ChartSpec): ChartType[] {
  return CHARTS.map((c) => c.type).filter((c) => {
    if (c === 'line') return TIME_DIMS.includes(s.group)
    if (c === 'donut') return !s.split && !MULTI_DIMS.includes(s.group) && s.measure !== 'lead_time'
    if (c === 'stacked') return !!s.split && s.measure !== 'lead_time'
    // split bars stack their segments: averages can't be added up
    if (c === 'bar') return !(s.split && s.measure === 'lead_time')
    return true
  })
}

/** Keeps a spec valid after one of its parts changed. */
export function fixSpec(s: ChartSpec): ChartSpec {
  const n = { ...s }
  const groups = groupsFor(n.measure)
  if (!groups.includes(n.group)) n.group = groups[0]
  if (n.split && (n.split === n.group || TIME_DIMS.includes(n.split) || !groups.includes(n.split))) n.split = null
  if (n.group === 'finished' && n.set === 'open') n.set = 'finished'
  const charts = chartsFor(n)
  if (!charts.includes(n.chart)) n.chart = TIME_DIMS.includes(n.group) ? 'line' : n.split ? 'stacked' : 'bar'
  if (!chartsFor(n).includes(n.chart)) n.chart = chartsFor(n)[0]
  return n
}

export const newSpec = (): ChartSpec => ({ measure: 'cards', set: 'open', group: 'assignee', split: null, bucket: 'week', chart: 'bar', filters: emptyFilters() })

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { v: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          role="radio"
          aria-checked={value === o.v}
          title={o.title}
          onClick={() => onChange(o.v)}
          className={clsx(
            'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm cursor-pointer',
            value === o.v ? 'border-accent bg-accent/10 font-medium text-accent' : 'border-line hover:bg-black/5 dark:hover:bg-white/5',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-muted">{label}</div>
      {children}
    </div>
  )
}

function Chips({ items, selected, onToggle }: { items: { id: string; name: string; color?: string | null }[]; selected: string[]; onToggle: (id: string) => void }) {
  if (!items.length) return null
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((i) => {
        const on = selected.includes(i.id)
        return (
          <button
            key={i.id}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(i.id)}
            className={clsx(
              'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs cursor-pointer',
              on ? 'border-accent bg-accent/10 text-accent' : 'border-line hover:bg-black/5 dark:hover:bg-white/5',
            )}
          >
            {i.color && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: i.color }} />}
            <span className="truncate">{i.name}</span>
          </button>
        )
      })}
    </div>
  )
}

export function Builder({
  boardId,
  period,
  initial,
  onSave,
  onClose,
  saving,
}: {
  boardId: string
  period: number
  initial?: Item
  onSave: (item: Item) => void
  onClose: () => void
  saving?: boolean
}) {
  const { t } = useTranslation()
  const b = useBoard(boardId)
  const [spec, setSpec] = useState<ChartSpec>(() => fixSpec({ ...newSpec(), ...initial?.spec, filters: { ...emptyFilters(), ...initial?.spec?.filters } }))
  const [title, setTitle] = useState(initial?.title ?? '')
  const [width, setWidth] = useState<Item['width']>(initial?.width ?? 'half')
  const set = (patch: Partial<ChartSpec>) =>
    setSpec((s) => {
      const next = { ...s, ...patch }
      // a new date grouping reads best as a line; leaving one, as bars
      if (patch.group && patch.group !== s.group) {
        const was = TIME_DIMS.includes(s.group)
        const is = TIME_DIMS.includes(patch.group)
        if (is && !was && !patch.chart) next.chart = next.split ? 'stacked' : 'line'
        if (!is && was && next.chart === 'line') next.chart = 'bar'
      }
      return fixSpec(next)
    })
  const toggle = <K extends keyof Filters>(k: K, id: Filters[K][number]) =>
    setSpec((s) => {
      const cur = s.filters[k] as (string | number)[]
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
      return { ...s, filters: { ...s.filters, [k]: next } }
    })
  const d = b.data
  const nFilters = Object.values(spec.filters).reduce((n, v) => n + v.length, 0)
  const groups = groupsFor(spec.measure)
  const charts = chartsFor(spec)
  const shownTitle = title.trim() || autoTitle(spec, t)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={initial ? t('analytics.editChart') : t('analytics.newChart')} wide>
      <form
        className="grid gap-5 p-5 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]"
        onSubmit={(e) => {
          e.preventDefault()
          onSave({ id: initial?.id ?? `c-${crypto.randomUUID().slice(0, 12)}`, width, title: title.trim() || undefined, spec })
        }}
      >
        <div className="space-y-4">
          <Row label={t('analytics.b.title')}>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={autoTitle(spec, t)} maxLength={80} />
          </Row>
          <Row label={t('analytics.b.measure')}>
            <select
              value={spec.measure}
              onChange={(e) => set({ measure: e.target.value as Measure })}
              className="h-9 w-full rounded-md border border-line bg-surface px-2 text-sm"
              data-testid="b-measure"
            >
              {MEASURES.map((m) => (
                <option key={m} value={m}>{t(`analytics.measureLong.${m}`)}</option>
              ))}
            </select>
          </Row>
          {(spec.measure === 'cards' || spec.measure === 'estimate') && (
            <Row label={t('analytics.b.set')}>
              <select
                value={spec.set}
                onChange={(e) => set({ set: e.target.value as CardSet })}
                className="h-9 w-full rounded-md border border-line bg-surface px-2 text-sm"
                data-testid="b-set"
              >
                {SETS.map((s) => (
                  <option key={s} value={s} disabled={s === 'open' && spec.group === 'finished'}>{t(`analytics.set.${s}`)}</option>
                ))}
              </select>
            </Row>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Row label={t('analytics.b.group')}>
              <select
                value={spec.group}
                onChange={(e) => set({ group: e.target.value as Dim })}
                className="h-9 w-full rounded-md border border-line bg-surface px-2 text-sm"
                data-testid="b-group"
              >
                {groups.map((g) => (
                  <option key={g} value={g}>{dimLabel(g, t)}</option>
                ))}
              </select>
            </Row>
            <Row label={t('analytics.b.split')}>
              <select
                value={spec.split ?? ''}
                onChange={(e) => set({ split: (e.target.value || null) as Dim | null })}
                className="h-9 w-full rounded-md border border-line bg-surface px-2 text-sm"
                data-testid="b-split"
              >
                <option value="">{t('analytics.b.noSplit')}</option>
                {groups
                  .filter((g) => !TIME_DIMS.includes(g) && g !== spec.group)
                  .map((g) => (
                    <option key={g} value={g}>{dimLabel(g, t)}</option>
                  ))}
              </select>
            </Row>
          </div>
          {TIME_DIMS.includes(spec.group) && (
            <Row label={t('analytics.b.bucket')}>
              <Seg label={t('analytics.b.bucket')} value={spec.bucket} onChange={(v) => set({ bucket: v })} options={BUCKETS.map((v) => ({ v, label: t(`analytics.bucket.${v}`) }))} />
            </Row>
          )}
          <Row label={t('analytics.b.chart')}>
            <Seg
              label={t('analytics.b.chart')}
              value={spec.chart}
              onChange={(v) => set({ chart: v })}
              options={CHARTS.filter((c) => charts.includes(c.type)).map((c) => ({ v: c.type, label: <>{c.icon}<span className="sr-only sm:not-sr-only">{t(`analytics.chart.${c.type}`)}</span></>, title: t(`analytics.chart.${c.type}`) }))}
            />
          </Row>
          <Row label={t('analytics.b.width')}>
            <Seg label={t('analytics.b.width')} value={width} onChange={setWidth} options={[{ v: 'half', label: t('analytics.half') }, { v: 'full', label: t('analytics.full') }]} />
          </Row>
          <details className="rounded-md border border-line p-3" open={nFilters > 0}>
            <summary className="cursor-pointer text-sm font-medium">
              {t('analytics.b.filters')}
              {nFilters > 0 && ` (${nFilters})`}
            </summary>
            <div className="mt-3 space-y-3">
              <p className="text-xs text-muted">{t('analytics.b.filtersHint')}</p>
              {d && (
                <>
                  <Row label={t('analytics.dim.column')}>
                    <Chips items={d.lists.map((l) => ({ id: l.id, name: l.name, color: l.color }))} selected={spec.filters.columns} onToggle={(id) => toggle('columns', id)} />
                  </Row>
                  {d.statuses.length > 0 && (
                    <Row label={t('analytics.dim.status')}>
                      <Chips items={d.statuses.map((s) => ({ id: s.id, name: s.name, color: s.color }))} selected={spec.filters.statuses} onToggle={(id) => toggle('statuses', id)} />
                    </Row>
                  )}
                  {d.labels.length > 0 && (
                    <Row label={t('analytics.dim.label')}>
                      <Chips items={d.labels.map((l) => ({ id: l.id, name: l.name, color: l.color }))} selected={spec.filters.labels} onToggle={(id) => toggle('labels', id)} />
                    </Row>
                  )}
                  <Row label={t('analytics.dim.assignee')}>
                    <Chips items={d.members.map((m) => ({ id: m.user_id, name: m.display_name || m.username }))} selected={spec.filters.assignees} onToggle={(id) => toggle('assignees', id)} />
                  </Row>
                  <Row label={t('analytics.dim.priority')}>
                    <Chips
                      items={[3, 2, 1, 0].map((p) => ({ id: String(p), name: p ? '★'.repeat(p) : t('analytics.noPriority') }))}
                      selected={spec.filters.priorities.map(String)}
                      onToggle={(id) => toggle('priorities', Number(id))}
                    />
                  </Row>
                </>
              )}
              {nFilters > 0 && (
                <Button type="button" size="sm" variant="ghost" onClick={() => setSpec((s) => ({ ...s, filters: emptyFilters() }))}>
                  {t('analytics.b.clearFilters')}
                </Button>
              )}
            </div>
          </details>
        </div>
        {/* the chart colours live under .viz; the dialog renders outside the Analytics view */}
        <div className="viz min-w-0 space-y-3">
          <div className="text-xs font-medium text-muted">{t('analytics.b.preview')}</div>
          <Card title={shownTitle}>
            <CustomChart boardId={boardId} spec={spec} period={period} />
          </Card>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={saving} data-testid="b-save">
              {initial ? t('common.save') : t('analytics.addChart')}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
