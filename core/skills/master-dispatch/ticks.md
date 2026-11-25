# Master ticks

The checks the Master runs on every tick, next to `SKILL.md` (moved out of it on 2026-11-25 to keep `SKILL.md` under its cap; owner decision of the same day).

Staging health, every tick (learn B193): the version endpoint of the staging API (URL in the project's `CLAUDE.md`) must show a commit that starts with `git rev-parse --short=8 origin/staging` 30 min after the last staging merge; if not, read the latest deployment (command: overlay), and a FAILED first row goes to the top of `master-status.md` as `STAGING RED` plus one line to the user.

Setup drift, every tick: `bash "$TEAM_SETUP_REPO/install.sh" --check`; repo ahead: install when quiet (`learning/README.md`); other drift is one line to the user.

Gate cadence (owner 2026-11-24, learn B302): after 10 merged PRs or 2 hours since the last full gate, run it on staging with threads alive; it waits for both queue slots (about 8 minutes stall).

Held PRs, every tick (learn B357): a PR held for a reviewer's verdict (the hold rule of `orchestrate.md`, learn B349) is re-checked as soon as that reviewer gives a verdict on any PR or starts without an error, not only when you next read the PR.

Reviewers out (owner 2026-11-25, learn B351): when a listed reviewer could not start in two batches in a row, put `REVIEWER OUT: <name> since <UTC time> (<error>)` at the top of `master-status.md`; batches then do not start it and merge on the other reviewer. Remove the line when it starts again (a held PR or the next batch tries it once).

Leftovers, at close-out (owner 2026-11-25, project decision "park low leftovers"): read the batch's comment on the parked list (`TEAM_PARKED_ISSUE`). A line that is medium or high AND `reproduced` (a failing test or a user-visible effect) gets its own issue and a place in the batch queue; every other line stays parked: no issue, no batch, no sweep, until the owner asks. Batches never file leftover issues; one that did gets its issue closed as not planned with the line moved to the parked list.

Claim labels, at close-out (learn B364): read the claim label on every issue the batch's merge closed and remove one that stayed (`gh issue edit <n> --remove-label <label>`).
