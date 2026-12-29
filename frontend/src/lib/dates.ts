import { fmtDate } from './prefs'

/**
 * Dates on cards without a time of day ("whole day"): a start is the very beginning of its day (00:00:00.000) and a
 * due is the very end of it (23:59:59.999), in the viewer's own time zone. So a card that starts and is due on the
 * same day never clashes, and nothing is "overdue" until its day is over.
 */
const pad = (n: number) => String(n).padStart(2, '0')

export const ymdOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

const parts = (ymd: string) => ymd.split('-').map(Number) as [number, number, number]

export const startOfDayIso = (ymd: string) => {
  const [y, m, d] = parts(ymd)
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString()
}
export const endOfDayIso = (ymd: string) => {
  const [y, m, d] = parts(ymd)
  return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString()
}

/** Is this the beginning of a day (a start without a time)? */
export const isDayStart = (iso: string) => {
  const d = new Date(iso)
  return d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0
}
/** Is this the end of a day (a due without a time)? */
export const isDayEnd = (iso: string) => {
  const d = new Date(iso)
  return d.getHours() === 23 && d.getMinutes() === 59 && d.getSeconds() === 59 && d.getMilliseconds() === 999
}

/** A start with its time, or just the date when it has none. */
export const fmtStart = (iso: string) => fmtDate(iso, !isDayStart(iso))
/** A due with its time, or just the date when it has none. */
export const fmtDue = (iso: string) => fmtDate(iso, !isDayEnd(iso))

/** First day of the week: 0 Sunday, 1 Monday. Set from the account (Profile), Monday until it is known. */
let weekStart: 0 | 1 = 1
export const getWeekStart = () => weekStart
export function setWeekStart(n: number) {
  weekStart = n === 0 ? 0 : 1
}
/** The first day of the week `d` falls in. */
export const startOfWeek = (d: Date, w: number = weekStart) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() - w + 7) % 7))
/** The time zone of this computer, e.g. "Asia/Bangkok". */
export const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    return ''
  }
}
