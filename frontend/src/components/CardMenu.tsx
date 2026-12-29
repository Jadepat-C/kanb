import { endOfDayIso, isDayEnd, ymdOf } from '../lib/dates'
import { pickColumnForStatus, pickStatusForMove } from '../lib/statusLinks'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CalendarCheck,
  Archive,
  ArrowRightLeft,
  CalendarClock,
  CircleDot,
  Copy,
  CopyPlus,
  SquareCheck,
  Eye,
  EyeOff,
  LayoutTemplate,
  ExternalLink,
  Link2,
  Palette,
  Pencil,
  Plus,
  Star,
  Tag,
  Trash2,
  UserCheck,
} from 'lucide-react'
import { useCalendarPick } from './CalendarFeed'
import { ConfirmDialog } from './ConfirmDialog'
import { ask, askText } from './dialogs'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../lib/api'
import { useMe } from '../lib/auth'
import type { BoardHelpers } from '../lib/board'
import { toast, toastError, toastSuccess } from './toast'
import { Button, Dialog, Input, PALETTE } from './ui'
import { DropdownMenu as RD } from 'radix-ui'
import { ContextMenu, contentCls, CTX, DROP, MItem, MLabel, MSep, MSub } from './menu'
import { copyText } from '../lib/clipboard'
import { selection } from '../lib/selection'

/** What the menu needs to know about a card. Board-level details are optional (not known on the global calendar). */
export interface MenuCard {
  id: string
  board_id: string
  number: number
  title: string
  due_at: string | null
  list_id?: string
  status_id?: string | null
  priority?: number
  label_ids?: string[]
  assignee_ids?: string[]
  color?: string | null
  owner_id?: string | null
}

/** Same time of day as before, on today + `days`; a card without a time stays a whole-day due. */
function dueIn(days: number, prev: string | null) {
  const n = new Date()
  const day = new Date(n.getFullYear(), n.getMonth(), n.getDate() + days)
  if (!prev || isDayEnd(prev)) return endOfDayIso(ymdOf(day))
  const p = new Date(prev)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), p.getHours(), p.getMinutes()).toISOString()
}

/**
 * Right-click menu for a card (Kanban tile or calendar chip), or with `dropdown` the same menu behind a "⋯" button
 * (the card panel; the only way in on touch screens, where long-press is used for dragging).
 * `b` (board data) enables the board-specific submenus; `canEdit` is used when `b` isn't available.
 */
