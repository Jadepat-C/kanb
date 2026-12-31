# Changelog

Every release of Kanb. The full notes, with upgrade details, are on the
[releases page](https://github.com/Jadepat-C/kanb/releases). The database is always updated automatically when the
app starts; a release only needs a configuration change when it says so under **Upgrading**.

Kanb follows [semantic versioning](https://semver.org/) from 1.0.0 on: updates within one major version (1.x) never
need configuration changes or break your data, and the image tag `:1` follows them.

## 0.6.3 (2027-01-01)

### Fixed
- **Gantt view:** dependency lines no longer show through the thin border between rows in the frozen card column.
  0.6.2 put the card titles above the lines, but the 1px row borders are not part of the titles, so a line running
  along a row boundary (or crossing it) still showed there as a thin stroke or small ticks. The card column now covers
  those borders too.

## 0.6.2 (2026-12-31)

### Fixed
- **Gantt view:** the dependency lines and arrowheads are no longer drawn on top of the frozen card column. When a
  link ran to or from a bar scrolled off to the left, its line showed across the card titles; the titles now stay
  above the lines, and the date header above both.

## 0.6.1 (2026-12-30)

### Added
- **Copy button on code blocks.** A small copy icon at the top right of every code block copies its code, without the
  three backticks, to the clipboard and shows a tick for a moment. It's there in the editor (next to the language tag,
  without moving the cursor into the block) and in rendered text such as comments and public board links. It appears
  when you hover the block and is always shown on touch screens. Works on plain `http` installs too.

## 0.6.0 (2026-12-29)

### Security
- **"Getting started" boards stay private, and super admins can show them.** New accounts no longer get a personal
  tutorial board (the **Help** page in the account menu replaces it). The tutorial boards that already exist stay
  hidden from everyone else's board list, search, calendar and statistics, super admins' included. **Admin → Boards**
  has a *Show Getting started boards* switch (off each time you open the page) that lists them, marked *Tutorial*, so
  a super admin can open, archive, delete or hand over one.

### Fixed
- **Single sign-on sessions are no longer sent to "set up two-factor".** When Admin → Security requires two-factor, the
  app now leaves people who signed in through single sign-on alone (the provider already did that step), instead of
  showing the setup screen that could not be completed.
- **Swimlanes by assignee show a card in every assignee's lane.** A card assigned to two people used to appear only
  under the first of them. Dragging it out of one person's lane takes that person off the card (the others stay);
  dragging it to *Unassigned* removes everyone. Lanes by label, priority, status and department are unchanged.
- **Description checkboxes tick with one click.** The box was disabled for a moment after opening a card, and a tick
  put the cursor in the line and showed its raw Markdown. A tick no longer moves the cursor, and two ticks in a row
  (across an autosave) no longer undo each other.
- **Tab then "-" no longer turns the line into a grey code block.** Lines indented with Tab or four spaces are text or
  nested bullets, in the editor, in descriptions and in comments; code blocks are the fenced kind (three backticks).
- **Numbers in `bash`/`sh`/`shell` code blocks are no longer half coloured.** In output such as `6.9G` or `80%` only
  the first digits were orange. The editor now leaves numbers in shell blocks plain, like the rendered view.

### Changed
- **Dates and times follow each person.** Picking a start or due date no longer fills in a time: leave the time empty
  for a *whole day* (the box says "All day"). A start with no time is the beginning of its day and a due with no time is
  the end of it, so a card that starts and is due on the same day no longer gives an error, and nothing is overdue until
  its day is over. Typing a time still works, and emptying the box goes back to the whole day. Cards made on the Gantt
  chart or by dropping on a calendar day, templates with "due in N days", and the new-card dialog work the same way;
  dates without a time show just the date. Cards that already have a time keep it.
- **Time zones.** Each account stores its time zone, kept in step with the computer you use (Profile shows it).
  Emails, chat messages, the calendar feed (.ics, where whole-day cards become all-day events) and board exports now
  write times in the person's own zone instead of the server's. Board channels (webhooks, group chats) are shared, so
  they keep the server's zone.
- **First day of the week** is a Profile setting (Monday or Sunday). The date picker, the calendar and the Gantt chart
  follow it.
- **The Boards page remembers its filters.** The name filter, the owner filter and the Active / Archived tab stay as
  you left them when you open a board and come back, and even after the browser is closed and opened again (kept in
  the browser, per person).
- **Board filters.** *Whose cards* now lets you pick what the people are: *Assigned or owner*, *Assigned* or *Owner*.
  With two or more labels chosen, an *Or / And* switch next to *Labels* picks cards with any of them or with all of
  them. Priority is now a multi-select of ★, ★★, ★★★ and *No stars* instead of "★ and up". The Lanes menu is a set of
  pills like the other filters.

### Added
- **Sign in with a passkey.** Profile → Security → *Passkeys*: add a fingerprint, face or device PIN (a phone, a laptop,
  a security key or a password manager that supports passkeys), name it, and sign in from the login page with
  *Sign in with a passkey* — no username or password to type. Adding or removing one asks for your password again, up
  to 10 per account, each can be renamed. A passkey sign-in counts as two-factor sign-in, so no code is asked for, even
  when Admin → Security requires two-factor; a password sign-in still needs its code. Nothing secret is stored on the
  server (only the public half of each key), a passkey only works on this site's own web address (use the domain name,
  not an IP address, and HTTPS outside `localhost`), and a counter that goes backwards is refused and logged as a
  possible copy. Ten refused attempts in a row lock that one passkey for 15 minutes. The activity log records adding
  and removing one and how each sign-in happened; Admin → Users shows how many each person has, and the two-factor
  reset there removes passkeys too. Accounts that must use single sign-on can't use passkeys (super admins excepted,
  as with passwords). Keys are ES256 (the kind every platform supports). New tables via migration `0048_passkeys.sql`.
  Endpoints are in `docs/api.md`.
