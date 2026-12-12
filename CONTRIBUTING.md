# Contributing to Kanb

Thanks for helping. Bug reports, ideas, translations and pull requests are all welcome. Everyone taking part follows
the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting bugs and asking for features

- Search the [issues](https://github.com/Jadepat-C/kanb/issues) first; add to an existing one rather than opening a
  duplicate.
- Use the **Bug report** or **Feature request** form. For a bug, say which version you run, what you did, what you
  expected and what happened instead.
- **Security problems go through [private reporting](SECURITY.md)**, never a public issue.

## Changing the code

Setting up a development copy, running it and the test suites are described on the wiki's
[Development](https://github.com/Jadepat-C/kanb/wiki/Development) page.

1. For anything bigger than a small fix, open an issue first so we can agree on the approach.
2. Fork the repository and work on a branch (`master` is protected: changes arrive through pull requests, and the
   checks must pass before merging).
3. Keep each pull request to one change, and fill in the pull request template.

### What a change needs

- **Tests pass:** `cargo test` in `backend/`, `npx tsc -b` and `npm run build` in `frontend/`, and the permission
  tests (`tests/authz.py`) against a running server. CI runs these, plus the upgrade test.
- **Permissions:** a new or changed API endpoint is checked in `tests/authz.py`, and listed in `docs/api.md`
  (`python3 tests/api_docs.py` checks every route is documented).
- **Database:** schema changes are a new numbered file in `backend/migrations/`. Released migrations are never
  edited. If existing data or roles need updating, do it in the migration and add a check to `tests/upgrade.py`.
- **Both languages:** every new text in the web app has English and Thai strings in `frontend/src/lib/i18n.ts`. If
  you don't speak Thai, add the English and say so in the pull request.
- **Phones:** the web app is used on phones; check new screens at a narrow width.
- **Docs:** user-visible changes get a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md). Configuration
  changes also update the deploy files and the wiki.

### Style

- Rust: `cargo fmt`. TypeScript: follow the surrounding code, and keep `npx oxlint` in `frontend/` free of new warnings.
- Commit messages: a short summary line, then what changed and why.
- Comments explain *why*, not what the next line does.

## License

By contributing, you agree that your contributions are licensed under the project's [license](LICENSE).
