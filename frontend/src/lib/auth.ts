import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { api, ApiError } from './api'
import { setLocale } from './i18n'
import { browserZone, setWeekStart } from './dates'
import { setTheme } from './prefs'
import type { Locale, Theme, User } from './types'

/** the zone last sent to the server in this page load (so one failure doesn't retry in a loop) */
let syncedZone = ''

export function useMe() {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api.get<User>('/me')
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null
        throw e
      }
    },
    staleTime: 60_000,
  })
  useEffect(() => {
    const h = () => qc.setQueryData(['me'], null)
    const stale = () => qc.invalidateQueries({ queryKey: ['me'] })
    window.addEventListener('kanban:unauthorized', h)
    window.addEventListener('kanban:me-stale', stale)
    return () => {
      window.removeEventListener('kanban:unauthorized', h)
      window.removeEventListener('kanban:me-stale', stale)
    }
  }, [qc])
  // the server-side preference wins once signed in
  useEffect(() => {
    if (q.data) {
      setTheme(q.data.theme)
      setLocale(q.data.locale)
      setWeekStart(q.data.week_start)
    }
  }, [q.data?.theme, q.data?.locale, q.data?.week_start]) // eslint-disable-line react-hooks/exhaustive-deps
  // times follow the computer's own time zone: tell the server when it differs (emails, the calendar feed and exports use it)
  const zone = browserZone()
  useEffect(() => {
    if (!q.data || !zone || q.data.time_zone === zone || syncedZone === zone) return
    syncedZone = zone
    api
      .patch<User>('/me', { time_zone: zone })
      .then((u) => qc.setQueryData(['me'], u))
      .catch(() => {}) // a zone the server doesn't know: leave it, and don't ask again
  }, [q.data, zone, qc])
  return q
}

export function useUpdatePrefs() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (p: { theme?: Theme; locale?: Locale; week_start?: 0 | 1 }) => {
      if (p.week_start !== undefined) setWeekStart(p.week_start)
      if (p.theme) setTheme(p.theme)
      if (p.locale) setLocale(p.locale)
      return api.patch<User>('/me', p)
    },
    onSuccess: (u) => qc.setQueryData(['me'], u),
  })
}
