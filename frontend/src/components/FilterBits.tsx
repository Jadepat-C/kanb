/** The small pieces the filter popovers are made of (board filters, the all-boards calendar). */
import clsx from 'clsx'
import type { ReactNode } from 'react'

export function FilterGroup({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs font-medium text-muted">
        <span>{title}</span>
        {action}
      </div>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  )
}

/** A pill: on or off. */
export function Chip({ active, onClick, children, title }: { active: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={clsx(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs cursor-pointer',
        active ? 'border-accent bg-accent/10 font-medium text-accent dark:text-[#a9bdf5]' : 'border-line text-muted hover:bg-black/5 dark:hover:bg-white/5',
      )}
    >
      {children}
    </button>
  )
}

/** Two or three pills side by side where exactly one is on (e.g. Or / And). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string; title?: string }[]
  label: string
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex overflow-hidden rounded-full border border-line text-[11px] font-normal">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx('cursor-pointer px-2 py-0.5', value === o.value ? 'bg-accent/10 font-medium text-accent dark:text-[#a9bdf5]' : 'text-muted hover:bg-black/5 dark:hover:bg-white/5')}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