- **The card history shows what changed in the description.** An entry like "Ann updated the description" now has a
  *Show changes* link that unfolds the lines added (green) and removed (red). Edits by the same person within ten
  minutes are still one entry, compared with the text from before the first of them. An image or file inside the text
  shows only its name (`[image: logo.png]`), never the file itself, and no copy of it is kept. Entries from before
  this version, and texts too long to compare, have no changes to show.
- **Recurring cards: start and due dates, and patterns.** Each schedule now sets when its cards start and are due: a
  number of days after the day the card is made (0 = the same day) and a time, or no time for the whole day. A new
  schedule begins with the template's "due after (days)", and schedules you already had keep their due date exactly as
  it was. Titles and descriptions of the template can use patterns: `{dd/mm/yyyy}` becomes the date the card is made
  (also `d`, `m`, `mmm`, `mmmm`, `yy`, `yyyy`, `ddd`, `dddd`, and `bbbb` for the Buddhist-era year, in the language of
  whoever set the schedule up), `{#}` a number that counts up with every card (`{###}` pads it: 001, 002 …; you can
  set the next number). Anything else in braces stays as written. A schedule runs in the time zone of the person who
  set it up.
- **All-boards calendar filters.** Pick several boards at once (a board picker with search), *Only boards I'm on* (for
  super admins, who otherwise see every board), people with the same *Assigned or owner / Assigned / Owner* choice as
  on a board, labels (by name, with *Or / And*), status and priority. New card goes straight to the board when exactly
  one is chosen. The people, labels and statuses offered follow the boards you pick (what those boards have, not just
  the cards in view), and a choice the picked boards don't have is dropped. The filters are kept in the browser, per
  person, even after it is closed.
- **Search when choosing a person or label on a card.** The owner, assignee and label pickers in the card dialog have a
  search box (name or username for people), ↑ ↓ to move and Enter to pick. The assignee and label lists stay open, so
  you can pick several in a row.
- **Card templates, recurring schedules and auto-assign use the same search.** The assignees (and the template's
  labels) are shown as chips you can take off, and **+** opens a search list that stays open, so a board with many
  people or labels no longer fills the dialog with buttons.
- **Help page** (account menu → Help): a short tour of Kanb in English and Thai, replacing the tutorial board. The
  Boards page links to it.

- **HTML in descriptions and comments, like Obsidian.** `<span style="color:red">`, `<mark>` (highlight), `<u>`,
  `<br>`, `<details>`, `<div>` and tables written as HTML now show formatted, in the editor and everywhere a
  description is shown. Only a fixed set of tags is accepted, and styles only for text and background colour: scripts,
  handlers, classes, `position`, `url()` and the like never run. Anything else stays visible as text, so `Vec<Uuid>`
  or `<name>` read as typed. Emails, chat messages and search results show the text without the markup.
