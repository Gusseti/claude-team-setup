# CLAUDE.md of the claude-team-setup repository (rules for agents working IN this repo; `install.sh` never installs this file. The team rules that agents load in every session are `core/rules/CLAUDE.md`, installed as `CLAUDE.team.md`.)

Each rule below comes with its reason, so you can tell when a case is not covered.

## This repository is the single source of truth

- The files under `~/.claude/` that `install.sh` lists (`agents/`, `commands/`, `skills/master-dispatch/`, `gate/`, `hooks/`, `CLAUDE.team.md`) are installed COPIES of what is in `core/`. Reason: one place that is reviewed, versioned and shared; a copy that is edited alone is lost at the next install and never reaches a teammate.

## Changing a rule file, script, hook or agent

1. Edit it here (under `core/`, `project-template/`, `settings/`, `config/`, `scripts/`, `docs/`).
2. Run the one check: `node scripts/check.mjs` (under a minute, everything at once: syntax, secrets, project names, rule text, the Slipway app installer with a fake cargo and one real install into a temporary folder). It runs no selftest of a hook or gate script (owner 2027-01-02, #47: too slow): when you change a script that brings one, run it by hand (`node <file>.selftest.js`, or `node core/hooks/test-queue-wrap.js --self-test`). It does not run the gate scripts for real: try a changed script once by hand on the case you changed and say so in the commit. Only for a change of `land.sh`, which merges code by itself: also `bash scripts/land-selftest.sh`, once. Reason: the old selftest took 10 to 15 minutes and held up every change, so the owner had it removed (2026-12-18); do not build it again.
3. Commit and push.
4. `bash install.sh` (dry run: read it), then `bash install.sh --apply`.

A new machine-wide check that can turn a green run red (a log scan, a stricter exit code) ships in warn mode first, or only after one full run of the project suites under it is clean (learn R119): the check of this repository does not run a project's suites.

Never edit the installed copy and leave it. Reason: the next `--apply` replaces it (the old file goes to a backup folder) and your edit is gone.

## Emergency fix on the live copy

Allowed when something is breaking a running session. The same step copies the fix into this repository and commits it, and `bash install.sh --check` must print `0 file(s) differ` afterwards. Reason: a live fix that is not in the repo is the drift this repo exists to prevent.

When `--check` reports drift, read the diff. A live edit that is right goes into the repo; anything else is replaced by `--apply`.

## The setup is frozen between weekly changes (owner)

Wishes and small faults are collected and built once a week, together. Only a fault that stops work, or the owner's own order, is repaired at once. Reason: 78 commits in 7 days cost more than they brought, and every change of a rule makes running threads work by two versions.

## The install guard

`install.sh --apply` is never run while a test-queue slot is held or a freeze is on: the installer refuses (exit 4). Do not pass `--force` to get around it without the owner's word. Reason: agents are running tests on those scripts; replacing them mid-run breaks the run.

One case goes on by itself (owner 2026-12-13): when every file the apply would write is a `.md` file, a held slot does not refuse it; the installer prints one line that says so. Reason: replacing rule text cannot break a running test, and on a busy machine a slot is held nearly all the time, so rule text never got installed. A script, a hook, a config file or a pending `settings.json` merge in the set refuses as before, and a freeze refuses every apply, Markdown or not.

On a busy machine there is never a free moment: `bash install.sh --apply --wait` takes a turn in the test queue as a job that runs alone, writes and gives the place back, so no `--force` is needed.

## What lives where

| Kind | Where it lives | In git? | Who may change it, and how |
|---|---|---|---|
| Installed source files (agents, commands, skills, gate scripts, hooks, rule files) | this repository (`core/`); installed copies in `~/.claude` | yes, here | edit here, run the checks, commit, then install |
| Machine config `~/.claude/gate/team-setup.env` | this computer only; paths of this machine | never in any repository | the machine's owner, by hand; created from `config/team-setup.env.example` only when missing |
| Project config `<project>/.claude/team-setup.env` and project overlay `<project>/.claude/team/*.md` | the project repository | yes, in the project | a PR in the project |
| State files (test queue, freeze file, reviewer quota status and similar) | `~/.claude/gate/` and the temp folder, this machine only | no | written by the scripts; never edited by hand, never committed |
| Run ledgers and reports (`dispatch-ledger.md`, reviews) | `TEAM_REPORTS_DIR` of the project, local | no | append only: one line per append, never rewrite a whole file, keep the file's line endings |
| Vendored third-party plugins and skills (`plugins/`, `vendor/skills/`) | this repository, in their own folder with their licence file; one row each in `THIRD-PARTY-NOTICES.md` | yes, here | never edit a vendored copy by hand; replace it from upstream as a whole in one commit `vendor(<name>): <old> to <new>`, with its licence file (`README.md`) |
| Backups `backup-team-setup-<time>/` | `~/.claude`, made by the installer | never | machine only; delete by hand when no longer needed |
| Personal files: the user's own `CLAUDE.md`, memory, credentials, session logs, and the personal and machine keys of `settings.json` (theme, notifications, update channel, `autoMode`, a local marketplace) | the user's `~/.claude` | never | this repository neither contains nor touches them. The team part of `settings.json` (hooks, plugins, `env`, `permissions`, workflow and compaction keys) comes from `settings/hooks.template.json` and is merged in by `install.sh --apply` (owner 2026-11-29); `settings.json` is never copied whole |

## Third-party copies

`plugins/` and `vendor/` hold third-party copies. Never edit a file in them by hand. Reason: they must stay identical to upstream, so a refresh is a plain replacement and the licence notice stays true. The checks reword nothing there: `check-generic.sh` skips them, and `check-no-secrets.sh` still scans them (example values in upstream test fixtures are allowed per folder and category in `scripts/secrets-allow.txt`).

## What never enters this repository

Secrets and credentials; the name of any project (`scripts/check-generic.sh` enforces it); machine paths outside the `*.example` files; data of a project. Reason: the repo is shared with teammates and with projects it knows nothing about.

## Commit style

Normal prose in commit messages. `CHANGELOG.md` gets a line and `VERSION` moves per release, not per commit.
