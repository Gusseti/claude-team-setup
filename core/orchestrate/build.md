# Orchestrate: schema work, worktrees, delivery check, tests first

Read this file before you create the first worktree.

## Schema work (owner)

- `~/.claude/orchestrate/schema-work.md` holds the rules; the brief names it (Sonnet; Opus when it destroys data). The agent reports a census, a rolling-deploy verdict and a data-check SQL file. The Master runs that SQL on staging in two halves: the checks of old data before the merge, the checks of a new column after the staging deploy. Both results are recorded on the PR.
- **Own client.** After each commit that changes the Prisma schema, run `bash ~/.claude/gate/own-prisma-client.sh` in the batch worktree. It gives that worktree its own generated client and never writes the shared install; then run real-DB tests from that worktree as usual (`--check` says whether the client matches the schema). The Master regenerates the shared clients after the merge.
- A brief that stops writing or drops a column lists every read path (write and restore responses, scan and list payloads, exports, webhooks); the builder fixes each before the review.
- An issue that removes a writer, column or fallback is ready only when the release that adds its reader is live on production.

## Worktrees

- Create each builder worktree BEFORE dispatching: `bash ~/.claude/gate/new-worktree.sh <name> <branch> [base]` (node_modules junctions; it refuses an existing name). One live builder per worktree; a second builder waits for the first to report. Builders never create or remove worktrees.
- A batch may use one named baseline worktree for a before-timing or snapshot baseline, made the same way, named in its report and removed at merge.
- After each merged batch and at run end: copy the worktree's `jt-runs.log` to the reports folder, then `bash ~/.claude/gate/clean-worktrees.sh --apply <names>` (a dry run without `--apply`). It also deletes the local branch. A run is not done while merged worktrees remain. An unmerged worktree goes only by name, `--unmerged <name>...`, after its changes are saved.
- Never `git worktree remove` and never delete a `node_modules` folder: it follows the junction and wipes the shared install (the hook `worktree-guard.js` refuses both). Unlink junctions before merging a PR; no `--delete-branch`.
- GitHub may delete the head branch on merge, so never push to a branch after its merge: follow-up work goes on a new branch.
- Nobody runs `git stash/checkout/restore/reset/clean` in a builder's tree.

## Delivery check after every builder report (owner)

`git -C <worktree> status --short | grep -v '^??'` is empty and `git rev-parse HEAD` equals `git rev-parse origin/<branch>`; if not, have the builder push now (the hook `delivery-check.js` adds a `delivery-check:` line when it fails). Open the PR (a draft is fine) as soon as the first commit is pushed, so a usage limit or crash never strands finished work. Before a merge, check that the PR head SHA is the commit you checked.

## Test queue

The test broker (Testdeck) starts a heavy job while its cores and RAM fit, at most 12 at once. The worker count follows the PC while the run goes, so a small start is no reason to stop and start again. `--maxWorkers` switches that off: do not pass it. A real-database run gets at most 8 workers. Without the broker the file queue runs at most 2 jobs with 2 to 8 workers. `gate.sh` takes the whole PC and waits until every other job is done.

## Tests first in a critical batch (owner)

When the batch touches a critical area (the list in `review.md` plus the project overlay's), start ONE agent for the tests FIRST, with only the issue and its numbered E lines and no builder code yet. It writes one failing test per E line, and the red run (`jt-runlog`) is the proof that the tests came before the source. The builder then makes those tests pass and does not rewrite them: a needed change of a test goes back through you, to an agent that did not write the source. Outside a critical area the builder writes its own E-line tests first. How it works: "Tests first in a critical batch" in `builder-rules.md`.

The batch thread, as orchestrator, posts its leftover E lines on the owning issue (`tracker.md`).
