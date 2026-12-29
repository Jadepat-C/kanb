import { pickColumnForStatus, pickStatusForMove } from '../lib/statusLinks'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  Archive,
  CalendarCheck,
  ArrowRightLeft,
  CalendarClock,
  Check,
  ChevronRight,
  Crown,
  Download,
  Eye,
  FileText,
  History,
  Info,
  Image as ImageIcon,
  Minus,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  Tag,
  Timer,
  Trash2,
  Upload,
  Users,
  X,
  ArchiveRestore,
} from 'lucide-react'
import { Dialog as RDialog } from 'radix-ui'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { api, fileUrl, upload } from '../lib/api'
import { useMe } from '../lib/auth'
import type { BoardHelpers, Viewer } from '../lib/board'
import { fmtDue, fmtStart } from '../lib/dates'
import { fmtDate, fmtRelative, fmtSize } from '../lib/prefs'
import { avatarUrl, label } from '../lib/user'
import type { Attachment, CardDetail, CardSummary, Label, TimelineItem } from '../lib/types'
import { CardContextMenu } from './CardMenu'
import { Stars } from './CardTile'
import { useCalendarPick } from './CalendarFeed'
import { Timesheet, useCardTime } from './TimeTracking'
import { fmtMinutes } from '../lib/time'
import { DateTimeInput } from './DateInput'
import { ConfirmDialog } from './ConfirmDialog'
import { ask } from './dialogs'
import { FilePreview, previewKind } from './FilePreview'
import { LiveEditor, type LiveEditorHandle, type Uploader } from './editor/LiveEditor'
import { Markdown } from './Markdown'
import { toast, toastError, toastSuccess } from './toast'
import { Avatar, Button, ColorPicker, Input, Popover, Spinner } from './ui'
import { PersonHover } from './PersonCard'
import { PickList } from './PickList'


/** "Due soon" reminder choices, minutes before the due date (1440 = the default). */
const REMIND = [0, 15, 60, 180, 1440, 2880, 10080]
/** Permissions that only let you look: an archived card keeps these and nothing else. */
const VIEW_PERMS = new Set(['time.view', 'analytics.view', 'archive.view'])

/** The board's helpers with every change switched off (an archived card is read-only until it's restored). */
function readOnly(b: BoardHelpers): BoardHelpers {
  return { ...b, can: (p) => VIEW_PERMS.has(p) && b.can(p), canCard: () => false, canAll: () => false, canCreateIn: () => false }
}

