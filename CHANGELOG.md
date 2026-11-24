# Changelog

## Unreleased

- **Size cap of `orchestrate.md` raised from 28672 to 32768 bytes** (owner, 2026-11-24). The cap is the setup's own rule (the file is loaded into every orchestrator session), not a loader limit; the selftest comment said otherwise and is corrected. `SKILL.md` stays at 16384.
- **Agent files brought in line with the rules** (owner, 2026-11-24). `backend`, `frontend`, `migration` and `tester` now point to the Builder self-check paragraph of `orchestrate.md` (no builder could see it before); a bug fix reports its cause as proven or not proven and runs its failing test only when the brief says so. `reviewer`: the verdict names the reviewed head (`Head reviewed: <sha>`, the shape the merge guard reads), rewritten doc text and moved tests are no longer in the skip list, and the integration branch is no longer a fixed name. `check` reports `NITS`; `documenter` reports `STATUS`, `BRANCH`, `HEAD` and Follow-ups and greps its absolute claims; `quick` runs a named check through the queue and escalates to any builder; `migration` writes its data-check file in the main repository root and drops a column only when the reader release is live on production; the `backend` description no longer claims schema work.
- **One place for saved files** (new house rule "Saved files", for every agent, the orchestrator and the Master). Reports, reviews, context packs, handoffs and data-check SQL go to `.claude/reports/` of the main checkout, never a worktree; the rule gives the command that finds the main checkout from a worktree. Drafts for one command (PR, issue and comment bodies, diffs for a reviewer) go to the session scratchpad, never the project's `.claude/` folder. Before this only `reviewer`, `explorer` and `migration` named a place, and no rule covered drafts.
- **`migration` added where it was missing:** the agent list in the house rules, the effort line of `AGENT-TEAM.md`, the fallback table of `agent-model-announce.js` and `context-pack-gate.js`. **Behaviour change:** the context-pack hook now also refuses an Opus `migration` builder whose brief names no context pack and no `NO-PACK: <reason>` line.

## 0.5.0 - 2026-11-24

The owner decided the open learn proposals: 51 rule rows applied, 4 rejected. Row by row with commits: `learning/applied.md`.

