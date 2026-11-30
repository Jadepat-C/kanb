import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { ServerCrash } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { api } from '../lib/api'
import { fmtDate } from '../lib/prefs'

type Options = { standby?: { data_as_of: string; uploads?: boolean } | null }

/**
 * Shown on every page (and the sign-in page) while a backup copy of the server stands in for the main one
 * (STANDBY_DATA_AS_OF): says how old its data is and which files are
 * unavailable (all of them, or with STANDBY_FILES_DIR only those from before the copy). Can't be dismissed.
 */
export function StandbyBanner({ className }: { className?: string }) {
  const { t } = useTranslation()
  const q = useQuery({ queryKey: ['auth-options'], queryFn: () => api.get<Options>('/auth/options'), staleTime: 5 * 60_000 })
  const s = q.data?.standby
  if (!s) return null
  return (
    <div role="alert" className={clsx('flex items-start gap-2 bg-amber-100 px-4 py-2 text-sm text-amber-900 dark:bg-amber-500/20 dark:text-amber-100', className)}>
      <ServerCrash size={16} className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1 break-words">
        <strong className="font-semibold">{t('standby.title')}: </strong>
        {t(s.uploads ? 'standby.banner_uploads' : 'standby.banner', { when: fmtDate(s.data_as_of, true) })}
      </p>
    </div>
  )
}
