/**
 * The board split into rows (lanes) by assignee, label, priority, status or department, with the columns repeated in
 * every lane. Each person picks their own grouping (kept in this browser, per board).
 *
 * In person lanes a card sits in the lane of each of its assignees (and in "Unassigned" when it has none). In the other
 * kinds of lanes it sits in exactly one: with several labels the first in the board's order, and a card's department
 * is that of its first assignee. Dragging a card (from the lane it is dragged out of) to another
 * lane changes that field: the lane it came from is swapped for the new one (other assignees or labels stay), and the
 * "none" lane clears the field. Department lanes can't be changed by dragging (a card has no department of its own).
 *
 * A card added in a lane gets that lane's value: its assignee, label, priority or status. In a department lane it is
 * assigned to someone from that department (me if I'm in it, otherwise whoever is picked under the title box).
 */
import { columnStatuses, pickStatusForMove, statusColumns } from '../lib/statusLinks'
import {
  closestCorners,
  DndContext,
  DragOverlay,
  pointerWithin,
  useDroppable,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, LayoutTemplate, Plus } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../lib/api'
import { useMe } from '../lib/auth'
import type { BoardHelpers, Viewer } from '../lib/board'
import { useDepartments } from '../lib/departments'
import { useDragSensors } from '../lib/dnd'
import { templateDue, type CardSummary, type CardTemplate, type List, type Member } from '../lib/types'
import { avatarUrl, label as userLabel } from '../lib/user'
import { CardGhost, CardTile } from './CardTile'
import { BinBadge, ColumnMenuItems, LinkedStatusDot, QuickAdd, useColumnActions } from './Column'
import { askText } from './dialogs'
import { ContextMenu, CTX, DROP, keepFocusAfterClose, MItem, MSep, MSub, type MenuKit } from './menu'
import { toast, toastError, toastSuccess } from './toast'
import { Avatar, Menu, MenuContent, MenuTrigger } from './ui'
import { PersonHover } from './PersonCard'

export type LaneBy = 'assignee' | 'label' | 'priority' | 'status' | 'department'
export const LANE_OPTIONS: LaneBy[] = ['assignee', 'label', 'priority', 'status', 'department']

/** The grouping chosen for a board, kept in this browser. */
export function loadLanes(boardId: string): { by: LaneBy | null; empty: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(`kanb.lanes.${boardId}`) ?? 'null')
    if (v && (v.by === null || LANE_OPTIONS.includes(v.by))) return { by: v.by, empty: !!v.empty }
  } catch {
    /* private window, blocked storage: no grouping */
  }
  return { by: null, empty: false }
}
export function saveLanes(boardId: string, v: { by: LaneBy | null; empty: boolean }) {
  try {
    localStorage.setItem(`kanb.lanes.${boardId}`, JSON.stringify(v))
  } catch {
    /* not kept: fine */
  }
}

interface Lane {
  key: string // 'none' or the value's id (user, label, status, department) or priority number
  name: string
  dot?: string
  avatar?: { name: string; color: string; src?: string }
}

type Cells = Record<string, string[]> // `${lane}|${list}` → placements (`card@lane`), in order
/** A card can be in several lanes at once, so what is dragged is one placement of it: `card@lane`. */
const placement = (card: string, lane: string) => `${card}@${lane}`
const placedCard = (p: string) => p.slice(0, p.indexOf('@'))
const placedLane = (p: string) => p.slice(p.indexOf('@') + 1)

const cellKey = (lane: string, list: string) => `${lane}|${list}`
const splitCell = (k: string) => {
  const i = k.lastIndexOf('|')
  return { lane: k.slice(0, i), list: k.slice(i + 1) }
}

