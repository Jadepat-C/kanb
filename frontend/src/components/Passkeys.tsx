import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fingerprint, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../lib/api'
import { errorText } from '../lib/i18n'
import { createPasskey, type CreationOptions, PasskeyCancelled, passkeysSupported } from '../lib/passkeys'
import { fmtRelative } from '../lib/prefs'
import { toastError } from './toast'
import { Button, Dialog, Field, Input, PasswordInput } from './ui'

interface Passkey {
  id: string
  name: string
  synced: boolean
  created_at: string
  last_used_at: string | null
}

/** Profile → Security: sign in with a fingerprint, face or device PIN instead of the password. */
export function PasskeysSection({ hasPassword }: { hasPassword: boolean }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<Passkey | null>(null)
  const [removing, setRemoving] = useState<Passkey | null>(null)
  const list = useQuery({ queryKey: ['passkeys'], queryFn: () => api.get<Passkey[]>('/me/passkeys') })
  const supported = passkeysSupported()
  const items = list.data ?? []
  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-5" data-testid="passkeys">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{t('passkeys.title')}</h2>
          <p className="mt-1 text-sm text-muted">{t('passkeys.hint')}</p>
        </div>
        {supported && (
          <Button size="sm" variant="primary" data-testid="passkey-add" onClick={() => setAdding(true)} disabled={items.length >= 10}>
            <Fingerprint size={14} /> {t('passkeys.add')}
          </Button>
        )}
      </div>
      {!supported && <p className="text-sm text-muted">{t('passkeys.unsupported')}</p>}
      {items.length === 0 && supported && !list.isLoading && <p className="text-sm text-muted">{t('passkeys.none')}</p>}
      <ul className="divide-y divide-[var(--border)]">
        {items.map((p) => (
          <li key={p.id} className="flex items-center gap-3 py-2.5" data-testid="passkey-row">
            <Fingerprint size={18} className="shrink-0 text-muted" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{p.name}</div>
              <div className="text-xs text-muted">
                {t('passkeys.added', { when: fmtRelative(p.created_at) })} · {p.last_used_at ? t('passkeys.lastUsed', { when: fmtRelative(p.last_used_at) }) : t('passkeys.neverUsed')}
                {p.synced ? ` · ${t('passkeys.synced')}` : ''}
              </div>
            </div>
            <button type="button" className="rounded p-1.5 text-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer" title={t('common.rename')} onClick={() => setRenaming(p)}>
              <Pencil size={15} />
            </button>
            <button type="button" className="rounded p-1.5 text-muted hover:bg-black/5 hover:text-red-600 dark:hover:bg-white/10 cursor-pointer" title={t('common.remove')} data-testid="passkey-remove" onClick={() => setRemoving(p)}>
              <Trash2 size={15} />
            </button>
          </li>
        ))}
      </ul>
      {adding && <AddDialog hasPassword={hasPassword} onClose={() => setAdding(false)} onDone={() => qc.invalidateQueries({ queryKey: ['passkeys'] })} />}
      {renaming && <RenameDialog passkey={renaming} onClose={() => setRenaming(null)} onDone={() => qc.invalidateQueries({ queryKey: ['passkeys'] })} />}
      {removing && <RemoveDialog passkey={removing} hasPassword={hasPassword} onClose={() => setRemoving(null)} onDone={() => qc.invalidateQueries({ queryKey: ['passkeys'] })} />}
    </section>
  )
}

function AddDialog({ hasPassword, onClose, onDone }: { hasPassword: boolean; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const add = useMutation({
    mutationFn: async () => {
      // 1) ask the server (it wants the password again), 2) the device makes the passkey, 3) the server checks and keeps it
      const { challenge_id, options } = await api.post<{ challenge_id: string; options: CreationOptions }>('/me/passkeys/options', { password: hasPassword ? password : undefined })
      const cred = await createPasskey(options)
      await api.post('/me/passkeys', { challenge_id, name: name.trim() || undefined, ...cred })
    },
    onSuccess: () => {
      onDone()
      onClose()
    },
    onError: (e) => {
      if (e instanceof PasskeyCancelled) return setErr(t('passkeys.cancelled'))
      setErr(errorText(e))
    },
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('passkeys.add')}>
      <form
        className="space-y-4 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setErr('')
          add.mutate()
        }}
      >
        <p className="text-sm text-muted">{t('passkeys.addHint')}</p>
        <Field label={t('passkeys.name')} hint={t('passkeys.nameHint')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={t('passkeys.namePlaceholder')} data-testid="passkey-name" autoFocus />
        </Field>
        {hasPassword && (
          <Field label={t('passkeys.password')}>
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required data-testid="passkey-password" />
          </Field>
        )}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={add.isPending || (hasPassword && !password)} data-testid="passkey-create">
            {t('passkeys.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function RenameDialog({ passkey, onClose, onDone }: { passkey: Passkey; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation()
  const [name, setName] = useState(passkey.name)
  const save = useMutation({
    mutationFn: () => api.patch(`/me/passkeys/${passkey.id}`, { name: name.trim() }),
    onSuccess: () => {
      onDone()
      onClose()
    },
    onError: toastError,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('common.rename')}>
      <form
        className="space-y-4 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          save.mutate()
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus required />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={save.isPending || !name.trim()}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function RemoveDialog({ passkey, hasPassword, onClose, onDone }: { passkey: Passkey; hasPassword: boolean; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation()
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const remove = useMutation({
    mutationFn: () => api.del(`/me/passkeys/${passkey.id}`, { password: hasPassword ? password : undefined }),
    onSuccess: () => {
      onDone()
      onClose()
    },
    onError: (e) => setErr(errorText(e)),
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('passkeys.removeTitle', { name: passkey.name })}>
      <form
        className="space-y-4 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setErr('')
          remove.mutate()
        }}
      >
        <p className="text-sm text-muted">{t('passkeys.removeHint')}</p>
        {hasPassword && (
          <Field label={t('passkeys.password')}>
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required autoFocus data-testid="passkey-remove-password" />
          </Field>
        )}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" disabled={remove.isPending || (hasPassword && !password)} data-testid="passkey-remove-confirm">
            {t('common.remove')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
