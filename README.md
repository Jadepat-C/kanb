# Kanb

[![CI](https://github.com/Jadepat-C/kanb/actions/workflows/ci.yml/badge.svg)](https://github.com/Jadepat-C/kanb/actions/workflows/ci.yml)
[![Docker image](https://github.com/Jadepat-C/kanb/actions/workflows/docker.yml/badge.svg)](https://github.com/Jadepat-C/kanb/pkgs/container/kanb)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

Kanb is a self-hosted Kanban board for a team or a small organization. You run it on your own server with Docker,
your files stay on that server, and by default there is no public sign-up: an admin creates every account.

It works in English and Thai, in light and dark, and on phones, tablets and desktops.

![A Kanb board with labelled cards in three columns](docs/screenshots/board.png)

## Features

**Boards and cards**
- Columns with drag and drop, WIP limits, folding and one-click sorting.
- Cards with a Markdown description that renders as you type, checklists, attachments, comments, labels, assignees,
  colours, 1–3 star priority, start and due dates, and custom statuses (one of which can mean "done").
- Dependencies between cards ("waits for"), with warnings when a card is scheduled before the one it waits for.
- In-app preview for images, PDF, Word, Excel, PowerPoint, Markdown, text, audio and video. Files never leave your server.
- Archive and restore for cards, columns and boards; permanent delete when you mean it.
- Swimlanes: split the board into rows by assignee, label, priority, status or department (each person picks their
  own); drag a card to another lane to reassign, relabel or reprioritise it, or add one straight into a lane.
- My day, on the boards page: your overdue cards, what's due today and in the coming days, and what you've started,
  across every board. Tick a card off from there. Choose what it shows in Profile → My day.
- Time tracking: an estimate per card, a timer (one at a time, shown in the header) or time entered by hand, with
  totals on the card, per person in Analytics and in the CSV export.
- Select several cards (Ctrl/⌘- or Shift-click, or *Select* in a card's menu on phones) and move, label, assign,
  date, prioritise, watch or archive them all at once.

**Views**
- Board, calendar (month and week) and Gantt chart for every board, plus a calendar across all your boards.
- Drag cards between days on the calendar, or move and resize bars on the Gantt chart.
- Hover any card for a preview; Ctrl+K searches every board and card you can see.
- Analytics for each board (for roles with "View analytics": Owner and Admin by default): open, finished and overdue
  cards, on-time rate, lead and cycle time (median and 85th percentile), created vs finished per week, cards per column
  over time (cumulative flow), work per column against its WIP limit, stale and blocked cards, each person's workload,
  and breakdowns by label, status and priority, for the last 7 to 365 days.

**Working together**
- Live updates: other people's changes appear immediately, and you can see who is looking at or editing a card.
- Notifications in the app, by email, as browser notifications, or to Discord, Slack, Microsoft Teams, Google Chat,
  Telegram, LINE, ntfy, Gotify or any webhook, chosen by each person. Each person ticks what they want to hear about
  (assignments, @mentions, comments, due dates, and moves, status changes, edits, files or archiving of their cards).
  Boards can also post their activity to a team channel. The bell can clear notifications one by one or all at once.
- Watch any card you can see to hear about it as if it were yours, without being assigned.
- A "due soon" reminder per card: from 15 minutes to a week before the due date, or none (1 day by default).
- A read-only public link for a board, for people without an account. The board's managers choose whether visitors
  also see comments and may download attachments, and can replace or turn off the link at any time.
- Board and card templates, and recurring cards (daily, weekly, monthly).
- A personal calendar feed for Google Calendar, Outlook or Apple Calendar: the whole app, chosen boards or single cards.
- Export a board as CSV, JSON, or a ZIP with every attached file.
- Import a board from Trello or Wekan (their JSON export), from another Kanb (JSON, or ZIP with the files), or from any
  CSV (Jira, Asana, GitHub Projects, Excel, Google Sheets…: you match its columns to card fields in a preview). People
  are matched to accounts by username or email; comments keep their original author's name and date, and nobody is
  notified about imported cards. (Planka has no board export, so it isn't supported.)

**Accounts and security**
- No public sign-up by default: admins create accounts. Set `ALLOW_SIGNUP=true` to let people register themselves,
  with email confirmation and, if you want, an admin's approval for each new account (waiting sign-ups arrive as one
  bundled notification).
- Departments (Admin → Departments): put people in a department; it shows next to their name, and boards can be
  split into lanes by department.
- Super admins manage users and every board (Admin → Boards: settings, members, archive, delete, export, even for
  boards they aren't on; such changes go to the audit log); each board has its own roles (Owner, Admin, Editor, Commenter, Viewer, or your own)
  built from a permission matrix. A role can be limited to the cards its members created, and to the columns they
  may add cards to (pick one column to send every new card there).
- Sign in with username or email, two-factor sign-in with an authenticator app (optional, or required for everyone
  under Admin → Security), password reset by email.
- Single sign-on with Google, Microsoft (personal or work accounts), Authentik, Keycloak, Authelia or any OpenID
  Connect provider, several side by side (Admin → Single sign-on; a button for each on the sign-in page). Existing accounts are matched by verified email address; with `ALLOW_SIGNUP` on, new people
  get an account under the sign-up rules (optionally only from your email domains). Passwords keep working unless
  you require single sign-on, and super admins always keep theirs, so a broken provider can't lock you out.
- Personal API tokens (Profile → API) for scripts, read-only or read-write, with an expiry; the API reference is in
  the app (Profile → API → API reference) and in [docs/api.md](docs/api.md).
- Every file download is permission-checked by the app; the file store is never exposed to the internet.
- Stored secrets (SMTP password, webhook tokens, 2FA secrets) are encrypted with a key only you hold.

**For admins**
- Activity log: sign-ins and failed sign-ins (with address and device), account, user and settings changes, kept for
  a year. Secrets are never written to it.
- Each person's signed-in devices with "sign out everywhere", and when they last used Kanb. Find accounts that
  haven't been used for 30/90/180 days and deactivate them in one go.
- Every board in one list, with its owners, size and last activity; boards left without an active owner are flagged
  and can be given a new one.
- System page: version and whether a newer release exists, database and file sizes, and whether email is working.
- A site-wide announcement banner (e.g. planned maintenance), and inviting several people at once from a pasted list.
- Public board links can be turned off for the whole site (Admin → Security), which stops every existing link at once.

**Everywhere**
- English and ไทย (with Buddhist-era years), light and dark themes, dates as dd/mm/yyyy.
- Works on phones and tablets: press and hold to drag, hold and let go for the right-click menu, full-screen card
  panel, phone-sized calendar.
- Can be installed to a phone's home screen or desktop like an app.

| | |
|---|---|
| ![Gantt chart with bars, labels and assignees](docs/screenshots/gantt.png) | ![A card open in dark mode](docs/screenshots/card-dark.png) |

<p align="center"><img src="docs/screenshots/phone.png" alt="Kanb on a phone: board and calendar" width="520"></p>

## Try it on your computer

You need [Docker](https://docs.docker.com/get-docker/) with Compose v2 (included in Docker Desktop) and `git`.

```bash
git clone https://github.com/Jadepat-C/kanb.git
cd kanb/deploy
./setup.sh --defaults      # writes deploy/.env with random passwords and prints a setup code
docker compose up -d
```

Open <http://localhost:8080>, enter the setup code, and create your admin account. It starts with a
"👋 Getting started" board that walks through the main features.

The first `docker compose up` downloads the ready-made image (x86-64 and ARM64, e.g. a Raspberry Pi). If it can't,
it builds the app from this checkout instead, which takes a few minutes.

## Run it on a server

Kanb needs a Linux machine with Docker and about 1 GB of free memory, a domain name pointing at it, and something
that serves HTTPS in front of it (a reverse proxy). Browser notifications and secure sign-in cookies need HTTPS.

1. **Configure.** On the server:
   ```bash
   git clone https://github.com/Jadepat-C/kanb.git
   cd kanb/deploy
   ./setup.sh
   ```
   It asks a few questions, each with a default you can accept with Enter:
   - the address people will use (e.g. `https://kanb.example.com`)
   - the port, and who may connect to it directly: only this machine (a reverse proxy here serves HTTPS), your
     network or VPN, or one specific address such as a Tailscale IP
   - where to keep the data, the time zone, and the largest upload
   - the database password, storage keys, encryption key and setup code: generated for you, or type your own
     (paste your old `SECRET_KEY` when restoring a backup)
   - whether to download the published image or build from this checkout

   Then it writes `deploy/.env` and prints the setup code. Run it again any time to change the settings; passwords
   and keys are kept. `./setup.sh --defaults [URL]` skips the questions. Every setting is listed under
   [Configuration](#configuration).
2. **Start it.**
   ```bash
   docker compose up -d
   ```
   The app now listens on `127.0.0.1:8080`, reachable only from the server itself.
3. **Put HTTPS in front.** The simplest is [Caddy](https://caddyserver.com/), which gets certificates by itself:
   ```
   kanb.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```
   For nginx, [`deploy/nginx.conf`](deploy/nginx.conf) is a complete example. It also passes WebSockets through
   (needed for live updates) and slows down password guessing. If your proxy runs on another machine, set
   `KANB_BIND` to an address it can reach, such as a LAN or VPN IP.
4. **Create your admin.** Open your address, enter the setup code and choose your username and password. The
   setup page only exists until the first account is created, and only works with the code. If you've lost the
   code, it's `SETUP_CODE` in `deploy/.env`. Or create the admin on the command line instead:
   `docker compose exec app kanban create-admin --username you`.
5. **Back up** `SECRET_KEY` from `deploy/.env` now, somewhere other than the server (see [Backups](#backups)).

### After the first sign-in

Everything else is set up in the app. Admin and Profile are in the menu under your avatar (top right).
- **Users:** Admin → Users. There is no public sign-up unless you turn it on with `ALLOW_SIGNUP`. A new user gets a generated password to pass on, or an
  email invitation once email is set up, and chooses their own password at first sign-in.
- **Email:** Admin → Email settings. Any SMTP server works (Gmail with an app password, Microsoft 365, your provider).
  It sends invitations, password resets and notifications.
- **Notifications:** Admin → Notifications turns email, browser and chat notifications on or off for everyone.
  People choose their own in Profile → Notifications; board owners can add a team channel in Board settings.

## Your own docker-compose.yml

Prefer to write the setup yourself, or fold Kanb into a compose file you already have? These two files are all it
takes. No need to clone the repository: put them in an empty folder and run `docker compose up -d` there.

**`docker-compose.yml`**

```yaml
# Kanb: the app, PostgreSQL, and SeaweedFS (S3-compatible file storage). Only the app publishes a port; the
# database and file store are reachable only inside this compose network, and every upload and download goes
# through the app, which checks permissions first.
name: kanb

services:
  app:
    image: ghcr.io/jadepat-c/kanb:0.4          # 0.4.x updates; :latest for every release
    restart: unless-stopped
    depends_on:
      db: { condition: service_healthy }
      s3: { condition: service_healthy }
    ports:
      # where people (or your reverse proxy) reach Kanb. 127.0.0.1 = only this machine, for a reverse proxy here;
      # "8080:8080" = your whole network, e.g. a LAN install without HTTPS
      - "127.0.0.1:8080:8080"
    healthcheck:
      # the image has no shell or curl: the binary checks itself (GET /api/health, which also pings the database)
      test: ["CMD", "/usr/local/bin/kanban", "healthcheck"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
    environment:
      PUBLIC_ORIGIN: https://kanb.example.com   # the exact address people open (no trailing slash)
      COOKIE_SECURE: "true"                     # "false" if it's served over plain http (a LAN install)
      TRUST_PROXY: "true"                       # "false" if nothing sits in front of Kanb (no reverse proxy)
      TZ: Asia/Bangkok                          # for dates in chat posts, calendar feeds and recurring cards
      DATABASE_URL: postgres://kanb:${POSTGRES_PASSWORD}@db:5432/kanb
      S3_ENDPOINT: http://s3:8333
      S3_BUCKET: kanb
      S3_ACCESS_KEY: kanb
      S3_SECRET_KEY: ${S3_SECRET_KEY}
      SECRET_KEY: ${SECRET_KEY}                 # encrypts stored secrets: keep a copy with your backups
      SETUP_CODE: ${SETUP_CODE}                 # asked for when you create the first admin in the browser
      # MAX_UPLOAD_MB: "50"
      # MAX_STORAGE_GB: "50"                   # total space for all uploads; 0 or unset = no limit
      # ALLOW_SIGNUP: "true"                    # people may create their own account (approval: Admin → Users)
      # SESSION_DAYS: "30"
      # METRICS_ADDR: "0.0.0.0:9091"            # Prometheus metrics; publish this port to your monitoring only

  db:
    image: postgres:18-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: kanb
      POSTGRES_DB: kanb
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - ./data/postgres:/var/lib/postgresql:Z  # :Z is for SELinux systems (Fedora, RHEL); harmless elsewhere
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U kanb -d kanb"]
      interval: 5s
      timeout: 5s
      retries: 20

  s3:
    image: chrislusf/seaweedfs:4.52
    restart: unless-stopped
    environment:
      S3_ACCESS_KEY: kanb
      S3_SECRET_KEY: ${S3_SECRET_KEY}
    # writes SeaweedFS's key file from the two variables above, then starts it as usual
    entrypoint: ["/bin/sh", "-c"]
    command:
      - |
        umask 077
        printf '{"identities":[{"name":"kanb","credentials":[{"accessKey":"%s","secretKey":"%s"}],"actions":["Read","Write","List","Tagging","Admin"]}]}' "$$S3_ACCESS_KEY" "$$S3_SECRET_KEY" > /etc/seaweedfs-s3.json
        chown seaweed /etc/seaweedfs-s3.json
        exec /entrypoint.sh server -s3 -s3.port=8333 -s3.config=/etc/seaweedfs-s3.json -master.volumeSizeLimitMB=256
    volumes:
      - ./data/files:/data:Z
    healthcheck:
      test: ["CMD-SHELL", "wget -q -O /dev/null http://127.0.0.1:9333/cluster/healthz || exit 1"]
      interval: 10s
      timeout: 10s
      retries: 10
      start_period: 30s
```

**`.env`**, next to it, holding the secrets. Generate random ones in that folder with:

```bash
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
S3_SECRET_KEY=$(openssl rand -hex 24)
SECRET_KEY=$(openssl rand -hex 32)
SETUP_CODE=$(openssl rand -hex 4)
EOF
chmod 600 .env
```

Then:

1. Change `PUBLIC_ORIGIN`, `COOKIE_SECURE`, `TRUST_PROXY`, `TZ` and the port to match your setup.
2. `docker compose up -d`, then open your address and create the first admin with the `SETUP_CODE` from `.env`.
3. Back up the `data` folder and `.env` (see [Backups](#backups); the commands there work in this folder too).

Good to know:
- **Passwords:** use letters and digits only for `POSTGRES_PASSWORD`, since it goes into a connection URL.
  Set it before the first start: changing it later in `.env` doesn't change the database's password.
- **Other storage:** to use AWS S3, MinIO, Garage, Cloudflare R2 or similar instead of the bundled SeaweedFS, remove
  the `s3` service and point `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY` at it. Add `S3_REGION`
  if it isn't `us-east-1` (R2 uses `auto`). The bucket must exist already; Kanb uses path-style requests.
- **Upgrades:** `docker compose pull && docker compose up -d`. Database changes are applied automatically when the
  app starts.

## Configuration

All settings live in `deploy/.env`. `./setup.sh` asks for them and fills in the passwords; [`deploy/.env.example`](deploy/.env.example)
explains each line.

| Setting | Default | What it does |
|---|---|---|
| `KANB_URL` | (required) | The address people use, e.g. `https://kanb.example.com`. Requests from any other address are refused. |
| `COOKIE_SECURE` | `true` | Keep `true` with HTTPS. Set `false` only to try Kanb over plain `http://` on another device. |
| `KANB_BIND` | `127.0.0.1:8080` | Where the app listens on the host. `0.0.0.0:8080` makes it reachable from your network. |
| `TRUST_PROXY` | `true` | Use the visitor address your reverse proxy passes on, for the sign-in limits. Set `false` if the app faces the internet with no proxy. |
| `SETUP_CODE` | (from `setup.sh`) | Needed to create the first admin in the browser. If empty, a code is printed by `docker compose logs app`. |
| `KANB_IMAGE` | `ghcr.io/jadepat-c/kanb:latest` | The app image. Pin a release with e.g. `:0.2`; `:edge` follows the main branch; `kanb:local` (any name not on a registry) builds from your checkout. |
| `KANB_DATA` | `./data` | Folder for the database (`postgres/`) and uploaded files (`files/`). |
| `TZ` | `UTC` | Time zone for chat posts, calendar feeds and recurring cards, e.g. `Asia/Bangkok`. |
| `POSTGRES_PASSWORD` | (required) | Database password. Letters and digits only. |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | `kanb`, (required) | Credentials between the app and its file store. |
| `SECRET_KEY` | (required) | 64 hex characters. Encrypts the secrets stored in the database. Never lose it; to change it, use `kanban rekey` (see [Admin commands](#admin-commands)). |
| `SESSION_DAYS` | `30` | How long a sign-in lasts without use. |
| `MAX_UPLOAD_MB` | `50` | Largest file people can upload. Raise your proxy's limit to match. |
| `UPLOAD_SLOTS` | `2` | How many uploads are received at the same time; the rest wait their turn. A large upload in progress takes tens of MB of memory, so this keeps a small server from running out. |
| `MAX_STORAGE_GB` | `0` (no limit) | Total space all uploaded files may take together, in GB. When it's full, new uploads are refused with a message until files are deleted. Admin → Storage shows how much is used and which boards use the most. |
| `ALLOW_SIGNUP` | `false` | Adds "Create an account" to the sign-in page (`/register`). In Admin → Users → Sign-up you choose whether an admin approves each new account (the default) or they can be used right away, and whether they may create boards. When email is set up, people confirm their address first; unconfirmed accounts are removed after a day. With it off, the page and its API don't exist. |
| `METRICS_ADDR` | (off) | Prometheus metrics at `http://<this address>/metrics`, e.g. `0.0.0.0:9091`. It's a separate port on purpose: publish it to your monitoring only, never through your reverse proxy. See [Monitoring](#monitoring). |
| `STANDBY_DATA_AS_OF` | (off) | Only on a standby copy while it stands in for the main server: when its data was copied, e.g. `2026-01-31T14:15:00+07:00`. See [A standby copy](#a-standby-copy). |
| `STANDBY_FILES_DIR` | (off) | Only on a standby copy: a folder where it keeps files uploaded while it stands in. Off = no uploads on the standby. See [A standby copy](#a-standby-copy). |
| `STANDBY_FILES_MAX_GB` | `2` | Only on a standby copy with `STANDBY_FILES_DIR`: how much those uploads may take together (GB). `0` = no limit. |

After editing `.env`, apply it with `docker compose up -d`.

In [your own docker-compose.yml](#your-own-docker-composeyml) the app reads the same settings directly, except three
that only exist for the bundled setup: `KANB_URL` is `PUBLIC_ORIGIN`, `KANB_BIND` is the `ports:` entry, and
`KANB_DATA` is the folder in the `volumes:` entries.

## Monitoring

- **Health:** `GET /api/health` answers `ok` with status 200 when the app and its database are up: point an uptime
  checker at it.
- **Metrics:** set `METRICS_ADDR` and add `http://<host>:<port>/metrics` to Prometheus. You get requests and response
  times per API route, sign-ins (ok / failed), notifications sent and failed per channel (email, chat, browser),
  background job failures, open live-update connections, and counts of users, boards, cards and stored files.
- **Brute force:** a wrong password, two-factor code or setup code at sign-in is answered with status 401 on
  `POST /api/auth/login`, `/api/auth/login/code` or `/api/auth/setup`, so fail2ban or CrowdSec can ban the address
  from your proxy's access log (CrowdSec's `http-generic-bf` scenario does this out of the box).

## Backups

Everything lives in two places: the `KANB_DATA` folder and `SECRET_KEY` in `deploy/.env`.
Without `SECRET_KEY`, a restored server can't read its SMTP password or webhook secrets, and everyone's
two-factor sign-in has to be reset.

The simplest backup is to stop Kanb briefly and copy the whole data folder:

```bash
cd kanb/deploy
docker compose stop
tar czf ~/kanb-backup-$(date +%F).tar.gz data .env      # sudo may be needed: the database files belong to the container
docker compose start
```

To back up while Kanb keeps running, dump the database, then copy the files folder with only the file store
paused for those few seconds (copied while it runs, files uploaded shortly before can be missing from the copy):

```bash
docker compose exec -T db pg_dump -U kanb -Fc kanb > kanb-$(date +%F).dump
docker compose stop s3 && tar czf kanb-files-$(date +%F).tar.gz data/files; docker compose start s3
```

To restore into a fresh install (same `.env`): put `data/files` back first (before anything has started, so the
`data` folder is still yours to write to), start only the database, load the dump, then start everything:

```bash
tar xzf kanb-files-2026-01-31.tar.gz
docker compose up -d db --wait
docker compose exec -T db pg_restore -U kanb -d kanb --clean --if-exists < kanb-2026-01-31.dump
docker compose up -d
```

`dev/upgrade-test.sh` and `tests/upgrade.py` in this repository check the same thing automatically: data, files,
the stored SMTP password and two-factor sign-in all work after a restore or an upgrade.

### A standby copy

To keep people working while your server is down, a second machine can stand in with a recent copy of the database
(no files need copying). Restore a dump there as above, but start the app with:

- **its own `SECRET_KEY`.** Re-encrypt the copy's secrets for it first, so the standby never holds your main key:
  `OLD_SECRET_KEY=<main key> SECRET_KEY=<standby key> kanban rekey`. Two-factor sign-in, email and push keep working.
- **`STANDBY_DATA_AS_OF`** set to when the dump was taken. Every page, including sign-in, then says it's a backup
  server with data as of that time. Attachments and profile pictures answer "unavailable" straight away instead of
  waiting for a file store, so the standby needs no file store at all.
- **optionally `STANDBY_FILES_DIR`**, a folder on the standby (writable by the app's user, 65532 in the image), so
  people can upload while it stands in. New attachments and pictures are kept there as plain files, no S3 server
  needed; files from before the copy answer `file_on_main_server` until you switch back. `STANDBY_FILES_MAX_GB`
  (default 2) keeps uploads from filling the standby's disk.
- **the same app version** as the main server, so the database matches.

Changes made on the standby are real. To switch back, stop the standby, dump its database, re-encrypt it for the main
key (`OLD_SECRET_KEY=<standby key> SECRET_KEY=<main key> kanban rekey`, on the copy), and restore it on the main
server before it takes visitors again. Anything changed on the main server after the standby's dump was taken is
replaced, so keep the main server's own database dump from just before. Files deleted on the standby stay in the main
file store.

With `STANDBY_FILES_DIR`, also copy the standby's uploads into the main file store before the main server takes
visitors again: copy the folder over, then on the main server run `kanban import-files <folder>` (with the main
server's settings, e.g. `docker compose run --rm -v <folder>:/import:ro app import-files /import`; add `--dry-run`
to see what it would do). Every stored file has a unique name, so nothing clashes with what's already there. It only
copies Kanb's own file names, never replaces a file that already exists (a same-name file of another size is
reported and makes it fail), and is safe to run again.

## Upgrading

Take a backup first, then from the `deploy` folder:

```bash
git pull
docker compose pull && docker compose up -d     # download the new image
docker compose up -d --build                    # or, if you build from source: rebuild from what you just pulled
```

Admin → System shows the running version and the newest release. It asks GitHub's public releases API only while an
admin has that page open (at most every 6 hours) and sends nothing about your server.

Database changes are applied automatically when the app starts. To stay on a release, set `KANB_IMAGE` to a version
tag such as `ghcr.io/jadepat-c/kanb:0.4` (fixes only) or an exact version such as `:0.4.0`. From 1.0 on, Kanb follows
semantic versioning, and `:1` will follow every 1.x update safely. What changed in each release is in
[CHANGELOG.md](CHANGELOG.md) and on the [releases page](https://github.com/Jadepat-C/kanb/releases).

## Admin commands

Run these on the server from the `deploy` folder. They also work when you can't sign in:

```bash
docker compose exec app kanban create-admin --username NAME [--display-name "Full Name"] [--locale th]
docker compose exec app kanban set-password --username NAME    # also signs them out everywhere
docker compose exec app kanban reset-2fa --username NAME       # lost phone: turns off their two-factor sign-in
docker compose exec app kanban gen-key                          # prints a new random SECRET_KEY
docker compose run --rm -v /path/to/folder:/import:ro app import-files /import   # a standby's uploads, see A standby copy
```

`create-admin` and `set-password` ask for the password, or read it from the `KANBAN_ADMIN_PASSWORD` variable.

To change `SECRET_KEY`, re-encrypt the stored secrets with `rekey`. It reads both keys from the environment, never
from the command line, and changes everything or nothing: it stops at the first secret the old key can't open.
Put the new key in `.env`, then:

```bash
read -rsp 'Current key: ' OLD_SECRET_KEY && export OLD_SECRET_KEY   # typed, not echoed or kept in history
docker compose stop app
docker compose run --rm -e OLD_SECRET_KEY app rekey --dry-run      # only reports what it would change
docker compose run --rm -e OLD_SECRET_KEY app rekey
docker compose up -d
```

## Development

You need Rust 1.94 or newer, Node.js 22 or newer, and Docker for the database, file store and a mail catcher.

```bash
docker compose -f dev/compose.yaml up -d      # Postgres :55432, SeaweedFS :58333, Mailpit :51025 (UI http://127.0.0.1:58025)

cd backend
cp .env.example .env
set -a; . ./.env; set +a
KANBAN_ADMIN_PASSWORD='devpassword1' cargo run -- create-admin --username admin
cargo run                                     # API on http://127.0.0.1:8080

cd ../frontend
npm install
npm run dev                                   # http://localhost:5173, with live reload
```

- Tests: `cargo test` in `backend/`, `npx tsc -b` in `frontend/`.
- Permission tests: with the server running, `KANB_URL=http://localhost:8080 ADMIN_USER=admin ADMIN_PASSWORD=… python3
  tests/authz.py` calls every API endpoint as six kinds of user (signed out, outsider, viewer, commenter, editor,
  owner) and checks each is refused or allowed as it should be, plus cross-board tricks. It cleans up after itself.
- Load tests: on a throwaway server, `python3 tests/perf/seed.py` (same variables) creates 20 people and ~3,000 cards,
  then [`tests/perf/load.js`](tests/perf/load.js) runs a k6 load test (instructions at the top of the file).
- Mail: point Admin → Email settings at `127.0.0.1:51025` (no encryption) and read everything in Mailpit.
- Safe testing against real settings: `MAIL_REDIRECT=127.0.0.1:51025` sends all email to Mailpit, and
  `WEBHOOK_REDIRECT=http://127.0.0.1:<port>` sends all chat and webhook calls to a local catcher.
- Database changes go in `backend/migrations/` as new numbered files; they run at startup.
- GitHub Actions runs the tests on every push and pull request ([`ci.yml`](.github/workflows/ci.yml)) and publishes
  the image to `ghcr.io` for x86-64 and ARM64 ([`docker.yml`](.github/workflows/docker.yml)): `edge` from the main
  branch, and `latest` plus the version number when a tag like `v0.1.0` is pushed.

### How it's built

| | |
|---|---|
| Backend | Rust, Axum, SQLx (one binary that also serves the web app) |
| Database | PostgreSQL 18 |
| Files | Any S3-compatible store (SeaweedFS in the bundled setup), private behind the app |
| Frontend | React 19, Vite, TanStack Query, React Router, Tailwind CSS 4, Radix, dnd-kit, CodeMirror 6 |
| Languages | i18next (English, Thai); Anuphan font for Thai and Latin |

## Security

- Sign-in, two-factor codes, password-reset requests and the first-run setup are rate limited by the app itself,
  per visitor address and per account (10 wrong passwords lock an account for 15 minutes). The nginx example adds
  its own limit on top. Password checks (Argon2id, ~19 MB each) run at most two at a time, so a burst of sign-in
  attempts can't run the server out of memory.
- Every API endpoint is checked by an automated permission test in CI (`tests/authz.py`), and the image and libraries
  are scanned for known vulnerabilities on every push and weekly.
- Sessions are random 256-bit tokens in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` over HTTPS); only a hash is
  stored. Passwords use Argon2id.
- Every request that changes something, and every WebSocket, must come from `KANB_URL` (CSRF protection).
- Files are permission-checked on every download. Only common image types are shown inline; everything else downloads
  with `nosniff` and a sandboxing Content-Security-Policy. Markdown is sanitized and the app ships a strict CSP.
- Boards you can't access answer "not found", so their existence isn't revealed.
- Secrets in the database are encrypted with AES-256-GCM using `SECRET_KEY`.
- Webhooks and push notifications only go to public internet addresses unless an admin allows private ones.
- Calendar feed links contain a random token; only its hash is stored, and making a new link revokes the old one.
- Public board links contain a random 256-bit token. They are read-only, list people by display name only (no
  emails; usernames appear only where someone wrote an @mention), are marked `noindex`, and stop working when the board is archived, the link is replaced or turned off, or an
  admin turns public links off. The token is stored as is, so board managers can copy the link again later (anyone who
  can read the database can read the board anyway).
- Single sign-on uses the authorization code flow with PKCE, `state` and `nonce`, bound to the browser by a
  short-lived cookie, so a sign-in can't be replayed or finished in another browser. The ID token comes straight
  from the provider's token endpoint over TLS (which is why the provider must use https); its issuer, audience,
  expiry and nonce are checked. Accounts are tied to the provider's permanent user id; an email address links an
  existing account only when the provider says it's verified. The client secret is encrypted like the SMTP password.
- API tokens are random 256-bit values starting with `kanb_` (so secret scanners recognise leaked ones); only a hash is
  stored. They act as their owner with the owner's board permissions, read-only tokens may only read, and no token
  can manage tokens, passwords, two-factor sign-in, devices, single sign-on or the account's email address. A reset
  password, an admin's "sign out everywhere", and turning on "Require single sign-on" (except for super admins)
  revoke them. Other `Authorization` headers (a reverse proxy's Basic auth) are ignored.
- Signing someone out (or deactivating them) also ends the live updates in tabs they already have open, within a
  minute. Sign-ins, failed sign-ins and admin actions are recorded in the activity log (Admin → Activity).

Found a security problem? Open a GitHub issue, or if the details could put existing installs at risk, contact the
maintainer through their GitHub profile first.

## License

Kanb is free software under the [GNU Affero General Public License v3.0 or later](LICENSE). You may use, change and
share it. If you run a changed version for other people over a network, you must offer them its source code.
