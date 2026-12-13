import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import type { RecentCard } from '../lib/types'

/** The caller's last-opened cards (newest first): of one board, or of every board. */
export function useRecent(boardId?: string, enabled = true, limit = 5) {
  return useQuery({
    queryKey: ['recent', boardId ?? 'all'],
    queryFn: () => api.get<RecentCard[]>(`/recent?limit=${limit}${boardId ? `&board_id=${boardId}` : ''}`),
    enabled,
    staleTime: 0,
  })
}
