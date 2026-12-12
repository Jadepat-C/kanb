## What and why

<!-- What this changes, and the problem it solves. Link the issue if there is one: "Fixes #123". -->

## How it was tested

<!-- Commands you ran, and what you checked by hand (including on a phone, for screens). -->

## Checklist

- [ ] `cargo test`, `npx tsc -b` and the permission tests (`tests/authz.py`) pass
- [ ] New or changed API endpoints are covered in `tests/authz.py` and listed in `docs/api.md`
- [ ] Schema changes are a new migration; existing data is upgraded and checked in `tests/upgrade.py`
- [ ] New texts have English and Thai strings (or the PR says Thai is missing)
- [ ] User-visible changes have a line under "Unreleased" in `CHANGELOG.md`
