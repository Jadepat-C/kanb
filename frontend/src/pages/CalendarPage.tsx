import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, LayoutGrid, Plus, SlidersHorizontal, User, X, CalendarPlus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, Link } from 'react-router'
import { Calendar, type CalItem } from '../components/Calendar'
import { CardContextMenu } from '../components/CardMenu'
import { ContextMenu, CTX, MItem } from '../components/menu'
import { NewCardDialog, type NewCardPreset } from '../components/NewCardDialog'
import { Chip, FilterGroup, Segmented } from '../components/FilterBits'
import { PeopleFilter, type PeopleRole } from '../components/PeopleFilter'
import { PickList } from '../components/PickList'
import { toastError } from '../components/toast'
import { Button, Popover } from '../components/ui'
import { api } from '../lib/api'
import { useMe } from '../lib/auth'
import { useSavedState } from '../lib/savedState'
import type { BoardDetail, BoardListItem, Member } from '../lib/types'

interface Item {
  id: string
  board_id: string
  board_name: string
  board_color: string
  list_name: string
  number: number
  title: string
  due_at: string
  priority: number
  status_name: string | null
  status_color: string | null
  assignee_ids: string[]
  can_edit: boolean
  done: boolean
  start_at: string | null
  assignee_names: string[]
  labels: { name: string; color: string }[]
  excerpt: string
  owner_id: string | null
  is_member: boolean
  people: Omit<Member, 'role_id'>[]
}

/** What the calendar is narrowed to. Kept for the session (per person), so it survives opening a card and coming back. */
interface CalFilters {
  boards: string[] // board ids; empty = every board
  memberOnly: boolean // only boards I'm a member of (super admins otherwise see them all)
  mine: boolean // assigned to me
  people: string[]
  role: PeopleRole
  labels: string[] // label names (boards have their own labels, so the name is what they share)
  labelMode: 'or' | 'and'
  statuses: string[] // status names; '' = no status
  priorities: number[] // 0 = none; empty = any
}
const NO_FILTERS: CalFilters = { boards: [], memberOnly: false, mine: false, people: [], role: 'any', labels: [], labelMode: 'or', statuses: [], priorities: [] }
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
function isCalFilters(v: unknown): v is CalFilters {
  const f = v as Partial<CalFilters> | null
  return (
    !!f &&
    typeof f === 'object' &&
    isStrings(f.boards) &&
    typeof f.memberOnly === 'boolean' &&
    typeof f.mine === 'boolean' &&
    isStrings(f.people) &&
    (f.role === 'any' || f.role === 'assignee' || f.role === 'owner') &&
    isStrings(f.labels) &&
    (f.labelMode === 'or' || f.labelMode === 'and') &&
    isStrings(f.statuses) &&
    Array.isArray(f.priorities) &&
    f.priorities.every((x) => typeof x === 'number')
  )
}
const toggled = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])