export function CardModal({
  cardId,
  b: boardHelpers,
  onClose,
  viewers = [],
  onEditingChange,
  archived = false,
  onRestore,
}: {
  cardId: string
  b: BoardHelpers
  onClose: () => void
  /** an archived card: shown read-only */
  archived?: boolean
  /** archived card: restore it (shown when allowed) */
  onRestore?: () => void
  /** other people who have this card open */
  viewers?: Viewer[]
  /** tells the board (and so everyone else) whether you're typing in this card */
  onEditingChange?: (editing: boolean) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const b = useMemo(() => (archived ? readOnly(boardHelpers) : boardHelpers), [archived, boardHelpers])
  const boardId = b.data!.board.id
  const summary = b.data!.cards.find((c) => c.id === cardId)
  const q = useQuery({ queryKey: ['card', cardId], queryFn: () => api.get<CardDetail>(`/cards/${cardId}`), retry: false })
  const [uploads, setUploads] = useState<{ name: string; pct: number }[]>([])
  // Activity / Timesheet tab under the description; the sidebar's time links open the Timesheet
  const [tab, setTab] = useState<CardTab>('activity')
  const [dragOver, setDragOver] = useState(false)
  const canEdit = b.canCard('cards.edit', summary)

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['card', cardId] })
    qc.invalidateQueries({ queryKey: ['timeline', cardId] })
    qc.invalidateQueries({ queryKey: ['board', boardId] })
  }
  const watch = useMutation({
    mutationFn: (watching: boolean) => api.put(`/cards/${cardId}/watch`, { watching }),
    onSuccess: (_r, watching) => {
      qc.setQueryData<CardDetail>(['card', cardId], (d) => d && { ...d, watching })
      qc.invalidateQueries({ queryKey: ['board', boardId] })
    },
    onError: toastError,
  })
  const patch = useMutation({
    mutationFn: (p: Record<string, unknown>) => api.patch(`/cards/${cardId}`, p),
    onSuccess: refresh,
    onError: toastError,
  })

  const uploader: Uploader = (file, inline, onProgress) =>
    upload<Attachment>(`/cards/${cardId}/attachments${inline ? '?inline=true' : ''}`, file, file.name, onProgress).then((a) => {
      if (!inline) refresh()
      return a
    })

  const uploadFiles = async (files: File[]) => {
    let done = 0
    for (const f of files) {
      setUploads((u) => [...u, { name: f.name, pct: 0 }])
      try {
        await upload(`/cards/${cardId}/attachments`, f, f.name, (pct) => setUploads((u) => u.map((x) => (x.name === f.name ? { ...x, pct } : x))))
        done++
      } catch (e) {
        toastError(e)
      } finally {
        setUploads((u) => u.filter((x) => x.name !== f.name))
      }
    }
    refresh()
    // only the files that made it: a refused upload already showed its own error
    if (done) toastSuccess(t('toast.uploaded', { count: done }))
  }

  const card = q.data?.card

  // "editing" = focus is in one of the card's text fields
  const editingRef = useRef(false)
  const updateEditing = () => {
    const el = document.activeElement as HTMLElement | null
    const now = !!el?.closest('[role=dialog]') && !!el.closest('.cm-editor, textarea, input[type=text], input:not([type])')
    if (now !== editingRef.current) {
      editingRef.current = now
      onEditingChange?.(now)
    }
  }
  useEffect(() => () => onEditingChange?.(false), [onEditingChange])
  // remember that I opened this card (feeds the "Recent" lists); archived cards aren't listed, so they aren't recorded
  useEffect(() => {
    if (archived) return
    api
      .post(`/cards/${cardId}/view`)
      .then(() => qc.invalidateQueries({ queryKey: ['recent'] }))
      .catch(() => {})
  }, [cardId, archived, qc])

  return (
    <RDialog.Root open onOpenChange={(o) => !o && onClose()}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <RDialog.Content
          aria-describedby={undefined}
          // Esc inside an inline form (e.g. fixing a time entry) closes that form, not the card
          onEscapeKeyDown={(e) => {
            if ((e.target as HTMLElement | null)?.closest?.('[data-esc-closes]')) e.preventDefault()
          }}
          onPointerDownOutside={(e) => {
            // ignore clicks inside portaled popovers
            if ((e.target as HTMLElement).closest('[data-radix-popper-content-wrapper]')) e.preventDefault()
          }}
          onFocus={updateEditing}
          onBlur={() => setTimeout(updateEditing, 0)}
          // full screen on phones; a floating panel from small tablets up
          className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-surface outline-none sm:inset-auto sm:left-1/2 sm:top-[3dvh] sm:max-h-[94dvh] sm:w-[calc(100vw-16px)] sm:max-w-5xl sm:-translate-x-1/2 sm:rounded-xl sm:border sm:border-line sm:shadow-2xl"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files') && b.canCard('attachments.upload', summary)) {
              e.preventDefault()
              setDragOver(true)
            }
          }}
          onDragLeave={(e) => e.currentTarget === e.target && setDragOver(false)}
          onDrop={(e) => {
            setDragOver(false)
            // drops inside the markdown editor are handled (and prevented) by the editor itself
            if (e.defaultPrevented || !b.canCard('attachments.upload', summary)) return
            e.preventDefault()
            uploadFiles([...e.dataTransfer.files])
          }}
        >
          {!card ? (
            <div className="p-8">
              <RDialog.Title className="sr-only">card</RDialog.Title>
              {q.isError ? <p className="text-muted">{t('errors.not_found')}</p> : <Spinner />}
            </div>
          ) : (
            <>
              {/* the header stays in view while the panel scrolls, so close and "⋯" are always reachable */}
              <div className="sticky top-0 z-10 bg-surface">
                {card.color && <div className="h-1.5 sm:rounded-t-xl" style={{ background: card.color }} />}
                <div className="flex items-start gap-2 px-4 pb-2 pt-3 sm:gap-3 sm:px-5 sm:pt-4">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 text-xs text-muted">
                      #{card.number} · {b.data!.lists.find((l) => l.id === card.list_id)?.name}
                    </div>
                    <Title value={card.title} disabled={!canEdit} onSave={(title) => patch.mutate({ title })} />
                    {archived && (
                      <div role="status" className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                        <Archive size={14} className="shrink-0" />
                        <span className="min-w-0 flex-1">{t('archive.readOnly')}</span>
                        {onRestore && (
                          <Button size="sm" onClick={onRestore}>
                            <ArchiveRestore size={13} /> {t('archive.restore')}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                  {viewers.length > 0 && (
                    <div className="flex shrink-0 items-center gap-1.5 self-center rounded-full bg-black/5 py-1 pl-1 pr-2.5 text-xs dark:bg-white/10">
                      <span className="flex -space-x-1.5">
                        {viewers.slice(0, 4).map((v) => (
                          <PersonHover key={v.user_id} userId={v.user_id}>
                            <span className={clsx('rounded-full', v.editing && 'ring-2 ring-amber-500')}>
                              <Avatar name={label(v)} color={v.avatar_color} src={avatarUrl(v.avatar_id)} size={22} tip={false} />
                            </span>
                          </PersonHover>
                        ))}
                      </span>
                      <span className="text-muted">
                        {viewers.some((v) => v.editing)
                          ? `${viewers
                              .filter((v) => v.editing)
                              .map((v) => label(v))
                              .join(', ')} ${t('presence.editing')}`
                          : t('presence.here')}
                      </span>
                    </div>
                  )}
                  {q.data && !archived && (
                    <button
                      className={clsx(
                        'flex shrink-0 items-center gap-1 rounded px-1.5 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer',
                        q.data.watching ? 'text-accent' : 'text-muted',
                      )}
                      aria-pressed={!!q.data.watching}
                      title={q.data.watching ? t('watch.stopHint') : t('watch.hint')}
                      disabled={watch.isPending}
                      onClick={() => watch.mutate(!q.data!.watching)}
                    >
                      <Eye size={18} />
                      <span className="hidden sm:inline">{q.data.watching ? t('watch.watching') : t('watch.start')}</span>
                    </button>
                  )}
                  {summary && (
                    <CardContextMenu dropdown card={{ ...summary, board_id: boardId }} b={b} onOpen={() => {}} onGone={onClose}>
                      <button
                        className="rounded p-1.5 text-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                        aria-label={t('common.more')}
                        title={t('common.more')}
                      >
                        <MoreHorizontal size={18} />
                      </button>
                    </CardContextMenu>
                  )}
                  <RDialog.Close className="rounded p-1.5 text-muted hover:bg-black/5 dark:hover:bg-white/10" aria-label={t('common.close')}>
                    <X size={18} />
                  </RDialog.Close>
                </div>
              </div>

              <div className="grid gap-6 px-4 pb-6 sm:px-5 md:grid-cols-[1fr_240px]">
                <div className="min-w-0 space-y-6">
                  <Section icon={<FileText size={15} />} title={t('card.description')}>
                    <DescriptionEditor
                      mentions={b.data!.members}
                      cardId={cardId}
                      value={card.description}
                      canEdit={canEdit}
                      upload={uploader}
                      onSaved={() => {
                        qc.invalidateQueries({ queryKey: ['timeline', cardId] })
                        qc.invalidateQueries({ queryKey: ['board', boardId] })
                      }}
                    />
                  </Section>

                  <Attachments
                    items={q.data!.attachments}
                    uploads={uploads}
                    canUpload={b.canCard('attachments.upload', summary)}
                    canDeleteAny={b.canCard('attachments.delete', summary)}
                    readOnly={archived}
                    b={b}
                    onUpload={uploadFiles}
                    onChanged={refresh}
                    dragOver={dragOver}
                  />

                  <Activity
                    cardId={cardId}
                    b={b}
                    readOnly={archived}
                    uploader={uploader}
                    tab={tab}
                    onTab={setTab}
                    patch={(p) => patch.mutate(p)}
                    details={<CardInfo cardId={cardId} card={q.data!.card} b={b} patch={(p) => patch.mutate(p)} onGone={onClose} />}
                  />
                </div>

                <Sidebar key={cardId} cardId={cardId} detail={q.data!} b={b} patch={(p) => patch.mutate(p)} />
              </div>
            </>
          )}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  )
}

function Section({ icon, title, action, children }: { icon: ReactNode; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <span className="text-muted">{icon}</span>
        <h3 className="text-sm font-semibold">{title}</h3>
        <div className="ml-auto">{action}</div>
      </div>
      {children}
    </section>
  )
}

function Title({ value, onSave, disabled }: { value: string; onSave: (v: string) => void; disabled: boolean }) {
  const [editing, setEditing] = useState(false)
  if (!editing || disabled)
    return (
      <RDialog.Title
        onClick={() => !disabled && setEditing(true)}
        className={clsx('text-xl font-semibold leading-snug [overflow-wrap:anywhere]', !disabled && 'cursor-text')}
      >
        {value}
      </RDialog.Title>
    )
  return (
    <>
      <RDialog.Title className="sr-only">{value}</RDialog.Title>
      <textarea
        defaultValue={value}
        autoFocus
        rows={2}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          const v = e.currentTarget.value.trim()
          if (v && v !== value) onSave(v)
          setEditing(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            e.currentTarget.blur()
          }
          if (e.key === 'Escape') {
            e.stopPropagation()
            setEditing(false)
          }
        }}
        className="w-full resize-none rounded-md border border-line bg-surface px-2 py-1 text-xl font-semibold outline-none focus:ring-2 focus:ring-accent/60"
      />
    </>
  )
}