- **New file `core/skills/master-dispatch/briefs.md`.** The Master's brief rules (checks before a brief, lines per kind of work). It is read when a brief is written and has no size cap; `SKILL.md` points to it from Dispatch step 6. Learn rules (2) to (4) moved there unchanged.
- **`orchestrate.md`.** One proof set in step 4 (related tests, importers on a changed signature, SQL or runtime behaviour, suites that assert a changed output, rerun on the final head). Builder self-check: old names and absolute claims are grepped across the whole repository, a test fails per reverted fix hunk, moved tests keep their assertions, a bug shape is fixed across the folder, a timing run for list SQL, fixtures for a new checker, read a shared sink first. Reviews: one verdict per comment, a delta verdict from every reviewer that ran. Fix loop: wording fixes use no round, leftovers in the PR's own files go back to the builder. A bug fix states its cause as proven or not proven. A batch never touches the labels or status of a rolling shared issue.
- **`SKILL.md`.** Intake counts tracked lines and posts dropped ones; a read-only check answers an owner question first; the sweep pre-launch count moves items over about 3 files; the full gate runs after 10 merged PRs or 2 hours with threads alive; the installer's drift check runs every tick.
- **`reviewer.md`.** Doc rewrites are checked sentence by sentence and a false statement is blocking; a reproduced bug in a file the PR changes is fixed in that PR; reviewers grep their own "only" and count claims.
- **New script `core/gate/nits-lint.sh`** (learn G3, G11): read-only check of the open lines of the rolling nits issue (missing reason tag, cited file gone, cited line past the end).
- **Still open:** R23 (`jt.sh -t`, needs a reproduction run), R73, G16 (merge guard per reviewer; needs a reviewer list key and the owner's answer on late commits).
- **Sizes.** `orchestrate.md` 28595 of 28672 bytes, `SKILL.md` 16274 of 16384: the next rule in either must replace text or go to `briefs.md`.

## 0.4.0 - 2026-11-24

The repository now holds a copy of every third-party plugin and skill the setup uses, and is a private plugin marketplace.

- **Plugins.** Unmodified copies under `plugins/`: superpowers 7.0.2, caveman 4.1.0, ponytail 5.3.3, savvy-progress 1.2.1. `.claude-plugin/marketplace.json` (marketplace `team-setup`) lists them; the installer does not copy plugins. README explains adding the marketplace and that only one copy of a plugin may be enabled.
- **Skills.** Unmodified copies under `vendor/skills/`: impeccable 4.8.1, github-issues, graphify (skill only; the program is pinned as `graphifyy==0.8.44`). `install.sh` installs them to `~/.claude/skills/<name>/` with the usual dry run, backup and `--check`; a target that is a link or junction is skipped with one line.
- **Licences.** All seven upstreams are MIT or Apache-2.0. Each copy has its licence file (added from upstream where the copy had none); `THIRD-PARTY-NOTICES.md` has one row per copy. `.gitattributes` stores `plugins/` and `vendor/` without line-ending conversion.
- **Checks.** `selftest.sh` checks `marketplace.json`, the notices rows, the licence files, the vendored-skill install and the link guard. `check-no-secrets.sh` keeps scanning the copies; `secrets-allow.txt` allows, per folder, the categories that upstream test fixtures hold (new `@<category>` entry form). `check-generic.sh` skips `plugins/` and `vendor/`.
- **Installer fix.** `install.sh` now builds its file list from the repository folder, so it also works when started from another directory (before, it listed nothing then).

## 0.3.0 - 2026-11-24

A layout a new teammate understands at a glance, generic rules split from a project overlay, and learning in two lists.

- **Layout.** Everything `install.sh` copies into `~/.claude` is under `core/` (`agents`, `commands`, `skills/master-dispatch`, `hooks`, `gate`, and `rules` = the old `claude/`). `project-template/` holds what a project checks in (`.claude/team-setup.env`, `.claude/team/*.md`); `learning/` holds the setup's own proposal lists. Installed paths are unchanged, so a machine installed from 0.1.0 or 0.2.0 sees no moved file. `install.sh --init-project` also copies the overlay templates (only missing files). `.githooks/pre-commit` is executable.
- **merge-guard.** `hooks/merge-guard.js` guards the union of the project file's and the machine file's `TEAM_GH_REPO` (a branch that edits its checked-in project file cannot switch the guard off); `MERGE_GUARD_REPOS` still wins. `gate/config.mjs` exposes the per-layer values (`team.layers(key)`).
- **Generic rules plus overlay.** Stack-specific and project-decision rules moved out of `core/commands/orchestrate.md`, `skills/master-dispatch/SKILL.md` and `learn.md`, the agents and the house rules into overlay files a project checks in: `.claude/team/orchestrate.md`, `agents.md`, `learn.md`. Each generic file points to its overlay and works without it. `docs/split-map.md` and `scripts/check-split-map.sh` prove no line was lost. The byte limits (28672 for orchestrate.md, 16384 for SKILL.md) are checked by the selftest on the sources and the installed copies. `orchestrate.md` is 25035 bytes and `SKILL.md` 15792.
- **Learning in two lists.** SETUP proposals are rows in `learning/proposals-open.md` (machine key `TEAM_SETUP_REPO`, no default; fallback `setup-proposals-open.md` in `TEAM_REPORTS_DIR`) and are never applied without the owner's word; PROJECT guards become issues (project key `TEAM_LEARN_LABEL`, default `learn`), PROJECT rule changes wait in the project's `learn-proposals-open.md`. The learn step no longer edits rule files. Procedure: `learning/README.md`. The open proposals R1 to R18 and G1 to G11 were sorted into the two lists; the applied history is in `learning/applied.md`.
- **Rules for agents.** A root `CLAUDE.md` (not installed; `AGENTS.md` points to it) says that this repo is the source of truth, how to change and install a rule, what to do about drift and the install guard, what lives where, and what never enters the repo. `install.sh --apply` writes a generated `~/.claude/TEAM-SETUP.md` (version, repo commit, repo path, time; `--check` ignores it) and `core/rules/CLAUDE.md` points agents to it before they edit anything under `~/.claude`.
- **Owner learn commit ac10d1e (R19, R20),** applied on the live machine first: a batch over about 15 files is split by issue, and a staging red gets its own small fix PR at once.
- **Config trust (review of the split).** The checked-in project file is trusted less than the machine file: it wins only for the project keys (`TEAM_GH_REPO`, `TEAM_INTEGRATION_BRANCH`, `TEAM_NITS_ISSUE`, `TEAM_CLAIM_LABEL`, `TEAM_CLAIM_LABEL_CLOUD`, `TEAM_LEARN_LABEL`, `TEAM_RDB_DB_NAME`, `TEAM_JT_FIND_HINT`), fills in `TEAM_GATE_WORKTREE`, `TEAM_SHARED_INSTALL_WORKTREE` and `TEAM_RDB_LANES` only when the machine file and the environment have none, and is ignored for every other key (paths, commands, `TEAM_SETUP_ENV`, `TEAM_PROJECT_ENV`). Before this a branch could point a child script at a file that was then sourced as shell, or move the gate worktree and the shared install.
- **Claim labels have no default.** `backlog.sh`, `console.sh` and `issue-ledger.sh` stop when `TEAM_CLAIM_LABEL` (and for the first two `TEAM_CLAIM_LABEL_CLOUD`) is not set: with a wrong label claimed issues would show as free. The machine example now lists `TEAM_GH_REPO` as the merge guard fallback.
- **Rule changes in this version (not moves).** The learn step no longer applies SMALL proposals by itself: every SETUP proposal waits for the owner. A guard proposal becomes a low-priority issue in the project instead of a comment on the bug issue. New rules from learn B278 (R19, R20): count the files before building and split a batch over the cap by issue; a staging red gets its own small PR.
- **Install order.** Merge the project file `.claude/team-setup.env` and the overlay `.claude/team/` into the project integration branch, and pull them into the checkout the Master runs from, BEFORE `install.sh --apply` of this version: without them the stack rules are skipped and the scripts that need the claim labels stop. A project with only one of the two is half set up; the rule files tell the agent to stop and report it.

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