/** Every card with a due date, across all boards you can see. */
export function CalendarPage() {
  const { t } = useTranslation()
  const { data: me } = useMe()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [range, setRange] = useState<{ from: string; to: string } | null>(null)
  const [f, setF] = useSavedState<CalFilters>(`kanb:calendar-filters:${me?.id ?? ''}`, NO_FILTERS, isCalFilters)
  const [newCard, setNewCard] = useState<NewCardPreset | null>(null)
  const onRange = useCallback((from: Date, to: Date) => setRange({ from: from.toISOString(), to: to.toISOString() }), [])

  const boards = useQuery({ queryKey: ['boards'], queryFn: () => api.get<BoardListItem[]>('/boards') })
  // a saved board that has since been archived or deleted just drops out
  const boardIds = useMemo(() => f.boards.filter((id) => !boards.data || boards.data.some((b) => b.id === id)), [f.boards, boards.data])
  const q = useQuery({
    queryKey: ['calendar', range?.from, range?.to],
    queryFn: () => api.get<Item[]>(`/calendar?from=${encodeURIComponent(range!.from)}&to=${encodeURIComponent(range!.to)}`),
    enabled: !!range,
    placeholderData: keepPreviousData,
  })
  const move = useMutation({
    mutationFn: (p: { id: string; due: string | null }) => api.patch(`/cards/${p.id}`, { due_at: p.due }),
    onError: toastError,
    onSettled: () => qc.invalidateQueries({ queryKey: ['calendar'] }),
  })

  const raw = q.data
  // with boards chosen, the filters offer what those boards have (their members, labels and statuses), so the choices
  // follow the boards; with none chosen, what the cards in view have
  const chosen = useQueries({
    queries: boardIds.map((id) => ({ queryKey: ['board', id], queryFn: () => api.get<BoardDetail>(`/boards/${id}`), staleTime: 30_000 })),
  })
  const chosenReady = boardIds.length > 0 && chosen.every((c) => !!c.data)
  const chosenStamp = chosen.map((c) => c.dataUpdatedAt).join(',')
  const options = useMemo(() => {
    const people = new Map<string, Member>()
    const labels = new Map<string, string>()
    const statuses = new Map<string, string>()
    for (const i of raw ?? []) {
      if (boardIds.length && !boardIds.includes(i.board_id)) continue
      for (const p of i.people) people.set(p.user_id, { ...p, role_id: '' })
      for (const l of i.labels) labels.set(l.name, l.color)
      statuses.set(i.status_name ?? '', i.status_color ?? '#d4d4d8')
    }
    if (boardIds.length) {
      for (const c of chosen) {
        for (const m of c.data?.members ?? []) people.set(m.user_id, { ...m, role_id: '' })
        for (const l of c.data?.labels ?? []) labels.set(l.name, l.color)
        for (const s of c.data?.statuses ?? []) statuses.set(s.name, s.color)
      }
      if (chosenReady) statuses.set('', '#d4d4d8')
    }
    return { people: [...people.values()].sort((a, b) => a.display_name.localeCompare(b.display_name)), labels, statuses }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, boardIds, chosenStamp, chosenReady])
  // a choice the chosen boards don't have would quietly hide everything: drop it when the boards change
  useEffect(() => {
    if (!chosenReady) return
    const ids = new Set(options.people.map((p) => p.user_id))
    setF((cur) => {
      const people = cur.people.filter((u) => ids.has(u))
      const labels = cur.labels.filter((n) => options.labels.has(n))
      const statuses = cur.statuses.filter((n) => options.statuses.has(n))
      return people.length === cur.people.length && labels.length === cur.labels.length && statuses.length === cur.statuses.length ? cur : { ...cur, people, labels, statuses }
    })
  }, [chosenReady, options, setF])

  const items = useMemo<CalItem[]>(
    () =>
      (raw ?? [])
        .filter((i) => {
          if (boardIds.length && !boardIds.includes(i.board_id)) return false
          if (f.memberOnly && !i.is_member) return false
          if (f.mine && !i.assignee_ids.includes(me?.id ?? '')) return false
          if (f.people.length && !f.people.some((u) => (f.role !== 'assignee' && i.owner_id === u) || (f.role !== 'owner' && i.assignee_ids.includes(u)))) return false
          if (f.labels.length) {
            const has = new Set(i.labels.map((l) => l.name))
            if (!(f.labelMode === 'and' ? f.labels.every((l) => has.has(l)) : f.labels.some((l) => has.has(l)))) return false
          }
          if (f.statuses.length && !f.statuses.includes(i.status_name ?? '')) return false
          if (f.priorities.length && !f.priorities.includes(i.priority)) return false
          return true
        })
        .map((i) => ({
          id: i.id,
          title: i.title,
          number: i.number,
          due: i.due_at,
          color: i.board_color,
          sub: `${i.board_name} · ${i.list_name}${i.status_name ? ` · ${i.status_name}` : ''}`,
          priority: i.priority,
          canMove: i.can_edit,
          done: i.done,
          badge: { label: i.board_name, color: i.board_color },
        })),
    [raw, f, boardIds, me?.id],
  )
  const byId = useMemo(() => new Map((raw ?? []).map((i) => [i.id, i])), [raw])
  const open = (id: string, boardId?: string) => nav(`/b/${boardId ?? byId.get(id)?.board_id}?view=calendar&card=${id}`)
  // a new card goes to the board when exactly one is chosen; otherwise the dialog asks
  const onlyBoard = boardIds.length === 1 ? boardIds[0] : undefined

  const detail = f.people.length + f.labels.length + f.statuses.length + f.priorities.length + (f.mine ? 1 : 0)
  const narrowed = detail + boardIds.length + (f.memberOnly ? 1 : 0) > 0
  const pickable = (boards.data ?? []).filter((b) => !f.memberOnly || b.is_member)
  const boardsLabel =
    boardIds.length === 0 ? t('calendar.allBoards') : boardIds.length === 1 ? (boards.data?.find((b) => b.id === boardIds[0])?.name ?? t('calendar.allBoards')) : t('calendar.nBoards', { count: boardIds.length })
  const labelNames = [...new Set([...options.labels.keys(), ...f.labels])].sort((a, b) => a.localeCompare(b))
  const statusNames = [...new Set([...options.statuses.keys(), ...f.statuses])]

  return (
    <div className="h-full">
      <Calendar
        glimpse={(item) => {
          const i = byId.get(item.id)
          return i
            ? {
                number: i.number,
                title: i.title,
                done: i.done,
                status: i.status_name ? { name: i.status_name, color: i.status_color ?? '#a1a1aa' } : null,
                labels: i.labels,
                start_at: i.start_at,
                due_at: i.due_at,
                people: i.assignee_names,
                excerpt: i.excerpt,
                sub: `${i.board_name} · ${i.list_name}`,
              }
            : null
        }}
        items={items}
        onRange={onRange}
        onOpen={(id) => open(id)}
        onNewAt={(due) => setNewCard({ boardId: onlyBoard, due })}
        itemMenu={(item, trigger) => {
          const c = byId.get(item.id)
          if (!c) return trigger
          return (
            <CardContextMenu
              card={c}
              canEdit={c.can_edit}
              onOpen={() => open(c.id)}
              onNew={() => setNewCard({ boardId: c.board_id, due: c.due_at })}
            >
              {trigger}
            </CardContextMenu>
          )
        }}
        dayMenu={(due, trigger) => (
          <ContextMenu trigger={trigger}>
            <MItem M={CTX} onSelect={() => setNewCard({ boardId: onlyBoard, due })}>
              <Plus size={14} /> {t('menu.newCardOnDay')}
            </MItem>
          </ContextMenu>
        )}
        onMove={(id, due) => move.mutate({ id, due })}
        toolbar={
          <>
            <Popover
              trigger={
                <Button size="sm" variant={boardIds.length || f.memberOnly ? 'primary' : 'outline'} className="max-w-48">
                  <LayoutGrid size={13} className="shrink-0" /> <span className="truncate">{boardsLabel}</span>
                </Button>
              }
            >
              <div className="space-y-2" data-testid="calendar-boards">
                {(boards.data ?? []).some((b) => !b.is_member) && (
                  <Chip active={f.memberOnly} onClick={() => setF({ ...f, memberOnly: !f.memberOnly })} title={t('calendar.onlyMyBoardsHint')}>
                    <User size={12} /> {t('calendar.onlyMyBoards')}
                  </Chip>
                )}
                <PickList
                  items={pickable}
                  keyOf={(b) => b.id}
                  textOf={(b) => b.name}
                  placeholder={t('calendar.findBoard')}
                  empty={t('calendar.noBoards')}
                  selected={(b) => boardIds.includes(b.id)}
                  onPick={(b) => setF({ ...f, boards: toggled(boardIds, b.id) })}
                  row={(b) => (
                    <>
                      <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: b.color }} />
                      <span className="flex-1 truncate">{b.name}</span>
                      {boardIds.includes(b.id) && <Check size={14} />}
                    </>
                  )}
                />
                {boardIds.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setF({ ...f, boards: [] })}>
                    <X size={14} /> {t('calendar.allBoards')}
                  </Button>
                )}
              </div>
            </Popover>
            <Popover
              trigger={
                <Button size="sm" variant={detail ? 'primary' : 'outline'}>
                  <SlidersHorizontal size={13} /> {t('filter.title')}
                  {detail > 0 && ` (${detail})`}
                </Button>
              }
            >
              <div className="space-y-3" data-testid="calendar-filters">
                <FilterGroup title={t('filter.whose')}>
                  <Chip active={f.mine} onClick={() => setF({ ...f, mine: !f.mine })}>
                    <User size={12} /> {t('board.onlyMine')}
                  </Chip>
                  <PeopleFilter
                    boardId="calendar"
                    members={options.people}
                    selected={f.people}
                    onChange={(people) => setF({ ...f, people })}
                    role={f.role}
                    onRole={(role) => setF({ ...f, role })}
                  />
                </FilterGroup>
                {labelNames.length > 0 && (
                  <FilterGroup
                    title={t('board.labels')}
                    action={
                      f.labels.length > 1 ? (
                        <Segmented
                          value={f.labelMode}
                          onChange={(labelMode) => setF({ ...f, labelMode })}
                          label={t('board.labels')}
                          options={[
                            { value: 'or', label: t('filter.labelOr'), title: t('filter.labelOrHint') },
                            { value: 'and', label: t('filter.labelAnd'), title: t('filter.labelAndHint') },
                          ]}
                        />
                      ) : undefined
                    }
                  >
                    {labelNames.map((n) => (
                      <Chip key={n} active={f.labels.includes(n)} onClick={() => setF({ ...f, labels: toggled(f.labels, n) })}>
                        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: options.labels.get(n) ?? '#a1a1aa' }} />
                        {n}
                      </Chip>
                    ))}
                  </FilterGroup>
                )}
                <FilterGroup title={t('filter.status')}>
                  {statusNames.map((n) => (
                    <Chip key={n || 'none'} active={f.statuses.includes(n)} onClick={() => setF({ ...f, statuses: toggled(f.statuses, n) })}>
                      <span className="h-2 w-2 rounded-full" style={{ background: options.statuses.get(n) ?? '#d4d4d8' }} />
                      {n || t('filter.noStatus')}
                    </Chip>
                  ))}
                </FilterGroup>
                <FilterGroup title={t('filter.priority')}>
                  {[1, 2, 3].map((n) => (
                    <Chip key={n} active={f.priorities.includes(n)} onClick={() => setF({ ...f, priorities: toggled(f.priorities, n) })}>
                      {'★'.repeat(n)}
                    </Chip>
                  ))}
                  <Chip active={f.priorities.includes(0)} onClick={() => setF({ ...f, priorities: toggled(f.priorities, 0) })}>
                    {t('filter.noPriority')}
                  </Chip>
                </FilterGroup>
              </div>
            </Popover>
            {narrowed && (
              <Button size="sm" variant="ghost" className="px-1.5" onClick={() => setF(NO_FILTERS)} aria-label={t('board.clearFilters')} title={t('board.clearFilters')}>
                <X size={14} />
              </Button>
            )}
            <Link to="/profile?tab=calendar" className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-xs hover:bg-black/5 dark:hover:bg-white/5" title={t('feed.hint')}>
              <CalendarPlus size={13} /> {t('feed.subscribe')}
            </Link>
            <Button size="sm" variant="primary" onClick={() => setNewCard({ boardId: onlyBoard, due: null })}>
              <Plus size={14} /> {t('menu.newCard')}
            </Button>
          </>
        }
      />
      {newCard && (
        <NewCardDialog preset={newCard} onClose={() => setNewCard(null)} onCreated={(c, boardId, o) => o && open(c.id, boardId)} />
      )}
    </div>
  )
}
