# Learning: how the setup improves itself

After every finished batch the Master runs a learn step (`core/skills/master-dispatch/learn.md`). It scores the batch, looks for work that took an expensive path, and files proposals. The learn step itself never changes a rule file. A SETUP proposal that is sure is applied by the setup thread without asking; one that is not sure waits for the weekly review, where the owner decides (owner rule 2026-11-24: "implement this automatically; if unsure we take it on the weekly").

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

- **SETUP:** append ONE line to the queue `learn-queue.md` in `TEAM_REPORTS_DIR` (owner rule 2026-12-07; one bullet `- <date> <batch id>-<n> <target>: <proposal> (view: <view>)`). The learn step never applies it and the Master sends nothing to the setup thread: the weekly setup run (below) turns each queue line into a row of `learning/proposals-open.md` with that id.
- **PROJECT guard:** return a `GUARD: #<bug> - <test or check> in <area>` line. The learn agent never touches issues. The Master files each one as a normal low-priority issue in the project's tracker without asking: label `TEAM_LEARN_LABEL` (project key, default `learn`), and it searches for an open issue with the same title first.
- **PROJECT rule change:** append a row to `learn-proposals-open.md` in `TEAM_REPORTS_DIR`. It waits for the owner.

## Applying a SETUP proposal (automatic for a sure row; owner rule 2026-11-24)

**Who, and when (owner rule 2026-12-07).** The setup run: once a week, after the Monday review, in a fresh thread that starts from a handoff file (the last `<date>-setup-handoff*.md` in the reports folder is the template); its thread id is the machine key `TEAM_SETUP_THREAD`. It works the queue `learn-queue.md` (appends each line as a row, then applies the sure ones) and the owner's answers on the weekly rows. Only a setup fault that blocks every batch is sent to the setup thread at once. Each weekly change is judged afterwards by cost per merged PR and escapes per PR, split by review path (`learn.md`, weekly review step 2b); a change that raised either for 2 weeks gets a revert row.

**Sure or weekly.** A row is sure, and is applied without asking, when all of this holds:

- it is SMALL in the learn step's sense (wording, a waste rule, a time box, a proof-suite hint, a self-check point), or a script or guard change with a selftest check that fails without it;
- it names the batch and the number or case behind it, and the setup thread can see that the cause is the one the row names;
- it fits the size caps (`orchestrate.md` at most 45056 bytes, `SKILL.md` at most 20480, `builder-self-check.md` at most 16384), if need be by shortening another line;
- it is not in a BIG area (review tiers, merge rules, safety, production, migrations, secrets, worktree or database rules, the load cap, deleting any rule);
- it does not reverse or weaken an owner decision, and it does not switch a guard from `warn` to `block`.

Any other row is a weekly row: the setup thread writes `Weekly: <the question, with the recommended answer>` into its last cell and leaves the rest of the row alone. Also weekly: a cause that is not proven, two rows that contradict each other, a design with more than one sensible shape. When in doubt, weekly. A question that is not a row goes to the section "Questions for the weekly review" at the top of `learning/proposals-open.md`.

**Steps for a sure row.**

1. Edit the file in this repository. A line that would cross a size cap replaces or shortens another one. A rule the Master needs only when it writes a brief goes to `core/skills/master-dispatch/briefs.md`, which has no cap.
2. A new machine-wide check that can turn a green run red (a log scan, a stricter exit code) ships in warn mode first, or only after one full run of the project suites under it is clean (learn R119): the selftest of this repository does not run a project's suites.
3. Add a line to `CHANGELOG.md` (under the unreleased or next version); name every behaviour change.
4. Run `bash scripts/check-no-secrets.sh`, `bash scripts/check-generic.sh` and `bash scripts/selftest.sh`.
5. Commit with a subject that starts `learn(<id>):`, for example `learn(R22): ...`. One proposal per commit.
6. Push, then move the row from `learning/proposals-open.md` to `learning/applied.md` with the commit hash (a second small commit).
7. Tell the Master the tested commit and what changes for batches. The Master installs it at the next quiet moment (no batch or sweep thread running, no test-queue slot held, no run waiting): `bash install.sh --apply`, then `bash install.sh --check` prints `0 file(s) differ`. The installer refuses while a slot is held or a freeze is on; never `--force` without the owner's word.

The owner sees every applied row afterwards: the commit, the CHANGELOG line and the weekly review, which lists the rows applied since the week before. An applied row the owner does not want is reverted by a commit `learn(<id>): revert ...` and moves to the "Rejected" section of `learning/applied.md` with the date and the reason, as does a weekly row the owner rejects.

Compaction of 2026-12-06 (owner order, Master): the commit that shortened `orchestrate.md`, `SKILL.md` and `builder-self-check.md` cut the story after the id of nine learn tags (S19, B278, B525, B508, B513, B518, B516, B532 and B189), so `git log -S '(learn <id>)'` dates those tags to the compaction commit. Their real age is the commit that first added the id (search `git log -S '<id>'`).
## The weekly review

The weekly review (`learn.md`, "Weekly review") reads both lists: the open SETUP rows, the open PROJECT rules and the guard issues filed since the week before. It lists the rows applied since the week before and what is still open, oldest first, and puts every `Weekly:` row and question to the owner, each with its recommended answer, next to at most three BIG choices. The owner's answers go to the setup thread, which applies or rejects those rows.
