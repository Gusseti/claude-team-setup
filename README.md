# claude-team-setup

One developer's Claude Code agent team, packaged so teammates can install it: the agents, the `/orchestrate` and `/team-review` commands, the `master-dispatch` skill, the test-queue and verification-gate scripts, the hooks, and a settings template.

This repo is the source of truth. `install.sh` copies it into `~/.claude`.

## What is in it

| Folder | Installed to | What |
|---|---|---|
| `agents/` | `~/.claude/agents/` | 9 subagents (quick, check, documenter, explorer, frontend, backend, migration, tester, reviewer) |
| `commands/` | `~/.claude/commands/` | `/orchestrate`, `/team-review` |
| `skills/master-dispatch/` | `~/.claude/skills/master-dispatch/` | the Master (dispatch console) skill and its helper scripts |
| `gate/` | `~/.claude/gate/` | test queue (`slots.sh`, `jt.sh`, `heavy.sh`, `freeze.sh`), verification gate (`gate.sh`), real-DB lane lock, worktree and issue helpers, `config.sh` |
| `hooks/` | `~/.claude/hooks/` | Claude Code hook scripts (see `settings/hooks.template.json` for the ones that are wired; `merge-guard.js` refuses a PR merge whose head has no approving review verdict comment) |
| `claude/` | `~/.claude/CLAUDE.team.md`, `RTK.md`, `AGENT-TEAM.md` | team rules. Your own `CLAUDE.md` is never touched: add the line `@CLAUDE.team.md` to it |
| `settings/` | printed, or merged with `--merge-hooks` | hook wiring and the plugin list |
| `config/` | `~/.claude/gate/team-setup.env` | the one config file (created only when missing) |

**Never included:** credentials, `.env` files, `settings.json` itself, memory, session logs, plugin caches, state files (queue, freeze, Terra status), `*.bak` files. `scripts/check-no-secrets.sh` enforces this on every commit.

## Prerequisites

- Claude Code, Node 20+, `gh` (logged in), git.
- Windows: Git for Windows (Git Bash). The scripts are bash. macOS and Linux work for the queue and agents; `new-worktree.sh` and `clean-worktrees.*` use PowerShell junctions and are Windows only.
- Plugins from `settings/hooks.template.json`: `caveman`, `ponytail`, `savvy-progress`. Add the ones you want with `/plugin`.
- Third-party skills the agents expect (not in this repo, install them yourself): `graphify` (code knowledge graph; opt-in), `impeccable` (frontend design critique, used by the `frontend` agent), `github-issues` (issue management through the GitHub MCP server), and the synced Notion/other skills if you use them.
- Superpowers skills (`superpowers:brainstorming`, `systematic-debugging`, ...) are named in the rules.

## Install

```bash
git clone <this repo> && cd claude-team-setup
bash install.sh                 # dry run: one line per file, new / changed / same
bash install.sh --apply         # copy; replaced files are saved under ~/.claude/backup-team-setup-<UTC time>/
bash install.sh --apply --merge-hooks   # also merge the hook entries into ~/.claude/settings.json
```

On Windows PowerShell: `./install.ps1 --apply` (it calls Git Bash and runs the same `install.sh`).

Then, once:

1. Edit `~/.claude/gate/team-setup.env` (table below). The example holds the Inventro WMS values: change them to yours.
2. Add `@CLAUDE.team.md` to your `~/.claude/CLAUDE.md`.
3. Without `--merge-hooks`, paste the printed hook block into `settings.json`.

The installer never deletes a file, never overwrites `settings.json` or `CLAUDE.md`, and writes each file to a temp name and renames it (a running `jt.sh` is not broken). `--apply` is refused while a test-queue slot is held or a gate freeze is on; `--force` overrides. `--only agents|commands|skills|gate|hooks|claude` limits the scope.

**Update:** `git pull`, `bash install.sh` (dry run), `bash install.sh --apply`. Files you edited live in `~/.claude` show up as **changed**: read the diff, then either copy the edit into this repo or let `--apply` replace it (the backup keeps yours).

## Config keys (`~/.claude/gate/team-setup.env`)

Read by `gate/config.sh` (bash) and `gate/config.mjs` (node). A key in the file beats the environment.

| Key | Meaning | Default if unset |
|---|---|---|
| `TEAM_REPO` | project checkout (folder that owns `.git`) | none: required by `gate.sh`, `regen-prisma-clients.sh`, `learn-metrics.mjs` |
| `TEAM_GH_REPO` | `owner/name` on GitHub | none: required by `issue-ledger.sh`; the repository `hooks/merge-guard.js` guards |
| `TEAM_INTEGRATION_BRANCH` | branch that PRs target; gate runs compare to `origin/<it>` | `staging` |
| `TEAM_WORKTREES_DIR` | folder of builder worktrees | `$TEAM_REPO/.claude/worktrees` |
| `TEAM_SHARED_INSTALL_WORKTREE` | worktree that owns the shared `node_modules` | none: required by `new-worktree.sh`, `clean-worktrees`, `regen-prisma-clients.sh` |
| `TEAM_GATE_WORKTREE` | persistent worktree of the gate | none: required by `gate.sh` |
| `TEAM_NITS_ISSUE` | rolling "small problems" issue (the rule files name it; no script reads it) | none |
| `TEAM_RDB_LANES` | four `<mysql>:<redis>` port pairs, lanes A to D | none: required by `gate.sh`, `rdb-lock.sh` |
| `TEAM_RDB_START_DB`, `TEAM_RDB_START_REDIS` | commands that start lane A (only printed in a "not running" message) | none |
| `TEAM_REPORTS_DIR` | reports and ledgers | `$TEAM_REPO/.claude/reports` |
| `TEAM_TMP_DIR` | jest cache and gate output | `%LOCALAPPDATA%/Temp` on Windows, else `$TMPDIR` or `/tmp` |

The rule files (agents, commands, `SKILL.md`) are tuned prompts and still name this project's conventions (issue numbers, `staging`, labels). Adapt them in your fork; the config keys cover the scripts only.

## Test queue, gate and Testdeck

`slots.sh` is a machine-wide queue: two slots, `jt.sh` and `heavy.sh` take one each, `gate.sh` takes both. `freeze.sh` pauses new runs outside the gate. Real-database jest runs also take a lane through `rdb-lock.sh`. Testdeck (a Toolboks add-on) is an optional broker: when it answers on 127.0.0.1, `slots.sh` asks it for a slot first and falls back to the file queue. Testdeck ships its own copies of five of these files; `docs/TESTDECK-PIN.md` proposes how it takes them from a pinned tag of this repo instead.

## Changing a rule

Edit the file in this repo, open a PR, merge, then run `install.sh --apply`. Do not edit `~/.claude` by hand: if you do, the next dry run shows the file as **changed**. Before you commit: `bash scripts/selftest.sh` (installs into a temp folder and checks it). Enable the secrets check with `git config core.hooksPath .githooks`; it runs `scripts/check-no-secrets.sh` on every commit (deliberate matches go in `scripts/secrets-allow.txt`, each with a reason).

Two files have a size budget (they are loaded into every orchestrator session): `commands/orchestrate.md` under 28672 bytes and `skills/master-dispatch/SKILL.md` under 16384 bytes. `selftest.sh` checks both.

## Releasing a version

1. Update `CHANGELOG.md` and `VERSION` (semver).
2. Commit, run `bash scripts/selftest.sh` and `bash scripts/check-no-secrets.sh`.
3. `git tag vX.Y.Z && git push --tags`. Consumers (the Testdeck add-on) pin a tag.