- **Text colour and highlight buttons in the editor toolbar.** Pick a colour for the selection (or the word at the
  cursor), or take it off. Each line is coloured after its list/quote/heading marker, a new colour replaces the old
  one, and code blocks and table rows are left alone.
- **Code blocks are coloured by language** in the editor and in the rendered view (`rust`, `js`, `python`, `sql`,
  `yaml` and more), in light and dark.

- **Tables pasted from Excel, Google Sheets, Word, web pages or tab/comma-separated text become Markdown tables.**
  Merged cells become empty cells, line breaks in a cell become `<br>`, a lone link keeps its link and `|` is
  escaped. Text that isn't clearly a table (a sentence with a comma, indented code, a page with text around the table)
  is pasted as usual, as is anything pasted into a code block. Ctrl+Z straight after a table paste gives back the
  text as it was copied.

- **Edit tables in a grid, no Markdown needed.** Click a table in a description (or tap it on a phone), or use the
  toolbar's table button for a new one: type in the cells, add or remove rows and columns, set a column's alignment.
  Enter moves to the cell below, Shift+Enter breaks a line inside a cell, and `|` is escaped for you. "Edit as
  Markdown" is still there. If the text changes while the grid is open the table is found again; if it was removed,
  nothing is overwritten and you can insert your table at the cursor instead.
- **Fold headings and bullets, like Obsidian.** An arrow in the left margin folds a heading's whole section or a
  bullet's sub-items into a small "…" you click to unfold (Ctrl+Shift+[ and Ctrl+Shift+] fold and unfold at the
  cursor). Two toolbar buttons fold or unfold everything. Folding only hides text in the editor; the saved text is
  unchanged. Not shown when you only read a description.
- **Editor details.** The text colour and highlight buttons now sit right after Strikethrough. Tab indents by four
  spaces (Shift+Tab outdents) and is drawn two characters wide, like Obsidian.

### Removed
- `POST /api/me/tutorial` and the "Add tutorial board" menu item.

## 0.5.9 (2026-12-17)

### Added
- **Filter by person.** Filters → Whose cards has a search box for people on the board. Pick one or more and the board
  shows the cards where any of them is assigned **or** the owner. The last 5 people you picked on a board are offered
  again when you click the empty box (kept in your browser, per board).

### Changed
- **Scrollbars** have a new look everywhere: a slim rounded thumb that thickens under the pointer, in the theme's colours.
- **Cards:** the status dot now sits on the centre line of the avatar below it, not on its right edge.

### Fixed
- In a column with a scrollbar, the status bar at the top now shrinks with the cards, so both always have the same edges
  (columns without a scrollbar are unchanged).
- A card with an owner but no assignee now has its avatar on the same centre line as the status dot.

## 0.5.8 (2026-12-13)

### Added
- **Recent cards.** Kanb remembers the cards you opened last, on your account, so the list follows you to every
  device. Press **Ctrl+K** (or click the search box at the top) and, before you type anything, the **5 cards you
  opened last, across all boards** are listed; pick one to jump straight to it. On a board, clicking the **filter
  box** shows the **5 cards you opened last on that board**. Cards that were archived, or on a board you've left,
  never show up. Only the latest 50 are kept. New `GET /recent` and `POST /cards/{id}/view` endpoints (see
  `docs/api.md`); database migration `0045_card_views.sql`.

## 0.5.7 (2026-12-12)

### Added
- **Customisable Analytics.** People with the new *Manage analytics* permission (Owner and Admin roles get it) can
  arrange the board's dashboard: drag or move charts, make them half or full width, remove them, and reset to the
  built-in layout. Everyone sees the arranged dashboard.
- **Chart builder.** "Add chart" → *Build a custom chart*: choose what to measure (cards, estimated time, time logged or
  average lead time), which cards, how to group and split them (column, status, label, assignee, owner, creator,
  priority, or by day/week/month of creation, finishing, due date or logging), a chart type (bars, columns, stacked,
  line, donut, table) and filters, with a live preview.
- **My charts.** Anyone who can view analytics can add charts only they see, below the board's dashboard.
- **Five new ready-made charts:** burn-up, coming due (open cards by due week), age of open cards by column, finished
  per person per week, and how long each card took (a dot per finished card; click to open it).