export function CardContextMenu({
  card,
  b,
  canEdit,
  onOpen,
  onNew,
  dropdown,
  onGone,
  selectable,
  children,
}: {
  card: MenuCard
  b?: BoardHelpers
  canEdit?: boolean
  onOpen: () => void
  onNew?: () => void
  /** render as a click-to-open dropdown around `children` (a button) instead of a right-click menu */
  dropdown?: boolean
  /** the card was archived or deleted */
  onGone?: () => void
  /** offer "Select" (board tiles: several cards can be changed at once) */
  selectable?: boolean
  children: ReactElement
}) {
  const M = dropdown ? DROP : CTX
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { data: me } = useMe()
  const [renaming, setRenaming] = useState(false)
  const [purging, setPurging] = useState(false)
  const calendar = useCalendarPick()
  // with board data: this card's permissions (some roles only change their own cards); the server enforces the rest
  const can = (p: string) => (b ? b.canCard(p, { owner_id: card.owner_id ?? null }) : p === 'cards.edit' ? !!canEdit : true)
  const canCreate = b ? b.can('cards.create') : true
  // a copy lands in the same column
  const canDuplicate = b ? !!card.list_id && b.canCreateIn(card.list_id) : true

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['board', card.board_id] })
    qc.invalidateQueries({ queryKey: ['calendar'] })
    qc.invalidateQueries({ queryKey: ['card', card.id] })
    qc.invalidateQueries({ queryKey: ['timeline', card.id] })
  }
  const run = useMutation({
    mutationFn: (f: () => Promise<unknown>) => f(),
    onSuccess: refresh,
    onError: toastError,
  })
  const patch = (body: Record<string, unknown>) => run.mutate(() => api.patch(`/cards/${card.id}`, body))
  const setIds = (kind: 'labels' | 'assignees', ids: string[]) => run.mutate(() => api.put(`/cards/${card.id}/${kind}`, { ids }))
  const toggle = (arr: string[], id: string) => (arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id])
  const data = b?.data

  const link = `${location.origin}/b/${card.board_id}?card=${card.id}`
  const mine = !!me && !!card.assignee_ids?.includes(me.id)
  const isMember = !!me && !!data?.members.some((m) => m.user_id === me.id)

  const items = (
    <>
      <MLabel M={M}>
        #{card.number} {card.title}
      </MLabel>
      {!dropdown && (
        <MItem M={M} onSelect={onOpen} shortcut="Enter">
          <ExternalLink size={14} /> {t('menu.open')}
        </MItem>
      )}
      {selectable && (
        <MItem M={M} onSelect={() => selection.toggle(card.id)} shortcut="Ctrl+Click">
          <SquareCheck size={14} /> {selection.has(card.id) ? t('bulk.deselect') : t('bulk.select')}
        </MItem>
      )}
      {can('cards.edit') && (
        <MItem M={M} onSelect={() => setRenaming(true)}>
          <Pencil size={14} /> {t('common.rename')}
        </MItem>
      )}
      <MSep M={M} />
      {onNew && canCreate && (
        <MItem M={M} onSelect={onNew}>
          <Plus size={14} /> {t('menu.newCard')}
        </MItem>
      )}
      {canDuplicate && (
        <MItem
          M={M}
          onSelect={() => run.mutate(() => api.post(`/cards/${card.id}/duplicate`).then(() => toastSuccess(t('toast.duplicated', { title: card.title }))))}
        >
          <CopyPlus size={14} /> {t('menu.duplicate')}
        </MItem>
      )}
      {canCreate && b && (
        <MItem
          M={M}
          onSelect={async () => {
            const name = await askText({ title: t('templates.saveAs'), label: t('templates.name'), defaultValue: card.title, confirmLabel: t('common.save') })
            if (name === null) return
            run.mutate(() => api.post(`/cards/${card.id}/save-template`, { name }).then(() => toastSuccess(t('templates.saved', { name: name || card.title }))))
          }}
        >
          <LayoutTemplate size={14} /> {t('templates.saveAs')}
        </MItem>
      )}
      <MItem
        M={M}
        onSelect={() =>
          copyText(link).then((ok) => toast(ok ? t('menu.linkCopied') : link))
        }
      >
        <Link2 size={14} /> {t('menu.copyLink')}
      </MItem>
      <MItem M={M} onSelect={() => copyText(`#${card.number} ${card.title}`).then((ok) => toast(ok ? t('menu.copied') : `#${card.number} ${card.title}`))}>
        <Copy size={14} /> {t('menu.copyTitle')}
      </MItem>
      <MItem M={M} onSelect={() => calendar.toggle(card.id)}>
        <CalendarCheck size={14} /> {calendar.picked.has(card.id) ? t('feed.removeCard') : t('feed.addCard')}
      </MItem>
      {b && (
        <MItem M={M} onSelect={() => run.mutate(() => api.put(`/cards/${card.id}/watch`, { watching: !b.watching.has(card.id) }))}>
          {b.watching.has(card.id) ? <EyeOff size={14} /> : <Eye size={14} />} {b.watching.has(card.id) ? t('watch.stop') : t('watch.start')}
        </MItem>
      )}

      {(can('cards.edit') || can('cards.due') || (data && (can('cards.move') || can('cards.status') || can('cards.labels') || can('cards.assign')))) && <MSep M={M} />}
      {data && card.list_id && can('cards.move') && (
        <MSub M={M} icon={<ArrowRightLeft size={14} />} label={t('menu.moveTo')}>
          {data.lists.map((l) => (
            <MItem
              key={l.id}
              M={M}
              checked={l.id === card.list_id}
              onSelect={() =>
                l.id !== card.list_id &&
                run.mutate(async () => {
                  const pick = await pickStatusForMove(data, l.id, [card.status_id ?? null])
                  if (!pick) return
                  await api.post(`/cards/${card.id}/move`, { list_id: l.id, index: 1e9, ...pick })
                  toastSuccess(t('toast.moved', { title: card.title, to: l.name }))
                })
              }
            >
              {l.name}
            </MItem>
          ))}
        </MSub>
      )}
      {data && can('cards.status') && (
        <MSub M={M} icon={<CircleDot size={14} />} label={t('card.status')}>
          {data.statuses.map((s) => (
            <MItem
              key={s.id}
              M={M}
              checked={card.status_id === s.id}
              onSelect={() =>
                run.mutate(async () => {
                  // a status on several columns asks which one to move to (closing the popup changes nothing)
                  const pick = await pickColumnForStatus(data, s.id, card.list_id ? [card.list_id] : [])
                  if (pick) await api.patch(`/cards/${card.id}`, { status_id: s.id, ...pick })
                })
              }
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
              {s.name}
            </MItem>
          ))}
          <MItem M={M} checked={!card.status_id} onSelect={() => patch({ status_id: null })}>
            <span className="h-2.5 w-2.5 rounded-full border border-line" />
            {t('filter.noStatus')}
          </MItem>
        </MSub>
      )}
      {data && can('cards.edit') && (
        <MSub M={M} icon={<Star size={14} />} label={t('card.priority')}>
          {[3, 2, 1, 0].map((p) => (
            <MItem key={p} M={M} checked={card.priority === p} onSelect={() => patch({ priority: p })}>
              <span className="w-12 text-amber-500">{p ? '★'.repeat(p) : ''}</span>
              {p === 0 && <span className="text-muted">{t('filter.noPriority')}</span>}
            </MItem>
          ))}
        </MSub>
      )}
      {can('cards.due') && (
        <MSub M={M} icon={<CalendarClock size={14} />} label={t('card.due')}>
          <MItem M={M} onSelect={() => patch({ due_at: dueIn(0, card.due_at) })}>
            {t('menu.today')}
          </MItem>
          <MItem M={M} onSelect={() => patch({ due_at: dueIn(1, card.due_at) })}>
            {t('menu.tomorrow')}
          </MItem>
          <MItem M={M} onSelect={() => patch({ due_at: dueIn(7, card.due_at) })}>
            {t('menu.nextWeek')}
          </MItem>
          <MItem M={M} onSelect={onOpen}>
            {t('menu.pickDate')}
          </MItem>
          {card.due_at && (
            <>
              <MSep M={M} />
              <MItem M={M} onSelect={() => patch({ due_at: null })}>
                {t('menu.clearDue')}
              </MItem>
            </>
          )}
        </MSub>
      )}
      {data && can('cards.labels') && data.labels.length > 0 && (
        <MSub M={M} icon={<Tag size={14} />} label={t('card.labels')}>
          {data.labels.map((l) => (
            <MItem key={l.id} M={M} keepOpen checked={!!card.label_ids?.includes(l.id)} onSelect={() => setIds('labels', toggle(card.label_ids ?? [], l.id))}>
              <span className="h-3 w-3 rounded-sm" style={{ background: l.color }} />
              {l.name}
            </MItem>
          ))}
        </MSub>
      )}
      {data && can('cards.assign') && isMember && (
        <MItem M={M} onSelect={() => setIds('assignees', toggle(card.assignee_ids ?? [], me!.id))}>
          <UserCheck size={14} /> {mine ? t('menu.unassignMe') : t('menu.assignMe')}
        </MItem>
      )}
      {data && can('cards.edit') && (
        <MSub M={M} icon={<Palette size={14} />} label={t('card.color')}>
          <div className="grid grid-cols-6 gap-1 p-1">
            {[null, ...PALETTE].map((c) => (
              <M.Item
                key={c ?? 'none'}
                onSelect={() => patch({ color: c })}
                className="h-6 w-6 cursor-pointer rounded-full border border-line outline-none data-[highlighted]:ring-2 data-[highlighted]:ring-accent"
                style={{ background: c ?? 'transparent' }}
                aria-label={c ?? 'none'}
              />
            ))}
          </div>
        </MSub>
      )}
      {(can('cards.archive') || can('cards.delete')) && <MSep M={M} />}
      {can('cards.archive') && (
        <>
          <MItem
            M={M}
            danger
            onSelect={async () =>
              (await ask({ title: t('card.archive'), message: t('card.archiveConfirm'), confirmLabel: t('card.archive') })) &&
              run.mutate(() => api.del(`/cards/${card.id}`).then(() => (toastSuccess(t('toast.archived', { title: card.title })), onGone?.())))
            }
          >
            <Archive size={14} /> {t('card.archive')}
          </MItem>
        </>
      )}
      {can('cards.delete') && (
        <MItem M={M} danger onSelect={() => setPurging(true)}>
          <Trash2 size={14} /> {t('archive.deleteForever')}
        </MItem>
      )}
    </>
  )

  return (
    <>
      {dropdown ? (
        <RD.Root modal={false}>
          <RD.Trigger asChild>{children}</RD.Trigger>
          <RD.Portal>
            <RD.Content
              align="end"
              sideOffset={4}
              collisionPadding={8}
              className={clsx(contentCls, 'z-[60] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto')}
            >
              {items}
            </RD.Content>
          </RD.Portal>
        </RD.Root>
      ) : (
        <ContextMenu trigger={children}>{items}</ContextMenu>
      )}
      {purging && (
        <ConfirmDialog
          title={t('archive.deleteForever')}
          message={t('archive.purgeCardMsg', { title: `#${card.number} ${card.title}` })}
          confirmLabel={t('archive.deleteForever')}
          onConfirm={() => run.mutateAsync(() => api.del(`/cards/${card.id}/permanent`).then(() => (toastSuccess(t('toast.deleted')), onGone?.())))}
          onClose={() => setPurging(false)}
        />
      )}
      {renaming && (
        <RenameDialog
          value={card.title}
          onClose={() => setRenaming(false)}
          onSave={(title) => {
            patch({ title })
            setRenaming(false)
          }}
        />
      )}
    </>
  )
}

export function RenameDialog({ value, onSave, onClose, title }: { value: string; onSave: (v: string) => void; onClose: () => void; title?: string }) {
  const { t } = useTranslation()
  const [v, setV] = useState(value)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={title ?? t('common.rename')}>
      <form
        className="space-y-3 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (v.trim()) onSave(v.trim())
        }}
      >
        <Input value={v} onChange={(e) => setV(e.target.value)} autoFocus onFocus={(e) => e.currentTarget.select()} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary">{t('common.save')}</Button>
        </div>
      </form>
    </Dialog>
  )
}
