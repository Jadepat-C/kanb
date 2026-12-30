# Kanb

[![CI](https://github.com/Jadepat-C/kanb/actions/workflows/ci.yml/badge.svg)](https://github.com/Jadepat-C/kanb/actions/workflows/ci.yml)
[![Docker image](https://github.com/Jadepat-C/kanb/actions/workflows/docker.yml/badge.svg)](https://github.com/Jadepat-C/kanb/pkgs/container/kanb)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

Kanb is a self-hosted Kanban board for a team or a small organization. You run it on your own server with Docker,
your files stay on that server, and by default there is no public sign-up: an admin creates every account.

It works in English and Thai, in light and dark, and on phones, tablets and desktops.

![A Kanb board with labelled cards in three columns](docs/screenshots/board.png)

## Features

- **Boards and cards:** columns with drag and drop and WIP limits; cards with Markdown, checklists, attachments,
  comments, labels, assignees, priority, dates, custom statuses and dependencies. Each card has Activity, Timesheet
  and Details tabs. The editor folds headings and bullets, copies code blocks with one click, accepts safe HTML and
  turns pasted spreadsheet cells into tables you edit as a grid.
- **Views:** board, swimlanes, calendar, Gantt chart, analytics, a calendar across all your boards, and My day: what
  you need to do today across every board. Search (Ctrl+K) starts with the cards you opened last.
- **Analytics:** throughput, lead and cycle time, burn-up, due dates ahead and workload, on a dashboard you can
  arrange, with a chart builder for your own charts.
- **Working together:** live updates, @mentions, watching cards, notifications in the app, by email, in the browser or
  to Discord, Slack, Teams, LINE and more; public read-only links; templates and recurring cards.
- **Time tracking:** a timer or time entered by hand, estimates, and a timesheet per card.
- **Import and export:** from Trello, Wekan, another Kanb or any CSV; to CSV, JSON or a ZIP with every file.
- **Accounts and security:** admins create accounts (sign-up is optional), roles per board built from a permission
  matrix, two-factor sign-in, passkeys, single sign-on (Google, Microsoft, Keycloak, any OpenID Connect), API tokens,
  and encrypted secrets. Files never leave your server.
- **Everywhere:** English and ไทย, light and dark, phones and tablets, and it installs like an app.

The full list is on the wiki: **[Features](https://github.com/Jadepat-C/kanb/wiki/Features)**.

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

Open <http://localhost:8080>, enter the setup code, and create your admin account. The **Help** page in the
account menu walks through the main features.

The first `docker compose up` downloads the ready-made image (x86-64 and ARM64, e.g. a Raspberry Pi). If it can't,
it builds the app from this checkout instead, which takes a few minutes.

## Documentation

Everything about running and changing Kanb is on the **[wiki](https://github.com/Jadepat-C/kanb/wiki)**:

- [Installing on a server](https://github.com/Jadepat-C/kanb/wiki/Installing-on-a-Server): HTTPS, the first admin, email and users
- [Your own docker-compose.yml](https://github.com/Jadepat-C/kanb/wiki/Docker-Compose): the whole setup in two files
- [Configuration](https://github.com/Jadepat-C/kanb/wiki/Configuration): every setting in `deploy/.env`
- [Backups](https://github.com/Jadepat-C/kanb/wiki/Backups), [A standby copy](https://github.com/Jadepat-C/kanb/wiki/Standby-Copy) and [Upgrading](https://github.com/Jadepat-C/kanb/wiki/Upgrading)
- [Admin commands](https://github.com/Jadepat-C/kanb/wiki/Admin-Commands), [Monitoring](https://github.com/Jadepat-C/kanb/wiki/Monitoring) and [Security](https://github.com/Jadepat-C/kanb/wiki/Security)
- [Development](https://github.com/Jadepat-C/kanb/wiki/Development): running it from source and the tests
- [API reference](docs/api.md), and what changed in each release: [CHANGELOG.md](CHANGELOG.md)

## Security

Found a security problem? Please report it privately through
[GitHub's private reporting](https://github.com/Jadepat-C/kanb/security/advisories/new), not in a public issue; see
the [security policy](SECURITY.md). How Kanb protects accounts, files and data is described on the
[Security](https://github.com/Jadepat-C/kanb/wiki/Security) page.

## Contributing

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md).

## License

Kanb is free software under the [GNU Affero General Public License v3.0 or later](LICENSE). You may use, change and
share it. If you run a changed version for other people over a network, you must offer them its source code.
