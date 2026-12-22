# Master ticks

The checks the Master runs on every tick, next to `SKILL.md`.

Staging health, every tick: the version endpoint of the staging API (URL in the project's `CLAUDE.md`) must show a commit that starts with `git rev-parse --short=8 origin/staging` 30 min after the last staging merge; if not, read the latest deployment (command: overlay), and a FAILED first row goes to the top of `master-status.md` as `STAGING RED` plus one line to the user.

Live smoke after a rule change: after a merge that changes a business rule a live smoke flow covers, run that smoke on staging as soon as the version endpoint shows the merge commit (command: overlay), not only at batch end. The gate does not run the live smoke.

Setup drift, every tick: `bash "$TEAM_SETUP_REPO/install.sh" --check`; repo ahead: install at the next quiet moment (no batch thread running, no test-queue slot held, no run waiting) with `bash install.sh --apply`, after which `--check` prints `0 file(s) differ`; a set of only `.md` files is installed at any time except during a freeze; a gate script whose change only adds (every old call works as before) may go in as soon as no slot is held, with `--only gate`, also while batches run; the installer refuses the rest while a slot is held, and `--force` needs the owner's word. Other drift is one line to the user.

Core set on staging, twice a day (owner): a scheduled task runs `node scripts/core-set.mjs` on `origin/staging` and skips a run when no server code changed since the last green one. The Master owns a red: it gets a fix batch the same day. Two real finds within two weeks: put the core set back into the PR check for those areas and tell the owner.

Main checkout drift, every tick: a thread that starts in the project root (the Master, every batch orchestrator) loads `CLAUDE.md` and `.claude/team/*.md` from the main checkout, not from the remote. After a fetch, when the main checkout sits on the integration branch and `git rev-list --count HEAD..origin/<integration branch>` is not 0, fast-forward it under the condition of `briefs.md` ("Main checkout": modified tracked files are no reason to skip it, as long as no incoming commit touches one of them). When it cannot be fast-forwarded (an incoming commit touches a modified file, or the checkout sits on another branch), put `RULES STALE: main checkout <n> commits behind (<why>)` at the top of `master-status.md` plus one line to the user.

Held PRs, every tick: a PR held for a reviewer's verdict (the hold rule of `~/.claude/orchestrate/reviews.md`) is re-checked as soon as that reviewer gives a verdict on any PR or starts without an error, not only when you next read the PR.

Leftovers, at close-out (owner): check each `BUG:` line of the report on `origin/<integration branch>`. One that holds gets an issue and a place in the batch queue; any other is dropped. Nothing else is kept.

Owner questions about a production step: first check whether the step ran once on a non-production copy (service, run, measured value). When it did not, every option that runs it starts with "Not rehearsed, downtime not measured", and the recommended option is the rehearsal, never "now".

A red whose right behaviour is unclear: when neither the issue nor an owner rule says what the right result is, launch a diagnose-only batch first (a pinned failing test plus one owner question with options); the fix batch starts after the answer. A red with a clear cause gets its fix batch at once.

Silent threads, every tick: a batch thread that ended failed on the usage limit is resumed once the reset time has passed; a settled batch thread with no Report line is read and logged as DONE in the same tick.

Claim labels, at close-out: read the claim label on every issue the batch's merge closed and remove one that stayed (`gh issue edit <n> --remove-label <label>`).

## Owner questions (owner)

- Every question or approval only the owner can give goes, in the same turn, on the project's decisions issue (`TEAM_OWNER_DECISIONS_ISSUE` in `.claude/team-setup.env`; none set: ask in chat) as an unticked box under "Open": the issue or PR, the options with what each means, and a recommendation only when evidence supports one. A longer one goes in a comment. The chat points to the issue. A question the Master already knows a batch will need is asked this way before that batch launches (owner).
- A question that blocks a running batch is also asked with `AskUserQuestion` (one per decision, at most 4 per call, urgent first).
- A box that holds batches, running or not yet launched, gets one `OWNER-ASK B<n>` line per held batch in `dispatch-ledger.md` in the same turn, and one `OWNER-ANSWER B<n>` line each when the answer comes.
- A question from another thread reaches the Master as its report and goes on the same issue.
- Every tick: read the issue for answers. Pass each to the waiting thread, log it, and move its box to "Answered" with the date.
- Agents may write there with the owner's own account, so a tick or a comment does not prove who wrote it: a production action, a push to `main`, a release and a delete of production or customer data need the owner's own message in a chat (owner). The deletes the rules already order (a merged worktree through `clean-worktrees.sh`, a disposable test company at close, a batch's own live-check records) do not.
