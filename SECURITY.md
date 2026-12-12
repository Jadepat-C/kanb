# Security policy

## Supported versions

Security fixes go into the newest release. Kanb is still before 1.0, so only the latest minor version is supported;
update to the newest release (the `:latest` or `:0.5` image tag follows it) before reporting.

| Version | Supported |
|---|---|
| 0.5.x (latest) | Yes |
| Older | No |

## Reporting a vulnerability

Please **don't open a public issue** for a security problem.

Report it privately through GitHub instead:
**[Report a vulnerability](https://github.com/Jadepat-C/kanb/security/advisories/new)** (the *Security* tab →
*Report a vulnerability*). Only the maintainer can see the report.

Helpful details:

- the Kanb version (shown in Admin → System, or the image tag you run);
- what an attacker could do, and what they need first (an account? a board role? nothing?);
- the steps or a request that shows it, and your configuration if it matters (reverse proxy, single sign-on…).

What happens next:

1. You get a reply confirming the report, usually within a few days.
2. Once the problem is confirmed, a fix is prepared in a private advisory and released as a new version.
3. The advisory is published with the release, crediting you unless you'd rather not be named.

Problems in a dependency that don't affect Kanb in practice can go in a normal issue.

## How Kanb protects data

Accounts, sessions, files, stored secrets and the permission model are described on the wiki's
[Security](https://github.com/Jadepat-C/kanb/wiki/Security) page. Every API endpoint is covered by an automated
permission test (`tests/authz.py`) that runs in CI.
