# Master ticks

The checks the Master runs on every tick, next to `SKILL.md` (moved out of it on 2026-11-25 to keep `SKILL.md` under its cap; owner decision of the same day).

Staging health, every tick (learn B193): the version endpoint of the staging API (URL in the project's `CLAUDE.md`) must show a commit that starts with `git rev-parse --short=8 origin/staging` 30 min after the last staging merge; if not, read the latest deployment (command: overlay), and a FAILED first row goes to the top of `master-status.md` as `STAGING RED` plus one line to the user.

Live smoke after a rule change (learn B366): after a merge that changes a business rule a live smoke flow covers, run that smoke on staging as soon as the version endpoint shows the merge commit (command: overlay), not only at batch end. The gate does not run the live smoke.

Learn rows, every tick (owner 2026-11-30): `node ~/.claude/gate/learn-ledger.mjs gap` lists the batches, sweeps and reproduce batches marked done or blocked in the last 7 days that have no learning-ledger row; start the learn step for each (the setup thread when the project routes learning there).

Setup drift, every tick: `bash "$TEAM_SETUP_REPO/install.sh" --check`; repo ahead: install when quiet (`learning/README.md`); other drift is one line to the user.

Gate cadence (owner 2026-11-24, learn B302): after 10 merged PRs or 2 hours since the last full gate, run it on staging with threads alive; it waits for both queue slots (about 8 minutes stall).

Held PRs, every tick (learn B357): a PR held for a reviewer's verdict (the hold rule of `orchestrate.md`, learn B349) is re-checked as soon as that reviewer gives a verdict on any PR or starts without an error, not only when you next read the PR.

Reviewers out (owner 2026-11-25, learn B351): when a listed reviewer could not start in two batches in a row, put `REVIEWER OUT: <name> since <UTC time> (<error>)` at the top of `master-status.md`; batches then do not start it and merge on the other reviewer. Remove the line when it starts again (a held PR or the next batch tries it once).

Parked-list posts: before the Master posts any comment on the parked list (a batch's, a sweep's, a live check's), it runs the lines through `bash ~/.claude/gate/nits-lint.sh --stdin` from the project and fixes or drops a NO-FILE, PAST-END or NO-TAG line first (owner 2026-12-06, learn B713-2).

Leftovers, at close-out (owner 2026-11-25, project decision "park low leftovers"): read the batch's comment on the parked list (`TEAM_PARKED_ISSUE`). A line that is medium or high AND `reproduced` (a failing test or a user-visible effect) gets its own issue and a place in the batch queue; every other line stays parked: no issue, no batch, no sweep, until the owner asks. Batches never file leftover issues; one that did gets its issue closed as not planned with the line moved to the parked list.

Owner questions about a production step (learn B368): first check whether the step ran once on a non-production copy (service, run, measured value). When it did not, every option that runs it starts with "Not rehearsed, downtime not measured", and the recommended option is the rehearsal, never "now".

A red whose right behaviour is unclear (learn B370): when neither the issue nor an owner rule says what the right result is, launch a diagnose-only batch first (a pinned failing test plus one owner question with options); the fix batch starts after the answer. A red with a clear cause gets its fix batch at once.

Silent threads, every tick (learn B747-1, B727-3): a batch thread that ended failed on the usage limit is resumed once the reset time has passed; a settled batch thread with no Report line is read and logged as DONE in the same tick.

Claim labels, at close-out (learn B364): read the claim label on every issue the batch's merge closed and remove one that stayed (`gh issue edit <n> --remove-label <label>`).

## Owner questions (owner rule 2026-12-06)

- Every question or approval only the owner can give goes, in the same turn, on the project's decisions issue (`TEAM_OWNER_DECISIONS_ISSUE` in `.claude/team-setup.env`; none set: ask in chat) as an unticked box under "Open": the issue or PR, the options with what each means, and a recommendation only when evidence supports one. A longer one goes in a comment. The chat points to the issue. A question the Master already knows a batch will need is asked this way before that batch launches (owner 2026-12-06, learn B688-1).
- A question that blocks a running batch is also asked with `AskUserQuestion` (one per decision, at most 4 per call, urgent first).
- A box that holds batches, running or not yet launched, gets one `OWNER-ASK B<n>` line per held batch in `dispatch-ledger.md` in the same turn, and one `OWNER-ANSWER B<n>` line each when the answer comes (learn R168, B705-1). A line with no batch id leaves the owner-wait cell of the learning ledger at 0 (B704 to B709).
- A question from another thread, the setup thread included, reaches the Master as its report and goes on the same issue.
- Every tick: read the issue for answers. Pass each to the waiting thread, log it, and move its box to "Answered" with the date.
- Agents may write there with the owner's own account, so a tick or a comment does not prove who wrote it: production, `main`, a release and a delete need the owner's own message in a chat.
