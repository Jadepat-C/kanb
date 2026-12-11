/** The profile card that opens when hovering (or focusing) someone's name or picture. */
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Building2, CalendarDays, LayoutGrid, ListTodo, ShieldCheck, UserRound } from 'lucide-react'
import { HoverCard } from 'radix-ui'
import { createContext, useContext, useState, type ReactNode, type SyntheticEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useMatch } from 'react-router'
import { api } from '../lib/api'
import { fmtDate } from '../lib/prefs'
import { avatarUrl } from '../lib/user'
import { Avatar, Spinner } from './ui'
import { ContactLines } from './ContactInfo'
import type { ContactLink } from '../lib/types'

interface PersonCardData {
  id: string
  username: string
  display_name: string
  avatar_color: string
  avatar_id: string | null
  is_active: boolean
  is_super_admin: boolean
  created_at: string
  department: { name: string; color: string } | null
  department_role: string | null
  board_role: string | null
  shared_boards: { id: string; name: string; color: string }[]
  shared_count: number
  open_cards: number
  /** only when they show it (or it's you) */
  email: string | null
  show_email: boolean
  phone: string | null
  phone_code: string | null
  contact_links: ContactLink[]
  you: boolean
}

// the card sits in a portal, but React still bubbles its events to whatever holds the name
// (a card tile opens on click and drags on pointer down), so they stop here
const stop = (e: SyntheticEvent) => e.stopPropagation()

/** Told when a person card inside opens or closes, so a surrounding hover preview (a card tile's) can step aside. */
export const PersonCardOpen = createContext<((open: boolean) => void) | null>(null)

/** Is the pointer on a name or picture that has a person card? (A surrounding preview then doesn't open.) */
export const overPerson = () => !!document.querySelector('[data-person]:hover')

/** Wrap a name and/or picture; hovering it for a moment shows the person's card. No user id (e.g. a deleted account): just the children. */
export function PersonHover({ userId, children, className }: { userId: string | null | undefined; children: ReactNode; className?: string }) {
  const [open, setOpenState] = useState(false)
  const notify = useContext(PersonCardOpen)
  const setOpen = (o: boolean) => (setOpenState(o), notify?.(o))
  const board = useMatch('/b/:boardId')?.params.boardId
  if (!userId) return <>{children}</>
  return (
    <HoverCard.Root openDelay={400} closeDelay={150} open={open} onOpenChange={setOpen}>
      <HoverCard.Trigger asChild>
        <span className={clsx('inline-flex min-w-0 items-center', className)} data-person={userId}>
          {children}
        </span>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-[60] w-72 max-w-[calc(100vw-16px)] rounded-xl border border-line bg-surface p-3 text-sm shadow-lg"
          onClick={stop}
          onPointerDown={stop}
          onMouseDown={stop}
          onContextMenu={stop}
          onKeyDown={stop}
          data-testid="person-card"
        >
          {open && <PersonCardBody userId={userId} board={board} onNavigate={() => setOpen(false)} />}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  )
}

function PersonCardBody({ userId, board, onNavigate }: { userId: string; board?: string; onNavigate: () => void }) {
  const { t } = useTranslation()
  const q = useQuery({
    queryKey: ['person-card', userId, board ?? null],
    queryFn: () => api.get<PersonCardData>(`/users/${userId}/card${board ? `?board=${board}` : ''}`),
    staleTime: 60_000,
    retry: false,
  })
  if (q.isError) return <p className="text-xs text-muted">{t('person.gone')}</p>
  const p = q.data
  if (!p) return <div className="flex justify-center py-3"><Spinner /></div>
  return (
    <div className="space-y-2.5">
      <div className="flex items-start gap-3">
        <Avatar name={p.display_name} color={p.avatar_color} src={avatarUrl(p.avatar_id)} size={44} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{p.display_name}</div>
          <div className="truncate text-xs text-muted">@{p.username}</div>
          {p.department && (
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs" data-testid="person-department">
              <Building2 size={13} className="shrink-0" style={{ color: p.department.color }} />
              <span className="break-words">{p.department.name}</span>
              <span className="shrink-0 rounded bg-accent/10 px-1.5 py-px text-[11px] font-medium text-accent">{p.department_role ?? t('dept.member')}</span>
            </div>
          )}
          <div className="mt-1 flex flex-wrap gap-1">
            {p.you && <Badge>{t('person.you')}</Badge>}
            {p.is_super_admin && (
              <Badge>
                <ShieldCheck size={11} /> {t('person.superAdmin')}
              </Badge>
            )}
            {!p.is_active && <Badge warn>{t('person.inactive')}</Badge>}
          </div>
        </div>
      </div>
      <ul className="space-y-1.5 text-xs">
        {p.board_role && (
          <Row icon={<UserRound size={13} />}>
            {t('person.boardRole')} <span className="font-medium">{p.board_role}</span>
          </Row>
        )}
        <Row icon={<ListTodo size={13} />}>{t(p.you ? 'person.myOpenCards' : 'person.openCards', { count: p.open_cards })}</Row>
        {!p.you && p.shared_count > 0 && (
          <Row icon={<LayoutGrid size={13} />}>
            <span>
              {t('person.sharedBoards', { count: p.shared_count })}{' '}
              {p.shared_boards.map((b, i) => (
                <span key={b.id}>
                  {i > 0 && ', '}
                  <Link to={`/b/${b.id}`} onClick={onNavigate} className="text-accent hover:underline">
                    {b.name}
                  </Link>
                </span>
              ))}
              {p.shared_count > p.shared_boards.length && <span className="text-muted"> {t('person.andMore', { count: p.shared_count - p.shared_boards.length })}</span>}
            </span>
          </Row>
        )}
        <Row icon={<CalendarDays size={13} />}>
          <span className="text-muted">{t('person.joined', { date: fmtDate(p.created_at) })}</span>
        </Row>
      </ul>
      <ContactLines email={p.email && (p.show_email || !p.you) ? p.email : null} phone={p.phone} code={p.phone_code} links={p.contact_links ?? []} />
      {p.you && (
        <Link to="/profile" onClick={onNavigate} className="block text-xs text-accent hover:underline">
          {t('contact.edit')}
        </Link>
      )}
    </div>
  )
}

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <span className="mt-px shrink-0 text-muted">{icon}</span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </li>
  )
}

function Badge({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return (
    <span className={clsx('inline-flex items-center gap-1 rounded px-1.5 py-px text-[11px]', warn ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400' : 'bg-black/5 text-muted dark:bg-white/10')}>
      {children}
    </span>
  )
}