export function Swimlanes({
  b,
  boardId,
  by,
  showEmpty,
  visible,
  full,
  filtering,
  onOpen,
  dragDisabled,
  viewersByCard,
}: {
  b: BoardHelpers
  boardId: string
  by: LaneBy
  showEmpty: boolean
  /** each column's cards after the filters, in order */
  visible: Record<string, string[]>
  /** each column's cards, in order */
  full: Record<string, string[]>
  filtering: boolean
  onOpen: (id: string) => void
  dragDisabled: boolean
  viewersByCard: Map<string, Viewer[]>
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const deps = useDepartments().data ?? []
  const data = b.data!
  const cardsById = useMemo(() => new Map(data.cards.map((c) => [c.id, c])), [data.cards])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [override, setOverride] = useState<Cells | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const sensors = useDragSensors(6)

  // the board's order for "first assignee / first label"
  const memberOrder = useMemo(() => new Map(data.members.map((m, i) => [m.user_id, i])), [data.members])
  const labelOrder = useMemo(() => new Map(data.labels.map((l, i) => [l.id, i])), [data.labels])
  const first = (ids: string[], order: Map<string, number>) =>
    [...ids].filter((x) => order.has(x)).sort((x, y) => order.get(x)! - order.get(y)!)[0] as string | undefined

  const laneOf = (c: CardSummary): string => {
    switch (by) {
      case 'assignee':
        return first(c.assignee_ids, memberOrder) ?? 'none'
      case 'label':
        return first(c.label_ids, labelOrder) ?? 'none'
      case 'priority':
        return String(c.priority)
      case 'status':
        return c.status_id ?? 'none'
      case 'department': {
        const who = first(c.assignee_ids, memberOrder)
        return (who && b.members.get(who)?.department_id) || 'none'
      }
    }
  }

  /** every lane a card shows in */
  const lanesOf = (c: CardSummary): string[] => {
    if (by === 'assignee') {
      const mine = c.assignee_ids.filter((x) => memberOrder.has(x)).sort((x, y) => memberOrder.get(x)! - memberOrder.get(y)!)
      return mine.length ? mine : ['none']
    }
    return [laneOf(c)]
  }

  const allLanes: Lane[] = useMemo(() => {
    const none = { key: 'none', name: t(`lanes.none_${by}`) }
    switch (by) {
      case 'assignee':
        return [
          ...data.members.map((m) => ({ key: m.user_id, name: userLabel(m), avatar: { name: userLabel(m), color: m.avatar_color, src: avatarUrl(m.avatar_id) ?? undefined } })),
          none,
        ]
      case 'label':
        return [...data.labels.map((l) => ({ key: l.id, name: l.name, dot: l.color })), none]
      case 'priority':
        return [3, 2, 1].map((p) => ({ key: String(p), name: '★'.repeat(p) })).concat({ key: '0', name: t('lanes.none_priority') })
      case 'status':
        return [...data.statuses.map((s) => ({ key: s.id, name: s.name, dot: s.color })), none]
      case 'department':
        return [...deps.map((d) => ({ key: d.id, name: d.name, dot: d.color })), none]
    }
  }, [by, data.members, data.labels, data.statuses, deps, t])

  const lists = data.lists
  // the filtered cards, cell by cell
  const cells: Cells = useMemo(() => {
    const out: Cells = {}
    for (const l of lists) {
      for (const id of visible[l.id] ?? []) {
        const c = cardsById.get(id)
        if (!c) continue
        for (const lane of lanesOf(c)) (out[cellKey(lane, l.id)] ??= []).push(placement(id, lane))
      }
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lists, visible, cardsById, by, memberOrder, labelOrder, b.members])
  const shown = override ?? cells
  const laneCount = (lane: string) => lists.reduce((n, l) => n + (shown[cellKey(lane, l.id)]?.length ?? 0), 0)
  const alwaysAll = by === 'priority' || by === 'status'
  const lanes = allLanes.filter((l) => alwaysAll || showEmpty || laneCount(l.key) > 0)

  const findCell = (id: string, cs: Cells): string | undefined => {
    if (id.startsWith('drop:')) return id.slice(5)
    return Object.keys(cs).find((k) => cs[k].includes(id))
  }

  const collision: CollisionDetection = (args) => {
    const within = pointerWithin(args)
    const card = within.find((c) => !String(c.id).startsWith('drop:'))
    if (card) return [card]
    if (within.length) return within
    return closestCorners(args)
  }

  const onDragStart = (e: DragStartEvent) => {
    setActive(String(e.active.id))
    setOverride(shown)
  }
  const onDragOver = (e: DragOverEvent) => {
    if (!e.over) return
    const activeId = String(e.active.id)
    const overId = String(e.over.id)
    setOverride((cs) => {
      if (!cs) return cs
      const from = findCell(activeId, cs)
      const to = findCell(overId, cs)
      if (!from || !to || from === to) return cs
      // the card may already be in the lane it is dragged into: one placement of it is enough there
      const target = (cs[to] ?? []).filter((x) => x !== activeId && placedCard(x) !== placedCard(activeId))
      const at = target.indexOf(overId)
      target.splice(at >= 0 ? at : target.length, 0, activeId)
      return { ...cs, [from]: cs[from].filter((x) => x !== activeId), [to]: target }
    })
  }

  const finish = async () => {
    await qc.invalidateQueries({ queryKey: ['board', boardId] })
    setOverride(null)
  }

  /** The field change for moving `c` from lane `from` to lane `to`; null when nothing changes. */
  /** status lanes on a board with column links: a cell whose column can't hold the lane's status (a card dropped or
   *  added there would end up in another column or with another status) */
  const linkClash = (lane: string, list: string) => {
    const d = b.data
    if (by !== 'status' || !d) return false
    const held = columnStatuses(d, list)
    if (lane === 'none') return held.length > 0
    const cols = statusColumns(d, lane)
    return (held.length > 0 && !held.includes(lane)) || (cols.length > 0 && !cols.some((c) => c.id === list))
  }
  const laneChange = (c: CardSummary, from: string, to: string, list: string): { perm: string; run: () => Promise<unknown> } | 'refused' | null => {
    if (from === to) return null
    const swap = (ids: string[]) => {
      const next = ids.filter((x) => x !== from)
      return to === 'none' ? [] : next.includes(to) ? next : [...next, to]
    }
    switch (by) {
      case 'assignee':
        return { perm: 'cards.assign', run: () => api.put(`/cards/${c.id}/assignees`, { ids: swap(c.assignee_ids) }) }
      case 'label':
        return { perm: 'cards.labels', run: () => api.put(`/cards/${c.id}/labels`, { ids: swap(c.label_ids) }) }
      case 'priority':
        return { perm: 'cards.edit', run: () => api.patch(`/cards/${c.id}`, { priority: Number(to) }) }
      case 'status':
        return {
          perm: 'cards.status',
          // the cell's column, when the status is linked to several (linkClash keeps out the others)
          run: () => api.patch(`/cards/${c.id}`, to === 'none' ? { status_id: null } : { status_id: to, ...(b.data && statusColumns(b.data, to).length > 1 ? { list_id: list } : {}) }),
        }
      case 'department':
        return 'refused'
    }
  }

  const onDragEnd = async (e: DragEndEvent) => {
    const activeId = String(e.active.id)
    setActive(null)
    let cs = override
    if (!cs) return
    const target = findCell(activeId, cs)
    const cardId = placedCard(activeId)
    const card = cardsById.get(cardId)
    if (!target || !card) return setOverride(null)
    // reordering inside one cell
    if (e.over) {
      const overId = String(e.over.id)
      if (findCell(overId, cs) === target && !overId.startsWith('drop:')) {
        const arr = [...cs[target]]
        const from = arr.indexOf(activeId)
        const to = arr.indexOf(overId)
        arr.splice(to, 0, ...arr.splice(from, 1))
        cs = { ...cs, [target]: arr }
        setOverride(cs)
      }
    }
    const { lane, list } = splitCell(target)
    // the lane it was dragged out of (the card may be in others too, and they stay)
    const fromLane = placedLane(activeId)
    // where in the whole column: after the card above it in this cell, or before the one below
    const vis = cs[target]
    const i = vis.indexOf(activeId)
    const fullOrder = (full[list] ?? []).filter((x) => x !== cardId)
    let index: number
    if (i > 0) index = fullOrder.indexOf(placedCard(vis[i - 1])) + 1
    else if (vis.length > 1) index = Math.max(0, fullOrder.indexOf(placedCard(vis[1])))
    else index = filtering || lane !== fromLane ? fullOrder.length : 0
    const moved = card.list_id !== list || (full[list] ?? []).indexOf(cardId) !== index

    if (linkClash(lane, list)) {
      const st = b.data?.statuses.find((x) => x.id === lane)?.name ?? t('filter.noStatus')
      toast(t('columnStatus.clash', { column: lists.find((l) => l.id === list)?.name ?? '', status: st }), 'error')
      return setOverride(null)
    }
    const change = laneChange(card, fromLane, lane, list)
    if (change === 'refused') {
      toast(t('lanes.cantChangeDepartment'), 'error')
      return setOverride(null)
    }
    if (change && !b.canCard(change.perm, card)) {
      toast(t('errors.forbidden'), 'error')
      return setOverride(null)
    }
    if (!change && !moved) return setOverride(null)
    // other lanes: a column with several linked statuses asks which one (closing the popup puts the card back)
    const pick = by !== 'status' && card.list_id !== list && b.data ? await pickStatusForMove(b.data, list, [card.status_id]) : {}
    if (!pick) return setOverride(null)
    try {
      // the field first, then the place: if the field can't change, the card doesn't half-move
      if (change) await change.run()
      if (moved) await api.post(`/cards/${cardId}/move`, { list_id: list, index, ...pick })
    } catch (err) {
      toastError(err)
    } finally {
      await finish()
    }
  }

  const toggle = (k: string) =>
    setCollapsed((s) => {
      const n = new Set(s)
      if (!n.delete(k)) n.add(k)
      return n
    })
  const columnTotal = (l: List) => (full[l.id] ?? []).length

  // ── adding a card in a lane ──
  const meId = useMe().data?.id
  const uniq = (ids: string[]) => [...new Set(ids)]
  /** board members in a department lane: who a card added there can be assigned to (me first, if I'm one) */
  const deptMembers = (lane: string): Member[] =>
    data.members.filter((m) => m.department_id === lane).sort((x, y) => (x.user_id === meId ? -1 : y.user_id === meId ? 1 : 0))
  /** what giving a new card this lane's value needs; null: nothing to change (the "none" lanes, the board's first status) */
  const lanePerm = (lane: string): string | null => {
    switch (by) {
      case 'assignee':
      case 'department':
        return lane === 'none' ? null : 'cards.assign'
      case 'label':
        return lane === 'none' ? null : 'cards.labels'
      case 'priority':
        return lane === '0' ? null : 'cards.edit'
      case 'status':
        return lane === data.statuses[0]?.id ? null : 'cards.status'
    }
  }
  /** may add a card that lands in this lane: a new card is my own, so the plain permission is enough */
  const canAddIn = (lane: string, list: string) => {
    if (!b.canCreateIn(list) || linkClash(lane, list)) return false
    const perm = lanePerm(lane)
    if (perm && !b.can(perm)) return false
    return by !== 'department' || lane === 'none' || deptMembers(lane).length > 0
  }
  /** gives a new card its lane's value (merged into what a template already set). In person lanes the lane's person
   *  takes the place of the board's auto-assignees; a template's own assignees stay. */
  const fillLane = (c: CardSummary, lane: string, assignee?: string, tpl?: CardTemplate): Promise<unknown> => {
    const kept = tpl?.assignee_ids.length ? c.assignee_ids : []
    const assign = (who: string | undefined) => {
      const ids = who ? uniq([...kept, who]) : kept
      const same = ids.length === c.assignee_ids.length && ids.every((x) => c.assignee_ids.includes(x))
      return same ? Promise.resolve() : api.put(`/cards/${c.id}/assignees`, { ids })
    }
    switch (by) {
      case 'assignee':
        return assign(lane === 'none' ? undefined : lane)
      case 'department': {
        const who = assignee ?? deptMembers(lane)[0]?.user_id
        return lane === 'none' ? Promise.resolve() : !who ? Promise.resolve() : assign(who)
      }
      case 'label':
        return lane === 'none' ? Promise.resolve() : api.put(`/cards/${c.id}/labels`, { ids: uniq([...c.label_ids, lane]) })
      case 'priority':
        return c.priority === Number(lane) ? Promise.resolve() : api.patch(`/cards/${c.id}`, { priority: Number(lane) })
      case 'status': {
        const to = lane === 'none' ? null : lane
        return c.status_id === to ? Promise.resolve() : api.patch(`/cards/${c.id}`, { status_id: to })
      }
    }
  }
  const [adding, setAdding] = useState<string | null>(null) // the cell with the title box open
  /** the first unfolded column a card can be added to in this lane */
  const firstAddable = (lane: string) => lists.find((l) => !l.folded && canAddIn(lane, l.id))?.id
  const expand = (k: string) =>
    setCollapsed((s) => {
      const n = new Set(s)
      n.delete(k)
      return n
    })
  const fromTemplate = async (tp: CardTemplate, lane: string, list: string) => {
    try {
      const c = await api.post<CardSummary>(`/lists/${list}/cards`, { title: '', template_id: tp.id, due_at: templateDue(tp), at: 'bottom' })
      try {
        await fillLane(c, lane, undefined, tp)
      } catch (err) {
        toastError(err)
      }
      await qc.invalidateQueries({ queryKey: ['board', boardId] })
      toastSuccess(t('toast.cardCreated', { title: c.title }))
      onOpen(c.id) // open it right away so it can be renamed / filled in
    } catch (err) {
      toastError(err)
    }
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => (setActive(null), setOverride(null))}
    >
      <div className="min-h-0 flex-1 overflow-auto p-4 pt-0">
        <div className="w-max min-w-full">
          {/* the columns, once, above every lane */}
          <div className="sticky top-0 z-20 flex gap-3 bg-[var(--bg)] pb-2 pt-4">
            {lists.map((l) => (
              <ColumnHeader key={l.id} list={l} b={b} boardId={boardId} total={columnTotal(l)} shown={(visible[l.id] ?? []).length} onOpen={onOpen} />
            ))}
          </div>
          {lanes.map((lane) => {
            const shut = collapsed.has(lane.key)
            const n = laneCount(lane.key)
            return (
              <section key={lane.key} className="mb-3" aria-label={lane.name}>
                <ContextMenu
                  trigger={
                <button
                  onClick={() => toggle(lane.key)}
                  className="sticky left-0 mb-1.5 flex max-w-[calc(100vw-2rem)] items-center gap-1.5 rounded-md px-1 py-1 text-sm font-semibold hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  aria-expanded={!shut}
                >
                  {shut ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                  {lane.avatar && (
                    <PersonHover userId={lane.key}>
                      <Avatar name={lane.avatar.name} color={lane.avatar.color} src={lane.avatar.src} size={20} tip={false} />
                    </PersonHover>
                  )}
                  {lane.dot && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: lane.dot }} />}
                  <span className={clsx('truncate', lane.key === 'none' && 'text-muted', lane.key === '0' && by === 'priority' && 'text-muted', by === 'priority' && lane.key !== '0' && 'text-amber-500')}>
                    {lane.name}
                  </span>
                  <span className="text-xs font-normal text-muted tabular-nums">{n}</span>
                </button>
                  }
                >
                  {firstAddable(lane.key) && (
                    <>
                      <MItem M={CTX} onSelect={() => (keepFocusAfterClose(), expand(lane.key), setAdding(cellKey(lane.key, firstAddable(lane.key)!)))}>
                        <Plus size={14} /> {t('lanes.newInLane')}
                      </MItem>
                      <MSep M={CTX} />
                    </>
                  )}
                  <MItem M={CTX} onSelect={() => toggle(lane.key)}>
                    {shut ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />} {shut ? t('lanes.expand') : t('lanes.collapse')}
                  </MItem>
                  <MItem M={CTX} onSelect={() => setCollapsed(new Set(lanes.map((x) => x.key)))}>
                    <ChevronsDownUp size={14} /> {t('lanes.collapseAll')}
                  </MItem>
                  <MItem M={CTX} onSelect={() => setCollapsed(new Set())}>
                    <ChevronsUpDown size={14} /> {t('lanes.expandAll')}
                  </MItem>
                </ContextMenu>
                {!shut && (
                  <div className="flex gap-3 border-b border-line pb-3">
                    {lists.map((l) =>
                      l.folded ? (
                        <div key={l.id} className="w-10 shrink-0 rounded-lg bg-column/60" />
                      ) : (
                        <Cell
                          key={l.id}
                          id={cellKey(lane.key, l.id)}
                          boardId={boardId}
                          listId={l.id}
                          adding={adding === cellKey(lane.key, l.id)}
                          setAdding={(on) => setAdding(on ? cellKey(lane.key, l.id) : null)}
                          canAdd={canAddIn(lane.key, l.id)}
                          onTemplate={(tp) => fromTemplate(tp, lane.key, l.id)}
                          fill={(c, who) => fillLane(c, lane.key, who)}
                          pickFrom={by === 'department' && lane.key !== 'none' ? deptMembers(lane.key) : undefined}
                          cards={(shown[cellKey(lane.key, l.id)] ?? []).flatMap((p) => {
                            const card = cardsById.get(placedCard(p))
                            return card ? [{ id: p, card }] : []
                          })}
                          b={b}
                          onOpen={onOpen}
                          dragDisabled={dragDisabled}
                          viewersByCard={viewersByCard}
                        />
                      ),
                    )}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      </div>
      <DragOverlay dropAnimation={null}>{active && cardsById.get(placedCard(active)) ? <CardGhost card={cardsById.get(placedCard(active))!} b={b} /> : null}</DragOverlay>
    </DndContext>
  )
}

function Cell({
  id,
  boardId,
  listId,
  cards,
  b,
  onOpen,
  dragDisabled,
  viewersByCard,
  adding,
  setAdding,
  canAdd,
  onTemplate,
  fill,
  pickFrom,
}: {
  id: string
  boardId: string
  listId: string
  /** the placements shown here: the drag id of each, and its card */
  cards: { id: string; card: CardSummary }[]
  b: BoardHelpers
  onOpen: (id: string) => void
  dragDisabled: boolean
  viewersByCard: Map<string, Viewer[]>
  adding: boolean
  setAdding: (on: boolean) => void
  canAdd: boolean
  onTemplate: (tp: CardTemplate) => void
  /** gives a new card this lane's value; `who` is the assignee picked in a department lane */
  fill: (c: CardSummary, who?: string) => Promise<unknown>
  /** a department lane: the people a new card can be assigned to (the first is the default) */
  pickFrom?: Member[]
}) {
  const { t } = useTranslation()
  const drop = useDroppable({ id: `drop:${id}` })
  const [who, setWho] = useState('')
  const assignee = pickFrom?.some((m) => m.user_id === who) ? who : pickFrom?.[0]?.user_id
  const openAdd = useCallback(() => setAdding(true), [setAdding])
  const templates = b.data?.templates ?? []
  // the "New card" items: in the "+ Add card" menu and the cell's right-click menu
  const newItems = (M: MenuKit) => (
    <>
      <MItem M={M} onSelect={() => (keepFocusAfterClose(), setAdding(true))}>
        <Plus size={14} /> {t('board.newCard')}
      </MItem>
      {templates.length ? (
        <MSub M={M} icon={<LayoutTemplate size={14} />} label={t('templates.newFrom')}>
          {templates.map((tp) => (
            <MItem key={tp.id} M={M} onSelect={() => onTemplate(tp)}>
              {tp.name}
            </MItem>
          ))}
        </MSub>
      ) : (
        <MItem M={M} disabled>
          <LayoutTemplate size={14} /> {t('templates.noneYet')}
        </MItem>
      )}
    </>
  )
  const cell = (
    <div ref={drop.setNodeRef} className={clsx('flex min-h-16 w-[288px] shrink-0 flex-col gap-2 rounded-xl bg-column p-2', drop.isOver && 'ring-2 ring-accent/40')}>
      <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        {cards.map((c) => (
          <CardTile key={c.id} sortId={c.id} card={c.card} b={b} onOpen={onOpen} disabled={dragDisabled} onNew={canAdd ? openAdd : undefined} viewers={viewersByCard.get(c.card.id)} />
        ))}
      </SortableContext>
      {adding && (
        <QuickAdd listId={listId} boardId={boardId} at="bottom" onDone={() => setAdding(false)} onCreated={(c) => fill(c, assignee).catch(toastError)}>
          {pickFrom && pickFrom.length > 0 && (
            <label className="flex items-center gap-2 text-xs text-muted">
              {t('lanes.assignTo')}
              <select
                value={assignee}
                onChange={(e) => setWho(e.target.value)}
                className="h-7 min-w-0 flex-1 rounded-md border border-line bg-surface px-1.5 text-xs text-[var(--text)]"
              >
                {pickFrom.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {userLabel(m)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </QuickAdd>
      )}
      {canAdd && !adding && (
        <Menu>
          <MenuTrigger asChild>
            <button className="mt-auto flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer">
              <Plus size={14} /> {t('board.addCard')}
            </button>
          </MenuTrigger>
          <MenuContent align="start">{newItems(DROP)}</MenuContent>
        </Menu>
      )}
    </div>
  )
  return canAdd ? <ContextMenu trigger={cell}>{newItems(CTX)}</ContextMenu> : cell
}

/** A column's name above the lanes, with the column's menu on right-click (or a long press). */
function ColumnHeader({
  list,
  b,
  boardId,
  total,
  shown,
  onOpen,
}: {
  list: List
  b: BoardHelpers
  boardId: string
  total: number
  shown: number
  onOpen: (id: string) => void
}) {
  const { t } = useTranslation()
  const actions = useColumnActions(list, boardId, total, onOpen)
  const over = !!list.wip_limit && total > list.wip_limit
  const rename = async () => {
    const v = await askText({ title: t('common.rename'), label: t('board.listName'), defaultValue: list.name })
    if (v?.trim() && v.trim() !== list.name) actions.update.mutate({ name: v.trim() })
  }
  return (
    <ContextMenu
      trigger={
        <div
          className={clsx('flex shrink-0 items-center gap-1.5 rounded-lg bg-column px-3 py-2', list.folded ? 'w-10 cursor-pointer' : 'w-[288px]')}
          title={list.name}
          onClick={list.folded ? () => actions.update.mutate({ folded: false }) : undefined}
        >
          {list.color && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: list.color }} />}
          {!list.folded && (
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold">
              <span className="truncate">{list.name}</span>
              <LinkedStatusDot list={list} b={b} />
              <BinBadge list={list} b={b} />
            </span>
          )}
          {!list.folded && (
            <span className={clsx('text-xs tabular-nums', over ? 'font-semibold text-red-600 dark:text-red-400' : 'text-muted')}>
              {total}
              {list.wip_limit ? ` / ${list.wip_limit}` : ''}
            </span>
          )}
        </div>
      }
    >
      <ColumnMenuItems M={CTX} list={list} b={b} cardCount={shown} totalCount={total} actions={actions} onRename={rename} />
    </ContextMenu>
  )
}
