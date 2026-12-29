import { Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Member } from '../lib/types'
import { avatarUrl } from '../lib/user'
import { Chip } from './FilterBits'
import { Avatar, Input } from './ui'

export type PeopleRole = 'any' | 'assignee' | 'owner'

const MAX_RECENT = 5
const key = (boardId: string) => `kanb:recent-people:${boardId}`

function loadRecent(boardId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(boardId)) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT) : []
  } catch {
    return []
  }
}

/**
 * "Whose cards" search: find board members by name or username and filter to the cards they're
 * assigned to, own, or either (`role`). The last 5 people picked on this board are offered again before you type.
 */
export function PeopleFilter({
  boardId,
  members,
  selected,
  onChange,
  role,
  onRole,
}: {
  boardId: string
  members: Member[]
  selected: string[]
  onChange: (ids: string[]) => void
  role: PeopleRole
  onRole: (r: PeopleRole) => void
}) {
  const { t } = useTranslation()
  const [q, setQ] = useState('')
  const [focus, setFocus] = useState(false)
  const [recent, setRecent] = useState(() => loadRecent(boardId))
  const byId = useMemo(() => new Map(members.map((m) => [m.user_id, m])), [members])

  const remember = (id: string) => {
    const next = [id, ...recent.filter((x) => x !== id)].slice(0, MAX_RECENT)
    setRecent(next)
    try {
      localStorage.setItem(key(boardId), JSON.stringify(next))
    } catch {
      // private mode / full storage: the filter still works, it just isn't remembered
    }
  }
  const toggle = (id: string) => {
    if (selected.includes(id)) onChange(selected.filter((x) => x !== id))
    else {
      onChange([...selected, id])
      remember(id)
    }
  }

  const term = q.trim().toLowerCase().replace(/^@/, '')
  // people who left the board drop out of the remembered list
  const rows = term
    ? members.filter((m) => `${m.display_name} ${m.username}`.toLowerCase().includes(term)).slice(0, 8)
    : recent.map((id) => byId.get(id)).filter((m): m is Member => !!m)
  const showList = (focus || !!term) && rows.length > 0

  return (
    <div className="w-full space-y-1.5" data-testid="people-filter">
      <div className="flex flex-wrap gap-1" role="group" aria-label={t('filter.whose')}>
        {(['any', 'assignee', 'owner'] as PeopleRole[]).map((r) => (
          <Chip key={r} active={role === r} onClick={() => onRole(r)}>
            {t(`filter.role_${r}`)}
          </Chip>
        ))}
      </div>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {selected.map((id) => {
            const m = byId.get(id)
            if (!m) return null
            return (
              <span key={id} className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent/10 py-0.5 pl-1 pr-1.5 text-xs font-medium text-accent dark:text-[#a9bdf5]">
                <Avatar name={m.display_name} color={m.avatar_color} src={avatarUrl(m.avatar_id)} size={16} tip={false} />
                {m.display_name}
                <button type="button" onClick={() => toggle(id)} aria-label={t('filter.removePerson', { name: m.display_name })} className="cursor-pointer rounded-full hover:bg-black/10 dark:hover:bg-white/10">
                  <X size={12} />
                </button>
              </span>
            )
          })}
        </div>
      )}
      <div className="relative">
        <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && rows[0]) {
              e.preventDefault()
              toggle(rows[0].user_id)
              setQ('')
            }
            if (e.key === 'Escape' && q) {
              e.stopPropagation() // clear the box first, don't close the popover
              setQ('')
            }
          }}
          placeholder={t('filter.findPerson')}
          aria-label={t('filter.findPerson')}
          className="h-8 pl-8 text-xs"
          autoComplete="off"
        />
      </div>
      {showList && (
        // onMouseDown keeps the box focused until the click lands
        <div onMouseDown={(e) => e.preventDefault()} className="max-h-48 overflow-y-auto rounded-md border border-line p-1" data-testid="people-results">
          {!term && <div className="px-2 py-1 text-xs text-muted">{t('filter.recentPeople')}</div>}
          {rows.map((m) => {
            const on = selected.includes(m.user_id)
            return (
              <button
                key={m.user_id}
                type="button"
                onClick={() => {
                  toggle(m.user_id)
                  setQ('')
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-surface-2"
              >
                <Avatar name={m.display_name} color={m.avatar_color} src={avatarUrl(m.avatar_id)} size={20} tip={false} />
                <span className="min-w-0 flex-1 truncate">{m.display_name}</span>
                <span className="max-w-[6rem] shrink-0 truncate text-xs text-muted">@{m.username}</span>
                {on && <span className="text-xs text-accent">✓</span>}
              </button>
            )
          })}
        </div>
      )}
      {term && rows.length === 0 && <div className="px-1 text-xs text-muted">{t('filter.noPeople')}</div>}
      <div className="px-1 text-[11px] text-muted">{t(`filter.peopleHint_${role}`)}</div>
    </div>
  )
}
