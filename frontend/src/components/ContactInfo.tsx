/** Contact info: the Profile section where people set it, and the lines the profile card shows. */
import { Copy, Mail, MessageCircle, Phone, Plus, X } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { codeOf, countries, fullPhone, regionFor } from '../lib/countries'
import type { ContactLink, User } from '../lib/types'
import { toast } from './toast'
import { Button, Input, Toggle } from './ui'

export const MAX_CONTACT_LINKS = 3
/** Quick picks for the app box: shortcuts only, anything can be typed. */
const QUICK = ['LINE', 'WhatsApp', 'Telegram', 'WeChat', 'DingTalk', 'Facebook', 'Microsoft Teams', 'Slack']

/** What the contact fields edit; saved with the rest of Profile → Account. */
export interface ContactDraft {
  show_email: boolean
  /** the country picked for the phone code ('' = none) */
  region: string
  phone: string
  links: ContactLink[]
}

export const contactDraft = (me: User): ContactDraft => ({
  show_email: me.show_email,
  region: regionFor(me.phone_code),
  phone: me.phone ?? '',
  links: me.contact_links ?? [],
})

/** What PATCH /me gets for them. */
export const contactPatch = (d: ContactDraft) => ({
  show_email: d.show_email,
  phone: d.phone,
  phone_code: d.phone.trim() ? codeOf(d.region) : '',
  contact_links: d.links,
})

