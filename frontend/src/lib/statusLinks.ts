/**
 * Columns ↔ statuses (Board settings → Statuses → Columns and statuses). A column can carry several statuses and a
 * status can belong to several columns. Before a card moves into a column, or gets a status, these ask which one
 * when there's a real choice; with no links, or one, nothing is asked (the server applies a single link itself).
 * Each answers {} (nothing to choose), the choice, or null when the person closed the popup (cancel the change).
 */
import { askChoice } from '../components/dialogs'
import i18n from './i18n'
import type { BoardDetail } from './types'

type Data = Pick<BoardDetail, 'lists' | 'statuses'>

export const columnStatuses = (d: Data, listId: string) => d.lists.find((l) => l.id === listId)?.status_ids ?? []
export const statusColumns = (d: Data, statusId: string) => d.lists.filter((l) => l.status_ids.includes(statusId))

/** Moving cards (with these statuses) into a column: which of its statuses? */
export async function pickStatusForMove(d: Data, listId: string, cardStatuses: (string | null)[]): Promise<{ status_id?: string } | null> {
  const ids = columnStatuses(d, listId)
  if (ids.length < 2 || cardStatuses.every((s) => !!s && ids.includes(s))) return {}
  const column = d.lists.find((l) => l.id === listId)?.name ?? ''
  const id = await askChoice({
    title: i18n.t('columnStatus.pickStatus', { column }),
    message: i18n.t('columnStatus.pickStatusMsg'),
    options: ids.flatMap((id) => d.statuses.filter((s) => s.id === id).map((s) => ({ id, label: s.name, color: s.color }))),
  })
  return id ? { status_id: id } : null
}

/** Giving cards (in these columns) a status: which of its columns? */
export async function pickColumnForStatus(d: Data, statusId: string | null, cardLists: string[]): Promise<{ list_id?: string } | null> {
  if (!statusId) return {}
  const cols = statusColumns(d, statusId)
  if (cols.length < 2 || cardLists.every((l) => cols.some((c) => c.id === l))) return {}
  const status = d.statuses.find((s) => s.id === statusId)?.name ?? ''
  const id = await askChoice({
    title: i18n.t('columnStatus.pickColumn', { status }),
    message: i18n.t('columnStatus.pickColumnMsg'),
    options: cols.map((c) => ({ id: c.id, label: c.name, color: c.color ?? undefined })),
  })
  return id ? { list_id: id } : null
}
