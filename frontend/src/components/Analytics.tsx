/** A board's Analytics view (see backend/src/analytics.rs for definitions, analytics_custom.rs for dashboards).
 *  The shared dashboard is arranged by people with "Manage analytics"; anyone who can view adds their own charts. */
import { closestCenter, DndContext, type DragEndEvent } from '@dnd-kit/core'
import { arrayMove, rectSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowDown, ArrowUp, Check, Columns2, GripVertical, MoreHorizontal, Pencil, Plus, RotateCcw, Settings2, Square, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../lib/api'
import { useDragSensors } from '../lib/dnd'
import { ConfirmDialog } from './ConfirmDialog'
import { toastError } from './toast'
import { Button, Dialog, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Spinner } from './ui'
import { ALL_BUILTINS, BuiltinBody, builtinInfo } from './analytics/builtins'
import { Builder } from './analytics/Builder'
import { autoTitle, CustomChart } from './analytics/custom'
import { Card } from './analytics/parts'
import type { Builtin, Dashboard, Data, Item } from './analytics/types'

const PERIODS = [7, 30, 90, 180, 365]

type Target = 'board' | 'mine'

export function Analytics({ boardId, onOpenCard }: { boardId: string; onOpenCard: (id: string) => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [period, setPeriod] = useState(90)
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState<Target | null>(null)
  const [building, setBuilding] = useState<{ target: Target; item?: Item } | null>(null)
  const [resetting, setResetting] = useState(false)
  const sensors = useDragSensors(6)
  const q = useQuery({
    queryKey: ['analytics', boardId, period],
    queryFn: () => api.get<Data>(`/boards/${boardId}/analytics?days=${period}`),
    placeholderData: (prev) => prev,
  })
  const dash = useQuery({ queryKey: ['analytics-dash', boardId], queryFn: () => api.get<Dashboard>(`/boards/${boardId}/analytics/dashboard`) })
  const save = useMutation({
    mutationFn: ({ target, items }: { target: Target; items: Item[] }) =>
      api.put<Dashboard>(`/boards/${boardId}/analytics/dashboard${target === 'mine' ? '/mine' : ''}`, { items }),
    onMutate: ({ target, items }) => {
      const prev = qc.getQueryData<Dashboard>(['analytics-dash', boardId])
      if (prev) qc.setQueryData<Dashboard>(['analytics-dash', boardId], { ...prev, ...(target === 'mine' ? { mine: items } : { board: items, customized: true }) })
      return { prev }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['analytics-dash', boardId], ctx.prev)
      toastError(e)
    },
    onSuccess: (d) => qc.setQueryData(['analytics-dash', boardId], d),
  })
  const reset = useMutation({
    mutationFn: () => api.del<Dashboard>(`/boards/${boardId}/analytics/dashboard`),
    onSuccess: (d) => qc.setQueryData(['analytics-dash', boardId], d),
    onError: toastError,
  })

  const d = q.data
  const ds = dash.data
  if (!d || !ds)
    return (
      <div className="flex justify-center p-10">
        {q.isError || dash.isError ? <p className="text-sm text-muted">{t('errors.forbidden')}</p> : <Spinner />}
      </div>
    )
  const list = (target: Target) => (target === 'mine' ? ds.mine : ds.board)
  const put = (target: Target, items: Item[]) => save.mutate({ target, items })
  const change = (target: Target, id: string, fn: (items: Item[], i: number) => Item[]) => {
    const items = list(target)
    const i = items.findIndex((x) => x.id === id)
    if (i >= 0) put(target, fn([...items], i))
  }
  const actions = (target: Target) => ({
    move: (id: string, by: number) =>
      change(target, id, (items, i) => (i + by < 0 || i + by >= items.length ? items : arrayMove(items, i, i + by))),
    width: (id: string) => change(target, id, (items, i) => items.map((x, j) => (j === i ? { ...x, width: x.width === 'full' ? 'half' : 'full' } : x))),
    remove: (id: string) => change(target, id, (items, i) => items.filter((_, j) => j !== i)),
    edit: (item: Item) => setBuilding({ target, item }),
  })
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    const ids = ds.board.map((x) => x.id)
    put('board', arrayMove(ds.board, ids.indexOf(String(e.active.id)), ids.indexOf(String(e.over.id))))
  }
  const canManage = ds.can_manage

  return (
    <div className={clsx('viz min-h-0 flex-1 overflow-y-auto pb-6 pt-3', q.isFetching && 'opacity-70 transition-opacity')}>
      <div className="mx-auto max-w-6xl space-y-5 px-3 sm:px-4">
        {/* one row of controls, scoping everything below */}
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">{t('analytics.period')}</span>
            <select value={period} onChange={(e) => setPeriod(Number(e.target.value))} className="h-8 rounded-md border border-line bg-surface px-2 text-sm">
              {PERIODS.map((p) => (
                <option key={p} value={p}>
                  {t('analytics.lastDays', { count: p })}
                </option>
              ))}
            </select>
          </label>
          <span className="hidden text-xs text-muted md:inline">{t('analytics.definitions')}</span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {editing && ds.customized && (
              <Button size="sm" variant="ghost" onClick={() => setResetting(true)}>
                <RotateCcw size={14} /> {t('analytics.resetLayout')}
              </Button>
            )}
            <Button size="sm" onClick={() => setAdding(editing ? 'board' : canManage ? 'board' : 'mine')} data-testid="add-chart">
              <Plus size={14} /> {t('analytics.addChart')}
            </Button>
            {canManage && (
              <Button size="sm" variant={editing ? 'primary' : 'outline'} onClick={() => setEditing((v) => !v)} data-testid="customize">
                {editing ? <Check size={14} /> : <Settings2 size={14} />} {editing ? t('analytics.done') : t('analytics.customize')}
              </Button>
            )}
          </div>
        </div>
        {editing && <p className="-mt-2 text-xs text-muted">{t('analytics.editingHint')}</p>}

        {ds.board.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">{t('analytics.emptyBoard')}</p>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={ds.board.map((x) => x.id)} strategy={rectSortingStrategy}>
              <div className="grid gap-5 lg:grid-cols-2" data-testid="board-charts">
                {ds.board.map((item, i) => (
                  <Widget
                    key={item.id}
                    item={item}
                    d={d}
                    boardId={boardId}
                    period={period}
                    onOpenCard={onOpenCard}
                    editing={editing}
                    first={i === 0}
                    last={i === ds.board.length - 1}
                    act={actions('board')}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}

        <section className="space-y-3 pt-2" data-testid="my-charts">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line pt-4">
            <h2 className="text-sm font-semibold">{t('analytics.myCharts')}</h2>
            <span className="text-xs text-muted">{t('analytics.myChartsHint')}</span>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setAdding('mine')} data-testid="add-my-chart">
              <Plus size={14} /> {t('analytics.addMyChart')}
            </Button>
          </div>
          {ds.mine.length > 0 && (
            <div className="grid gap-5 lg:grid-cols-2">
              {ds.mine.map((item, i) => (
                <Widget
                  key={item.id}
                  item={item}
                  d={d}
                  boardId={boardId}
                  period={period}
                  onOpenCard={onOpenCard}
                  personal
                  first={i === 0}
                  last={i === ds.mine.length - 1}
                  act={actions('mine')}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      {adding && (
        <AddChart
          target={adding}
          canManage={canManage}
          present={(tg) => new Set(list(tg).flatMap((x) => (x.builtin ? [x.builtin] : [])))}
          onTarget={setAdding}
          onBuiltin={(tg, b) => {
            put(tg, [...list(tg), { id: `b-${b}`, builtin: b, width: b === 'kpis' || b === 'scatter' ? 'full' : 'half' }])
            setAdding(null)
          }}
          onCustom={(tg) => {
            setAdding(null)
            setBuilding({ target: tg })
          }}
          onClose={() => setAdding(null)}
        />
      )}
      {building && (
        <Builder
          boardId={boardId}
          period={period}
          initial={building.item}
          saving={save.isPending}
          onClose={() => setBuilding(null)}
          onSave={(item) => {
            const items = list(building.target)
            const i = items.findIndex((x) => x.id === item.id)
            put(building.target, i >= 0 ? items.map((x) => (x.id === item.id ? item : x)) : [...items, item])
            setBuilding(null)
          }}
        />
      )}
      {resetting && (
        <ConfirmDialog
          title={t('analytics.resetTitle')}
          message={t('analytics.resetMsg')}
          confirmLabel={t('analytics.resetLayout')}
          onConfirm={() => reset.mutateAsync()}
          onClose={() => setResetting(false)}
        />
      )}
    </div>
  )
}

interface Acts {
  move: (id: string, by: number) => void
  width: (id: string) => void
  remove: (id: string) => void
  edit: (item: Item) => void
}

function Widget({
  item,
  d,
  boardId,
  period,
  onOpenCard,
  editing,
  personal,
  first,
  last,
  act,
}: {
  item: Item
  d: Data
  boardId: string
  period: number
  onOpenCard: (id: string) => void
  editing?: boolean
  personal?: boolean
  first: boolean
  last: boolean
  act: Acts
}) {
  const { t } = useTranslation()
  const sortable = useSortable({ id: item.id, disabled: !editing })
  const style = { transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }
  const info = item.builtin ? builtinInfo(item.builtin, t, d) : { title: item.title || autoTitle(item.spec!, t), hint: undefined }
  const full = item.width === 'full' || item.builtin === 'kpis'
  const controls: ReactNode = editing ? (
    <div className="-mr-1 -mt-1 flex shrink-0 items-center gap-0.5">
      <button
        className="cursor-grab touch-none rounded p-1 text-muted hover:bg-black/5 dark:hover:bg-white/10"
        aria-label={t('analytics.drag')}
        {...sortable.attributes}
        {...sortable.listeners}
      >
        <GripVertical size={15} />
      </button>
      <IconBtn label={t('analytics.moveUp')} disabled={first} onClick={() => act.move(item.id, -1)}><ArrowUp size={15} /></IconBtn>
      <IconBtn label={t('analytics.moveDown')} disabled={last} onClick={() => act.move(item.id, 1)}><ArrowDown size={15} /></IconBtn>
      {item.builtin !== 'kpis' && (
        <IconBtn label={full ? t('analytics.makeHalf') : t('analytics.makeFull')} onClick={() => act.width(item.id)}>
          {full ? <Columns2 size={15} /> : <Square size={15} />}
        </IconBtn>
      )}
      {item.spec && <IconBtn label={t('analytics.editChart')} onClick={() => act.edit(item)}><Pencil size={15} /></IconBtn>}
      <IconBtn label={t('analytics.removeChart')} onClick={() => act.remove(item.id)}><Trash2 size={15} /></IconBtn>
    </div>
  ) : personal ? (
    <Menu>
      <MenuTrigger asChild>
        <button className="-mr-1 -mt-1 rounded p-1 text-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer" aria-label={t('analytics.chartMenu')} data-testid="chart-menu">
          <MoreHorizontal size={16} />
        </button>
      </MenuTrigger>
      <MenuContent>
        {item.spec && <MenuItem onSelect={() => act.edit(item)}><Pencil size={14} /> {t('analytics.editChart')}</MenuItem>}
        {!first && <MenuItem onSelect={() => act.move(item.id, -1)}><ArrowUp size={14} /> {t('analytics.moveUp')}</MenuItem>}
        {!last && <MenuItem onSelect={() => act.move(item.id, 1)}><ArrowDown size={14} /> {t('analytics.moveDown')}</MenuItem>}
        {item.builtin !== 'kpis' && (
          <MenuItem onSelect={() => act.width(item.id)}>
            {full ? <Columns2 size={14} /> : <Square size={14} />} {full ? t('analytics.makeHalf') : t('analytics.makeFull')}
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem danger onSelect={() => act.remove(item.id)}><Trash2 size={14} /> {t('analytics.removeChart')}</MenuItem>
      </MenuContent>
    </Menu>
  ) : null
  const body = item.builtin ? <BuiltinBody b={item.builtin} d={d} onOpenCard={onOpenCard} /> : <CustomChart boardId={boardId} spec={item.spec!} period={period} />
  return (
    <div
      ref={sortable.setNodeRef}
      style={style}
      className={clsx('min-w-0', full && 'lg:col-span-2', sortable.isDragging && 'relative z-10 opacity-80', editing && 'rounded-xl ring-1 ring-accent/40')}
      data-testid={`chart-${item.id}`}
    >
      {/* the number tiles stand on their own unless they're being arranged */}
      {item.builtin === 'kpis' && !editing && !personal ? (
        body
      ) : (
        <Card title={info.title} hint={info.hint} actions={controls}>
          {body}
        </Card>
      )}
    </div>
  )
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="rounded p-1 text-muted hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10 cursor-pointer disabled:cursor-default"
    >
      {children}
    </button>
  )
}

function AddChart({
  target,
  canManage,
  present,
  onTarget,
  onBuiltin,
  onCustom,
  onClose,
}: {
  target: Target
  canManage: boolean
  present: (t: Target) => Set<Builtin>
  onTarget: (t: Target) => void
  onBuiltin: (t: Target, b: Builtin) => void
  onCustom: (t: Target) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const have = present(target)
  const available = ALL_BUILTINS.filter((b) => !have.has(b))
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('analytics.addChart')}>
      <div className="space-y-4 p-5">
        {canManage && (
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted">{t('analytics.addTo')}</div>
            <div className="grid grid-cols-2 gap-2" role="radiogroup">
              {(['board', 'mine'] as const).map((tg) => (
                <button
                  key={tg}
                  role="radio"
                  aria-checked={target === tg}
                  onClick={() => onTarget(tg)}
                  className={clsx(
                    'rounded-md border px-3 py-2 text-left text-sm cursor-pointer',
                    target === tg ? 'border-accent bg-accent/10' : 'border-line hover:bg-black/5 dark:hover:bg-white/5',
                  )}
                >
                  <div className="font-medium">{tg === 'board' ? t('analytics.boardDashboard') : t('analytics.myCharts')}</div>
                  <div className="text-xs text-muted">{tg === 'board' ? t('analytics.boardDashboardHint') : t('analytics.myChartsHint')}</div>
                </button>
              ))}
            </div>
          </div>
        )}
        <Button variant="primary" className="w-full" onClick={() => onCustom(target)} data-testid="build-custom">
          <Plus size={15} /> {t('analytics.buildCustom')}
        </Button>
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted">{t('analytics.readyMade')}</div>
          {available.length === 0 ? (
            <p className="text-sm text-muted">{t('analytics.allAdded')}</p>
          ) : (
            <ul className="max-h-[45dvh] divide-y divide-[var(--border)] overflow-y-auto rounded-md border border-line">
              {available.map((b) => {
                const info = builtinInfo(b, t)
                return (
                  <li key={b}>
                    <button onClick={() => onBuiltin(target, b)} className="w-full px-3 py-2 text-left hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer" data-testid={`add-${b}`}>
                      <div className="text-sm font-medium">{info.title}</div>
                      {info.hint && <div className="line-clamp-2 text-xs text-muted">{info.hint}</div>}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </Dialog>
  )
}
