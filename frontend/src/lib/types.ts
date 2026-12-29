export type Theme = 'light' | 'dark' | 'system'
export type Locale = 'en' | 'th'

export interface User {
  id: string
  username: string
  display_name: string
  email: string | null
  is_super_admin: boolean
  can_create_boards: boolean
  is_active: boolean
  locale: Locale
  theme: Theme
  avatar_color: string
  must_change_password: boolean
  /** last time the account used Kanb (null = not recorded yet, not "never") */
  last_seen_at: string | null
  /** an admin requires two-factor sign-in for everyone */
  require_2fa: boolean
  avatar_id: string | null
  notify_email: boolean
  /** what to notify about (see NOTIFY_KINDS) */
  notify_events: string[]
  totp_enabled: boolean
  /** false for an account made by single sign-on that never set a password */
  has_password: boolean
  /** only in the admin's user list */
  passkey_count?: number
  department_id: string | null
  /** role on the Department page (null = plain member) */
  department_role_id: string | null
  /** what that role allows: dept.edit, dept.members, dept.boards */
  department_perms: string[]
  /** "My day" choices; {} until changed (see lib/myday.ts for the defaults) */
  my_day: Partial<MyDayPrefs>
  /** contact info for the profile card */
  phone: string | null
  /** its country calling code, e.g. '+66' */
  phone_code: string | null
  contact_links: ContactLink[]
  show_email: boolean
  /** IANA name such as Asia/Bangkok, kept in step with the computer's time zone */
  time_zone: string | null
  /** first day of the week: 0 Sunday, 1 Monday */
  week_start: 0 | 1
  /** a super admin shows everyone's email on profile cards (Admin → Security) */
  emails_forced: boolean
  created_at: string
}

/** Another way to reach someone, e.g. { label: 'LINE', value: '@ann' } (up to 3). */
export interface ContactLink {
  label: string
  value: string
}

export interface MyDayPrefs {
  show: boolean
  /** days after today to look ahead (0 = today only) */
  days: number
  watching: boolean
  created: boolean
  overdue: boolean
  started: boolean
  /** cards per group before "show more" (0 = all) */
  per_group: number
}

export const MY_DAY_DEFAULTS: MyDayPrefs = { show: true, days: 7, watching: false, created: false, overdue: true, started: true, per_group: 5 }
export const MY_DAY_DAYS = [0, 1, 3, 7, 14, 30]
export const MY_DAY_PER_GROUP = [3, 5, 10, 0]
export const myDayPrefs = (u: { my_day?: Partial<MyDayPrefs> } | null | undefined): MyDayPrefs => ({ ...MY_DAY_DEFAULTS, ...(u?.my_day ?? {}) })

export interface UserBrief {
  id: string
  username: string
  display_name: string
  avatar_color: string
  avatar_id: string | null
  department_id?: string | null
}

export interface BoardTemplateData {
  lists: { name: string; color?: string | null; wip_limit?: number | null }[]
  statuses: { name: string; color: string; done?: boolean }[]
  labels: { name: string; color: string }[]
  card_templates: { name: string; title: string; description?: string; priority?: number; status?: string | null; labels?: string[]; due_in_days?: number | null }[]
  cards: { list: number; title: string; description?: string; priority?: number; status?: string | null; labels?: string[]; color?: string | null }[]
}

export interface BoardTemplate {
  id: string
  name: string
  description: string
  color: string
  author: string | null
  updated_at: string
  can_edit: boolean
  counts: { lists: number; statuses: number; labels: number; card_templates: number; cards: number }
  data: BoardTemplateData
}

export interface BoardListItem {
  id: string
  name: string
  description: string
  color: string
  updated_at: string
  is_member: boolean
  card_count: number
  done_count: number
  member_count: number
  owners: { id: string; display_name: string; username: string; avatar_color: string; avatar_id: string | null }[]
  archived_at: string | null
  can_manage: boolean
  can_archive: boolean
  can_delete: boolean
}

export interface Board {
  id: string
  name: string
  description: string
  color: string
  created_at: string
  updated_at: string
  /** who new cards are assigned to; {} = off */
  auto_assign: Partial<AutoAssign>
  /** what bin columns do with cards left in them */
  bin_action: 'archive' | 'delete'
  /** days without activity before they do it */
  bin_days: number
}

export interface AutoAssign {
  enabled: boolean
  /** the person who creates the card */
  creator: boolean
  user_ids: string[]
}

export const autoAssignOf = (b: Board): AutoAssign => ({ enabled: false, creator: false, user_ids: [], ...b.auto_assign })

export interface List {
  id: string
  name: string
  position: string
  color: string | null
  folded: boolean
  wip_limit: number | null
  /** linked statuses: a card moved here gets one (asked when several), a card given one moves here */
  status_ids: string[]
  /** a bin: cards left here with no activity are archived or deleted (the board's bin_action / bin_days) */
  is_bin: boolean
}

