# claude-team-setup

A project-independent Claude Code agent team, packaged so teammates can install it: the agents, the `/orchestrate` and `/team-review` commands, the `master-dispatch` skill, the test-queue and verification-gate scripts, the hooks, and a settings template.

This repo is the source of truth. `install.sh` copies it into `~/.claude`.

## What is in it

| Folder | Installed to | What |
|---|---|---|
| `core/agents/` | `~/.claude/agents/` | 11 subagents (quick, check, documenter, explorer, frontend, backend, migration, tester, reviewer, and the read-only helpers railway and sentry) |
| `core/commands/` | `~/.claude/commands/` | `/orchestrate`, `/team-review`, `/office` |
| `core/office/` | `~/.claude/office/` | Agent Office: a local, read-only website that shows the T3 Code threads and subagents as a pixel-art office (`/office`; its own `README.md`) |
| `core/skills/master-dispatch/` | `~/.claude/skills/master-dispatch/` | the Master (dispatch console) skill and its helper scripts |
| `core/gate/` | `~/.claude/gate/` | test queue (`slots.sh`, `jt.sh`, `heavy.sh`, `freeze.sh`), verification gate (`gate.sh`), real-DB lane lock, worktree and issue helpers, `config.sh` |
| `core/hooks/` | `~/.claude/hooks/` | Claude Code hook scripts (see `settings/hooks.template.json` for the ones that are wired; `merge-guard.js` refuses a PR merge whose head has no approving review verdict comment; `role-guard.js` keeps a release in the owner's hands) |
| `core/rules/` | `~/.claude/CLAUDE.team.md`, `AGENT-TEAM.md` | team rules. Your own `CLAUDE.md` is never touched: add the line `@CLAUDE.team.md` to it |
| `project-template/` | `gate/project.team-setup.env.example`; copied into a project by `--init-project` | what a project checks in: `.claude/team-setup.env` (config) and `.claude/team/*.md` (the rule overlay) |
| `learning/` | not installed | a closed record: the proposals of the learn step, which was retired on 2026-12-12 (see "Learning" below) |
| `settings/` | merged into `~/.claude/settings.json` by every `--apply` (owner 2026-11-29) | the team part of `settings.json`: hook wiring, plugins, `env`, `permissions` and the workflow and compaction keys |
| `config/` | `~/.claude/gate/team-setup.env` | the machine config file (created only when missing) |
| `vendor/skills/` | `~/.claude/skills/<name>/` | unmodified copies of third-party skills: `impeccable`, `github-issues`, `code-review-and-quality`, `archify`. Installed like the core skills; a target that is a link is skipped |
| `vendor/playbooks/`, `core/playbooks/INDEX.md` | `~/.claude/playbooks/` | unmodified copies of four third-party guides (security audit, codebase onboarding, npm package check, pre-release review) and our index that says when to open one and which house rules win. Not skills: no session loads them by itself |
| `plugins/` | not installed: this repository is a plugin marketplace (`.claude-plugin/marketplace.json`, name `team-setup`) | unmodified copies of third-party plugins: `superpowers`, `caveman`, `ponytail`, `savvy-progress` |
| `THIRD-PARTY-NOTICES.md` | not installed | one row per copy: version, upstream, licence, date, place; what is pinned and not copied |
| `docs/`, `scripts/`, `.githooks/` | not installed | notes, the self-test and the commit checks |

**Never included:** credentials, `.env` files, `settings.json` itself (only its team keys, in `settings/hooks.template.json`), memory, session logs, plugin caches, state files (queue, freeze, Terra status), `*.bak` files. `scripts/check-no-secrets.sh` enforces this on every commit.

## Prerequisites

- Claude Code, Node 20+, `gh` (logged in), git.
- Windows: Git for Windows (Git Bash). The scripts are bash. macOS and Linux work for the queue and agents; `new-worktree.sh` and `clean-worktrees.*` use PowerShell junctions and are Windows only.
- Plugins: `savvy-progress` is on; `superpowers`, `caveman` and `ponytail` are kept as copies to read from and switched off in the settings since 2026-12-16 (their start texts cost tokens in every session; "Working style" in the rules replaces them). This repository holds a copy of each and is a marketplace for them (see "Plugins and third-party skills" below).
- Third-party skills the agents expect, also copied here under `vendor/skills/` and installed by `install.sh`: `impeccable` (frontend design critique, used by the `frontend` agent), `github-issues` (issue management through the GitHub MCP server), `code-review-and-quality` (five-axis code review; preloaded into the `reviewer` agent, whose file says where the house rules win), `archify` (interactive diagrams and a static architecture check; on request, or after a yes to the one offer when a multi-step feature is planned; needs Node.js 18 or later, and Chrome or Edge for its browser check). Notion and other synced skills are not part of this repository.

## Install

```bash
git clone <this repo> && cd claude-team-setup
bash install.sh                 # dry run: one line per file, new / changed / same
bash install.sh --apply         # copy, and merge the team part of ~/.claude/settings.json; replaced files are saved under ~/.claude/backup-team-setup-<UTC time>/
```

On Windows PowerShell: `./install.ps1 --apply` (it calls Git Bash and runs the same `install.sh`).

Then, once:

1. Edit the machine file `~/.claude/gate/team-setup.env` (paths and start commands of this computer; table below).
2. In each project: `bash install.sh --apply --init-project /path/to/project`, fill in `<project>/.claude/team-setup.env` and the overlay files `<project>/.claude/team/*.md` (delete the sections you do not need) and commit them.
3. Add `@CLAUDE.team.md` to your `~/.claude/CLAUDE.md`.

The installer never deletes a file, never overwrites `CLAUDE.md`, merges into `settings.json` only the hooks and values of `settings/hooks.template.json` (every other key and entry stays, a backup first; `--check` lists what differs), and writes each file to a temp name and renames it (a running `jt.sh` is not broken). `--apply` is refused while a test-queue slot is held or a gate freeze is on; `--force` overrides. `--only agents|commands|skills|gate|hooks|claude` limits the scope. `--init-project <folder>` writes only `<folder>/.claude/team-setup.env` and the overlay templates `<folder>/.claude/team/*.md` (dry run without `--apply`, only files that are missing).

**Update:** `git pull`, `bash install.sh` (dry run), `bash install.sh --apply`. Files you edited live in `~/.claude` show up as **changed**: read the diff, then either copy the edit into this repo or let `--apply` replace it (the backup keeps yours).

**A second Claude account on the same computer:** put its config folder in the machine key `TEAM_SECOND_HOMES` (for example `"$HOME/.claude-2"`). Every install and every drift check then covers it too: agents, commands, skills, rules and settings. Hook and gate scripts are not copied; both accounts run the ones in `~/.claude`.

**More people on one project:** [docs/DEVELOPERS.md](docs/DEVELOPERS.md) says how a developer joins, who releases, and which guards are a real lock.

**Drift check** (for a loop or a scheduled task): `bash install.sh --check` prints one line per file that is new or differs from this repo, then `N file(s) differ`, and exits 1 when N is not 0. It prints nothing else, writes nothing and needs no queue slot.

## Plugins and third-party skills

`THIRD-PARTY-NOTICES.md` lists every copy with its version, upstream, licence and date. All of it is unmodified upstream text; each folder keeps its licence file.

**Skills** (`vendor/skills/<name>/`): `install.sh` installs each file to `~/.claude/skills/<name>/` with the same dry run, backup and `--check` rules as the core files (`--only skills` limits the run). When `~/.claude/skills/<name>` is a symbolic link or a junction, the installer never writes through it and never replaces it: it prints one line (`linked ... (linked elsewhere, skipped)`) and goes on.

**Plugins** (`plugins/<name>/`): the installer does not copy them. Add this repository as a marketplace, then install the ones you want:

```
/plugin marketplace add <owner>/<repo>            # in Claude Code; a git URL or a local path to a clone also works
claude plugin marketplace add <path or repo>      # the same from a terminal
/plugin install superpowers@team-setup            # likewise caveman@team-setup, ponytail@team-setup, savvy-progress@team-setup
```

Only one copy of a plugin may be enabled. If you already run the upstream copy (for example `caveman@caveman`), disable or remove it first (`claude plugin disable <name>@<marketplace>`, then `claude plugin uninstall <name>@<marketplace>`). Two enabled copies run their hooks twice, or the second one fights the first. The `enabledPlugins` and `extraKnownMarketplaces` entries in `settings/hooks.template.json` name the upstream marketplaces; use `<plugin>@team-setup` ids when you take the plugins from this one.

**Refreshing a copy to a newer upstream version.** Take the new version from upstream (the release tag or commit named in `THIRD-PARTY-NOTICES.md` shows where it came from), replace the whole folder with it (keep the licence file; add the upstream licence text when the copy has none), update the row in `THIRD-PARTY-NOTICES.md` and the `version` in `.claude-plugin/marketplace.json`, run `bash scripts/selftest.sh`, and commit it as one commit with the subject `vendor(<name>): <old> to <new>`. Never edit a file inside a copy: the next refresh would erase the edit, and the copy would no longer be upstream's. A change you need goes upstream, or into this setup's own rules.

## Config: two layers

The scripts and hooks read every `TEAM_*` key through `gate/config.sh` (bash) and `gate/config.mjs` (node). Per key, the first of these that has it wins:

1. the **project file**, `<project root>/.claude/team-setup.env`, checked into the project repository. The project root is git's top level of the current directory (a linked worktree is its own root and holds the checked-in file too); outside a git repository it is `TEAM_REPO`. It is parsed, never run: plain `KEY="value"` lines, and only `$HOME` and `$TEAM_REPO` are expanded.
2. the **machine file**, `~/.claude/gate/team-setup.env` (`TEAM_SETUP_ENV` names another one). Sourced as shell.
3. the process environment.
4. the default.

The table says where each key belongs. The project file is checked in to a branch, so it is trusted less than the machine file: it wins only for `TEAM_GH_REPO`, `TEAM_INTEGRATION_BRANCH`, `TEAM_NITS_ISSUE`, `TEAM_PARKED_ISSUE`, `TEAM_CLAIM_LABEL`, `TEAM_CLAIM_LABEL_CLOUD`, `TEAM_RDB_DB_NAME` and `TEAM_JT_FIND_HINT`; it only fills in `TEAM_GATE_WORKTREE`, `TEAM_SHARED_INSTALL_WORKTREE` and `TEAM_RDB_LANES` when the machine file and the environment have no value; every other key in it is ignored. `TEAM_REPO` needs no entry anywhere when you work inside the repository: it defaults to the main working tree of the current repository (also from a linked worktree). `TEAM_PROJECT_ENV` (environment only) names another project file. `hooks/merge-guard.js` reads `TEAM_GH_REPO` through the same lookup, starting from the `cwd` of the hook input, but guards the union of the project file's and the machine file's value.

| Key | Layer | Meaning | Default if unset |
|---|---|---|---|
| `TEAM_REPO` | machine | project checkout (folder that owns `.git`) | main working tree of the current repository |
| `TEAM_WORKTREES_DIR` | machine | folder of builder worktrees | `$TEAM_REPO/.claude/worktrees` |
| `TEAM_REPORTS_DIR` | machine | reports and ledgers | `$TEAM_REPO/.claude/reports` |
| `TEAM_TMP_DIR` | machine | jest cache and gate output | `%LOCALAPPDATA%/Temp` on Windows, else `$TMPDIR` or `/tmp` |
| `TEAM_RDB_START_DB`, `TEAM_RDB_START_REDIS` | machine | commands that start test lane A (only printed in a "not running" message) | none |
| `TEAM_GH_REPO` | project | `owner/name` on GitHub | none: required by `issue-ledger.sh`; the repository `hooks/merge-guard.js` guards (together with the machine file's value) |
| `TEAM_ISSUE_LINT` | machine | what `gate/issue-lint.sh` does with an issue that has no goal or no numbered expected results: `warn`, `block` or `off` | `warn` |
| `TEAM_MERGE_GUARD_CHECK` | machine | what `hooks/merge-guard.js` does when no check receipt (`gate/check-receipt.sh`) covers the PR head: `block`, `warn` or `off` | `block` |
| `TEAM_RELATED_TESTS_CMD` | machine | The project's related-tests guard as one command that takes `--ran-list <file>` (for example `node scripts/check-related-tests.mjs --base origin/<integration branch>`). When set, `check-receipt.sh` adds a related-tests line from it, fed with the test files the receipt's `jt.sh` runs ran. Unset: no line. |
| `TEAM_RELATED_TESTS_DIRECT` | project | `1`: `check-receipt.sh` also passes `--direct` to the related-tests guard, which then compares only the direct tests of the changed files, whatever the size of the set. | `0` |
| `TEAM_UNTESTED_CHANGES_CMD` | machine | The project's command that lists changed source with no test in the PR. `check-receipt.sh` adds its first `WARN` line (else its last line) to every full receipt: a warning, never a block. | none: the receipt has no such line |
| `TEAM_CORE_PATHS_CMD` | machine | A project command whose last output line `check-receipt.sh` adds to every receipt, for example the changed files that count as core. Information only: a failing command adds a WARN line. |
| `TEAM_RELATED_TESTS_CAP` | machine | The related-tests guard gets it in its environment: over this many related files it checks only the direct importers of the changed file and the tests of its own area, and the receipt says capped (learn R162). | `300` |
| `TEAM_JT_MAX_WORKERS` | machine | The most jest workers one `jt.sh` run takes without the test broker; with it, its grant is used unchanged (owner 2026-11-30), and a run inside the gate keeps the gate's count (learn R163). | `8` |
| `TEAM_JT_RAM_RESERVE_MB` | machine | RAM in MB that `jt.sh` (without the test broker) and the gate leave free when they size jest by free RAM: workers = (free MB - reserve) / `TEAM_JT_WORKER_MB`, at least 1, inside the gate too (#3462). | `2048` |
| `TEAM_JT_WORKER_MB` | machine | RAM in MB one jest worker is counted at for that cap; `0` turns the cap off. | `700` |
| `TEAM_HEAVY_MIN_FREE_GB` | machine | Without the test broker, a second heavy job (`jt.sh`, `heavy.sh`, `rdb-lock.sh`) waits while another holds a slot and less than this many GB of RAM are free ("queue: waiting for RAM"); the first job never waits; `0` turns it off (#3462). | `4` |
| `TEAM_PARALLEL_PHASES` | machine | `check-receipt.sh` starts the real-DB set (`jt.sh --rdb`) together with the cheap commands when the test broker reports a quiet machine at the start of the call (owner order 2026-12-07, setup P4b); the first red in either phase stops the running commands of the other. `0` keeps the cheap-then-real-DB order always. | `1` |
| `TEAM_RECEIPT_RESUME` | machine | `check-receipt.sh` does not run a command again that passed in an earlier call for the same PR on the same head (owner 2026-12-13); the receipt line of such a command says `kept`. `0` runs every command in every call and saves nothing. | `1` |
| `TEAM_PLAIN_LINT_RAM_MB` | machine | RAM in MB `check-receipt.sh` asks the test broker for when a plain command is a lint (sent as workers of 768 MB); a type check and `next build` use the broker's own flat estimate. | `1024` |
| `TEAM_PLAIN_RAM_MB` | machine | The same for every other plain command of `check-receipt.sh`, such as a guard script. | `700` |
| `TEAM_RDB_SPLIT_MIN` | machine | `check-receipt.sh` splits the largest `jt.sh --rdb --files-from` list of a call into 2 shards of 4 workers on 2 real-DB lanes when the list names at least this many test files and the test broker reports a quiet machine (owner decision 234); `0` turns the split off. | `60` |
| `TEAM_RDB_SPLIT_RAM_GB` | machine | The free RAM in GB the test broker must report before `check-receipt.sh` splits a real-DB list (owner decision 234). | `8` |
| `TEAM_RELATED_TESTS_MODE` | machine | `block` (a guard that does not pass fails the receipt, and `hooks/merge-guard.js` does not count a receipt with a related-tests WARN line), `warn` (it adds a WARN line) or `off`. A guard that exits 3 (over the cap, nothing comparable) passes on a CAPPED line that states why. | `block` |
| `TEAM_WORKTREE_GUARD` | machine | `block` (default), `warn` or `off` for `hooks/worktree-guard.js`, which refuses a Bash or PowerShell command that runs `git worktree remove` or deletes a folder under the worktrees folder recursively; `gate/clean-worktrees.sh` is the one removal path. | `block` |
| `TEAM_SECRET_PRINT_GUARD` | machine | `block` (default), `warn` or `off` for `hooks/secret-print-guard.js`, which refuses a Bash or PowerShell command that would print a file of the secrets folder into the tool output. | `block` |
| `TEAM_SECRETS_DIRS` | machine | More secrets folders for that hook, comma-separated path parts (`.claude/secrets/` is always one). | none |
| `TEAM_REVIEWERS` | machine | comma list of the reviewer names as the review verdict comments write them; with it `hooks/merge-guard.js` asks that the latest verdict of each listed reviewer approves the PR head | none: the question is not asked |
| `TEAM_MERGE_GUARD_BODY` | machine | what `hooks/merge-guard.js` does when the PR body has no `Review path:` line, or no `Reuse:` line while the diff adds a file that is not a `.md` file: `block`, `warn` or `off` | `block` |
| `TEAM_MERGE_GUARD_REVIEWERS` | machine | what the guard does when a listed reviewer's latest verdict does not approve the head: `warn`, `block` or `off` | `warn` |
| `TEAM_INTEGRATION_BRANCH` | project | branch that PRs target; gate runs compare to `origin/<it>`; the rule files call it `staging` | `staging` |
| `TEAM_NITS_ISSUE` | project | rolling "small problems" issue (the rule files call it "the nits issue"; no script reads it) | none |
| `TEAM_PARKED_ISSUE` | project | the parked list: leftovers that are not medium-or-higher AND reproduced go here as one line each, with no issue or batch until the owner asks (no script reads it) | none (the nits issue is used) |
| `TEAM_OWNER_DECISIONS_ISSUE` | project | the decisions issue: every question only the owner can answer is logged there (no script reads it; the Master reads the project file) | none (asked in chat) |
| `TEAM_CLAIM_LABEL` | project | label an agent puts on an issue it works on | none: required by `backlog.sh`, `console.sh`, `issue-ledger.sh` (a wrong label would show claimed issues as free) |
| `TEAM_CLAIM_LABEL_CLOUD` | project | the same for cloud agents (the Master leaves those issues alone) | none: required by `backlog.sh`, `console.sh` |
| `TEAM_SHARED_INSTALL_WORKTREE` | machine, else project | worktree that owns the shared `node_modules` | none: required by `new-worktree.sh`, `clean-worktrees`, `regen-prisma-clients.sh` |
| `TEAM_GATE_WORKTREE` | machine, else project | persistent worktree of the gate | none: required by `gate.sh` |
| `TEAM_RDB_LANES` | machine, else project | four `<mysql>:<redis>` port pairs, lanes A to D | none: required by `gate.sh`, `rdb-lock.sh` |
| `TEAM_RDB_DB_NAME` | project | name of the test database on each lane | `app_test` |
| `TEAM_SETUP_REPO` | machine | checkout of this repository: the Master runs its `install.sh --check` on every tick to see whether the installed copies still match it | none: that drift check is skipped |
| `TEAM_ROLE` | machine | `owner` or `developer`: who may release to production (`hooks/role-guard.js`, `docs/DEVELOPERS.md`) | `developer` |
| `TEAM_OWNER_LOGIN` | machine | GitHub login of the owner, whose approval `hooks/merge-guard.js` asks for on another person's PR that changes their CODEOWNERS files | the owner part of the repository name |
| `TEAM_CLAIM_LABEL_OWN` | machine | this person's own claim label; wins over `TEAM_CLAIM_LABEL` | none (the project's label) |
| `TEAM_MASTER_THREAD` | machine | id of the Master thread, the one place to change it at a restart: scheduled tasks read it at run time and the batch template takes its report address from it (no script reads it) | none: the Master falls back to `currentThreadId` of `t3_thread_list` |
| `TEAM_JT_FIND_HINT` | project | text `jt.sh` prints when it refuses a run without test files: how to find the tests of a source file | a generic hint |

Examples: `config/team-setup.env.example` (machine) and `project-template/.claude/team-setup.env` (project). A machine that has only the old single machine file keeps working: every key in it behaves as before.

**Adding a second project:** run `bash install.sh --apply --init-project /path/to/other-project`, fill in its `.claude/team-setup.env`, commit it there. Nothing changes in `~/.claude`: the same scripts read whichever project file belongs to the directory they run in. The gate worktree, shared-install worktree and test lanes are per project, so give each project its own names and ports.

## Generic rules plus a project overlay

The rule files in `core/` hold only what is true for any project. What names one project's stack, tools or decisions (the second reviewer, the ORM and test commands, the hosting CLI, protected folders, project-specific lessons) lives in the project, in three optional files the project checks in:

| File in the project | Read by | Holds |
|---|---|---|
| `.claude/team/orchestrate.md` | `/orchestrate` and the Master skill | stack and tool names behind the generic words, the second reviewer, merge and check commands, brief additions, stack lessons |
| `.claude/team/agents.md` | every agent: the section `## All agents` and the section of its own role | project tools, commands an agent must never run, tenant key, harness helpers |

The agents, commands and skill are prompts and cannot read a config file: they name project values by key ("the nits issue (`TEAM_NITS_ISSUE`)", "the claim label") and read the overlay. Each generic file says so near its top: the overlay adds to its rules and, where they conflict, wins. A project without overlay files gets the generic behaviour. `bash install.sh --init-project <folder>` copies the templates in `project-template/.claude/team/` (headings and one line of guidance each, no project content). There is no template engine and nothing is generated. `docs/split-map.md` shows where every line of the pre-0.3.0 rule files went; `scripts/check-split-map.sh` fails when a line has no row. The project's own `CLAUDE.md` keeps project facts (safety rules, quick facts, the builder checklist of shared files) and project decisions (the tracker, branch names, which model reviews).

## Learning (retired)

Until 2026-12-12 a learn step ran after every finished batch (a `learn` agent that scored the batch and queued rule proposals) and a weekly review put the unsure ones to the owner. The owner retired both on that day, after one last review. `learning/` is the closed record: `applied.md` lists every proposal that changed this repository with its commit, `proposals-open.md` the rows that were open at the end. The tags in the rule files, such as `(learn B278)` or `(learn R154)`, stay: each names the batch or proposal its rule came from. A rule now changes the way the `CLAUDE.md` of this repository says: edit, run the checks, commit, install.

## For agents

An agent that works in this repository reads the root `CLAUDE.md` first (`AGENTS.md` points to it). It says which files are copies, how to change a rule and install it, what to do about drift, and what lives where. After `install.sh --apply`, `~/.claude/TEAM-SETUP.md` says the same on the installed side: version, repo commit, repo path and install time.

## Test queue, gate and Testdeck

`slots.sh` is a machine-wide queue: two slots, `jt.sh` and `heavy.sh` take one each, `gate.sh` takes both. `freeze.sh` pauses new runs outside the gate. Real-database jest runs also take a lane through `rdb-lock.sh`. Testdeck is an optional broker: when it answers on 127.0.0.1:47123, `slots.sh` asks it for a slot first and falls back to the file queue. Testdeck is a small Windows app that lives in `apps/testdeck/` of this repository (it used to be a Toolboks add-on). `docs/TESTDECK-PIN.md` is an older proposal from the add-on days.

### Testdeck app (Windows, optional)

What it is: a window and a tray icon that decide which heavy test and build jobs run now, how many jest workers each gets, and show why a job waits. It listens on `127.0.0.1:47123` only. The scripts in `~/.claude/gate` (`jt.sh`, `heavy.sh`, `slots.sh`) talk to it with no change; without it they use the file queue.

Install (you build it yourself, there is no download):

1. Install Rust from https://rustup.rs (accept the defaults; it offers the Visual Studio C++ Build Tools, let it install them). Open a new terminal afterwards.
2. `bash install.sh --testdeck` shows what would happen and writes nothing. `bash install.sh --testdeck --apply` builds `apps/testdeck` with `cargo build --release` (several minutes the first time), copies `testdeck.exe` to `%LOCALAPPDATA%\Testdeck` and adds `Testdeck` to the Start menu. Without Rust it says what to install and changes nothing. A normal `bash install.sh` never builds it.
3. Start it from the Start menu. Closing the window hides it to the tray icon; right-click the icon and choose Quit to end it. Starting with Windows is off; turn it on under Settings or in the tray menu.

Only one queue can use the port. If Testdeck says the port is taken, the Testdeck add-on of Toolboks is still running: open Toolboks, go to Add-ons and turn the Testdeck add-on off (or remove it), then press Try again in the Testdeck window. On the first start Testdeck copies the settings, history, cache and known-red list of the add-on once from `%LOCALAPPDATA%\Toolboks\addon-data\toolboks.testdeck`; it never changes or deletes them, so you can go back by turning the add-on on again and quitting Testdeck. Its own data lives in `%LOCALAPPDATA%\Testdeck`.

To update after a `git pull`: quit Testdeck from its tray icon, then run `bash install.sh --testdeck --apply` again. More in `apps/testdeck/README.md`.

## Changing a rule

Edit the file in this repo, open a PR, merge, then run `install.sh --apply`. Do not edit `~/.claude` by hand: if you do, the next dry run shows the file as **changed**. Before you commit: `bash scripts/selftest.sh` (installs into a temp folder and checks it; it takes a few minutes). Enable the commit checks with `git config core.hooksPath .githooks`; they run `scripts/check-no-secrets.sh` (deliberate matches go in `scripts/secrets-allow.txt`, each with a reason) and `scripts/check-generic.sh` (no project name from `scripts/generic-deny.txt` in any tracked file except `CHANGELOG.md`; a project's own values belong in its `.claude/team-setup.env`) on every commit.

A change that touches only Markdown runs `bash scripts/check-docs.sh` instead of the selftest (about a minute, most of it the secrets scan): it runs the two commit checks, the size budgets and the phrases the selftest asserts on the rule text, and it exits 2 and names the file when the change is not docs-only (then run the selftest).

Three files have a size budget (they are loaded into every session that uses them): `core/commands/orchestrate.md`, `core/skills/master-dispatch/SKILL.md` and `core/rules/builder-self-check.md`. The byte limits are written in one place, the table at the top of `scripts/check-docs.sh` (`bash scripts/check-docs.sh --budget <file>` prints one); `check-docs.sh` and `selftest.sh` both check them.

## Releasing a version

1. Update `CHANGELOG.md` and `VERSION` (semver).
2. Commit, run `bash scripts/selftest.sh`, `bash scripts/check-no-secrets.sh` and `bash scripts/check-generic.sh`.
3. `git tag vX.Y.Z && git push --tags`. Consumers pin a tag.