function Attachments({
  items,
  uploads,
  canUpload,
  canDeleteAny,
  readOnly: locked = false,
  b,
  onUpload,
  onChanged,
  dragOver,
}: {
  items: Attachment[]
  uploads: { name: string; pct: number }[]
  canUpload: boolean
  canDeleteAny: boolean
  /** archived card: even your own files can't be removed */
  readOnly?: boolean
  b: BoardHelpers
  onUpload: (f: File[]) => void
  onChanged: () => void
  dragOver: boolean
}) {
  const { t } = useTranslation()
  const { data: me } = useMe()
  const input = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const del = useMutation({ mutationFn: (id: string) => api.del(`/attachments/${id}`), onSuccess: onChanged, onError: toastError })
  if (!canUpload && items.length === 0) return null
  return (
    <Section
      icon={<Paperclip size={15} />}
      title={`${t('card.attachments')}${items.length ? ` (${items.length})` : ''}`}
      action={
        canUpload && (
          <>
            <input ref={input} type="file" multiple hidden onChange={(e) => (onUpload([...(e.target.files ?? [])]), (e.target.value = ''))} />
            <Button variant="ghost" size="sm" onClick={() => input.current?.click()}>
              <Upload size={13} /> {t('card.upload')}
            </Button>
          </>
        )
      }
    >
      <div className={clsx('space-y-1.5 rounded-lg', dragOver && 'outline-2 outline-dashed outline-accent p-2')}>
        {dragOver && <p className="text-center text-sm text-accent">{t('card.dropHere')}</p>}
        {items.map((a, idx) => {
          const canPreview = previewKind(a) !== 'none'
          const isImage = a.content_type.startsWith('image/') && a.content_type !== 'image/svg+xml'
          const m = a.uploaded_by ? b.members.get(a.uploaded_by) : undefined
          const uploader = a.uploaded_by_name ?? (m ? label(m) : undefined)
          return (
            <div key={a.id} className="group flex items-center gap-3 rounded-lg border border-line p-2">
              <button type="button" onClick={() => setPreview(idx)} className="shrink-0 cursor-pointer" title={t('preview.open')}>
                {isImage ? (
                  <img src={fileUrl(a.id)} alt="" loading="lazy" className="h-10 w-14 rounded object-cover" />
                ) : (
                  <span className="flex h-10 w-14 items-center justify-center rounded bg-black/5 text-[10px] font-semibold uppercase text-muted dark:bg-white/10">
                    {a.filename.split('.').pop()?.slice(0, 4) ?? <FileText size={16} />}
                  </span>
                )}
              </button>
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => setPreview(idx)}
                  className="block max-w-full cursor-pointer truncate text-left text-sm font-medium hover:underline"
                >
                  {a.filename}
                </button>
                <div className="text-xs text-muted">
                  {!canPreview && `${t('preview.downloadOnly')} · `}
                  {fmtSize(a.size)} · {fmtRelative(a.created_at)}
                  {uploader && ` · ${uploader}`}
                </div>
              </div>
              <a href={`${fileUrl(a.id)}?download=1`} className="rounded p-1 text-muted hover:bg-black/5 dark:hover:bg-white/10" title="download">
                <Download size={15} />
              </a>
              {!locked && (canDeleteAny || a.uploaded_by === me?.id) && (
                <button
                  onClick={async () =>
                    (await ask({
                      title: t('common.delete'),
                      message: t('card.deleteAttachmentMsg', { name: a.filename }),
                      confirmLabel: t('common.delete'),
                      danger: true,
                    })) && del.mutate(a.id)
                  }
                  className="rounded p-1 text-muted opacity-0 hover:bg-red-500/10 hover:text-red-600 focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100 cursor-pointer"
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          )
        })}
        {preview !== null && items[preview] && <FilePreview items={items} index={preview} onIndex={setPreview} onClose={() => setPreview(null)} />}
        {uploads.map((u) => (
          <div key={u.name} className="rounded-lg border border-line p-2 text-sm text-muted">
            {t('card.uploading', { name: u.name, pct: u.pct })}
            <div className="mt-1 h-1 overflow-hidden rounded bg-black/5 dark:bg-white/10">
              <div className="h-full bg-accent transition-all" style={{ width: `${u.pct}%` }} />
            </div>
          </div>
        ))}
      </div>
    </Section>
  )
}

type CardTab = 'activity' | 'timesheet' | 'details'

/** The tab bar over comments/history and the timesheet; the timesheet tab shows the time logged so far. */
function CardTabs({ cardId, tab, onTab, action }: { cardId: string; tab: CardTab; onTab: (t: CardTab) => void; action?: ReactNode }) {
  const { t } = useTranslation()
  const total = useCardTime(cardId).data?.total_minutes ?? 0
  const tabCls = (on: boolean) =>
    clsx(
      'flex items-center gap-1.5 border-b-2 px-1 pb-1.5 text-sm cursor-pointer',
      on ? 'border-[var(--color-accent)] font-semibold' : 'border-transparent text-muted hover:text-[var(--text)]',
    )
  return (
    <div className="mb-3 flex items-end gap-4 border-b border-line">
      <div role="tablist" aria-label={t('card.tabs')} className="-mb-px flex gap-4">
        <button role="tab" id="tab-activity" aria-selected={tab === 'activity'} aria-controls="panel-activity" className={tabCls(tab === 'activity')} onClick={() => onTab('activity')}>
          <History size={15} /> {t('card.activity')}
        </button>
        <button role="tab" id="tab-timesheet" aria-selected={tab === 'timesheet'} aria-controls="panel-timesheet" className={tabCls(tab === 'timesheet')} onClick={() => onTab('timesheet')}>
          <Timer size={15} /> {t('time.sheet')}
          {total > 0 && <span className="rounded-full bg-black/5 px-1.5 text-xs font-medium tabular-nums dark:bg-white/10">{fmtMinutes(total)}</span>}
        </button>
        <button role="tab" id="tab-details" aria-selected={tab === 'details'} aria-controls="panel-details" className={tabCls(tab === 'details')} onClick={() => onTab('details')}>
          <Info size={15} /> {t('card.details')}
        </button>
      </div>
      {action && <div className="ml-auto pb-1.5">{action}</div>}
    </div>
  )
}

function Activity({
  cardId,
  b,
  readOnly: locked = false,
  uploader,
  tab,
  onTab,
  patch,
  details,
}: {
  cardId: string
  b: BoardHelpers
  /** archived card: even your own comments can't be changed */
  readOnly?: boolean
  uploader: Uploader
  tab: CardTab
  onTab: (t: CardTab) => void
  patch: (p: Record<string, unknown>) => void
  /** the Details tab's content */
  details: ReactNode
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { data: me } = useMe()
  const q = useQuery({ queryKey: ['timeline', cardId], queryFn: () => api.get<TimelineItem[]>(`/cards/${cardId}/timeline`) })
  const [showEvents, setShowEvents] = useState(true)
  const [editing, setEditing] = useState<string | null>(null)
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['timeline', cardId] })
    qc.invalidateQueries({ queryKey: ['board', b.data!.board.id] })
  }
  const add = useMutation({ mutationFn: (body: string) => api.post(`/cards/${cardId}/comments`, { body }), onSuccess: refresh, onError: toastError })
  const edit = useMutation({
    mutationFn: (p: { id: string; body: string }) => api.patch(`/comments/${p.id}`, { body: p.body }),
    onSuccess: () => (setEditing(null), refresh()),
    onError: toastError,
  })
  const del = useMutation({ mutationFn: (id: string) => api.del(`/comments/${id}`), onSuccess: refresh, onError: toastError })
  const composer = useRef<LiveEditorHandle>(null)
  const [draft, setDraft] = useState('')
  const post = () => {
    const body = composer.current?.getValue() ?? ''
    if (!body.trim() || add.isPending) return
    add.mutate(body, {
      onSuccess: () => {
        composer.current?.setValue('')
        setDraft('')
      },
    })
  }
  // the server sends names (incl. "[Deleted User] Name (username)" for removed accounts); members are a fallback
  const memberLabel = (id: string | null) => {
    const m = id ? b.members.get(id) : undefined
    return m ? label(m) : undefined
  }
  const name = (id: string | null, server?: string | null) => server || memberLabel(id) || '—'
  const pic = (id: string | null, server?: string | null) => avatarUrl(server ?? (id ? b.members.get(id)?.avatar_id : null))
  const color = (id: string | null, server?: string | null) => server || (id && b.members.get(id)?.avatar_color) || '#a1a1aa'
  const items = (q.data ?? []).filter((i) => showEvents || i.type === 'comment')

  // both panels stay mounted (hidden when not shown), so a half-written comment or log form survives a tab switch
  return (
    <section>
      <CardTabs
        cardId={cardId}
        tab={tab}
        onTab={onTab}
        action={
          tab === 'activity' && <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={showEvents} onChange={(e) => setShowEvents(e.target.checked)} className="accent-[var(--color-accent)]" />
            {t('card.showHistory')}
          </label>
        }
      />
      <div role="tabpanel" id="panel-timesheet" aria-labelledby="tab-timesheet" hidden={tab !== 'timesheet'}>
        <Timesheet cardId={cardId} patch={patch} />
      </div>
      <div role="tabpanel" id="panel-details" aria-labelledby="tab-details" hidden={tab !== 'details'}>
        {details}
      </div>
      <div role="tabpanel" id="panel-activity" aria-labelledby="tab-activity" hidden={tab !== 'activity'}>
      {b.can('comments.create') && me && (
        <div className="mb-4 flex gap-3">
          <Avatar name={label(me)} color={me.avatar_color} src={avatarUrl(me.avatar_id)} size={30} />
          <div className="min-w-0 flex-1 space-y-2">
            <LiveEditor
              mentions={b.data!.members}
              ref={composer}
              value=""
              upload={uploader}
              placeholder={t('card.commentPlaceholder')}
              onChange={(v) => setDraft(v)}
              onSubmit={post}
              minHeight={44}
            />
            {draft.trim() && (
              <div className="flex items-center gap-2">
                <Button variant="primary" size="sm" onClick={post} disabled={add.isPending}>
                  {t('card.post')}
                </Button>
                <span className="text-xs text-muted">Ctrl+Enter</span>
              </div>
            )}
          </div>
        </div>
      )}
      <ol className="space-y-3">
        {items.map((i) =>
          i.type === 'comment' ? (
            <li key={`c${i.id}`} className="flex gap-3">
              <PersonHover userId={i.author_id} className="self-start">
                <Avatar name={name(i.author_id, i.author_name)} color={color(i.author_id, i.author_color)} src={pic(i.author_id, i.author_avatar)} size={30} tip={!i.author_id} />
              </PersonHover>
              <div className="min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-3 py-2">
                <div className="mb-1 flex items-center gap-2 text-xs">
                  <PersonHover userId={i.author_id}>
                    <span className="font-semibold">{name(i.author_id, i.author_name)}</span>
                  </PersonHover>
                  {i.imported && <span className="text-muted">({t('import.importedComment')})</span>}
                  <span className="text-muted" title={fmtDate(i.created_at, true)}>
                    {fmtRelative(i.created_at)}
                    {i.edited && ` · ${t('card.edited')}`}
                  </span>
                  <span className="ml-auto flex gap-1">
                    {!locked && i.author_id === me?.id && (
                      <button onClick={() => setEditing(i.id)} className="text-muted hover:text-[var(--text)] cursor-pointer">
                        <Pencil size={13} />
                      </button>
                    )}
                    {!locked && (i.author_id === me?.id || b.can('comments.moderate')) && (
                      <button
                        onClick={async () =>
                          (await ask({ title: t('common.delete'), message: t('card.deleteCommentMsg'), confirmLabel: t('common.delete'), danger: true })) &&
                          del.mutate(i.id)
                        }
                        className="text-muted hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </span>
                </div>
                {editing === i.id ? (
                  <CommentEdit
                    mentions={b.data!.members}
                    body={i.body}
                    upload={uploader}
                    onCancel={() => setEditing(null)}
                    onSave={(body) => edit.mutate({ id: i.id, body })}
                  />
                ) : (
                  <Markdown source={i.body} />
                )}
              </div>
            </li>
          ) : (
            <li key={`e${i.id}`} className={clsx('flex gap-3 pl-1.5 text-xs text-muted', hasDiff(i) ? 'items-start' : 'items-center')}>
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/5 dark:bg-white/10">
                <EventIcon kind={i.kind} />
              </span>
              <span className="min-w-0">
                <PersonHover userId={i.data?.auto ? null : i.actor_id}>
                  <span className="font-medium text-[var(--text)]">{i.data?.auto ? t('bin.actor') : name(i.actor_id, i.actor_name)}</span>
                </PersonHover>{' '}
                <EventText kind={i.kind} data={i.data} />
                <span className="ml-1.5" title={fmtDate(i.created_at, true)}>
                  · {fmtRelative(i.created_at)}
                </span>
                {hasDiff(i) && <DescriptionDiff data={i.data} />}
              </span>
            </li>
          ),
        )}
      </ol>
      </div>
    </section>
  )
}

function EventIcon({ kind }: { kind: string }) {
  const s = 11
  if (kind === 'moved') return <ArrowRightLeft size={s} />
  if (kind.startsWith('attachment')) return <Paperclip size={s} />
  if (kind === 'labels') return <Tag size={s} />
  if (kind === 'assignees') return <Users size={s} />
  if (kind === 'owner') return <Crown size={s} />
  if (kind === 'due') return <CalendarClock size={s} />
  if (kind === 'archived') return <Archive size={s} />
  if (kind === 'created' || kind === 'imported') return <Plus size={s} />
  return <Pencil size={s} />
}

interface DiffLine {
  k: '+' | '-'
  s: string
}

/** A description edit that has its changed lines (older entries, and texts too long to compare, have none). */
const hasDiff = (e: { kind: string; data?: Record<string, unknown> | null }) => e.kind === 'description' && Array.isArray(e.data?.diff) && (e.data!.diff as unknown[]).length > 0

/** The lines a description edit added and removed, folded away until asked for. */
function DescriptionDiff({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const lines = data.diff as DiffLine[]
  const more = Number(data.more ?? 0)
  const added = lines.filter((l) => l.k === '+').length
  const removed = lines.length - added
  return (
    <span className="mt-0.5 block">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1 rounded text-[11px] text-accent hover:underline cursor-pointer">
        <ChevronRight size={11} className={clsx('transition-transform', open && 'rotate-90')} />
        {open ? t('event.hideChanges') : t('event.showChanges')}
        <span className="text-muted">
          <span className="text-green-600 dark:text-green-400">+{added}</span> <span className="text-red-600 dark:text-red-400">−{removed}</span>
        </span>
      </button>
      {open && (
        <span className="mt-1 block max-h-60 overflow-auto rounded-md border border-line font-mono text-[11px] leading-relaxed text-[var(--text)]" data-testid="description-diff">
          {lines.map((l, n) => (
            <span key={n} className={clsx('flex gap-1.5 px-2', l.k === '+' ? 'bg-green-500/10' : 'bg-red-500/10')}>
              <span aria-hidden className={clsx('w-3 shrink-0 select-none', l.k === '+' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400')}>
                {l.k === '+' ? '+' : '−'}
              </span>
              <span className={clsx('min-w-0 whitespace-pre-wrap break-words', l.k === '-' && 'line-through decoration-red-500/40')}>{l.s || ' '}</span>
            </span>
          ))}
          {more > 0 && <span className="block px-2 py-1 text-muted">{t('event.moreLines', { count: more })}</span>}
        </span>
      )}
    </span>
  )
}

function EventText({ kind, data }: { kind: string; data: Record<string, unknown> }) {
  const { t } = useTranslation()
  const d = data as Record<string, string & string[]>
  switch (kind) {
    case 'status':
      return <>{t('event.status', { from: d.from ?? t('event.noStatus'), to: d.to ?? t('event.noStatus') })}</>
    case 'priority':
      return <>{t('event.priority', { from: '★'.repeat(Number(d.from)) || '0', to: '★'.repeat(Number(d.to)) || '0' })}</>
    case 'due':
      return <>{d.to ? t('event.due', { to: fmtDue(d.to) }) : t('event.dueCleared')}</>
    case 'start':
      return <>{d.to ? t('event.start', { to: fmtStart(d.to) }) : t('event.startCleared')}</>
    case 'owner':
      return <>{d.from ? t('event.owner', { from: d.from, to: d.to ?? '?' }) : t('event.ownerSet', { to: d.to ?? '?' })}</>
    case 'labels':
    case 'dependencies':
    case 'assignees': {
      const parts = [
        d.added?.length ? t('event.added', { items: d.added.join(', ') }) : '',
        d.removed?.length ? t('event.removed', { items: d.removed.join(', ') }) : '',
      ].filter(Boolean)
      return <>{`${t(`event.${kind}`)}: ${parts.join('; ')}`}</>
    }
    default:
      return <>{t(`event.${kind}`, { ...d, defaultValue: kind })}</>
  }
}

/** The card's owner, and (for people who may edit the card) a list of members to hand it to. */
function OwnerPicker({ card, b, canEdit, onPick }: { card: CardDetail['card']; b: BoardHelpers; canEdit: boolean; onPick: (id: string) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const owner = card.owner_id ? b.members.get(card.owner_id) : undefined
  const chip = (
    <span className="flex min-w-0 items-center gap-1.5 text-sm">
      {owner ? (
        <>
          <Avatar name={label(owner)} color={owner.avatar_color} src={avatarUrl(owner.avatar_id)} size={20} />
          <span className="truncate">{label(owner)}</span>
        </>
      ) : (
        <span className="text-muted">{t('card.noOwner')}</span>
      )}
    </span>
  )
  if (!canEdit) return chip
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button
          className="flex w-full min-w-0 items-center gap-1 rounded-md py-0.5 pr-1 text-left hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          aria-label={t('card.changeOwner')}
          title={t('card.changeOwner')}
        >
          {chip}
          <Pencil size={12} className="ml-auto shrink-0 text-muted" />
        </button>
      }
    >
      <PickList
        items={b.data!.members}
        keyOf={(m) => m.user_id}
        textOf={label}
        placeholder={t('filter.findPerson')}
        empty={t('filter.noPeople')}
        selected={(m) => m.user_id === card.owner_id}
        onPick={(m) => {
          setOpen(false)
          if (m.user_id !== card.owner_id) onPick(m.user_id)
        }}
        row={(m) => (
          <>
            <Avatar name={label(m)} color={m.avatar_color} src={avatarUrl(m.avatar_id)} size={22} />
            <span className="flex-1 truncate">{label(m)}</span>
            {m.user_id === card.owner_id && <Crown size={14} className="text-amber-500" />}
          </>
        )}
      />
    </Popover>
  )
}

function Sidebar({
  cardId,
  detail,
  b,
  patch,
}: {
  cardId: string
  detail: CardDetail
  b: BoardHelpers
  patch: (p: Record<string, unknown>) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const card = detail.card
  const data = b.data!
  const canEdit = b.canCard('cards.edit', card)
  const canStatus = b.canCard('cards.status', card)
  const canAssign = b.canCard('cards.assign', card)
  const canLabels = b.canCard('cards.labels', card)
  const canDue = b.canCard('cards.due', card)
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['card', cardId] })
    qc.invalidateQueries({ queryKey: ['timeline', cardId] })
    qc.invalidateQueries({ queryKey: ['board', data.board.id] })
  }
  const move = useMutation({
    mutationFn: async (list_id: string) => {
      // a column with several linked statuses asks which one (closing the popup leaves the card where it is)
      const pick = await pickStatusForMove(data, list_id, [card.status_id])
      if (pick) await api.post(`/cards/${cardId}/move`, { list_id, index: 1e9, ...pick })
    },
    onSuccess: refresh,
    onError: toastError,
  })
  // labels / assignees: each change replaces the whole set, so quick clicks (remove one, then another) build on the
  // previous click rather than on the card as last loaded, and are sent one after the other
  const [pendingIds, setPendingIds] = useState<{ labels?: string[]; assignees?: string[] }>({})
  const pendingRef = useRef(pendingIds)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const labelIds = pendingIds.labels ?? card.label_ids
  const assigneeIds = pendingIds.assignees ?? card.assignee_ids
  const setIds = (kind: 'labels' | 'assignees', ids: string[]) => {
    const put = (v: typeof pendingIds) => ((pendingRef.current = v), setPendingIds(v))
    put({ ...pendingRef.current, [kind]: ids })
    const settle = () => pendingRef.current[kind] === ids && put({ ...pendingRef.current, [kind]: undefined })
    chain.current = chain.current
      .then(() => api.put(`/cards/${cardId}/${kind}`, { ids }))
      .then(
        () => qc.invalidateQueries({ queryKey: ['card', cardId] }),
        (err) => toastError(err),
      )
      .then(() => (settle(), refresh()))
  }
  const toggle = (arr: string[], id: string) => (arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id])

  return (
    <aside className="space-y-4 text-sm">
      {/* same label height as the section headings on the left, so the column box lines up with the description box */}
      <Prop label={t('card.column')} heading>
        <select
          value={card.list_id}
          disabled={!b.canCard('cards.move', card)}
          onChange={(e) => move.mutate(e.target.value)}
          className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm"
        >
          {data.lists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </Prop>

      <Prop label={t('card.status')}>
        <div className="flex flex-wrap gap-1">
          {data.statuses.map((s) => (
            <button
              key={s.id}
              disabled={!canStatus}
              onClick={async () => {
                if (card.status_id === s.id) return patch({ status_id: null })
                // a status on several columns asks which one to move to (closing the popup changes nothing)
                const pick = await pickColumnForStatus(data, s.id, [card.list_id])
                if (pick) patch({ status_id: s.id, ...pick })
              }}
              className={clsx(
                'flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs enabled:cursor-pointer',
                card.status_id === s.id ? 'font-semibold' : 'border-line text-muted enabled:hover:bg-black/5 dark:enabled:hover:bg-white/5',
              )}
              style={card.status_id === s.id ? { borderColor: s.color, background: `${s.color}22` } : undefined}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
              {s.name}
              {s.is_done && <Check size={12} className="text-done" />}
            </button>
          ))}
        </div>
        {card.done_at && data.statuses.find((s) => s.id === card.status_id)?.is_done && (
          <p className="mt-1 text-xs text-done">{t('card.doneAt', { when: fmtDate(card.done_at, true) })}</p>
        )}
      </Prop>

      <Prop label={t('card.priority')}>
        <Stars value={card.priority} size={18} onChange={canEdit ? (priority) => patch({ priority }) : undefined} />
      </Prop>

      <Prop label={t('card.owner')}>
        <OwnerPicker card={card} b={b} canEdit={canEdit} onPick={(owner_id) => patch({ owner_id })} />
      </Prop>

      <Prop label={t('card.assignees')}>
        <div className="flex flex-wrap items-center gap-1">
          {assigneeIds.map((id) => {
            const m = b.members.get(id)
            return m ? (
              <span key={id} className={clsx('flex items-center gap-1 rounded-full bg-black/5 py-0.5 pl-0.5 text-xs dark:bg-white/10', canAssign ? 'pr-0.5' : 'pr-2')}>
                <PersonHover userId={id} className="gap-1">
                  <Avatar name={label(m)} color={m.avatar_color} src={avatarUrl(m.avatar_id)} size={20} tip={false} />
                  {label(m)}
                </PersonHover>
                {canAssign && (
                  <button
                    onClick={() => setIds('assignees', assigneeIds.filter((x) => x !== id))}
                    title={t('common.remove')}
                    aria-label={`${t('common.remove')}: ${label(m)}`}
                    className="rounded-full p-0.5 touch:p-1 text-muted hover:bg-black/10 hover:text-red-600 dark:hover:bg-white/15 cursor-pointer"
                  >
                    <Minus size={12} />
                  </button>
                )}
              </span>
            ) : null
          })}
          {canAssign && (
            <Popover
              trigger={
                <button className="rounded-full p-1 text-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer">
                  <Plus size={15} />
                </button>
              }
            >
              <PickList
                items={data.members}
                keyOf={(m) => m.user_id}
                textOf={label}
                placeholder={t('filter.findPerson')}
                empty={t('filter.noPeople')}
                selected={(m) => assigneeIds.includes(m.user_id)}
                onPick={(m) => setIds('assignees', toggle(assigneeIds, m.user_id))}
                row={(m) => (
                  <>
                    <Avatar name={label(m)} color={m.avatar_color} src={avatarUrl(m.avatar_id)} size={22} />
                    <span className="flex-1 truncate">{label(m)}</span>
                    {assigneeIds.includes(m.user_id) && <Check size={14} />}
                  </>
                )}
              />
            </Popover>
          )}
        </div>
      </Prop>

      <Prop label={t('card.labels')}>
        <div className="flex flex-wrap items-center gap-1">
          {labelIds.map((id) => {
            const l = b.labels.get(id)
            return l ? (
              <span key={id} className={clsx('flex items-center gap-0.5 rounded py-0.5 pl-2 text-xs font-medium text-white', canLabels ? 'pr-0.5' : 'pr-2')} style={{ background: l.color }}>
                {l.name}
                {canLabels && (
                  <button
                    onClick={() => setIds('labels', labelIds.filter((x) => x !== id))}
                    title={t('common.remove')}
                    aria-label={`${t('common.remove')}: ${l.name}`}
                    className="rounded p-0.5 touch:p-1 text-white/70 hover:bg-black/20 hover:text-white cursor-pointer"
                  >
                    <Minus size={12} />
                  </button>
                )}
              </span>
            ) : null
          })}
          {canLabels && (
            <Popover
              trigger={
                <button className="rounded-full p-1 text-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer">
                  <Plus size={15} />
                </button>
              }
            >
              <LabelPicker
                labels={data.labels}
                selected={labelIds}
                canCreate={b.can('labels.manage')}
                boardId={data.board.id}
                onToggle={(id) => setIds('labels', toggle(labelIds, id))}
              />
            </Popover>
          )}
        </div>
      </Prop>

      <Prop label={t('card.start')}>
        <div className="flex gap-1">
          <div className="min-w-0 flex-1">
            <DateTimeInput kind="start" value={card.start_at} disabled={!canDue} onChange={(iso) => patch({ start_at: iso })} />
          </div>
          {card.start_at && canDue && (
            <Button variant="ghost" size="sm" onClick={() => patch({ start_at: null })} title={t('common.clear')}>
              <X size={14} />
            </Button>
          )}
        </div>
      </Prop>

      {card.start_at && (
        <ReminderSelect
          label={t('card.startRemind')}
          hint={t('card.startRemindHint')}
          value={card.start_remind_minutes}
          disabled={!canDue}
          onChange={(m) => patch({ start_remind_minutes: m })}
        />
      )}

      <Prop label={t('card.due')}>
        <div className="flex gap-1">
          <div className="min-w-0 flex-1">
            <DateTimeInput kind="due" value={card.due_at} disabled={!canDue} onChange={(iso) => patch({ due_at: iso })} />
          </div>
          {card.due_at && canDue && (
            <Button variant="ghost" size="sm" onClick={() => patch({ due_at: null })} title={t('common.clear')}>
              <X size={14} />
            </Button>
          )}
        </div>
      </Prop>

      {card.due_at && (
        <ReminderSelect
          label={t('card.remind')}
          hint={t('card.remindHint')}
          value={card.remind_minutes}
          disabled={!canDue}
          onChange={(m) => patch({ remind_minutes: m })}
        />
      )}

      <CalendarPickButton cardId={cardId} />

      <Dependencies cardId={cardId} b={b} />

      {detail.attachments.length === 0 && !b.canCard('attachments.upload', card) ? null : (
        <p className="flex items-center gap-1 text-[11px] text-muted">
          <ImageIcon size={12} /> {t('card.markdownHint')}
        </p>
      )}
    </aside>
  )
}

/** The Details tab: the card's colour, when it was created and changed, and archiving or deleting it. */
function CardInfo({ cardId, card, b, patch, onGone }: { cardId: string; card: CardDetail['card']; b: BoardHelpers; patch: (p: Record<string, unknown>) => void; onGone: () => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const boardId = b.data!.board.id
  const canEdit = b.canCard('cards.edit', card)
  const canArchive = b.canCard('cards.archive', card)
  const canDelete = b.canCard('cards.delete', card)
  const [purging, setPurging] = useState(false)
  const archive = useMutation({
    mutationFn: () => api.del(`/cards/${cardId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['board', boardId] })
      toastSuccess(t('toast.archived', { title: card.title }))
      onGone()
    },
    onError: toastError,
  })
  const creator = card.created_by_name || (card.created_by && b.members.get(card.created_by) ? label(b.members.get(card.created_by)!) : null)
  return (
    <div className="space-y-5" data-testid="card-details">
      <Prop label={t('card.color')}>
        <ColorPicker value={card.color} allowNone onChange={(color) => canEdit && patch({ color })} />
      </Prop>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted">{t('card.created')}</dt>
        <dd>
          {fmtDate(card.created_at, true)}
          {creator && <span className="text-muted"> · {creator}</span>}
        </dd>
        <dt className="text-muted">{t('card.updated')}</dt>
        <dd title={fmtDate(card.updated_at, true)}>
          {fmtDate(card.updated_at, true)} <span className="text-muted">({fmtRelative(card.updated_at)})</span>
        </dd>
      </dl>

      {(canArchive || canDelete) && (
        <div className="flex flex-wrap gap-2 border-t border-line pt-4">
          {canArchive && (
            <Button
              variant="outline"
              size="sm"
              onClick={async () =>
                (await ask({ title: t('card.archive'), message: t('card.archiveConfirm'), confirmLabel: t('card.archive') })) && archive.mutate()
              }
            >
              <Archive size={14} /> {t('card.archive')}
            </Button>
          )}
          {canDelete && (
            <Button variant="outline" size="sm" className="text-red-600" onClick={() => setPurging(true)}>
              <Trash2 size={14} /> {t('archive.deleteForever')}
            </Button>
          )}
        </div>
      )}
      {purging && (
        <ConfirmDialog
          title={t('archive.deleteForever')}
          message={t('archive.purgeCardMsg', { title: `#${card.number} ${card.title}` })}
          confirmLabel={t('archive.deleteForever')}
          onConfirm={() =>
            api.del(`/cards/${cardId}/permanent`).then(() => {
              qc.invalidateQueries({ queryKey: ['board', boardId] })
              toastSuccess(t('toast.deleted'))
              onGone()
            }, toastError)
          }
          onClose={() => setPurging(false)}
        />
      )}
    </div>
  )
}

/** How long before a date its reminder goes out: null = the default (1 day), 0 = none, or a custom number of minutes. */
function ReminderSelect({ label, hint, value, disabled, onChange }: { label: string; hint: string; value: number | null; disabled: boolean; onChange: (m: number | null) => void }) {
  const { t } = useTranslation()
  return (
    <Prop label={label}>
      <select
        value={value ?? 1440}
        disabled={disabled}
        title={hint}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value) === 1440 ? null : Number(e.target.value))}
        className="h-9 w-full rounded-md border border-line bg-surface px-2 text-sm disabled:opacity-60"
      >
        {[...REMIND, ...(value != null && !REMIND.includes(value) ? [value] : [])].map((m) => (
          <option key={m} value={m}>
            {REMIND.includes(m) ? t(`card.remindOpt.${m}`) : t('card.remindCustom', { n: m })}
          </option>
        ))}
      </select>
    </Prop>
  )
}