export interface Status {
  id: string
  name: string
  color: string
  position: number
  /** cards with this status count as finished */
  is_done: boolean
}

export interface CardSummary {
  id: string
  list_id: string
  number: number
  title: string
  position: string
  priority: number
  status_id: string | null
  color: string | null
  start_at: string | null
  due_at: string | null
  /** "due soon" reminder in minutes before the due date (null = 1 day, 0 = none) */
  remind_minutes: number | null
  /** "starts soon" reminder in minutes before the start date (null = 1 day, 0 = none) */
  start_remind_minutes: number | null
  /** status counts as done */
  done: boolean
  done_at: string | null
  updated_at: string
  label_ids: string[]
  assignee_ids: string[]
  /** cards this one waits for (finish-to-start) */
  depends_on: string[]
  comment_count: number
  attachment_count: number
  /** time tracking: estimate and time logged (minutes) */
  estimate_minutes?: number | null
  time_minutes?: number
  /** who made it (for roles limited to their own cards) */
  created_by: string | null
  /** owner: starts as the creator, can be handed to another member; "own cards only" roles follow it */
  owner_id: string | null
  excerpt: string
  checklist_total: number
  checklist_done: number
}

export interface Label {
  id: string
  name: string
  color: string
}

export interface Member {
  user_id: string
  username: string
  display_name: string
  avatar_color: string
  avatar_id: string | null
  role_id: string
  department_id?: string | null
}

export interface Role {
  id: string
  name: string
  permissions: string[]
  is_owner: boolean
  /** card and attachment permissions only cover cards the member created */
  own_cards_only: boolean
  /** columns the role may add cards to (null = any) */
  card_list_ids: string[] | null
}

export interface CardTemplate {
  id: string
  name: string
  title: string
  description: string
  priority: number
  status_id: string | null
  label_ids: string[]
  /** assigned to each card made from it (empty: the board's auto-assign rule) */
  assignee_ids: string[]
  due_in_days: number | null
  updated_at: string
}

/** Due date for a card made from a template: today + N days at 09:00 local. */
export function templateDue(t: Pick<CardTemplate, 'due_in_days'>): string | null {
  if (t.due_in_days == null) return null
  const d = new Date()
  // a due "in N days" has no time of day: it ends with that day
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + t.due_in_days, 23, 59, 59, 999).toISOString()
}

export interface BoardDetail {
  board: Board
  my_permissions: string[]
  my_role_id: string | null
  my_own_cards_only: boolean
  /** columns I may add cards to (null = any) */
  my_card_list_ids: string[] | null
  all_permissions: string[]
  permission_groups?: [string, string[]][]
  lists: List[]
  cards: CardSummary[]
  labels: Label[]
  statuses: Status[]
  members: Member[]
  roles: Role[]
  templates: CardTemplate[]
  /** cards I watch */
  watching?: string[]
}

export interface Card {
  id: string
  board_id: string
  list_id: string
  number: number
  title: string
  description: string
  priority: number
  status_id: string | null
  color: string | null
  start_at: string | null
  due_at: string | null
  remind_minutes: number | null
  start_remind_minutes: number | null
  done_at: string | null
  created_by: string | null
  /** owner: starts as the creator, can be handed to another member; "own cards only" roles follow it */
  owner_id: string | null
  created_by_name?: string | null
  created_at: string
  updated_at: string
  label_ids: string[]
  assignee_ids: string[]
}

export interface Attachment {
  id: string
  filename: string
  content_type: string
  size: number
  is_inline: boolean
  uploaded_by: string | null
  created_at: string
  uploaded_by_name?: string | null
}

export interface CardDetail {
  card: Card
  attachments: Attachment[]
  /** I watch this card */
  watching?: boolean
}

export type TimelineItem =
  | { type: 'comment'; id: string; author_id: string | null; author_name?: string | null; author_color?: string | null; author_avatar?: string | null; imported?: boolean; body: string; created_at: string; edited: boolean }
  | { type: 'event'; id: number; actor_id: string | null; actor_name?: string | null; actor_color?: string | null; actor_avatar?: string | null; kind: string; data: Record<string, unknown>; created_at: string }

/** A card the person opened lately (GET /recent). */
export interface RecentCard {
  id: string
  board_id: string
  board_name: string
  board_color: string
  list_name: string
  number: number
  title: string
  viewed_at: string
}

export interface SearchResult {
  boards: { id: string; name: string; color: string }[]
  cards: {
    id: string
    board_id: string
    board_name: string
    list_name: string
    number: number
    title: string
    snippet: string
  }[]
}
