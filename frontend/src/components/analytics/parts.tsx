/** Building blocks shared by the Analytics charts: hand-drawn SVG, one hue per series from --series-1..8. */
import clsx from 'clsx'
import { AlertTriangle } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

export const days = (d: number | null) => (d == null ? '—' : d < 1 ? `${Math.round(d * 24)}h` : `${d < 10 ? d.toFixed(1) : Math.round(d)}d`)

export function Empty() {
  const { t } = useTranslation()
  return <p className="py-6 text-center text-sm text-muted">{t('analytics.nothing')}</p>
}

export function Card({ title, hint, actions, children, testId }: { title: ReactNode; hint?: string; actions?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="h-full min-w-0 rounded-xl border border-line bg-surface p-4" data-testid={testId}>
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-semibold">{title}</h3>
        {actions}
      </div>
      {hint && <p className="mb-3 mt-0.5 text-xs text-muted">{hint}</p>}
      {!hint && <div className="mb-3" />}
      {children}
    </section>
  )
}

export function Tile({
  label,
  value,
  sub,
  status,
  icon,
}: {
  label: string
  value: ReactNode
  sub?: string
  status?: 'warning' | 'critical'
  icon?: ReactNode
}) {
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2.5">
      <div className="flex items-center gap-1 text-xs text-muted">
        {icon}
        {label}
      </div>
      <div className="mt-0.5 flex items-center gap-1.5 text-2xl font-semibold">
        {value}
        {/* a status color never works alone: icon + the label above */}
        {status && (
          <AlertTriangle size={16} style={{ color: status === 'critical' ? 'var(--status-critical)' : 'var(--status-warning)' }} />
        )}
      </div>
      {sub && <div className="text-xs text-muted">{sub}</div>}
    </div>
  )
}

/** Hover readout shared by the charts: positioned over the chart, text only (labels via textContent through React). */
export function Tip({ x, children }: { x: number; children: ReactNode }) {
  return (
    <div
      className="pointer-events-none absolute top-0 z-10 min-w-36 -translate-x-1/2 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs shadow-lg"
      style={{ left: `clamp(70px, ${x}%, calc(100% - 70px))` }}
    >
      {children}
    </div>
  )
}

export function Key({ color, line }: { color: string; line?: boolean }) {
  return (
    <span className={clsx('inline-block shrink-0', line ? 'h-0.5 w-3 rounded' : 'h-2.5 w-2.5 rounded-sm')} style={{ background: color }} />
  )
}