### Upgrading
- Database migration `0044` adds the dashboards table and gives *Manage analytics* to every role that can manage the
  board. Boards keep the built-in layout (now including the new charts) until someone arranges them.

## 0.5.6 (2026-12-11)

### Added
- **Show everyone's email on profile cards** (Admin → Security). Emails stay hidden unless each person switches theirs
  on; a super admin can now show every email instead. People see a note in Profile → Account while it's on, and
  turning it on or off is recorded in the activity log.

## 0.5.5 (2026-12-11)

### New
- **Department page.** A new "Department" link in the top bar opens a page for managing a department: its members,
  their roles, the roles' permissions, the department's boards and its settings. Super admins can open any department
  from a picker; everyone else sees their own, if their department role allows anything.
- **Department roles.** Each department has its own roles with three permissions: *Edit the department* (name and
  colour), *Manage members* (give people a role, never one with more permissions than your own) and *Department
  boards* (see and manage every board made by someone in the department, without being a member). A built-in
  *Department admin* role has every permission and is the only one, besides super admins, that edits roles and gives
  the admin role. Nobody can change their own role.
- **Adding and removing people** stays with super admins unless they switch on "People with Manage members may add and
  remove people" for that department in Admin → Departments. Only people without a department can be added.
- Changes to departments, their roles and who holds them appear in Admin → Activity.
- **Profile cards.** Hover over someone's name or picture to see their profile card: their picture, @username,
  department and department role (or "Member"), their role on the board you're looking at, their open cards on boards you share,
  the boards you share, and when they joined. It works on card tiles, in the card dialog (assignees, comments,
  history, people viewing), the timesheet, swimlanes, Gantt, Analytics, Board settings, the boards list, Admin and
  the Department pages. It only shows boards and cards you can see yourself.
- **Contact info.** Profile → Account now has Contact info, saved with the rest of the form: a phone number (country
  code and number), up to three other ways to reach you (type any app or service, or use a quick fill such as LINE,
  WhatsApp, Telegram, WeChat or DingTalk) and a switch to show your email. They appear on your profile card, with
  links for web addresses, emails and phone numbers and a copy button on each.

### Upgrading
- Migration `0042_department_roles.sql` gives every department a *Department admin* role. Nobody holds it after the
  upgrade: a super admin gives it on the Department page. Moving someone to another department drops their old role.
- Migration `0043_contact_info.sql` adds the contact fields. Email addresses stay hidden on profile cards until each
  person switches theirs on.

## 0.5.4 (2026-12-11)

### New
- **"Starts soon" reminders**, like "due soon" but before a card's start date: by default 1 day before, or choose
  15 minutes to a week, or no reminder, under the card's start date ("Start reminder"). They go to the card's
  assignees (or its owner when nobody is assigned), in the app, by email, in the browser and to personal chat
  channels, and not for finished cards. Turn them on or off in Profile → Notifications ("My cards starting soon").
  Everyone who gets "due soon" reminders gets these too (migration `0040_start_reminders.sql`).
- **Bin columns.** In Board settings → General, pick which columns are bins: cards left in one with no activity are
  archived, or deleted permanently, automatically. Choose which and after how long there too (1 day to a year,
  30 days by default). Activity is any change to the card: moving or editing it, comments, time logged or files. The
  time starts when a column becomes a bin, so its old cards aren't cleared at once, and switching to delete or
  shortening the time restarts it too. A bin column shows a bin icon saying what it does. Setting bins up needs the
  right to archive (or delete) every card. Automatic clean-ups send no notifications or channel posts, show as
  "A bin column" in the card's history and the archive, and are listed in Admin → Activity, one line per board.
- **Read archived cards.** Click a card in Board settings → Archive to open it read-only, with its history, timesheet
  and files, and restore it from there. A new permission, **View the archive**, decides who may see the archive and
  open archived cards; every existing role keeps it (migration `0041_bin_columns.sql`).

### Changed
- **Board title bar on one line.** "Assigned to me" and the label filter moved into the **Filters** button, whose
  count includes them, and the board/calendar/Gantt/Analytics switch is now one dropdown. A long board name is cut
  short with "…" (hover for the full name) instead of pushing the bar onto a second line. Phones keep the title on
  its own line.

## 0.5.3 (2026-12-10)