function Prop({ label, heading, children }: { label: string; heading?: boolean; children: ReactNode }) {
  return (
    <div>
      <div className={clsx('text-xs font-medium text-muted', heading ? 'mb-2 flex h-5 items-center' : 'mb-1')}>{label}</div>
      {children}
    </div>
  )
}

function LabelPicker({
  labels,
  selected,
  canCreate,
  boardId,
  onToggle,
}: {
  labels: Label[]
  selected: string[]
  canCreate: boolean
  boardId: string
  onToggle: (id: string) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [color, setColor] = useState<string | null>('#2f5bd3')
  const create = useMutation({
    mutationFn: () => api.post<Label>(`/boards/${boardId}/labels`, { name, color }),
    onSuccess: (l) => {
      setName('')
      qc.invalidateQueries({ queryKey: ['board', boardId] })
      onToggle(l.id)
    },
    onError: toastError,
  })
  return (
    <div className="space-y-2">
      <PickList
        items={labels}
        keyOf={(l) => l.id}
        textOf={(l) => l.name}
        placeholder={t('filter.findLabel')}
        empty={t('filter.noLabels')}
        selected={(l) => selected.includes(l.id)}
        onPick={(l) => onToggle(l.id)}
        row={(l) => (
          <>
            <span className="h-3.5 w-3.5 rounded" style={{ background: l.color }} />
            <span className="flex-1 truncate">{l.name}</span>
            {selected.includes(l.id) && <Check size={14} />}
          </>
        )}
      />
      {canCreate && (
        <form
          className="space-y-2 border-t border-line pt-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) create.mutate()
            else toast(t('errors.name_required'), 'error')
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('settings.newLabel')} className="h-8" />
          <ColorPicker value={color} onChange={setColor} />
          <Button variant="primary" size="sm" className="w-full">
            <Plus size={14} /> {t('common.create')}
          </Button>
        </form>
      )}
    </div>
  )
}

