/**
 * A short list with a search box above it, for choosing people or labels in a popover. Typing narrows the list,
 * ↑ ↓ move through it and Enter picks the highlighted row (the first match, until you move).
 */
import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Input } from './ui'

export function PickList<T>({
  items,
  keyOf,
  textOf,
  row,
  onPick,
  selected,
  placeholder,
  empty,
  className,
}: {
  items: T[]
  keyOf: (item: T) => string
  /** what typing is matched against (a person: name and username) */
  textOf: (item: T) => string
  row: (item: T, active: boolean) => ReactNode
  onPick: (item: T) => void
  selected?: (item: T) => boolean
  placeholder: string
  empty: string
  className?: string
}) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const term = q.trim().toLowerCase()
  const shown = useMemo(() => (term ? items.filter((i) => textOf(i).toLowerCase().includes(term)) : items), [items, term, textOf])
  const cur = Math.min(at, Math.max(0, shown.length - 1))
  // keep the highlighted row in view while moving with the arrow keys
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [cur, shown])
  return (
    <div className={clsx('space-y-1.5', className)}>
      <Input
        value={q}
        onChange={(e) => {
          setQ(e.target.value)
          setAt(0)
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-8"
        autoComplete="off"
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setAt(Math.min(cur + 1, shown.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setAt(Math.max(cur - 1, 0))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            if (shown[cur]) onPick(shown[cur])
          }
        }}
      />
      <div ref={listRef} className="max-h-56 space-y-0.5 overflow-y-auto" role="listbox" aria-label={placeholder}>
        {shown.length === 0 && <p className="px-2 py-2 text-xs text-muted">{empty}</p>}
        {shown.map((item, i) => (
          <button
            key={keyOf(item)}
            type="button"
            role="option"
            aria-selected={selected?.(item) ?? false}
            data-active={term ? i === cur : undefined}
            onClick={() => onPick(item)}
            onMouseMove={() => at !== i && setAt(i)}
            className={clsx('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left cursor-pointer', term && i === cur ? 'bg-black/5 dark:bg-white/10' : 'hover:bg-black/5 dark:hover:bg-white/10')}
          >
            {row(item, term ? i === cur : false)}
          </button>
        ))}
      </div>
    </div>
  )
}