### New
- **Timesheet tab in cards**, next to Activity. Everything about time is there now: the timer, "Log time", the
  estimate, time logged against it, each person's share, and every entry (day, who, how long, note). The tab shows
  the card's total time. The card's sidebar no longer has a time section.
- **Details tab in cards**, after Timesheet: the card's colour, when it was created (and by whom) and last changed,
  and "Archive card" and "Delete permanently". These moved out of the card's sidebar, which now ends with
  "Waits for".
- **Fix time entries:** edit an entry's duration, day and note (a running timer's entry: its note). Deleting an entry
  asks first. Esc closes the form without closing the card.
- **Resizable timesheet columns:** drag a column's edge (mouse or touch), use the arrow keys on it, or double-click
  to reset. Widths are remembered in the browser, separately for phones and larger screens.
- **Timesheet permissions**, a new group in Board settings → Roles & permissions:
  - "See everyone's time": without it, members see only their own entries, on cards and in Analytics' time per
    person (totals stay visible).
  - "Log time" (moved here from Cards).
  - "Set estimates": was part of "Edit card content". Limited by "only cards they own" like other card changes.
  - "Fix anyone's time": edit and delete other people's entries. Was part of "Edit board details".
  - Existing roles keep what they could do before (migration `0039_time_permissions.sql`).

### Security
- The email library (lettre) is updated to 0.11.26, which fixes newly published advisories, among them header and
  SMTP command injection through line breaks (RUSTSEC-2026-0668, RUSTSEC-2026-0669). Kanb builds its emails from
  its own fixed headers, so no exploitable path is known, but update anyway.

### Improved
- The Activity tab's history switch is now labelled "Show history".
- The card's "Column" box now lines up with the description box.
- **Documentation moved to the [wiki](https://github.com/Jadepat-C/kanb/wiki):** installing on a server, your own
  docker-compose.yml, configuration, backups, the standby copy, upgrading, admin commands, monitoring, security,
  development and the full feature list. The README keeps the overview and the quick start. The compose example now
  pins `kanb:0.5`.
- Libraries updated (Dependabot): Rust crates including aes-gcm 0.11, getrandom 0.4, sha2 0.11 and metrics 0.25;
  frontend packages.

## 0.5.2 (2026-12-08)

### Changed
- **A column can have several statuses, and a status can be on several columns** (Board settings → Statuses →
  Columns and statuses, or "Linked statuses" in a column's menu; linked columns show a dot per status).
  - Moving a card into a column with several statuses asks which one. Giving a card a status that several columns
    have asks which column. Closing the popup cancels the move or the status change.
  - Nothing is asked when there's only one, or when the card already fits (it already has one of the column's
    statuses, or is already in one of the status's columns). Columns and statuses without links work as before.
  - Bulk moves and bulk status changes ask once for all the selected cards. In swimlanes by status, a card can't be
    dropped or added in a cell whose column doesn't hold that lane's status.
  - Links made in 0.5.1 are kept. Exports list a column's `statuses`; files and board templates from 0.5.1 (one
    `status`) still import.

### Upgrading
No configuration changes. The database moves column links into their own table; this happens automatically when
the app starts.

## 0.5.1 (2026-12-08)

### New
- **Link a column to a status** (Board settings → Statuses → Columns and statuses, or "Linked status" in a column's
  menu): a card moved into the column gets that status, and a card given that status moves to the column (to the
  first one, if several columns share the status, unless it's already in one of them). New cards made in the column
  start with its status. Linked columns show a dot in the status colour. Cards already on the board aren't changed.
  Archived columns are skipped; deleting the column or the status removes the link. The link is kept in board
  templates and in exports and imports.
- **Card owner:** every card has an owner, shown as an avatar with a small crown on the card and as "Owner" in the
  card. It starts as the person who created the card, and anyone who can edit the card can hand it to another board
  member. Roles limited to "only their own cards" now follow the owner: handing a card over gives the new owner those
  rights and takes them from the previous one. Due reminders for unassigned cards and notifications about "my cards"
  go to the owner, and My day's "Cards I created" option is now "Cards I own". Exports have an Owner column.

### Improved
- The Board settings button has a name for screen readers on phones, where it shows only an icon.
- Build and release workflows use the current versions of their GitHub Actions (the old ones ran on the retired
  Node.js 20), and Dependabot now proposes updates for actions, Rust crates and npm packages weekly.
- The upgrade test also checks that existing cards get their creator as owner and that columns start unlinked.

### Upgrading
No configuration changes. The database gets two new columns (each column's linked status and each card's owner);
they're added automatically when the app starts. Existing cards are owned by whoever created them.

## 0.5.0 (2026-12-07)

### New
- **My day**, on the boards page under "New board": your open cards across every board, grouped as overdue, due
  today, coming up and started. Tick a card off to set its board's "done" status (and untick it if that was a
  mistake), or click it to open it. The gear opens **Profile → My day**: show it or not, how many days to look ahead
  (today only to 30 days), cards per group, the Overdue and Started groups, and whether cards you watch or created
  count too. The choices are kept on your account, so they follow you to every device. API: `GET /api/me/agenda`,
  and `my_day` on `PATCH /api/me`.
- **Admin → Boards** manages any board, member or not: **Manage** opens the board's own settings (name, members and
  roles, labels, statuses, templates, archive), and the row's menu (also right-click, or hold on a phone) has Open,
  Add owner, Export, Archive or Restore, and Delete permanently. When a super admin changes a board they aren't a
  member of (its settings, archive, restore or members), it's written to the audit log (Activity → Boards).