/** Description: always-on live-preview editor with debounced autosave (the server folds consecutive edits into one log entry). */
function DescriptionEditor({
  mentions,
  cardId,
  value,
  canEdit,
  upload,
  onSaved,
}: {
  mentions: { username: string; display_name: string }[]
  cardId: string
  value: string
  canEdit: boolean
  upload: Uploader
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const [state, setState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle')
  const latest = useRef(value)
  const saved = useRef(value)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const inflight = useRef<Promise<unknown> | null>(null)
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved

  const save = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current)
    if (inflight.current) await inflight.current.catch(() => {})
    const v = latest.current
    if (v === saved.current) {
      setState((s) => (s === 'dirty' || s === 'error' ? 'saved' : s))
      return
    }
    setState('saving')
    const p = api.patch(`/cards/${cardId}`, { description: v })
    inflight.current = p
    try {
      await p
      saved.current = v
      setState(latest.current === v ? 'saved' : 'dirty')
      onSavedRef.current()
    } catch (e) {
      setState('error')
      // retry network/server hiccups; a 4xx (no permission, card archived) won't fix itself
      const status = (e as { status?: number }).status ?? 0
      if (status === 0 || status >= 500) timer.current = setTimeout(save, 5000)
      else toastError(e)
    } finally {
      inflight.current = null
    }
  }, [cardId])

  // someone else changed it while we have no unsaved edits -> follow the server
  useEffect(() => {
    if (latest.current === saved.current) {
      latest.current = value
      saved.current = value
    }
  }, [value])

  // flush on close / navigation; warn before leaving the page with unsaved text
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (latest.current !== saved.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      clearTimeout(timer.current)
      if (latest.current !== saved.current) {
        api.patch(`/cards/${cardId}`, { description: latest.current }).then(() => onSavedRef.current(), toastError)
      }
    }
  }, [cardId])

  if (!canEdit && !value.trim()) return <p className="text-sm italic text-muted">{t('card.noDescription').split('.')[0]}</p>

  const indicator =
    state === 'saving'
      ? t('editor.saving')
      : state === 'saved'
        ? `✓ ${t('editor.saved')}`
        : state === 'dirty'
          ? t('editor.unsaved')
          : state === 'error'
            ? t('editor.saveFailed')
            : ''

  return (
    <LiveEditor
      mentions={mentions}
      value={value}
      readOnly={!canEdit}
      upload={upload}
      holdExternal={() => latest.current !== saved.current}
      toolbar
      toolbarExtra={<span className={state === 'error' ? 'text-red-600' : undefined}>{indicator}</span>}
      placeholder={t('editor.placeholder')}
      minHeight={120}
      onChange={(v) => {
        latest.current = v
        setState('dirty')
        clearTimeout(timer.current)
        timer.current = setTimeout(save, 1200)
      }}
      onBlur={() => void save()}
      onSubmit={() => void save()}
    />
  )
}

