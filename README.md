# claude-team-setup

A project-independent Claude Code agent team, packaged so teammates can install it: the agents, the `/orchestrate` and `/team-review` commands, the `master-dispatch` skill, the test-queue and verification-gate scripts, the hooks, and a settings template.

This repo is the source of truth. `install.sh` copies it into `~/.claude`.

## What is in it

| Folder | Installed to | What |
|---|---|---|
| `core/agents/` | `~/.claude/agents/` | 9 subagents (quick, check, documenter, explorer, frontend, backend, migration, tester, reviewer) |
| `core/commands/` | `~/.claude/commands/` | `/orchestrate`, `/team-review` |
| `core/skills/master-dispatch/` | `~/.claude/skills/master-dispatch/` | the Master (dispatch console) skill and its helper scripts |
| `core/gate/` | `~/.claude/gate/` | test queue (`slots.sh`, `jt.sh`, `heavy.sh`, `freeze.sh`), verification gate (`gate.sh`), real-DB lane lock, worktree and issue helpers, `config.sh` |
| `core/hooks/` | `~/.claude/hooks/` | Claude Code hook scripts (see `settings/hooks.template.json` for the ones that are wired; `merge-guard.js` refuses a PR merge whose head has no approving review verdict comment) |
| `core/rules/` | `~/.claude/CLAUDE.team.md`, `RTK.md`, `AGENT-TEAM.md` | team rules. Your own `CLAUDE.md` is never touched: add the line `@CLAUDE.team.md` to it |
| `project-template/` | `gate/project.team-setup.env.example`; copied into a project by `--init-project` | what a project checks in: `.claude/team-setup.env` (config) and `.claude/team/*.md` (the rule overlay) |
| `learning/` | not installed | the setup's own improvement list: open and applied proposals (see "Learning" below) |
| `settings/` | printed, or merged with `--merge-hooks` | hook wiring and the plugin list |
| `config/` | `~/.claude/gate/team-setup.env` | the machine config file (created only when missing) |
| `docs/`, `scripts/`, `.githooks/` | not installed | notes, the self-test and the commit checks |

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

1. Edit the machine file `~/.claude/gate/team-setup.env` (paths and start commands of this computer; table below).
2. In each project: `bash install.sh --apply --init-project /path/to/project`, edit `<project>/.claude/team-setup.env` and commit it.
3. Add `@CLAUDE.team.md` to your `~/.claude/CLAUDE.md`.
4. Without `--merge-hooks`, paste the printed hook block into `settings.json`.

The installer never deletes a file, never overwrites `settings.json` or `CLAUDE.md`, and writes each file to a temp name and renames it (a running `jt.sh` is not broken). `--apply` is refused while a test-queue slot is held or a gate freeze is on; `--force` overrides. `--only agents|commands|skills|gate|hooks|claude` limits the scope. `--init-project <folder>` writes only `<folder>/.claude/team-setup.env` and the overlay templates `<folder>/.claude/team/*.md` (dry run without `--apply`, only files that are missing).

**Update:** `git pull`, `bash install.sh` (dry run), `bash install.sh --apply`. Files you edited live in `~/.claude` show up as **changed**: read the diff, then either copy the edit into this repo or let `--apply` replace it (the backup keeps yours).

**Drift check** (for a loop or a scheduled task): `bash install.sh --check` prints one line per file that is new or differs from this repo, then `N file(s) differ`, and exits 1 when N is not 0. It prints nothing else, writes nothing and needs no queue slot.

## Config: two layers

The scripts and hooks read every `TEAM_*` key through `gate/config.sh` (bash) and `gate/config.mjs` (node). Per key, the first of these that has it wins:

1. the **project file**, `<project root>/.claude/team-setup.env`, checked into the project repository. The project root is git's top level of the current directory (a linked worktree is its own root and holds the checked-in file too); outside a git repository it is `TEAM_REPO`. It is parsed, never run: plain `KEY="value"` lines, and only `$HOME` and `$TEAM_REPO` are expanded.
2. the **machine file**, `~/.claude/gate/team-setup.env` (`TEAM_SETUP_ENV` names another one). Sourced as shell.
3. the process environment.
4. the default.

Any key may be in either file; the table says where it belongs. `TEAM_REPO` needs no entry anywhere when you work inside the repository: it defaults to the main working tree of the current repository (also from a linked worktree). `TEAM_PROJECT_ENV` (environment only) names another project file. `hooks/merge-guard.js` reads `TEAM_GH_REPO` through the same lookup, starting from the `cwd` of the hook input, but guards the union of the project file's and the machine file's value.

