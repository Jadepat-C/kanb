/** The Department page: a department's members, their roles, the roles' permissions, its boards and its settings.
 * Super admins pick any department; others see their own, as far as their department role allows. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArchiveRestore, Building2, ExternalLink, Plus, ShieldCheck, Trash2, UserMinus, UserPlus } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import { ask } from '../components/dialogs'
import { toastError, toastSuccess } from '../components/toast'
import { Avatar, Button, ColorPicker, Input, Menu, MenuContent, MenuItem, MenuTrigger, Spinner } from '../components/ui'
import { api } from '../lib/api'
import { useMe } from '../lib/auth'
import { useDepartments } from '../lib/departments'
import { fmtRelative } from '../lib/prefs'
import { avatarUrl, label } from '../lib/user'
import { PersonHover } from '../components/PersonCard'

const PERMS = ['dept.edit', 'dept.members', 'dept.boards'] as const
type Perm = (typeof PERMS)[number]
type Tab = 'members' | 'roles' | 'boards' | 'settings'

interface DeptRole {
  id: string
  name: string
  permissions: Perm[]
  is_admin: boolean
}
interface DeptMember {
  id: string
  username: string
  display_name: string
  avatar_color: string
  avatar_id: string | null
  is_active: boolean
  role_id: string | null
}
interface Manage {
  department: { id: string; name: string; color: string; members_managed: boolean }
  roles: DeptRole[]
  members: DeptMember[]
  my: { permissions: Perm[]; super_admin: boolean; admin: boolean; add_remove: boolean; user_id: string }
}
interface DeptBoard {
  id: string
  name: string
  color: string
  archived_at: string | null
  updated_at: string
  created_by_name: string
  members: number
  cards: number
  i_am_member: boolean
}
interface Candidate {
  id: string
  username: string
  display_name: string
  avatar_color: string
  avatar_id: string | null
}

export function DepartmentPage() {
  const { t } = useTranslation()
  const { data: me } = useMe()
  const params = useParams()
  const nav = useNavigate()
  const deps = useDepartments()
  const [tab, setTab] = useState<Tab>('members')
  if (!me || !deps.data) return <Spinner />
  // super admins pick any department (their own first); others only have their own
  const id = params.id ?? (me.is_super_admin ? (me.department_id ?? deps.data[0]?.id) : me.department_id)
  if (!id || (!me.is_super_admin && (id !== me.department_id || me.department_perms.length === 0))) {
    return <Empty text={me.is_super_admin ? t('dept.noDepartments') : t('dept.none')} />
  }
  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Building2 size={20} /> {t('nav.department')}
        </h1>
        {me.is_super_admin && deps.data.length > 0 && (
          <select
            aria-label={t('dept.pick')}
            value={id}
            onChange={(e) => (setTab('members'), nav(`/department/${e.target.value}`))}
            className="h-9 rounded-md border border-line bg-surface px-2 text-sm"
          >
            {deps.data.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <DepartmentView key={id} id={id} tab={tab} onTab={setTab} />
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="mx-auto mt-10 max-w-md rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">{text}</p>
}

function DepartmentView({ id, tab, onTab }: { id: string; tab: Tab; onTab: (t: Tab) => void }) {
  const { t } = useTranslation()
  const q = useQuery({ queryKey: ['department', id], queryFn: () => api.get<Manage>(`/departments/${id}/manage`), retry: false })
  if (q.isError) return <Empty text={t('dept.none')} />
  if (!q.data) return <Spinner />
  const d = q.data
  const can = (p: Perm) => d.my.permissions.includes(p)
  const tabs: Tab[] = ['members', 'roles', ...(can('dept.boards') ? (['boards'] as Tab[]) : []), ...(can('dept.edit') ? (['settings'] as Tab[]) : [])]
  const current = tabs.includes(tab) ? tab : 'members'
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <span className="h-3 w-3 rounded-sm" style={{ background: d.department.color }} />
        <span className="font-medium">{d.department.name}</span>
        <span className="text-xs text-muted">{t('departments.members', { count: d.members.length })}</span>
      </div>
      <nav className="flex flex-wrap gap-1 border-b border-line" role="tablist">
        {tabs.map((k) => (
          <button
            key={k}
            role="tab"
            aria-selected={current === k}
            onClick={() => onTab(k)}
            className={clsx(
              '-mb-px border-b-2 px-3 py-1.5 text-sm cursor-pointer',
              current === k ? 'border-accent font-medium text-[var(--text)]' : 'border-transparent text-muted hover:text-[var(--text)]',
            )}
          >
            {t(`dept.${k}`)}
          </button>
        ))}
      </nav>
      {current === 'members' && <Members d={d} />}
      {current === 'roles' && <Roles d={d} />}
      {current === 'boards' && <Boards id={id} />}
      {current === 'settings' && <Settings d={d} />}
    </div>
  )
}

function useRefresh(id: string) {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['department', id] })
    qc.invalidateQueries({ queryKey: ['departments'] })
    qc.invalidateQueries({ queryKey: ['me'] })
  }
}

function Members({ d }: { d: Manage }) {
  const { t } = useTranslation()
  const id = d.department.id
  const refresh = useRefresh(id)
  const [filter, setFilter] = useState('')
  const canMembers = d.my.permissions.includes('dept.members')
  // roles I may hand out: never more than my own; the admin role only by admins
  const assignable = d.roles.filter((r) => (r.is_admin ? d.my.admin : r.permissions.every((p) => d.my.permissions.includes(p))))
  const candidates = useQuery({
    queryKey: ['department-candidates', id],
    queryFn: () => api.get<Candidate[]>(`/departments/${id}/candidates`),
    enabled: d.my.add_remove,
  })
  const setRole = useMutation({
    mutationFn: ({ user, role_id }: { user: DeptMember; role_id: string | null }) => api.put(`/departments/${id}/members/${user.id}/role`, { role_id }),
    onSuccess: (_r, { user, role_id }) =>
      (refresh(), toastSuccess(t('dept.roleSet', { name: user.display_name, role: d.roles.find((r) => r.id === role_id)?.name ?? t('dept.member') }))),
    onError: (e) => (refresh(), toastError(e)),
  })
  const add = useMutation({
    mutationFn: (c: Candidate) => api.post(`/departments/${id}/members`, { user_ids: [c.id] }),
    onSuccess: (_r, c) => (refresh(), candidates.refetch(), toastSuccess(t('dept.added', { name: c.display_name }))),
    onError: toastError,
  })
  const remove = useMutation({
    mutationFn: (m: DeptMember) => api.del(`/departments/${id}/members/${m.id}`),
    onSuccess: (_r, m) => (refresh(), candidates.refetch(), toastSuccess(t('dept.removed', { name: m.display_name }))),
    onError: toastError,
  })
  const shown = (candidates.data ?? []).filter((c) => !filter.trim() || `${c.display_name} ${c.username}`.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted">{t('dept.memberHint')}</p>
        {d.my.add_remove && (
          <Menu>
            <MenuTrigger asChild>
              <Button size="sm">
                <UserPlus size={14} /> {t('dept.add')}
              </Button>
            </MenuTrigger>
            <MenuContent align="end">
              <div className="p-1">
                <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('admin.search')} className="h-8" onKeyDown={(e) => e.stopPropagation()} />
              </div>
              {shown.length === 0 && <p className="px-2 py-1.5 text-xs text-muted">{t('dept.noCandidates')}</p>}
              {shown.slice(0, 50).map((c) => (
                <MenuItem key={c.id} onSelect={() => add.mutate(c)}>
                  <Avatar name={label(c)} color={c.avatar_color} src={avatarUrl(c.avatar_id)} size={20} />
                  <span className="truncate">{label(c)}</span>
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        )}
      </div>
      {canMembers && !d.my.add_remove && <p className="text-xs text-muted">{t('dept.addByAdmin')}</p>}
      <ul className="divide-y divide-[var(--border)] rounded-xl border border-line bg-surface">
        {d.members.map((m) => {
          const self = m.id === d.my.user_id && !d.my.super_admin
          const current = d.roles.find((r) => r.id === m.role_id)
          // their current role must be within mine (the admin role: only admins)
          const within = !current || (current.is_admin ? d.my.admin : current.permissions.every((p) => d.my.permissions.includes(p)))
          const canChange = canMembers && !self && within
          // the current role is always listed, so the list shows it even when I can't give it
          const options = canChange ? [...assignable, ...(current && !assignable.includes(current) ? [current] : [])] : current ? [current] : []
          return (
            <li key={m.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <PersonHover userId={m.id}>
                <Avatar name={label(m)} color={m.avatar_color} src={avatarUrl(m.avatar_id)} size={28} tip={false} />
              </PersonHover>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm">
                  {m.display_name}
                  {m.id === d.my.user_id && <span className="text-muted"> ({t('dept.you')})</span>}
                  {!m.is_active && <span className="ml-1.5 rounded bg-black/5 px-1.5 text-xs text-muted dark:bg-white/10">{t('dept.inactive')}</span>}
                </div>
                <div className="truncate text-xs text-muted">@{m.username}</div>
              </div>
              <select
                aria-label={t('dept.roleOf', { name: m.display_name })}
                title={self ? t('dept.ownRole') : undefined}
                value={m.role_id ?? ''}
                disabled={!canChange || setRole.isPending}
                onChange={(e) => setRole.mutate({ user: m, role_id: e.target.value || null })}
                className="h-8 max-w-[45vw] rounded-md border border-line bg-surface px-2 text-sm disabled:opacity-60 sm:max-w-56"
              >
                <option value="">{t('dept.member')}</option>
                {options.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              {d.my.add_remove && !self && within && (
                <button
                  className="rounded-md p-1.5 text-muted hover:bg-red-500/10 hover:text-red-600 cursor-pointer"
                  title={t('dept.remove', { name: m.display_name })}
                  aria-label={t('dept.remove', { name: m.display_name })}
                  onClick={async () => {
                    const ok = await ask({ title: t('dept.removeTitle', { name: m.display_name }), message: t('dept.removeMsg'), confirmLabel: t('common.remove'), danger: true })
                    if (ok) remove.mutate(m)
                  }}
                >
                  <UserMinus size={15} />
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Roles({ d }: { d: Manage }) {
  const { t } = useTranslation()
  const id = d.department.id
  const refresh = useRefresh(id)
  const [name, setName] = useState('')
  const edit = d.my.admin
  const create = useMutation({
    mutationFn: () => api.post(`/departments/${id}/roles`, { name: name.trim(), permissions: [] }),
    onSuccess: () => (setName(''), refresh()),
    onError: toastError,
  })
  const qc = useQueryClient()
  const patch = useMutation({
    mutationFn: ({ role, p }: { role: DeptRole; p: { name?: string; permissions?: Perm[] } }) => api.patch(`/department-roles/${role.id}`, p),
    // the box ticks straight away; a refusal puts it back
    onMutate: ({ role, p }) =>
      qc.setQueryData<Manage>(['department', id], (old) => old && { ...old, roles: old.roles.map((r) => (r.id === role.id ? { ...r, ...p } : r)) }),
    onSuccess: refresh,
    onError: (e) => (refresh(), toastError(e)),
  })
  const del = useMutation({ mutationFn: (role: DeptRole) => api.del(`/department-roles/${role.id}`), onSuccess: refresh, onError: toastError })
  const count = (r: DeptRole) => d.members.filter((m) => m.role_id === r.id).length
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">{t('dept.rolesHint')}</p>
      {d.roles.map((r) => (
        <section key={r.id} className="rounded-xl border border-line bg-surface p-3" data-testid={`dept-role-${r.name}`}>
          <div className="flex flex-wrap items-center gap-2">
            {r.is_admin && <ShieldCheck size={16} className="text-accent" />}
            <RoleName role={r} disabled={!edit} onSave={(n) => patch.mutate({ role: r, p: { name: n } })} />
            <span className="text-xs text-muted">{t('dept.roleCount', { count: count(r) })}</span>
            {edit && !r.is_admin && (
              <button
                className="ml-auto rounded-md p-1.5 text-muted hover:bg-red-500/10 hover:text-red-600 cursor-pointer"
                title={t('common.delete')}
                aria-label={t('common.delete')}
                onClick={async () => {
                  const ok = await ask({ title: t('dept.deleteRole', { name: r.name }), message: t('dept.deleteRoleMsg'), confirmLabel: t('common.delete'), danger: true })
                  if (ok) del.mutate(r)
                }}
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
          {r.is_admin && <p className="mt-1 text-xs text-muted">{t('dept.adminRole')}</p>}
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {PERMS.map((p) => (
              <label key={p} className={clsx('flex items-start gap-2 rounded-md p-1.5 text-sm', edit && !r.is_admin && 'hover:bg-black/5 dark:hover:bg-white/5')}>
                <input
                  type="checkbox"
                  className="mt-0.5 accent-[var(--color-accent)]"
                  checked={r.permissions.includes(p)}
                  disabled={!edit || r.is_admin}
                  onChange={(e) =>
                    patch.mutate({ role: r, p: { permissions: e.target.checked ? [...r.permissions, p] : r.permissions.filter((x) => x !== p) } })
                  }
                />
                <span>
                  <span className="block">{t(`dept.perm.${p}`)}</span>
                  <span className="block text-xs text-muted">{t(`dept.permHint.${p}`)}</span>
                </span>
              </label>
            ))}
          </div>
        </section>
      ))}
      {edit && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) create.mutate()
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('dept.newRole')} maxLength={80} className="max-w-xs" />
          <Button variant="primary" disabled={!name.trim() || create.isPending}>
            <Plus size={15} /> {t('dept.addRole')}
          </Button>
        </form>
      )}
    </div>
  )
}

function RoleName({ role, disabled, onSave }: { role: DeptRole; disabled: boolean; onSave: (n: string) => void }) {
  const { t } = useTranslation()
  const [v, setV] = useState(role.name)
  if (disabled) return <span className="font-medium">{role.name}</span>
  return (
    <Input
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => (v.trim() && v.trim() !== role.name ? onSave(v.trim()) : setV(role.name))}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      className="h-8 max-w-60 font-medium"
      aria-label={t('common.name')}
    />
  )
}

function Boards({ id }: { id: string }) {
  const { t } = useTranslation()
  const q = useQuery({ queryKey: ['department-boards', id], queryFn: () => api.get<DeptBoard[]>(`/departments/${id}/boards`) })
  const restore = useMutation({
    mutationFn: (b: DeptBoard) => api.post(`/boards/${b.id}/restore`),
    onSuccess: () => q.refetch(),
    onError: toastError,
  })
  if (!q.data) return <Spinner />
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">{t('dept.boardsHint')}</p>
      {q.data.length === 0 && <p className="text-sm text-muted">{t('dept.noBoards')}</p>}
      <ul className="divide-y divide-[var(--border)] rounded-xl border border-line bg-surface">
        {q.data.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
            <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: b.color }} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">
                {b.name}
                {b.archived_at && <span className="ml-1.5 rounded bg-black/5 px-1.5 text-xs font-normal text-muted dark:bg-white/10">{t('dept.archived')}</span>}
              </div>
              <div className="truncate text-xs text-muted">
                {t('dept.byWhom', { name: b.created_by_name })} · {t('dept.boardMeta', { members: b.members, cards: b.cards })} · {fmtRelative(b.updated_at)}
              </div>
            </div>
            {b.archived_at ? (
              <Button size="sm" onClick={() => restore.mutate(b)}>
                <ArchiveRestore size={13} /> {t('archive.restore')}
              </Button>
            ) : (
              <Link to={`/b/${b.id}`} className="flex items-center gap-1 rounded-md border border-line px-2.5 py-1 text-sm hover:bg-black/5 dark:hover:bg-white/5">
                <ExternalLink size={13} /> {t('dept.open')}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Settings({ d }: { d: Manage }) {
  const { t } = useTranslation()
  const id = d.department.id
  const refresh = useRefresh(id)
  const [name, setName] = useState(d.department.name)
  const save = useMutation({
    mutationFn: (p: { name?: string; color?: string }) => api.patch(`/departments/${id}`, p),
    onSuccess: () => (refresh(), toastSuccess(t('common.saved'))),
    onError: (e) => (setName(d.department.name), toastError(e)),
  })
  return (
    <div className="max-w-md space-y-3">
      <p className="text-xs text-muted">{t('dept.settingsHint')}</p>
      <Input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name.trim() !== d.department.name && save.mutate({ name: name.trim() })}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        maxLength={80}
        aria-label={t('common.name')}
      />
      <ColorPicker value={d.department.color} onChange={(c) => c && save.mutate({ color: c })} />
    </div>
  )
}