function CommentEdit({
  body,
  upload,
  onSave,
  onCancel,
  mentions,
}: {
  body: string
  upload: Uploader
  onSave: (b: string) => void
  onCancel: () => void
  mentions: { username: string; display_name: string }[]
}) {
  const { t } = useTranslation()
  const ref = useRef<LiveEditorHandle>(null)
  const save = () => {
    const v = ref.current?.getValue() ?? ''
    if (v.trim()) onSave(v)
  }
  return (
    <div className="space-y-2">
      <LiveEditor ref={ref} mentions={mentions} value={body} upload={upload} autoFocus onSubmit={save} onEscape={() => (onCancel(), true)} minHeight={44} />
      <div className="flex gap-2">
        <Button variant="primary" size="sm" onClick={save}>
          {t('common.save')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  )
}

/** "Waits for" (this card can't start until those finish) and "Blocking" (cards waiting for this one). */
function Dependencies({ cardId, b }: { cardId: string; b: BoardHelpers }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [, setSp] = useSearchParams()
  const [q, setQ] = useState('')
  const search = useRef<HTMLInputElement>(null)
  // what this card waits for, as last chosen here: several quick picks each build on the one before (every save
  // replaces the whole set) and are sent one after the other, so none is lost while the board reloads
  const [pending, setPending] = useState<string[] | null>(null)
  const pendingRef = useRef<string[] | null>(null)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const data = b.data!
  const byId = new Map(data.cards.map((c) => [c.id, c]))
  const me = byId.get(cardId)
  const myDeps = pending ?? me?.depends_on ?? []
  const waits = myDeps.map((id) => byId.get(id)).filter((c): c is CardSummary => !!c)
  const blocking = data.cards.filter((c) => c.depends_on.includes(cardId))
  const can = b.canCard('cards.dependencies', me)
  if (!me || (!can && waits.length === 0 && blocking.length === 0)) return null
  // everything that (directly or indirectly) waits for this card: picking one of those would make a loop
  const downstream = new Set<string>([cardId])
  for (let grew = true; grew;) {
    grew = false
    for (const c of data.cards) if (!downstream.has(c.id) && c.depends_on.some((d) => downstream.has(d))) (downstream.add(c.id), (grew = true))
  }
  const candidates = data.cards
    .filter((c) => !downstream.has(c.id) && !myDeps.includes(c.id))
    .filter((c) => !q.trim() || `#${c.number} ${c.title}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((x, y) => x.number - y.number)
    .slice(0, 50)
  const send = (target: string, ids: string[]) =>
    (chain.current = chain.current
      .then(() => api.put(`/cards/${target}/dependencies`, { ids }))
      .then(
        () => qc.invalidateQueries({ queryKey: ['board', data.board.id] }),
        (err) => toastError(err),
      )
      .then(() => qc.invalidateQueries({ queryKey: ['timeline', target] })))
  const setMine = (ids: string[]) => {
    pendingRef.current = ids
    setPending(ids)
    send(cardId, ids).then(() => {
      // the board has the last pick by now: show it from there again
      if (pendingRef.current === ids) {
        pendingRef.current = null
        setPending(null)
      }
    })
  }
  const pick = (id: string) => {
    // focus stays in the search box, so the list stays open for the next card
    search.current?.focus()
    setMine([...(pendingRef.current ?? me.depends_on), id])
    setQ('')
  }
  const open = (id: string) => setSp((sp) => (sp.set('card', id), sp))
  const chip = (c: CardSummary, onRemove?: () => void) => (
    <span key={c.id} className="flex max-w-full items-center gap-1 rounded-md border border-line py-0.5 pl-1.5 pr-0.5 text-xs">
      <button onClick={() => open(c.id)} className="min-w-0 truncate hover:underline cursor-pointer" title={`#${c.number} ${c.title}`}>
        {c.done && <span className="text-done">✓ </span>}
        <span className="text-muted">#{c.number}</span> <span className={c.done ? 'text-muted line-through' : ''}>{c.title}</span>
      </button>
      {onRemove && (
        <button onClick={onRemove} title={t('common.remove')} className="shrink-0 rounded p-0.5 text-muted hover:text-red-600 cursor-pointer">
          <X size={12} />
        </button>
      )}
    </span>
  )
  return (
    <>
      <Prop label={t('deps.waitsFor')}>
        <div className="flex flex-wrap items-center gap-1">
          {waits.map((c) => chip(c, can ? () => setMine((pendingRef.current ?? me.depends_on).filter((x) => x !== c.id)) : undefined))}
          {waits.length === 0 && <span className="text-xs text-muted">{t('deps.none')}</span>}
          {can && (
            <Popover
              trigger={
                <button className="rounded-md border border-dashed border-line px-1.5 py-0.5 text-xs text-muted hover:text-[var(--text)] cursor-pointer">
                  <Plus size={12} className="inline" /> {t('deps.add')}
                </button>
              }
            >
              <Input
                ref={search}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  // Enter takes the first match
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && q.trim() && candidates[0]) {
                    e.preventDefault()
                    pick(candidates[0].id)
                  }
                }}
                placeholder={t('deps.search')}
                className="mb-1 h-8 text-xs"
                autoFocus
              />
              <div className="max-h-60 overflow-y-auto">
                {candidates.map((c) => (
                  <button
                    key={c.id}
                    // keep the focus in the search box (a focused row that vanishes would close the list)
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(c.id)}
                    className="block w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  >
                    <span className="text-muted">#{c.number}</span> {c.title}
                  </button>
                ))}
                {candidates.length === 0 && <p className="p-2 text-xs text-muted">{t('search.noResults')}</p>}
              </div>
              <p className="mt-1 border-t border-line pt-1 text-[10px] text-muted">{t('deps.pickHint')} {t('deps.loopHint')}</p>
            </Popover>
          )}
        </div>
      </Prop>
      {blocking.length > 0 && (
        <Prop label={t('deps.blocking')}>
          <div className="flex flex-wrap gap-1">
            {blocking.map((c) =>
              chip(
                c,
                can
                  ? () =>
                      send(
                        c.id,
                        c.depends_on.filter((x) => x !== cardId),
                      )
                  : undefined,
              ),
            )}
          </div>
        </Prop>
      )}
    </>
  )
}

function CalendarPickButton({ cardId }: { cardId: string }) {
  const { t } = useTranslation()
  const { picked, toggle } = useCalendarPick()
  const on = picked.has(cardId)
  return (
    <button
      onClick={() => toggle(cardId)}
      className={clsx(
        'flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs cursor-pointer',
        on ? 'border-accent bg-accent/10 font-medium' : 'border-line text-muted hover:bg-black/5 dark:hover:bg-white/5',
      )}
    >
      <CalendarCheck size={13} /> {on ? t('feed.inFeed') : t('feed.addCard')}
    </button>
  )
}
