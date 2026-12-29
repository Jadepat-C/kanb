/**
 * Choosing people or labels where a board may have many of them (card templates, recurring schedules, auto-assign):
 * the chosen ones are shown as chips you can take off, and "+" opens a search list that stays open so you can pick
 * several in a row.
 */
import { Check, Plus, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Label, Member } from '../lib/types'
import { avatarUrl, label } from '../lib/user'
import { PickList } from './PickList'
import { Avatar, Popover } from './ui'

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])

const addBtn = 'rounded-full p-1 text-muted hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer'

export function PeoplePicker({ members, value, onChange, disabled }: { members: Member[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const { t } = useTranslation()
  const byId = new Map(members.map((m) => [m.user_id, m]))
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="people-picker">
      {value.map((id) => {
        const m = byId.get(id)
        return m ? (
          <span key={id} className="flex items-center gap-1 rounded-full border border-accent bg-accent/10 py-0.5 pl-0.5 pr-1 text-xs font-medium">
            <Avatar name={label(m)} color={m.avatar_color} src={avatarUrl(m.avatar_id)} size={18} />
            {m.display_name}
            {!disabled && (
              <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} title={t('common.remove')} aria-label={`${t('common.remove')}: ${m.display_name}`} className="rounded-full p-0.5 text-muted hover:bg-black/10 hover:text-[var(--text)] cursor-pointer">
                <X size={12} />
              </button>
            )}
          </span>
        ) : null
      })}
      {value.length === 0 && disabled && <span className="text-xs text-muted">—</span>}
      {!disabled && (
        <Popover
          trigger={
            <button type="button" className={addBtn} title={t('common.add')} aria-label={t('common.add')} data-testid="people-picker-add">
              <Plus size={15} />
            </button>
          }
        >
          <PickList
            items={members}
            keyOf={(m) => m.user_id}
            textOf={label}
            placeholder={t('filter.findPerson')}
            empty={t('filter.noPeople')}
            selected={(m) => value.includes(m.user_id)}
            onPick={(m) => onChange(toggle(value, m.user_id))}
            row={(m) => (
              <>
                <Avatar name={label(m)} color={m.avatar_color} src={avatarUrl(m.avatar_id)} size={22} />
                <span className="flex-1 truncate">{label(m)}</span>
                {value.includes(m.user_id) && <Check size={14} />}
              </>
            )}
          />
        </Popover>
      )}
    </div>
  )
}

export function LabelsPicker({ labels, value, onChange }: { labels: Label[]; value: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation()
  const byId = new Map(labels.map((l) => [l.id, l]))
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="labels-picker">
      {value.map((id) => {
        const l = byId.get(id)
        return l ? (
          <span key={id} className="flex items-center gap-0.5 rounded py-0.5 pl-2 pr-0.5 text-xs font-medium text-white" style={{ background: l.color }}>
            {l.name}
            <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} title={t('common.remove')} aria-label={`${t('common.remove')}: ${l.name}`} className="rounded p-0.5 text-white/70 hover:bg-black/20 hover:text-white cursor-pointer">
              <X size={12} />
            </button>
          </span>
        ) : null
      })}
      <Popover
        trigger={
          <button type="button" className={addBtn} title={t('common.add')} aria-label={t('common.add')} data-testid="labels-picker-add">
            <Plus size={15} />
          </button>
        }
      >
        <PickList
          items={labels}
          keyOf={(l) => l.id}
          textOf={(l) => l.name}
          placeholder={t('filter.findLabel')}
          empty={t('filter.noLabels')}
          selected={(l) => value.includes(l.id)}
          onPick={(l) => onChange(toggle(value, l.id))}
          row={(l) => (
            <>
              <span className="h-3.5 w-3.5 rounded" style={{ background: l.color }} />
              <span className="flex-1 truncate">{l.name}</span>
              {value.includes(l.id) && <Check size={14} />}
            </>
          )}
        />
      </Popover>
    </div>
  )
}