- **Add cards in swimlanes**: every lane has "+ Add card" (new or from a template), and the card starts in that
  lane: with that person, label, priority or status. In department lanes you pick who it's for from that department.
- **Auto-assign new cards** (Board settings → General): assign every new card on a board to the person who creates
  it and/or chosen members. Switching it off keeps your choices.
- **Assignees on card templates**: each card made from the template goes to those people, in place of the board's
  auto-assign. "Save as template" from a card keeps its assignees, and copying a template to another board keeps
  the ones who are on that board.
- **Right-click menus** in swimlanes (column headers, empty space in a lane, lane titles) and on the Gantt chart
  (bars, whole rows, column rows), like on the board.

### Improved
- **Press and hold for menus on phones** now works everywhere on a board, including the calendar's day list and
  days on phones. On a phone, a menu opens from the left edge so it never runs off the screen.
- **Remove a label or assignee** with the "−" on its chip in the card.
- **"Waits for" takes several cards in a row**: search, pick, search again; the list stays open until you're done
  (Enter picks the first match).
- **Labels and Statuses in board settings** look the same, with a colour square that opens a palette.

### Fixed
- Label and status colours didn't show in board settings on Safari (Mac, iPhone and iPad).
- **Security:** updated serde_json to 1.0.157 (RUSTSEC-2026-0650: deeply nested JSON in a request could overflow
  the stack; RUSTSEC-2026-0649).