export function NumbersTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  const { t } = useTranslation()
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer text-muted">{t('analytics.showNumbers')}</summary>
      <div className="mt-1 max-h-56 overflow-auto">
        <table className="w-full tabular-nums">
          <thead className="text-left text-muted">
            <tr>
              {head.map((h) => (
                <th key={h} className="px-1 py-0.5 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-line">
                {r.map((c, j) => (
                  <td key={j} className="px-1 py-0.5">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export const W = 600

export const H = 200

export const PAD = { l: 30, r: 8, t: 10, b: 22 }

export function niceMax(v: number) {
  if (v <= 4) return Math.max(v, 1)
  const p = 10 ** Math.floor(Math.log10(v))
  const m = [1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10
  return m * p
}

export function Axis({ max, fmt }: { max: number; fmt?: (v: number) => string }) {
  const ticks = [0, max / 2, max]
  return (
    <>
      {ticks.map((v) => {
        const y = PAD.t + (H - PAD.t - PAD.b) * (1 - v / max)
        return (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} stroke={v === 0 ? 'var(--viz-axis)' : 'var(--viz-grid)'} strokeWidth={1} />
            <text x={PAD.l - 6} y={y + 3} textAnchor="end" fontSize={10} fill="var(--muted)" className="tabular-nums">
              {fmt ? fmt(v) : Number.isInteger(v) ? v : v.toFixed(1)}
            </text>
          </g>
        )
      })}
    </>
  )
}

export function Legend({ items }: { items: { name: string; color: string }[] }) {
  return (
    <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
      {items.map((i) => (
        <span key={i.name} className="flex items-center gap-1.5">
          <Key color={i.color} /> {i.name}
        </span>
      ))}
    </div>
  )
}

export const SERIES = 8

/** Horizontal bars, one hue; an item's own colour (label, status) is a dot beside its name, never the bar. */
export function Bars({ rows, fmt = String }: { rows: { key: string; label: string; value: number; dot?: string; note?: string; limit?: number | null }[]; fmt?: (v: number) => string }) {
  const { t } = useTranslation()
  const max = Math.max(1, ...rows.map((r) => Math.max(r.value, r.limit ?? 0)))
  if (rows.length === 0) return <Empty />
  return (
    <ul className="space-y-2">
      {rows.map((r) => {
        const over = r.limit != null && r.limit > 0 && r.value > r.limit
        return (
          <li key={r.key} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-2 text-sm" title={`${r.label}: ${fmt(r.value)}`}>
            <span className="flex min-w-0 items-center gap-1.5">
              {r.dot && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.dot }} />}
              <span className="truncate">{r.label}</span>
            </span>
            <span className="relative h-3">
              {r.value > 0 && (
                <span
                  className="absolute inset-y-0 left-0 rounded-r"
                  style={{ width: `${(r.value / max) * 100}%`, background: over ? 'var(--status-critical)' : 'var(--series-1)' }}
                />
              )}
              {r.limit != null && r.limit > 0 && (
                <span
                  className="absolute -inset-y-0.5 w-0.5 bg-[var(--text)]"
                  style={{ left: `${(r.limit / max) * 100}%` }}
                  title={t('analytics.limit', { n: r.limit })}
                />
              )}
            </span>
            <span className="flex items-center gap-1 whitespace-nowrap text-xs tabular-nums">
              <span className="font-semibold">{fmt(r.value)}</span>
              {r.limit != null && r.limit > 0 && <span className="text-muted">/ {r.limit}</span>}
              {over && (
                <span className="flex items-center gap-0.5 text-[var(--text)]">
                  <AlertTriangle size={12} style={{ color: 'var(--status-critical)' }} /> {t('analytics.overLimit')}
                </span>
              )}
              {r.note && <span className="text-muted">· {r.note}</span>}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// General charts (used by the newer built-in charts and by custom charts)

/** One series of a chart: its colour follows the entity (a fixed slot), never its rank. */
export interface Series {
  key: string
  name: string
  color: string
  values: number[]
}

export const seriesColor = (i: number) => `var(--series-${Math.min(i, SERIES - 1) + 1})`

/** Rounded-top bar from the baseline (4px corner, never taller than the bar). */
function barPath(x: number, top: number, w: number, base: number, round = true) {
  const h = base - top
  if (h <= 0) return ''
  const r = round ? Math.min(4, w / 2, h) : 0
  return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z`
}

function XLabels({ x, at, every }: { x: string[]; at: (i: number) => number; every: number }) {
  return (
    <>
      {x.map((label, i) =>
        i % every === 0 ? (
          <text key={i} x={at(i)} y={H - 6} textAnchor="middle" fontSize={10} fill="var(--muted)">
            <title>{label}</title>
            {label.length > 12 ? label.slice(0, 11) + '…' : label}
          </text>
        ) : null,
      )}
    </>
  )
}

/** Vertical columns: grouped side by side, or stacked (bottom-up in series order, 2px surface gap between segments).
 *  `pointColors` recolours single-series columns one by one (e.g. "overdue" in the status colour). */
export function VColumns({
  x,
  series,
  stacked,
  fmt = String,
  label,
  pointColors,
  onPick,
}: {
  x: string[]
  series: Series[]
  stacked?: boolean
  fmt?: (v: number) => string
  label: string
  pointColors?: (string | undefined)[]
  onPick?: (i: number) => void
}) {
  const { t } = useTranslation()
  const [hover, setHover] = useState<number | null>(null)
  if (x.length === 0 || series.length === 0) return <Empty />
  const totals = x.map((_, i) => series.reduce((n, s) => n + (s.values[i] || 0), 0))
  const max = niceMax(Math.max(1e-9, ...(stacked ? totals : series.flatMap((s) => s.values))))
  const band = (W - PAD.l - PAD.r) / x.length
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max)
  const n = stacked ? 1 : series.length
  const bar = Math.max(1, Math.min(stacked ? 28 : 14, (band - 4) / n - (n > 1 ? 2 : 0)))
  const every = Math.ceil(x.length / 7)
  const cx = (i: number) => PAD.l + band * i + band / 2
  return (
    <div>
      {series.length > 1 && <Legend items={series} />}
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={label}>
          <Axis max={max} fmt={fmt === String ? undefined : fmt} />
          {x.map((_, i) => {
            const dim = hover != null && hover !== i ? 0.55 : 1
            if (stacked) {
              let acc = 0
              const top = series.reduce((last, s, j) => (s.values[i] ? j : last), -1)
              return (
                <g key={i} opacity={dim}>
                  {series.map((s, j) => {
                    const v = s.values[i] || 0
                    if (!v) return null
                    const base = y(acc)
                    acc += v
                    const tp = y(acc)
                    return (
                      <path
                        key={s.key}
                        d={barPath(cx(i) - bar / 2, tp, bar, base, j === top)}
                        fill={s.color}
                        stroke="var(--surface)"
                        strokeWidth={j === 0 ? 0 : 1}
                      />
                    )
                  })}
                </g>
              )
            }
            return (
              <g key={i} opacity={dim}>
                {series.map((s, j) => {
                  const v = s.values[i] || 0
                  if (!v) return null
                  const left = cx(i) - (n * bar + (n - 1) * 2) / 2 + j * (bar + 2)
                  return <path key={s.key} d={barPath(left, y(v), bar, y(0))} fill={(n === 1 && pointColors?.[i]) || s.color} />
                })}
              </g>
            )
          })}
          <XLabels x={x} at={cx} every={every} />
          {x.map((lab, i) => (
            <rect
              key={i}
              x={PAD.l + band * i}
              y={PAD.t}
              width={band}
              height={H - PAD.t - PAD.b}
              fill="transparent"
              tabIndex={0}
              className={onPick ? 'cursor-pointer' : undefined}
              aria-label={`${lab}: ${series.map((s) => `${s.name} ${fmt(s.values[i] || 0)}`).join(', ')}`}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              onClick={onPick ? () => onPick(i) : undefined}
            />
          ))}
        </svg>
        {hover != null && (
          <Tip x={(cx(hover) / W) * 100}>
            <div className="mb-1 text-muted">{x[hover]}</div>
            {[...series].reverse().map((s) => (
              <div key={s.key} className="flex items-center gap-2">
                <Key color={(series.length === 1 && pointColors?.[hover]) || s.color} />
                <span className="font-semibold tabular-nums">{fmt(s.values[hover] || 0)}</span>
                {series.length > 1 && <span className="truncate text-muted">{s.name}</span>}
              </div>
            ))}
            {stacked && series.length > 1 && (
              <div className="mt-1 border-t border-line pt-1 text-muted">
                {t('analytics.total')} <span className="font-semibold tabular-nums text-[var(--text)]">{fmt(totals[hover])}</span>
              </div>
            )}
          </Tip>
        )}
      </div>
      <NumbersTable
        head={['', ...series.map((s) => s.name), ...(stacked && series.length > 1 ? [t('analytics.total')] : [])]}
        rows={x.map((lab, i) => [lab, ...series.map((s) => fmt(s.values[i] || 0)), ...(stacked && series.length > 1 ? [fmt(totals[i])] : [])])}
      />
    </div>
  )
}

/** Lines over time: 2px lines, a crosshair and a readout on hover; a lone point shows as a dot. */
export function Lines({ x, series, fmt = String, label, dashed }: { x: string[]; series: Series[]; fmt?: (v: number) => string; label: string; dashed?: Set<string> }) {
  const [hover, setHover] = useState<number | null>(null)
  const ref = useRef<SVGSVGElement>(null)
  if (x.length === 0 || series.length === 0) return <Empty />
  const max = niceMax(Math.max(1e-9, ...series.flatMap((s) => s.values)))
  const px = (i: number) => (x.length === 1 ? (W + PAD.l - PAD.r) / 2 : PAD.l + ((W - PAD.l - PAD.r) * i) / (x.length - 1))
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max)
  const every = Math.ceil(x.length / 7)
  const move = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const vx = ((e.clientX - r.left) / r.width) * W
    const i = x.length === 1 ? 0 : Math.round(((vx - PAD.l) / (W - PAD.l - PAD.r)) * (x.length - 1))
    setHover(Math.max(0, Math.min(x.length - 1, i)))
  }
  return (
    <div>
      {series.length > 1 && <Legend items={series} />}
      <div className="relative">
        <svg
          ref={ref}
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full touch-pan-y"
          role="img"
          aria-label={label}
          onPointerMove={move}
          onPointerDown={move}
          onPointerLeave={() => setHover(null)}
        >
          <Axis max={max} fmt={fmt === String ? undefined : fmt} />
          {series.map((s) =>
            x.length === 1 ? (
              <circle key={s.key} cx={px(0)} cy={y(s.values[0] || 0)} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
            ) : (
              <polyline
                key={s.key}
                points={x.map((_, i) => `${px(i)},${y(s.values[i] || 0)}`).join(' ')}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={dashed?.has(s.key) ? '5 4' : undefined}
              />
            ),
          )}
          <XLabels x={x} at={px} every={every} />
          {hover != null && (
            <>
              <line x1={px(hover)} x2={px(hover)} y1={PAD.t} y2={H - PAD.b} stroke="var(--muted)" strokeWidth={1} />
              {series.map((s) => (
                <circle key={s.key} cx={px(hover)} cy={y(s.values[hover] || 0)} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
              ))}
            </>
          )}
        </svg>
        {hover != null && (
          <Tip x={(px(hover) / W) * 100}>
            <div className="mb-1 text-muted">{x[hover]}</div>
            {series.map((s) => (
              <div key={s.key} className="flex items-center gap-2">
                <Key color={s.color} line />
                <span className="font-semibold tabular-nums">{fmt(s.values[hover] || 0)}</span>
                {series.length > 1 && <span className="truncate text-muted">{s.name}</span>}
              </div>
            ))}
          </Tip>
        )}
      </div>
      <NumbersTable head={['', ...series.map((s) => s.name)]} rows={x.map((lab, i) => [lab, ...series.map((s) => fmt(s.values[i] || 0))])} />
    </div>
  )
}

/** Part of a whole: a ring with a 2px surface gap between slices, the total in the middle, and a legend with shares. */
export function Donut({ items, fmt = String, label }: { items: { key: string; name: string; color: string; value: number }[]; fmt?: (v: number) => string; label: string }) {
  const { t } = useTranslation()
  const [hover, setHover] = useState<string | null>(null)
  const shown = items.filter((i) => i.value > 0)
  const total = shown.reduce((n, i) => n + i.value, 0)
  if (!total) return <Empty />
  const R = 80
  const r = 52
  const angles = shown.reduce<number[]>((acc, s) => [...acc, acc[acc.length - 1] + (s.value / total) * Math.PI * 2], [-Math.PI / 2])
  const arc = (from: number, to: number) => {
    const large = to - from > Math.PI ? 1 : 0
    const p = (ang: number, rad: number) => `${100 + rad * Math.cos(ang)},${100 + rad * Math.sin(ang)}`
    if (to - from >= Math.PI * 2 - 1e-6) return `M${p(0, R)} A${R},${R} 0 1 1 ${p(Math.PI, R)} A${R},${R} 0 1 1 ${p(0, R)} M${p(0, r)} A${r},${r} 0 1 0 ${p(Math.PI, r)} A${r},${r} 0 1 0 ${p(0, r)} Z`
    return `M${p(from, R)} A${R},${R} 0 ${large} 1 ${p(to, R)} L${p(to, r)} A${r},${r} 0 ${large} 0 ${p(from, r)} Z`
  }
  const hovered = shown.find((s) => s.key === hover)
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
      <svg viewBox="0 0 200 200" className="w-40 shrink-0" role="img" aria-label={label}>
        {shown.map((s, i) => {
          return (
            <path
              key={s.key}
              d={arc(angles[i], angles[i + 1])}
              fill={s.color}
              stroke="var(--surface)"
              strokeWidth={2}
              opacity={hover == null || hover === s.key ? 1 : 0.55}
              tabIndex={0}
              aria-label={`${s.name}: ${fmt(s.value)}`}
              onPointerEnter={() => setHover(s.key)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(s.key)}
              onBlur={() => setHover(null)}
            />
          )
        })}
        <text x={100} y={98} textAnchor="middle" fontSize={22} fontWeight={600} fill="var(--text)" className="tabular-nums">
          {fmt(hovered ? hovered.value : total)}
        </text>
        <text x={100} y={118} textAnchor="middle" fontSize={11} fill="var(--muted)">
          {hovered ? `${Math.round((hovered.value / total) * 100)}%` : t('analytics.total')}
        </text>
      </svg>
      <ul className="w-full min-w-0 flex-1 space-y-1 text-sm">
        {shown.map((s) => (
          <li
            key={s.key}
            className={clsx('flex items-center gap-2 rounded px-1', hover === s.key && 'bg-black/5 dark:bg-white/5')}
            onPointerEnter={() => setHover(s.key)}
            onPointerLeave={() => setHover(null)}
          >
            <Key color={s.color} />
            <span className="min-w-0 flex-1 truncate">{s.name}</span>
            <span className="whitespace-nowrap text-xs tabular-nums">
              <span className="font-semibold">{fmt(s.value)}</span> <span className="text-muted">{Math.round((s.value / total) * 100)}%</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Horizontal stacked bars: one row per category, segments per series, total at the end. */
export function HStacked({ rows, series, fmt = String }: { rows: string[]; series: Series[]; fmt?: (v: number) => string }) {
  const { t } = useTranslation()
  const [hover, setHover] = useState<number | null>(null)
  if (rows.length === 0 || series.length === 0) return <Empty />
  const totals = rows.map((_, i) => series.reduce((n, s) => n + (s.values[i] || 0), 0))
  const max = Math.max(1e-9, ...totals)
  return (
    <div>
      <Legend items={series} />
      <ul className="space-y-2">
        {rows.map((label, i) => (
          <li
            key={i}
            className="relative grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-2 text-sm"
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(null)}
          >
            <span className="truncate" title={label}>
              {label}
            </span>
            <span className="flex h-3 overflow-hidden rounded-r" style={{ width: `${(totals[i] / max) * 100}%` }}>
              {series.map((s, j) =>
                s.values[i] ? (
                  <span
                    key={s.key}
                    className={clsx('h-full', j > 0 && 'border-l-2 border-[var(--surface)]')}
                    style={{ width: `${(s.values[i] / totals[i]) * 100}%`, background: s.color }}
                  />
                ) : null,
              )}
            </span>
            <span className="whitespace-nowrap text-xs font-semibold tabular-nums">{fmt(totals[i])}</span>
            {hover === i && (
              <div className="pointer-events-none absolute left-1/2 top-5 z-10 min-w-36 -translate-x-1/2 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs shadow-lg">
                <div className="mb-1 text-muted">{label}</div>
                {[...series].reverse().map((s) => (
                  <div key={s.key} className="flex items-center gap-2">
                    <Key color={s.color} />
                    <span className="font-semibold tabular-nums">{fmt(s.values[i] || 0)}</span>
                    <span className="truncate text-muted">{s.name}</span>
                  </div>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      <NumbersTable
        head={['', ...series.map((s) => s.name), t('analytics.total')]}
        rows={rows.map((lab, i) => [lab, ...series.map((s) => fmt(s.values[i] || 0)), fmt(totals[i])])}
      />
    </div>
  )
}

/** Folds series past the 8 colour slots: the 7 biggest stay (kept in their stable order, so colours follow the
 *  entity), the rest add up into "Other". `avg` folds averages weighted by `weights`. */
export function foldSeries(all: { key: string; name: string; values: number[]; weights?: number[] }[], otherName: string, avg = false): Series[] {
  const total = (v: number[]) => v.reduce((a, b) => a + b, 0)
  let keep = all
  let rest: typeof all = []
  if (all.length > SERIES) {
    const big = new Set([...all].sort((a, b) => total(b.values) - total(a.values)).slice(0, SERIES - 1).map((s) => s.key))
    keep = all.filter((s) => big.has(s.key))
    rest = all.filter((s) => !big.has(s.key))
  }
  const out: Series[] = keep.map((s, i) => ({ key: s.key, name: s.name, values: s.values, color: seriesColor(i) }))
  if (rest.length) {
    const len = all[0].values.length
    const values = Array.from({ length: len }, (_, i) => {
      if (!avg) return rest.reduce((n, s) => n + (s.values[i] || 0), 0)
      const w = rest.reduce((n, s) => n + (s.weights?.[i] || 0), 0)
      return w ? rest.reduce((n, s) => n + (s.values[i] || 0) * (s.weights?.[i] || 0), 0) / w : 0
    })
    out.push({ key: '__other', name: otherName, values, color: seriesColor(SERIES - 1) })
  }
  return out
}
