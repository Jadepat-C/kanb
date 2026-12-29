# Kanb API

Everything the Kanb web app does goes through this JSON API, so scripts can do the same: create cards from a form,
move cards when a build passes, log time from another tool, export boards every night.

## Signing in: API tokens

Create a token in **Profile → API**, and send it with every request:

```bash
curl -H "Authorization: Bearer kanb_…" https://kanb.example.com/api/boards
```

- A token acts as you, with your permissions on each board. Nothing more.
- **Read** tokens may only read (`GET`). **Read and write** tokens may also change things.
- No token may touch account security: tokens, your password, two-factor sign-in, signed-in devices, single sign-on,
  signing in, or your email address. Those answer `403` with `token_not_allowed`. Live updates (WebSockets) don't
  take tokens either.
- Tokens can expire (30, 90 or 365 days, or never). Revoke one in **Profile → API** at any time. Resetting your
  password from an email link, an admin setting your password, an admin signing you out everywhere, or an admin
  turning on "Require single sign-on" (for everyone but super admins) revokes them all.
- Only a hash is stored: copy the token when it's shown, because it can't be shown again.
- If your account is deactivated, must change its password, or must set up two-factor sign-in first, its tokens are
  refused until that's sorted out.

The browser app uses a session cookie instead. A request with `Authorization: Bearer …` uses the token only (other
`Authorization` headers, e.g. a reverse proxy's Basic auth, are ignored).

## Conventions

- Base URL: `https://<your server>/api`. Request and response bodies are JSON (`Content-Type: application/json`),
  except file uploads (`multipart/form-data` with a `file` field) and downloads.
- IDs are UUIDs (version 7, so they sort by creation time). Times are RFC 3339 in UTC, e.g. `2026-03-01T09:00:00Z`.
- In `PATCH` bodies, a field that's left out stays as it is, and `null` clears it (e.g. `"due_at": null`).
- Errors answer with a status code and `{"error": "<code>"}`, e.g. `{"error": "forbidden"}`:

  | Status | Meaning |
  |---|---|
  | 400 | the request isn't valid; the code says why (`title_required`, `invalid_list`, …) |
  | 401 | not signed in, or the token is unknown, revoked or expired |
  | 403 | not allowed (`forbidden`, or a specific code such as `token_read_only`) |
  | 404 | doesn't exist, or you can't see it (boards you're not on answer 404, not 403) |
  | 409 | conflicts with what's there (`username_taken`, `timer_running`, …) |
  | 413 | too large (`too_large`), or the server's storage is full (`storage_full`) |
  | 429 | too many attempts: `{"error": "too_many_attempts", "retry_after": <seconds>}`, plus a `Retry-After` header |
  | 503 | `files_unavailable`: a standby server ([A standby copy](https://github.com/Jadepat-C/kanb/wiki/Standby-Copy)) has no file store, so attachments and pictures are unavailable |
  | 503 | `file_on_main_server`: a standby server that takes new uploads; this file is from before its copy and is on the main server only |

- Rate limits apply to signing in, password resets, sign-ups and single sign-on, per address and per account. The
  rest of the API isn't rate limited, but please keep scripts reasonable: large responses (a whole board, an export)
  are built a few at a time.
- **Permissions** are per board, from your role (Owner, Admin, Editor, Commenter, Viewer, or your board's own roles).
  The tables below name the permission each call needs. A role may be limited to the cards its members created; the
  server checks that for every card.

## Examples

Your boards, then one board with its columns and cards:

```bash
curl -H "Authorization: Bearer $KANB_TOKEN" https://kanb.example.com/api/boards
curl -H "Authorization: Bearer $KANB_TOKEN" https://kanb.example.com/api/boards/$BOARD
```

`GET /boards/{id}` answers `{ board, lists, cards, labels, statuses, members, roles, my_permissions, … }`. Each card
has `id`, `number`, `title`, `list_id`, `status_id`, `priority` (0–3), `label_ids`, `assignee_ids`, `start_at`,
`due_at`, `done`, `estimate_minutes`, `time_minutes` and more.

Create a card at the top of a column, due on 1 March:

```bash
curl -X POST -H "Authorization: Bearer $KANB_TOKEN" -H "Content-Type: application/json" \
  -d '{"title": "Call the supplier", "description": "About the **March** order", "at": "top", "due_at": "2026-03-01T09:00:00Z"}' \
  https://kanb.example.com/api/lists/$LIST/cards
```

Move it to another column. `index` is its place among that column's cards (0 = top; a large number = bottom):

```bash
curl -X POST -H "Authorization: Bearer $KANB_TOKEN" -H "Content-Type: application/json" \
  -d '{"list_id": "'$DONE_LIST'", "index": 0}' https://kanb.example.com/api/cards/$CARD/move
```

Change several fields, then comment (`@username` mentions notify people):

```bash
curl -X PATCH -H "Authorization: Bearer $KANB_TOKEN" -H "Content-Type: application/json" \
  -d '{"priority": 2, "status_id": "'$STATUS'", "estimate_minutes": 240}' https://kanb.example.com/api/cards/$CARD
curl -X POST -H "Authorization: Bearer $KANB_TOKEN" -H "Content-Type: application/json" \
  -d '{"body": "Done, see the attached invoice @somchai"}' https://kanb.example.com/api/cards/$CARD/comments
```

Attach a file, log 90 minutes, and export the board as CSV:

```bash
curl -X POST -H "Authorization: Bearer $KANB_TOKEN" -F file=@invoice.pdf https://kanb.example.com/api/cards/$CARD/attachments
curl -X POST -H "Authorization: Bearer $KANB_TOKEN" -H "Content-Type: application/json" \
  -d '{"minutes": 90, "note": "Supplier call"}' https://kanb.example.com/api/cards/$CARD/time
curl -H "Authorization: Bearer $KANB_TOKEN" -o board.csv "https://kanb.example.com/api/boards/$BOARD/export?format=csv"
```

Many cards at once, with the same checks as one by one (the answer lists the cards that couldn't be changed):

```bash
curl -X POST -H "Authorization: Bearer $KANB_TOKEN" -H "Content-Type: application/json" \
  -d '{"card_ids": ["'$A'", "'$B'"], "action": "labels", "add": ["'$LABEL'"]}' \
  https://kanb.example.com/api/boards/$BOARD/cards/bulk
```

## Reference

Paths are relative to `/api`. "Member" means anyone on the board (any role); super admins can open every board.

### Boards

| Method | Path | Needs | What it does |
|---|---|---|---|
| GET | `/boards` | signed in | your boards (`?archived=true` for archived ones, `?q=` to search their names) |
| POST | `/boards` | may create boards | new board: `{name, description?, color?, lists?: [names]}` |
| GET | `/boards/{id}` | member | the board with its columns, cards, labels, statuses, members and roles |
| PATCH | `/boards/{id}` | board.manage | `{name?, description?, color?, auto_assign?, bin_action?, bin_days?}`; `bin_action` (`archive` or `delete`) and `bin_days` (1–365) say what bin columns do with cards left in them without activity; changing them needs cards.archive (cards.delete for `delete`) on every card, and switching to `delete` or shortening the time restarts every bin's clock; `auto_assign` = `{enabled, creator, user_ids}`: assign every new card to its creator and/or these members (a template's own assignees take its place) |
| DELETE | `/boards/{id}` | board.archive | archive the board |
| POST | `/boards/{id}/restore` | board.archive | restore an archived board |
| DELETE | `/boards/{id}/permanent` | board.delete | delete for good, with all its cards and files |
| PUT | `/boards-order` | signed in | your own order of the boards list: `{ids}` |
| GET | `/boards/{id}/export` | member | `?format=csv`, `json` or `zip` (with every file) |
| GET | `/boards/{id}/analytics` | analytics.view | KPIs, `?days=7|30|90|180|365`. Time per person (`time.people`) lists only your own without time.view |
| GET | `/boards/{id}/analytics/dashboard` | analytics.view | `{customized, board: [Item], mine: [Item], can_manage}`. `board` is the shared layout (the built-in one until someone arranges it); `mine` the caller's own charts |
| PUT / DELETE | `/boards/{id}/analytics/dashboard` | analytics.manage | PUT `{items: [Item]}` (max 30) replaces the shared layout; DELETE goes back to the built-in one |
| PUT | `/boards/{id}/analytics/dashboard/mine` | analytics.view | `{items: [Item]}` (max 20): the caller's own charts, seen only by them |
| POST | `/boards/{id}/analytics/query` | analytics.view | `{spec: ChartSpec, days?}` → `{groups, splits, rows: [{k1, k2, value, n}], total_cards, multi, filters_dropped, filters_gone, time_others}`. See below |
| GET, PUT | `/boards/{id}/share` | board.manage | the public read-only link: `{enabled?, comments?, files?, reset?}` |
| GET | `/boards/{id}/ws` | member | live updates (WebSocket; browser session only) |
| POST | `/boards/{id}/save-as-template` | may create boards | save the board's structure as a board template |
| POST | `/import/preview` | may create boards | what a file would import (multipart `file`, optional `options`) |
| POST | `/import` | may create boards | import a board from Trello, Wekan, Kanb (JSON/ZIP) or CSV |

### Analytics dashboards and custom charts

An **Item** is one chart on a dashboard: `{id, width: "half"|"full", builtin?, title?, spec?}`, with exactly one of
`builtin` (a ready-made chart: `kpis`, `throughput`, `burnup`, `flow`, `forecast`, `columns`, `aging`, `people`,
`per_person`, `scatter`, `time`, `labels`, `status_priority`, `stale`, `blocked`; each at most once) or `spec`.
`id` is any string up to 40 characters, unique in the list.

A **ChartSpec** describes a custom chart:

| Field | Values |
|---|---|
| `measure` | `cards` (count), `estimate` (sum of estimates, minutes), `time` (time logged, minutes), `lead_time` (average days, finished cards) |
| `set` | which cards, for `cards` / `estimate`: `open` (default), `created` or `finished` in the period, `all` (not archived) |
| `group` | `column`, `status`, `label`, `assignee`, `owner`, `creator`, `priority`, the dates `created`, `finished`, `due`; for `time`: `person` (who logged it) and `logged` (when) instead of `creator` and the card dates |
| `split` | optional second grouping (not a date, not the same as `group`) |
| `bucket` | `day`, `week` (default, Monday start) or `month`, for date groupings |
| `chart` | `bar`, `column`, `stacked` (needs `split`), `donut` (no split, not by label or assignee, not lead time), `line` (needs a date grouping), `table` |
| `filters` | `{columns, statuses, labels, assignees: [uuid], priorities: [0-3]}`, up to 50 each |

Labels and assignees are multi-valued: grouped by them, a card counts once for each (`multi: true`). Filter ids that
don't belong to the board are ignored (`filters_dropped`); when none are left, nothing matches (`filters_gone`).
Without `time.view`, time grouped or split by `person` shows only your own; everyone else's is one `null` key
(`time_others: true`).

### Columns, labels, statuses, roles and members

| Method | Path | Needs | What it does |
|---|---|---|---|
| POST | `/boards/{id}/lists` | lists.create | new column: `{name}` |
| PATCH | `/lists/{id}` | lists.edit | `{name?, color?, wip_limit?, folded?, index?, status_ids?, is_bin?}`; `is_bin: true` makes it a bin column (needs cards.archive, or cards.delete when the board's bins delete, on every card), and its clock starts then; `status_ids` sets the column's linked statuses (`[]` unlinks; 0.5.1's single `status_id` is still accepted). A card moved into the column gets one of them (the one given with the move, otherwise the first) unless it already has one; a card given one of them (`PATCH /cards/{id}`) moves to a linked column; a card created in it starts with the first. Lists carry `status_ids` |
| DELETE | `/lists/{id}` | lists.delete (+ cards.delete when it has cards) | delete a column |
| POST | `/lists/{id}/archive`, `/lists/{id}/restore` | lists.archive | archive or restore a column |
| GET | `/boards/{id}/archived-lists` | archive.view | archived columns |
| POST | `/lists/{id}/sort` | cards.move | sort a column: `{by: "priority"|"due"|"created"|"updated"|"title"|"number", desc?}` |
| POST | `/boards/{id}/labels` | labels.manage | `{name, color}` |
| PATCH, DELETE | `/labels/{id}` | labels.manage | rename / recolour, delete |
| POST | `/boards/{id}/statuses` | statuses.manage | `{name, color, is_done?, index?}` |
| PATCH, DELETE | `/statuses/{id}` | statuses.manage | change, delete |
| POST | `/boards/{id}/roles` | roles.manage | new role: `{name, permissions, own_cards_only?, card_list_ids?}`; `own_cards_only` limits card changes to cards the member owns (`owner_id`) |
| PATCH, DELETE | `/roles/{id}` | roles.manage | change, delete |
| POST | `/boards/{id}/members` | members.manage | add someone: `{user_id, role_id}` |
| PATCH, DELETE | `/boards/{id}/members/{user_id}` | members.manage (or yourself, to leave) | change role `{role_id}`, remove |

### Cards

| Method | Path | Needs | What it does |
|---|---|---|---|
| POST | `/lists/{id}/cards` | cards.create | `{title, description?, at?: "top"|"bottom", due_at?, template_id?}` |
| GET | `/cards/{id}` | member (archive.view for an archived card) | the card, its attachments, and whether you watch it |
| PATCH | `/cards/{id}` | cards.edit / cards.status / cards.due / time.estimate | `{title?, description?, priority?, color?, status_id?, start_at?, due_at?, remind_minutes?, start_remind_minutes?, estimate_minutes?, owner_id?}`; `remind_minutes` / `start_remind_minutes`: the "due soon" / "starts soon" reminder, minutes before the date (null = 1 day, 0 = none); `estimate_minutes` needs time.estimate; `owner_id` (cards.edit) hands the card to another board member (not null). Cards carry `owner_id`: it starts as the creator, and "own cards only" roles are limited to cards they own; with `status_id`, `list_id` picks the column to move to when that status is linked to several (default: the first active one; a card already in one stays) |
| POST | `/cards/{id}/move` | cards.move | `{list_id, index, status_id?}`; `status_id` picks the status when the column is linked to several |
| PUT | `/cards/{id}/labels` | cards.labels | the card's labels: `{ids}` |
| PUT | `/cards/{id}/assignees` | cards.assign | the card's assignees: `{ids}` (board members only) |
| PUT | `/cards/{id}/dependencies` | cards.dependencies | cards this one waits for: `{ids}` |
| PUT | `/cards/{id}/watch` | member | `{watching: true|false}` |
| POST | `/cards/{id}/duplicate` | cards.create | a copy below it |
| DELETE | `/cards/{id}` | cards.archive | archive |
| POST | `/cards/{id}/restore` | cards.archive | restore |
| DELETE | `/cards/{id}/permanent` | cards.delete | delete for good |
| GET | `/boards/{id}/archived-cards` | archive.view | archived cards; `auto` is true when a bin column archived it |
| GET | `/cards/{id}/timeline` | member (archive.view for an archived card) | comments and history, newest first |
| POST | `/boards/{id}/cards/bulk` | per card, as below | one change to many cards (at most 500): `{card_ids, action, …}`; a move takes `status_id?` and an update's `changes` take `list_id?`, as for one card |
| PUT | `/cards/{id}/calendar` | member | put the card in your calendar feed or take it out: `{on: true|false}` |
| POST | `/cards/{id}/save-template` | cards.create | save the card as a card template: `{name}` |

Bulk actions: `move` (`list_id`, `at?: "top"|"bottom"`), `update` (`changes`: the `PATCH /cards/{id}` fields except
title and description), `labels` / `assignees` (`add`, `remove`: ids), `watch` (`watching`) and `archive`. The answer
is `{done, failed: [{id, error}]}`.

### Comments and files

| Method | Path | Needs | What it does |
|---|---|---|---|
| POST | `/cards/{id}/comments` | comments.create | `{body}` (Markdown) |
| PATCH | `/comments/{id}` | the author | `{body}` |
| DELETE | `/comments/{id}` | the author, or comments.moderate | delete |
| POST | `/cards/{id}/attachments` | attachments.upload | multipart `file`; `?inline=1` for a picture inside the description |
| GET | `/files/{id}` | member (archive.view for an archived card) | download (`?download=1` to force a download) |
| DELETE | `/attachments/{id}` | the uploader, or attachments.delete | delete |

### Time tracking

| Method | Path | Needs | What it does |
|---|---|---|---|
| GET | `/cards/{id}/time` | member (archive.view for an archived card) | entries, total and estimate. Without time.view, `entries` holds only your own (`can_view_all: false`); the total still counts everyone's |
| POST | `/cards/{id}/time` | time.log | time entered by hand: `{minutes, started_at?, note?}` |
| POST | `/cards/{id}/time/start` | time.log | start your timer here (one runs at a time; another is stopped and logged first) |
| POST | `/me/timer/stop` | signed in | stop your timer: `{minutes?, note?}` (`minutes` corrects a timer that ran on) |
| GET | `/me/timer` | signed in | your running timer, or `null` |
| PATCH | `/time/{id}` | your own entry with time.log, or time.manage | `{minutes?, started_at?, note?}` (a running entry: `note` only) |
| DELETE | `/time/{id}` | your own entry with time.log, or time.manage | delete |

### Templates and recurring cards

| Method | Path | Needs | What it does |
|---|---|---|---|
| POST | `/boards/{id}/templates` | templates.manage | card template: `{name, title, description, priority, status_id, label_ids, assignee_ids, due_in_days}` (assignees: board members only) |
| PATCH, DELETE | `/templates/{id}` | templates.manage | change, delete |
| GET | `/card-templates` | signed in | card templates of all your boards |
| POST | `/templates/{id}/copy` | templates.manage on the target | copy to another board: `{board_id}` |
| GET, POST | `/board-templates` | signed in / may create boards | board templates |
| PATCH, DELETE | `/board-templates/{id}` | its creator | change, delete |
| GET, POST | `/boards/{id}/recurrences` | member / cards.create | recurring cards. Fields: `template_id, list_id, freq, every, weekdays, month_day, at_time, assignee_ids, enabled`, plus `start_days` / `due_days` (days after the day the card is made, 0–365; `null` = none), `start_time` / `due_time` (`"HH:MM"`; `null` = the whole day: a start is the beginning of its day, a due its end), `next_number` (what `{#}` becomes on the next card). `time_zone` (read-only) is the zone of the person who created it; times and the schedule are read in it. A new rule that says nothing about its due date takes the template's `due_in_days` at `at_time`. In the template's title and description, `{dd/mm/yyyy}`-style patterns become the date the card is made and `{#}` / `{###}` a counter; other text in braces is left alone |
| PATCH, DELETE | `/recurrences/{id}` | cards.create | change, delete |

### Search, calendar and notifications

| Method | Path | Needs | What it does |
|---|---|---|---|
| GET | `/search` | signed in | `?q=…&board_id=…`: boards and cards you can see |
| GET | `/recent` | signed in | the cards you opened last, newest first: `?limit=` (default 5, at most 10) and `&board_id=` for one board. Only cards you can still see: archived cards, archived boards and boards you left are left out. Each has `board_name`, `board_color`, `list_name`, `number`, `title`, `viewed_at` |
| POST | `/cards/{id}/view` | can read the card | record that you opened it (the web app does this when a card opens). The latest 50 per person are kept |
| GET | `/calendar` | signed in | cards due between `?from=` and `&to=` (RFC 3339), optionally `&board_id=`; each card also has `owner_id`, `is_member` (whether you are on its board) and `people` (its assignees and owner) |
| GET | `/me/agenda` | signed in | "My day": your open cards that are overdue, due soon (your `my_day.days`, plus a day for time zones) or already started, on boards you're a member of: assigned to you, and the ones you watch or created if `my_day` says so. Each has `reason`, plus `done_status_id` and `can_status` for ticking it off |
| GET | `/notifications` | signed in | your notifications (`?unread_only=true` for unread ones) |
| POST | `/notifications/read` | signed in | mark read: `{ids}`, `{card_id}` or `{all: true}` |
| POST | `/notifications/clear` | signed in | clear: `{ids}` or `{all: true}` |
| GET | `/notifications/ws` | signed in | live notifications (WebSocket; browser session only) |
| GET, POST, PATCH, DELETE | `/me/calendar-feed` | signed in | your calendar feed link: status, new link, choices, turn off |
| GET | `/calendar/{file}` | the feed's secret link | the `.ics` feed for calendar apps |
| GET | `/announcement` | signed in | the site-wide banner, if any |

### Your account

| Method | Path | Needs | What it does |
|---|---|---|---|
| GET, PATCH | `/me` | signed in | you; change `{display_name?, email?, locale?, theme?, avatar_color?, notify_email?, notify_events?, my_day?, phone?, phone_code?, contact_links?, show_email?, time_zone?, week_start?}`. `time_zone`: an IANA name such as `Asia/Bangkok` (the app sets it from the computer; `""` = the server's); emails, chat messages, the calendar feed and exports show times in it. `week_start`: `0` Sunday or `1` Monday (the date pickers, calendar and Gantt). `my_day` (the whole object): `{show, days, watching, created, overdue, started, per_group}`; `days` is 0, 1, 3, 7, 14 or 30 (days after today), `per_group` 0 (all), 3, 5 or 10. Contact info for the profile card: `phone` (digits with `+-().#*x` and spaces, up to 40; `""` clears it), `phone_code` (its country calling code, `+` and 1–4 digits, e.g. `+66`; `""` clears it), `contact_links` (up to 3 `{label, value}`, e.g. `{"label": "LINE", "value": "@ann"}`; label up to 30 characters, value up to 200; empty rows are dropped), `show_email` (whether the card shows your email; off by default) |
| POST, DELETE | `/me/avatar` | signed in | upload (multipart `file`) or remove your picture |
| GET | `/avatars/{id}` | signed in | a profile picture |
| GET | `/users` | signed in | everyone active (for adding members): id, names, picture, department |
| GET | `/users/{id}/card` | signed in | the profile card shown when hovering someone: names, picture, deactivated or not, super admin, joined, department and department role, boards you share (5, plus `shared_count`), their open assigned cards on those boards, their contact info (`phone_code`, `phone`, `contact_links`, and `email` only if they show it), and with `?board=` their role on that board (if you can see it) |
| GET | `/departments` | signed in | the departments |
| GET | `/departments/{id}/manage` | super admin, or a role there that allows something | the Department page: the department, its roles (the built-in admin role lists every permission), members with their `role_id`, and `my` (`permissions`, `admin`: may edit roles and give the admin role, `add_remove`) |
| PATCH | `/departments/{id}` | dept.edit | `{name?, color?}` |
| POST | `/departments/{id}/roles` | super admin or Department admin | `{name, permissions}`; permissions: `dept.edit`, `dept.members`, `dept.boards` |
| PATCH, DELETE | `/department-roles/{id}` | super admin or Department admin | `{name?, permissions?}`; the admin role can be renamed but not changed or deleted; deleting a role makes its people plain members |
| PUT | `/departments/{id}/members/{user}/role` | dept.members | `{role_id}` (null = plain member). Not your own; the admin role (giving it, or changing someone who has it) needs a Department admin; neither giving a role with permissions you don't have nor changing someone whose role has them |
| GET | `/departments/{id}/candidates` | add and remove (below) | active people with no department |
| POST | `/departments/{id}/members` | super admin, or dept.members when the department's `members_managed` is on | `{user_ids}`: adds people who have no department |
| DELETE | `/departments/{id}/members/{user}` | as above | takes someone out (not yourself; not someone whose role allows more than yours; a Department admin only by an admin); their department role goes |
| GET | `/departments/{id}/boards` | dept.boards | boards made by people in the department. `dept.boards` also gives full access to those boards, like a super admin |
| GET, POST | `/me/contact-points` | signed in | your chat and webhook channels for notifications |
| PATCH, DELETE | `/me/contact-points/{id}` | signed in | change, delete |
| POST | `/me/contact-points/test` | signed in | send a test message |
| GET | `/push` | signed in | browser notifications: the server's public key |
| POST, DELETE | `/me/push` | signed in | subscribe / unsubscribe this browser |
| POST | `/me/push/test` | signed in | send a test notification |
| GET, POST | `/me/tokens` | session only | your API tokens; create one: `{name, scope: "read"|"write", expires_days?}` |
| DELETE | `/me/tokens/{id}` | session only | revoke |
| POST | `/me/password` | session only | `{current_password, new_password}` |
| POST | `/me/2fa/setup`, `/me/2fa/enable`, `/me/2fa/disable`, `/me/2fa/recovery` | session only | two-factor sign-in |
| GET | `/me/passkeys` | session only | your passkeys: `[{id, name, synced, created_at, last_used_at}]` (never the key itself) |
| POST | `/me/passkeys/options` | session only | start adding a passkey: `{password}` (asked again; not for accounts without one) → `{challenge_id, options}`, the WebAuthn creation options (ES256, discoverable, user verification required, no attestation); 10 passkeys at most |
| POST | `/me/passkeys` | session only | finish adding it: `{challenge_id, name?, id, response: {clientDataJSON, attestationObject}}` (all binary values base64url) → `{id, name}` |
| PATCH, DELETE | `/me/passkeys/{id}` | session only | rename `{name}`; remove `{password}` |
| GET, DELETE | `/me/sessions` | session only | your signed-in devices; sign out the others |
| DELETE | `/me/sessions/{id}` | session only | sign out one device |
| GET | `/me/sso` | session only | your single sign-on connections |
| POST | `/me/sso/link` | session only | connect a provider account: `{provider}` (answers the URL to open) |
| DELETE | `/me/sso/{id}` | session only | disconnect |

### Signing in (browser only)

| Method | Path | What it does |
|---|---|---|
| GET | `/health` | `ok` when the app and its database are up (no sign-in needed) |
| GET | `/auth/options` | what the sign-in page offers (password reset, sign-up, single sign-on), and `standby`: `{data_as_of, uploads}` on a standby server (`uploads`: new files can be uploaded there), else `null` |
| POST | `/auth/login` | `{username, password}`: sets the session cookie, or answers `{totp_required, ticket}` |
| POST | `/auth/login/code` | `{ticket, code}`: the two-factor step |
| POST | `/auth/passkey/options` | start a passkey sign-in (no username; needs the site's own `Origin`, on a web address and not an IP) → `{challenge_id, options}`, the WebAuthn request options |
| POST | `/auth/passkey/login` | `{challenge_id, id, response: {clientDataJSON, authenticatorData, signature, userHandle}}`: sets the session cookie. A passkey counts as two factors, so no code is asked for. Every refusal answers the same `401 passkey_failed` |
| POST | `/auth/logout` | sign out |
| POST | `/auth/setup` | create the first admin on a new server (with the setup code) |
| POST | `/auth/forgot` | email a password-reset link: `{login}` |
| POST | `/auth/reset/check`, `/auth/reset` | check a reset link; set the new password |
| POST | `/auth/register`, `/auth/confirm` | self sign-up (with `ALLOW_SIGNUP=true`) and its email confirmation |
| GET | `/auth/sso/start`, `/auth/sso/callback` | single sign-on: `/auth/sso/start?provider=<id>` (the ids are in `/auth/options`) |

### Public board links (no sign-in)

| Method | Path | What it does |
|---|---|---|
| GET | `/public/{token}` | the shared board, read-only |
| GET | `/public/{token}/cards/{id}` | one card (comments only if the board shares them) |
| GET | `/public/{token}/files/{id}` | a file (pictures in descriptions; other files only if the board shares them) |

### Administration (super admins)

| Method | Path | What it does |
|---|---|---|
| GET, POST | `/admin/users` | everyone; create an account |
| PATCH, DELETE | `/admin/users/{id}` | change (`display_name`, `email`, `is_super_admin`, `can_create_boards`, `is_active`, `department_id`), delete |
| GET | `/admin/users/{id}/delete-preview` | what deleting them would do to their boards |
| POST | `/admin/users/{id}/send-reset` | email them a password-reset link |
| POST | `/admin/users/{id}/password` | set a password they must change |
| DELETE | `/admin/users/{id}/2fa` | turn off their two-factor sign-in |
| GET, DELETE | `/admin/users/{id}/sessions` | their devices; sign them out everywhere (and revoke their API tokens) |
| DELETE | `/admin/sessions/{id}` | sign out one device |
| POST | `/admin/departments` | new department: `{name, color?}` |
| PATCH, DELETE | `/admin/departments/{id}` | `{name?, color?, members_managed?}` (may people with dept.members add and remove people), delete |
| PUT | `/admin/departments/{id}/members` | `{add: [user ids], remove: [user ids]}` |
| GET, PUT | `/admin/signups` | sign-up settings and who's waiting |
| POST | `/admin/signups/approve`, `/admin/signups/reject` | `{ids}` |
| GET, PUT | `/admin/sso` | single sign-on: the providers (client secrets are never sent back); change `{require_sso}` |
| POST | `/admin/sso/providers` | add a provider: `{enabled, issuer, client_id, client_secret, label, allowed_domains, trust_email}` |
| PUT, DELETE | `/admin/sso/providers/{id}` | change (leave `client_secret` out to keep it), remove |
| POST | `/admin/sso/test` | check a provider with unsaved settings |
| GET, PUT | `/admin/email` | email (SMTP) settings |
| POST | `/admin/email/test` | send a test email: `{to}` |
| GET, PUT | `/admin/notifications` | which notification channels are on for everyone |
| GET, PUT | `/admin/security` | `{require_2fa, public_links, show_emails}`; a setting left out keeps its value. `show_emails`: every profile card shows the person's email, whatever they chose (off by default); `/me` reports it as `emails_forced` |
| GET | `/admin/audit` | the activity log: `?topic=&user=&before=` |
| GET | `/admin/storage` | storage use |
| GET | `/admin/boards` | every board. To change one, a super admin uses the board endpoints below, member or not; changes to a board they aren't a member of (settings, archive, restore, members) are written to the audit log |
| POST | `/admin/boards/{id}/owners` | make someone an owner: `{user_id}` |
| GET | `/admin/system` | version, sizes, email status |
| GET, PUT | `/admin/announcement` | the site-wide banner |

### Board notification channels

| Method | Path | Needs | What it does |
|---|---|---|---|
| GET, POST | `/boards/{id}/contact-points` | notifications.manage | the board's team channels |
| POST | `/boards/{id}/contact-points/test` | notifications.manage | send a test |
| PATCH, DELETE | `/board-contact-points/{id}` | notifications.manage | change, delete |