### Upgrading
No configuration changes. The database gets three new columns (each person's My day choices, each board's
auto-assign setting, each card template's assignees); they're added automatically when the app starts.

## 0.4.4 (2026-11-30)

### New
- **Uploads on a standby** (`STANDBY_FILES_DIR`): a standby copy can take new attachments and profile pictures while
  it stands in, kept as plain files in a folder (no S3 server needed), up to `STANDBY_FILES_MAX_GB` (default 2).
  Files from before the copy answer `file_on_main_server` (503) and the banner says they open again once the main
  server is back.
- **`kanban import-files <folder>`**: copies those uploads into the main file store at switch-back. Only Kanb's own
  file names are copied, an existing file is never replaced, and running it again is harmless.

### Improved
- **Uploads take less memory.** An upload is read piece by piece, no faster than it's stored, so a fast connection
  can't make it take the whole file's size in memory. At most `UPLOAD_SLOTS` (default 2) uploads are received at
  the same time; the rest wait their turn.

### Upgrading
No configuration changes. All of this is optional.

## 0.4.3 (2026-11-29)

### New
- **Standby mode** (`STANDBY_DATA_AS_OF`): a copy of the server can stand in while the main one is down. Every page
  and the sign-in page show a "backup server, data as of …" banner, and attachments and pictures answer
  `files_unavailable` (503) at once, so a standby needs only the database. See README, A standby copy.
- **`kanban rekey`**: re-encrypts every stored secret (SMTP password, webhook secrets, two-factor secrets, single
  sign-on secrets, the browser-push key) from `OLD_SECRET_KEY` to `SECRET_KEY`, in one transaction. Use it to change
  your key, or to give a standby or test copy a key of its own.

### Upgrading
No configuration changes. Both are optional.

## 0.4.2 (2026-11-27)

### New
- **Several single sign-on providers side by side**, e.g. Google and Microsoft: the sign-in page shows a button for
  each. Admin → Single sign-on lists them, with ready-made starting points for Google, Microsoft personal accounts,
  one Microsoft organisation, or any Microsoft account, and Microsoft-specific hints. People connect each provider in
  Profile → Security.
- Microsoft's multi-organisation endpoints (`common`, `organizations`) work: each token's tenant is checked against
  its issuer. Trusting email addresses is refused for them (any organisation's admin could claim any address).
  Microsoft doesn't mark addresses as verified, so people connect Microsoft once from Profile → Security, unless you
  trust a single organisation's or personal accounts' addresses.

### Upgrading
Migration 0033. Your single sign-on provider from 0.4 carries over as the first one, unchanged. The admin API
changed: providers are added, changed and removed with `/admin/sso/providers`, and `PUT /admin/sso` now only takes
`{require_sso}`.

## 0.4.1 (2026-11-27)

### Fixes
- The admin page's tabs no longer get cut off: arrows appear when they don't fit, and the mouse wheel scrolls them
  sideways. Opening a tab further along scrolls it into view.
- The in-app API reference shows the administration endpoints only to super admins (the server refuses them to
  everyone else anyway; `docs/api.md` keeps the full reference).

## 0.4.0 (2026-11-27)

### New
- **Single sign-on (OpenID Connect)** with Google, Microsoft Entra ID, Authentik, Keycloak, Authelia or any other
  provider (Admin → Single sign-on). Existing accounts are matched by verified email address and can still use their
  password; with `ALLOW_SIGNUP` on, new people get an account under the sign-up rules, optionally only from chosen
  email domains. **Require single sign-on** turns off passwords for everyone except super admins. SSO sign-ins skip
  Kanb's own two-factor step (the provider handles that). People connect or disconnect their account in
  Profile → Security; accounts made by SSO can set a password there.
- **Watch a card** (the eye in a card, or its menu) to be notified about it like its assignees, for the kinds chosen
  in Profile → Notifications. Watched cards show an eye on the board.
- **Select several cards** with Ctrl/⌘- or Shift-click (on phones: hold a card → *Select*, then tap others) and
  move, label, assign, date, prioritise, watch or archive them at once. Each card is checked like a single change.

- **Swimlanes:** the board's *Lanes* menu splits it into rows by assignee, label, priority, status or department.
  Each person picks their own (kept in their browser). Dragging a card to another lane changes that field.
- **Time tracking:** an estimate per card, a timer (one at a time; it shows in the header and stops when you leave
  the board) or time entered by hand. Totals show on cards, in a new *Time logged* section of Analytics (per person,
  per card, estimated vs logged) and in the CSV export. New role permission **Log time** (every role that may edit
  cards gets it); people fix their own entries, board managers anyone's.
- **Departments** (Admin → Departments): create them, put people in them (also when creating an account, and in
  Admin → Users, with a filter). Shown next to people's names; boards can be split into lanes by department.
- **API tokens and API reference:** personal tokens in Profile → API (read-only or read-write, with an expiry) for
  scripts, and a reference of every endpoint with examples, in the app and in `docs/api.md`. CI checks that every
  endpoint is documented.

### Fixes
- Someone who left a board no longer gets comment and activity notifications for cards they created there.
- The README's live backup could miss recently uploaded files: the file store is now paused for the copy, and the
  restore steps put the files back before anything starts (as written, they failed for non-root users).

### Development
- CI checks upgrades from the first release and from the latest one, with real data (files, the encrypted SMTP
  password, two-factor sign-in), and refuses edits to migrations that were already released.

### Upgrading
Migrations 0028–0032. No configuration changes. If you pin `:0.3`, change it to `:0.4`.

## 0.3.0 (2026-11-26)

### New
- **Sign-up (optional).** `ALLOW_SIGNUP=true` adds "Create an account" to the sign-in page, with email confirmation
  and, if you want, an admin's approval for each account (Admin → Users → Sign-up). Waiting sign-ups arrive as one
  bundled notification.
- **Import a board** from Trello or Wekan (JSON export), another Kanb (JSON, or ZIP with the files), or any CSV, with
  a column-matching preview. Comments keep their original author and date; nobody is notified about imported cards.
- **Board analytics:** open / finished / overdue cards, on-time rate, lead and cycle time, created vs finished,
  cumulative flow, WIP per column, stale and blocked cards, workload per person, breakdowns by label, status and
  priority. New role permission **View analytics** (Owner and Admin get it).

### Fixes
- Board, column, label, status and card colours must be `#rrggbb` colours.
- Board exports record each card's column position and file ids, so re-importing a Kanb export is exact.

### Upgrading
Migrations 0025–0027. New optional setting `ALLOW_SIGNUP` (default `false`).

## 0.2.2 (2026-11-26)

### New
- Choose what you're notified about (Profile → Notifications).
- Clear notifications in the bell, all at once or one by one.
- A "due soon" reminder per card, from 15 minutes to a week before (or none).
- Read-only public board links (Board settings → Share), with optional comments and downloads; Admin → Security can
  turn them off for the whole site.
- Show/hide buttons on password boxes; a new password is asked for twice.

### Upgrading
Migration 0024. No configuration changes.

## 0.2.1 (2026-11-24)

### New
- Profile → Security → Signed-in devices, with *Sign out* and *Sign out everywhere else*.

### Fixes
- The admin page's tab bar no longer shows a scrollbar.

## 0.2.0 (2026-11-24)

### New
- Admin panel: activity log, signed-in devices per person, last active and bulk deactivation of idle accounts, all
  boards with owners and size, system status and release check, announcement banner, inviting several people at once.
- Require two-factor sign-in for everyone (Admin → Security).
- `MAX_STORAGE_GB` caps the space all uploads may take together.
- Board roles can be limited to the cards their members created, and to the columns they may add cards to.
- Press, hold and let go on phones and tablets opens the right-click menu.

### Fixes
- **Security:** the per-account limit on wrong two-factor codes never triggered.
- The "Uploaded" message no longer counts uploads that failed.

### Upgrading
Migrations 0022–0023. If you pin `:0.1`, change it to `:0.2`.

## 0.1.9 (2026-11-23)

### Security
- The image is one self-contained program on a distroless static base: no C library, shell or package manager
  (49 MB, no scan findings).
- `cookie` updated (RUSTSEC-2026-0594).

### Fixes
- Emails to people with brackets or commas in their name failed to send.

## 0.1.8 (2026-11-23)

### New
- A column's **+** opens *New card* or *New card from template*.
- Card tiles no longer have a coloured label strip.

### Fixes
- The new-card title box gets the cursor when opened from a menu.

## 0.1.7 (2026-11-23)

### Fixes
- Renaming a column from its menu works again.

## 0.1.6 (2026-11-23)

### New
- `METRICS_ADDR`: Prometheus metrics on a separate address.

### Fixes
- Space and Enter in a column's rename box no longer start a keyboard drag.
- Browser notifications explain why turning them on failed, and replace subscriptions made with an old server key.
- Due reminders for unassigned cards go to whoever created the card.
- Wrong passwords and codes answer 401, so fail2ban and CrowdSec recognise brute force.

## 0.1.5 (2026-11-22)

### Fixes
- Email settings couldn't be saved on a new install.

## 0.1.4 (2026-11-22)

### New
- The compose files declare the app's health check (`kanban healthcheck`).

## 0.1.3 (2026-11-22)

### Fixes
- Copy buttons work on installs without HTTPS.

### Docs
- README: a complete, self-contained `docker-compose.yml` and `.env`.

## 0.1.2 (2026-11-22)

### Fixes
- A burst of sign-in attempts could run the server out of memory; password checks now run two at a time.
- Big boards open about 4× faster.
- Text with a NUL character caused a server error; ZIP exports failed on duplicate file names.
- Live updates no longer make every open tab re-download the whole board for each change.

### Security
- Automated permission tests of every endpoint as six kinds of user, on every push.
- Distroless image without OpenSSL; known-vulnerability scans of libraries and the image.

### New
- `deploy/setup.sh` asks for every setting. New setting `HEAVY_REQUESTS`.

## 0.1.1 (2026-11-22)

### New
- The "👋 Getting started" board covers every feature, in English and Thai.

## 0.1.0 (2026-11-22)

First public release: boards, calendar and Gantt views, Markdown cards with checklists, attachments, comments,
dependencies, recurring cards and templates, live updates, notifications by email, browser and chat apps, per-board
roles, two-factor sign-in, calendar feeds, export, English and Thai, light and dark, phones and tablets.
