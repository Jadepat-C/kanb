/** Shapes returned by the Analytics endpoints (backend/src/analytics.rs, analytics_custom.rs). */

export interface Data {
  days: number
  tz: string
  generated_at: string
  overview: {
    open: number
    created: number
    finished: number
    overdue: number
    due_week: number
    no_due: number
    unassigned: number
    blocked: number
    stale: number
    finished_with_due: number
    on_time: number
    archived_in_period: number
  }
  weeks: { week: string; created: number; finished: number }[]
  created_before: number
  finished_before: number
  times: {
    lead_n: number
    lead_median: number | null
    lead_p85: number | null
    cycle_n: number
    cycle_median: number | null
    cycle_p85: number | null
  }
  columns: {
    id: string
    name: string
    color: string | null
    wip_limit: number | null
    cards: number
    open: number
    avg_age_days: number | null
  }[]
  stale: CardRef[]
  blocked: CardRef[]
  people: { user_id: string; name: string; color: string; avatar_id: string | null; open: number; overdue: number; finished: number }[]
  labels: { id: string; name: string; color: string; open: number; finished: number }[]
  priority: { key: string; open: number }[]
  statuses: { key: string; name: string; color: string; open: number }[]
  flow: { day: string; list_id: string; cards: number }[]
  scatter: { id: string; number: number; title: string; done_at: string; lead: number; cycle: number | null }[]
  forecast: { this_week: string; buckets: { key: string; cards: number }[] }
  aging: { list_id: string; bucket: number; cards: number }[]
  per_person: { week: string; user_id: string | null; cards: number }[]
  time?: {
    total_minutes: number
    people: { user_id: string; name: string; color: string; minutes: number }[]
    cards: { id: string; number: number; title: string; minutes: number; estimate_minutes: number | null }[]
    estimated: { cards: number; estimate_minutes: number; logged_minutes: number }
  }
}
export interface CardRef {
  id: string
  number: number
  title: string
  list: string
  age_days: number
  idle_days: number
  due_at: string | null
}


export type Measure = 'cards' | 'estimate' | 'time' | 'lead_time'
export type CardSet = 'open' | 'created' | 'finished' | 'all'
export type Dim = 'column' | 'status' | 'label' | 'assignee' | 'owner' | 'creator' | 'priority' | 'created' | 'finished' | 'due' | 'logged' | 'person'
export type Bucket = 'day' | 'week' | 'month'
export type ChartType = 'bar' | 'column' | 'stacked' | 'donut' | 'line' | 'table'

export interface Filters {
  columns: string[]
  statuses: string[]
  labels: string[]
  assignees: string[]
  priorities: number[]
}

export interface ChartSpec {
  measure: Measure
  set: CardSet
  group: Dim
  split: Dim | null
  bucket: Bucket
  chart: ChartType
  filters: Filters
}

export type Builtin =
  | 'kpis' | 'throughput' | 'burnup' | 'flow' | 'forecast' | 'columns' | 'aging' | 'people'
  | 'per_person' | 'scatter' | 'time' | 'labels' | 'status_priority' | 'stale' | 'blocked'

export interface Item {
  id: string
  width: 'half' | 'full'
  builtin?: Builtin
  title?: string
  spec?: ChartSpec
}

export interface Dashboard {
  customized: boolean
  board: Item[]
  mine: Item[]
  can_manage: boolean
}

export interface KeyInfo {
  key: string | null
  name?: string | null
  color?: string | null
  avatar_color?: string
  avatar_id?: string | null
  /** for the null key: "none" (no label, unassigned…) or "others" (other people's time) */
  none?: 'none' | 'others'
}

export interface QueryResult {
  spec: ChartSpec
  groups: KeyInfo[]
  splits: KeyInfo[] | null
  rows: { k1: string | null; k2: string | null; value: number; n: number }[]
  total_cards: number
  multi: boolean
  filters_dropped: boolean
  filters_gone: boolean
  time_others: boolean
}
