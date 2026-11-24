# Changelog

## 0.1.0 - 2026-11-24

First packaged version of the agent-team setup.

- Agents (9), commands (`/orchestrate`, `/team-review`), skill `master-dispatch`, gate scripts, hooks, settings template.
- `gate/config.sh` and `gate/config.mjs` read `~/.claude/gate/team-setup.env`; the scripts no longer name a machine, a person or a project.
- `install.sh` / `install.ps1`: dry run by default, backups, atomic writes, queue and freeze guard, hook merge.
- `hooks/merge-guard.js`: refuses a PR merge (`gh pr merge`, `gh api .../pulls/<n>/merge`, the T3 merge tool) when no review verdict comment approves the PR head; a clean merge of the base on top of an approved commit passes; `No-review (head <sha>): <reason>` is the waiver. Guards `TEAM_GH_REPO`. Self-check: `node hooks/merge-guard.selftest.js`.
- `scripts/check-no-secrets.sh` (pre-commit hook in `.githooks/`), `scripts/selftest.sh`.
- Left out of the copy: `rdb-lock-lanes.sh`, `-lanes2.sh`, `-lanes3.sh` (nothing calls them; `rdb-lock.sh` forwards to `-lanes4.sh`), all `*.bak*` files.
