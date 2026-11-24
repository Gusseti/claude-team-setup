# Changelog

## 0.2.0 - 2026-11-24

The setup no longer knows the project it was cut from. Project values moved into a config file that lives in the project.

- Two config layers. `gate/config.sh` and `gate/config.mjs` read, per key, the project file `<project root>/.claude/team-setup.env` first, then the machine file `~/.claude/gate/team-setup.env`, then the environment, then the default. The project file is parsed, never run. `TEAM_REPO` defaults to the main working tree of the current repository. A machine that has only the old machine file behaves as before.
- `hooks/merge-guard.js` reads `TEAM_GH_REPO` through the same lookup, starting from the `cwd` of the hook input (so one install guards several projects).
- New keys: `TEAM_CLAIM_LABEL` (default `claude-local`), `TEAM_CLAIM_LABEL_CLOUD` (`claude-cloud`), `TEAM_RDB_DB_NAME` (`app_test`), `TEAM_JT_FIND_HINT`, `TEAM_PROJECT_ENV`. New example `config/project.team-setup.env.example`; `config/team-setup.env.example` now holds placeholders for the machine keys only.
- Rule files name project values by key (the nits issue, the claim label) instead of by number or name; `claude/CLAUDE.md` uses `python` for the graphify fallback.
- `install.sh --init-project <folder>` writes the project file from the example (only when missing); `install.sh --check` lists files that differ from the repo and exits 1 (drift check, no queue slot needed).
- `scripts/check-generic.sh` and `scripts/generic-deny.txt`: fail when a tracked file (except this one) holds a project name. Run by `selftest.sh` and the pre-commit hook.
- Small fixes from issue 1: `jt.sh` refusal text, the `rdb-lock*.sh` headers, `new-worktree.sh` warning path, `$` in the temp file names of `console.sh` and `backlog.sh`, notes in `gate/README.md` on `slot_workers` and the `clean-worktrees.ps1` parser.

## 0.1.0 - 2026-11-24

First packaged version of the agent-team setup.

- Agents (9), commands (`/orchestrate`, `/team-review`), skill `master-dispatch`, gate scripts, hooks, settings template.
- `gate/config.sh` and `gate/config.mjs` read `~/.claude/gate/team-setup.env`; the scripts no longer name a machine, a person or a project.
- `install.sh` / `install.ps1`: dry run by default, backups, atomic writes, queue and freeze guard, hook merge.
- `hooks/merge-guard.js`: refuses a PR merge (`gh pr merge`, `gh api .../pulls/<n>/merge`, the T3 merge tool) when no review verdict comment approves the PR head; a clean merge of the base on top of an approved commit passes; `No-review (head <sha>): <reason>` is the waiver. Guards `TEAM_GH_REPO`. Self-check: `node hooks/merge-guard.selftest.js`.
- `scripts/check-no-secrets.sh` (pre-commit hook in `.githooks/`), `scripts/selftest.sh`.
- Left out of the copy: `rdb-lock-lanes.sh`, `-lanes2.sh`, `-lanes3.sh` (nothing calls them; `rdb-lock.sh` forwards to `-lanes4.sh`), all `*.bak*` files.
