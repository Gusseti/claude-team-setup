# Learning: how the setup improves itself

After every finished batch the Master runs a learn step (`core/skills/master-dispatch/learn.md`). It scores the batch, looks for work that took an expensive path, and files proposals. A weekly review checks the results and reads the open lists. Nothing the learn step finds changes a rule file by itself.

## Two kinds of proposal

- **SETUP:** a change to this repository: the rule files (`orchestrate.md`, `SKILL.md`, `learn.md`, the agents, the house rules), the gate scripts, the hooks, the installer.
- **PROJECT:** a change to the project the batch worked on: its code, tests, docs, its overlay (`.claude/team/*.md`) or its `CLAUDE.md`.

If the kind is unclear, the learn step files it as SETUP and marks it "kind unclear". The owner moves it.

## Where each kind lives

| Kind | List | Tracked in |
|---|---|---|
| SETUP | `learning/proposals-open.md` (open rows) and `learning/applied.md` (applied rows, with the commit) in this repository | git, here |
| PROJECT guard (a test or check that would catch the mistake by itself) | a low-priority issue in the project's tracker | the project |
| PROJECT rule change (overlay or project `CLAUDE.md`) | `learn-proposals-open.md` in the project's reports folder (`TEAM_REPORTS_DIR`), which holds only what is not an issue yet | local to the machine |
| Run ledgers (`learning-ledger.md`, `nit-ledger.md`, `dispatch-ledger.md`) | `TEAM_REPORTS_DIR` of each project | local, per project, append only |

The learn step finds this repository's checkout through the machine key `TEAM_SETUP_REPO` (in `~/.claude/gate/team-setup.env`; no default). When it is unset the learn step appends SETUP rows to `setup-proposals-open.md` in `TEAM_REPORTS_DIR` instead and says so in its report; the owner copies them over later.

## Row shape

Rules: `| id | from | target | proposal | view |` (`from` is the batch or sweep that found it, `target` the file or script it changes, `proposal` carries the number that motivates it, `view` is the Master's view: Apply, Check wording first, Owner decides, ...). Guards: `| id | from | guard |`. Ids are `R<n>` for rules and `G<n>` for guards; take the next free number across `proposals-open.md`, `applied.md` and the project's list. Append a row; never rewrite the file.

## What the learn step does with a proposal

- **SETUP:** append a row to `learning/proposals-open.md` (or the local fallback). Never apply it.
- **PROJECT guard:** return a `GUARD: #<bug> - <test or check> in <area>` line. The learn agent never touches issues. The Master files each one as a normal low-priority issue in the project's tracker without asking: label `TEAM_LEARN_LABEL` (project key, default `learn`), and it searches for an open issue with the same title first.
- **PROJECT rule change:** append a row to `learn-proposals-open.md` in `TEAM_REPORTS_DIR`. It waits for the owner.

## Applying a SETUP proposal (only on the owner's word)

1. The owner says yes to the row (or to the batch of rows). Without that word nothing below happens.
2. Edit the file in this repository. `orchestrate.md` must stay at most 32768 bytes and `SKILL.md` at most 16384; a line that would cross the cap replaces or shortens another one. A rule the Master needs only when it writes a brief goes to `core/skills/master-dispatch/briefs.md`, which has no cap.
3. Add a line to `CHANGELOG.md` (under the unreleased or next version).
4. Run `bash scripts/check-no-secrets.sh`, `bash scripts/check-generic.sh` and `bash scripts/selftest.sh`.
5. Commit with a subject that starts `learn(<id>):`, for example `learn(R22): ...`. One proposal per commit.
6. Move the row from `learning/proposals-open.md` to `learning/applied.md` and add the commit hash (a second small commit, or the next proposal's commit).
7. Install: `bash install.sh` (dry run), then `bash install.sh --apply` (refused while a test-queue slot is held or a freeze is on; do not use `--force` without the owner's word).

A proposal the owner rejects moves to the "Rejected" section of `learning/applied.md` with the date and the reason.

## The weekly review

The weekly review (`learn.md`, "Weekly review") reads both lists: the open SETUP rows, the open PROJECT rules and the guard issues filed since the week before. It lists what is still open, oldest first, and puts at most three BIG choices to the owner.