| Key | Layer | Meaning | Default if unset |
|---|---|---|---|
| `TEAM_REPO` | machine | project checkout (folder that owns `.git`) | main working tree of the current repository |
| `TEAM_WORKTREES_DIR` | machine | folder of builder worktrees | `$TEAM_REPO/.claude/worktrees` |
| `TEAM_REPORTS_DIR` | machine | reports and ledgers | `$TEAM_REPO/.claude/reports` |
| `TEAM_TMP_DIR` | machine | jest cache and gate output | `%LOCALAPPDATA%/Temp` on Windows, else `$TMPDIR` or `/tmp` |
| `TEAM_RDB_START_DB`, `TEAM_RDB_START_REDIS` | machine | commands that start test lane A (only printed in a "not running" message) | none |
| `TEAM_GH_REPO` | project | `owner/name` on GitHub | none: required by `issue-ledger.sh`; the repository `hooks/merge-guard.js` guards (together with the machine file's value) |
| `TEAM_INTEGRATION_BRANCH` | project | branch that PRs target; gate runs compare to `origin/<it>`; the rule files call it `staging` | `staging` |
| `TEAM_NITS_ISSUE` | project | rolling "small problems" issue (the rule files call it "the nits issue"; no script reads it) | none |
| `TEAM_CLAIM_LABEL` | project | label an agent puts on an issue it works on | `claude-local` |
| `TEAM_CLAIM_LABEL_CLOUD` | project | the same for cloud agents (the Master leaves those issues alone) | `claude-cloud` |
| `TEAM_SHARED_INSTALL_WORKTREE` | project | worktree that owns the shared `node_modules` | none: required by `new-worktree.sh`, `clean-worktrees`, `regen-prisma-clients.sh` |
| `TEAM_GATE_WORKTREE` | project | persistent worktree of the gate | none: required by `gate.sh` |
| `TEAM_RDB_LANES` | project | four `<mysql>:<redis>` port pairs, lanes A to D | none: required by `gate.sh`, `rdb-lock.sh` |
| `TEAM_RDB_DB_NAME` | project | name of the test database on each lane | `app_test` |
| `TEAM_JT_FIND_HINT` | project | text `jt.sh` prints when it refuses a run without test files: how to find the tests of a source file | a generic hint |

Examples: `config/team-setup.env.example` (machine) and `project-template/.claude/team-setup.env` (project). A machine that has only the old single machine file keeps working: every key in it behaves as before.

**Adding a second project:** run `bash install.sh --apply --init-project /path/to/other-project`, fill in its `.claude/team-setup.env`, commit it there. Nothing changes in `~/.claude`: the same scripts read whichever project file belongs to the directory they run in. The gate worktree, shared-install worktree and test lanes are per project, so give each project its own names and ports.

**Rule files.** The agents, commands and skill are prompts and cannot read a config file. They name project values by key ("the nits issue (`TEAM_NITS_ISSUE`)", "the claim label"), and the project's own `CLAUDE.md` is where the stack, URLs and test accounts are written down. A few rules still describe one kind of project (a Prisma/MySQL/Next monorepo with real-database test lanes); drop or reword those for a different stack.

## Test queue, gate and Testdeck

`slots.sh` is a machine-wide queue: two slots, `jt.sh` and `heavy.sh` take one each, `gate.sh` takes both. `freeze.sh` pauses new runs outside the gate. Real-database jest runs also take a lane through `rdb-lock.sh`. Testdeck (a Toolboks add-on) is an optional broker: when it answers on 127.0.0.1, `slots.sh` asks it for a slot first and falls back to the file queue. Testdeck ships its own copies of five of these files; `docs/TESTDECK-PIN.md` proposes how it takes them from a pinned tag of this repo instead.

## Changing a rule

Edit the file in this repo, open a PR, merge, then run `install.sh --apply`. Do not edit `~/.claude` by hand: if you do, the next dry run shows the file as **changed**. Before you commit: `bash scripts/selftest.sh` (installs into a temp folder and checks it; it takes a few minutes). Enable the commit checks with `git config core.hooksPath .githooks`; they run `scripts/check-no-secrets.sh` (deliberate matches go in `scripts/secrets-allow.txt`, each with a reason) and `scripts/check-generic.sh` (no project name from `scripts/generic-deny.txt` in any tracked file except `CHANGELOG.md`; a project's own values belong in its `.claude/team-setup.env`) on every commit.

Two files have a size budget (they are loaded into every orchestrator session): `core/commands/orchestrate.md` at most 28672 bytes and `core/skills/master-dispatch/SKILL.md` at most 16384 bytes. `selftest.sh` checks both.

## Releasing a version

1. Update `CHANGELOG.md` and `VERSION` (semver).
2. Commit, run `bash scripts/selftest.sh`, `bash scripts/check-no-secrets.sh` and `bash scripts/check-generic.sh`.
3. `git tag vX.Y.Z && git push --tags`. Consumers (the Testdeck add-on) pin a tag.