/** Profile → Account: whether your card shows your email, your phone (country code and number) and up to 3 other ways to reach you. */
export function ContactFields({ me, value, onChange }: { me: User; value: ContactDraft; onChange: (d: ContactDraft) => void }) {
  const { t, i18n } = useTranslation()
  const list = useMemo(() => countries(i18n.language), [i18n.language])
  const { links } = value
  const setLinks = (l: ContactLink[]) => onChange({ ...value, links: l })
  const set = (i: number, p: Partial<ContactLink>) => setLinks(links.map((l, j) => (j === i ? { ...l, ...p } : l)))
  // a quick pick fills the first row without an app, or starts a new row; then you type the ID
  const blank = links.findIndex((l) => !l.label.trim())
  const slot = blank >= 0 ? blank : links.length < MAX_CONTACT_LINKS ? links.length : -1
  const used = new Set(links.map((l) => l.label.trim().toLowerCase()))
  const pick = (name: string) => {
    if (slot < 0) return
    setLinks(slot < links.length ? links.map((l, j) => (j === slot ? { ...l, label: name } : l)) : [...links, { label: name, value: '' }])
    requestAnimationFrame(() => document.getElementById(`contact-value-${slot}`)?.focus())
  }
  return (
    <div className="space-y-4 border-t border-line pt-4" role="group" aria-labelledby="contact-info">
      <div>
        <h2 id="contact-info" className="text-sm font-semibold">
          {t('contact.title')}
        </h2>
        <p className="text-xs text-muted">{t('contact.hint')}</p>
      </div>
      <div>
        <label className="flex items-center gap-2 text-sm">
          <Toggle checked={value.show_email || me.emails_forced} disabled={!me.email || me.emails_forced} onChange={(v) => onChange({ ...value, show_email: v })} />
          <span>
            {t('contact.showEmail')}
            <span className="text-muted"> ({me.email || t('contact.noEmail')})</span>
          </span>
        </label>
        {me.emails_forced && <p className="mt-1 text-xs text-muted" data-testid="emails-forced">{t('contact.emailsForced')}</p>}
      </div>
      <div className="space-y-1">
        <span className="text-xs font-medium text-muted">{t('contact.phone')}</span>
        <div className="flex gap-2">
          <select
            aria-label={t('contact.countryCode')}
            value={value.region}
            onChange={(e) => onChange({ ...value, region: e.target.value })}
            className="h-9 w-32 shrink-0 rounded-md border border-line bg-surface px-2 text-sm sm:w-56"
          >
            <option value="">{t('contact.noCode')}</option>
            {list.map((c) => (
              <option key={c.region} value={c.region}>
                {c.code} · {c.name}
              </option>
            ))}
          </select>
          <div className="min-w-0 flex-1">
            <Input
              type="tel"
              inputMode="tel"
              aria-label={t('contact.number')}
              value={value.phone}
              onChange={(e) => onChange({ ...value, phone: e.target.value })}
              placeholder="81 234 5678"
              maxLength={40}
            />
          </div>
        </div>
      </div>
      <div className="space-y-2">
        <span className="text-xs font-medium text-muted">{t('contact.others', { max: MAX_CONTACT_LINKS })}</span>
        {links.map((l, i) => (
          <div key={i} className="flex items-center gap-2">
            <div className="w-28 shrink-0 sm:w-44">
              <Input
                value={l.label}
                onChange={(e) => set(i, { label: e.target.value })}
                placeholder={t('contact.kind')}
                aria-label={t('contact.kindOf', { n: i + 1 })}
                maxLength={30}
              />
            </div>
            <div className="min-w-0 flex-1">
              <Input
                id={`contact-value-${i}`}
                value={l.value}
                onChange={(e) => set(i, { value: e.target.value })}
                placeholder={t('contact.value')}
                aria-label={t('contact.valueOf', { n: i + 1 })}
                maxLength={200}
              />
            </div>
            <button
              type="button"
              className="rounded-md p-1.5 text-muted hover:bg-red-500/10 hover:text-red-600 cursor-pointer"
              title={t('common.remove')}
              aria-label={t('contact.removeOf', { n: i + 1 })}
              onClick={() => setLinks(links.filter((_, j) => j !== i))}
            >
              <X size={15} />
            </button>
          </div>
        ))}
        {links.length < MAX_CONTACT_LINKS && (
          <Button size="sm" type="button" onClick={() => setLinks([...links, { label: '', value: '' }])}>
            <Plus size={14} /> {t('contact.add')}
          </Button>
        )}
        {slot >= 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="contact-quick">
            <span className="text-muted">{t('contact.quick')}</span>
            {QUICK.filter((q) => !used.has(q.toLowerCase())).map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => pick(q)}
                className="rounded-full border border-dashed border-line px-2 py-0.5 text-muted hover:border-accent hover:text-accent cursor-pointer"
              >
                {q}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** A value becomes a link only when it's plainly one: a web address, an email or a phone number. */
function hrefFor(v: string): string | undefined {
  if (/^https?:\/\/\S+$/i.test(v)) return v
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `mailto:${v}`
  return undefined
}

/** The contact lines on someone's profile card. */
export function ContactLines({ email, phone, code, links }: { email: string | null; phone: string | null; code: string | null; links: ContactLink[] }) {
  const { t } = useTranslation()
  if (!email && !phone && links.length === 0) return null
  const tel = phone ? fullPhone(code, phone) : null
  return (
    <ul className="space-y-1 border-t border-line pt-2 text-xs" aria-label={t('contact.title')} data-testid="person-contact">
      {email && <Line icon={<Mail size={13} />} value={email} href={`mailto:${email}`} />}
      {tel && <Line icon={<Phone size={13} />} value={tel} href={`tel:${tel.replace(/[^\d+]/g, '')}`} />}
      {links.map((l, i) => (
        <Line key={i} icon={<MessageCircle size={13} />} label={l.label} value={l.value} href={hrefFor(l.value)} />
      ))}
    </ul>
  )
}

function Line({ icon, label, value, href }: { icon: ReactNode; label?: string; value: string; href?: string }) {
  const { t } = useTranslation()
  return (
    <li className="group flex items-start gap-2">
      <span className="mt-px shrink-0 text-muted">{icon}</span>
      <span className="min-w-0 flex-1 break-words">
        {label && <span className="text-muted">{label}: </span>}
        {href ? (
          <a href={href} target={href.startsWith('http') ? '_blank' : undefined} rel="noreferrer noopener" className="text-accent hover:underline">
            {value}
          </a>
        ) : (
          value
        )}
      </span>
      <button
        type="button"
        className="shrink-0 rounded p-0.5 text-muted opacity-60 hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10 cursor-pointer"
        title={t('common.copy')}
        aria-label={`${t('common.copy')}: ${label ? `${label} ` : ''}${value}`}
        onClick={() => navigator.clipboard.writeText(value).then(() => toast(t('common.copied')))}
      >
        <Copy size={12} />
      </button>
    </li>
  )
}
