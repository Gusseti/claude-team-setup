# Verification gate

One persistent worktree (`$TEAM_REPO/.claude/worktrees/<TEAM_GATE_WORKTREE>`) where all ready branches are merged
into `origin/staging` and checked once, instead of every builder running the heavy checks on its own.

## One-time setup (PowerShell; never delete a junction recursively)
```powershell
cd $TEAM_REPO
git fetch -q origin
git worktree add --detach .claude\worktrees\<TEAM_GATE_WORKTREE> origin/staging
foreach ($p in 'server','client','admin','tests') {
  New-Item -ItemType Junction -Path ".claude\worktrees\<TEAM_GATE_WORKTREE>\$p\node_modules" -Target ".claude\worktrees\<TEAM_SHARED_INSTALL_WORKTREE>\$p\node_modules"
}
New-Item -ItemType Junction -Path ".claude\worktrees\<TEAM_GATE_WORKTREE>\node_modules" -Target "node_modules"   # only if the repo root has one
```
(<TEAM_SHARED_INSTALL_WORKTREE> holds the current Express 5 / TS 6 install. If a package has no node_modules there, run `npm ci` in that package of <TEAM_GATE_WORKTREE> instead.
Prisma client: the first jest run may need `npx prisma generate` in `server`, a code-generation step, not a database call.)

## Use
```bash
bash ~/.claude/gate/gate.sh prepare feat/a fix/b      # merges, or reports MERGE-CONFLICT with files
bash ~/.claude/gate/gate.sh jest                      # lane A, Haiku `check` agent 1
bash ~/.claude/gate/gate.sh build                     # lane B, Haiku `check` agent 2 (runs at the same time)
```
Both lanes print a compact `PASS` / `FAIL` list. A red result goes back to the owning builder with the failing items.
To attribute a failure to a branch: run `prepare` with only that branch and rerun the failing lane.
Keep the worktree and the jest cache (`%TEMP%\jest-cache-gate`) between runs: warm cache saves about a minute per run.

## One command for a batch
```bash
bash ~/.claude/gate/gate.sh prepare feat/a fix/b
bash ~/.claude/gate/gate.sh all     # run with run_in_background; build lane in parallel with full jest shard 1/2 then 2/2; one summary, ends with GATE PASS or GATE FAIL
```
No agent is needed: read the last lines of the output file when the single notification arrives. On FAIL the summary lists the failing suites and test names; known flake: rate-limit/api-v1-edge-and-parser-select (rerun alone).

## Builder worktrees
`bash ~/.claude/gate/new-worktree.sh <name> <branch> [base]` creates the worktree and the node_modules junctions before a builder is dispatched, and refuses an existing name. Never remove a worktree with git worktree remove (it follows the junctions).

Self-check of `clean-worktrees.ps1`: `node ~/.claude/gate/clean-worktrees.selftest.js` (Windows only; a throwaway repository with a free, a locked, a held and a dirty worktree).

## Real-DB test lanes (2026-11-12)
Example configs and start scripts for the lanes, with setup notes: `config/test-lanes/` in the claude-team-setup repository.
`rdb-lock.sh` now has two lanes, so two real-database jest runs can go at once:
- lane A: MySQL 127.0.0.1:3308 + Redis 127.0.0.1:6380 (`TEAM_RDB_START_DB`, `TEAM_RDB_START_REDIS`)
- lane B: MySQL 127.0.0.1:3309 + Redis 127.0.0.1:6381 (`sh /d/Workspace/mysql-test-b/start-testdb-b.sh`, `sh /d/Workspace/redis-test/start-redis-b.sh`; data in `D:/Workspace/mysql-test-b/data`, reset by deleting it and running mysqld `--initialize-insecure` with `D:/Workspace/mysql-test-b/my.ini`)
A run takes lane A if free, else lane B if both of its servers answer, else waits. On lane B the script rewrites `TEST_DATABASE_URL` (port 3308 -> 3309, database name kept) and `TEST_REDIS_URL` (6381). Callers keep passing the lane A URLs. `RDB_LANES=1` forces lane A only. Files: `rdb-lock.sh` is a forwarder (its bytes after the old wait loop are kept at their old offset on purpose, so runs that were already waiting in the old script keep working), `rdb-lock-lanes2.sh` is the real script (guarded takeover of stale locks); `gate.sh` does not use the lock and keeps lane A. Backup of the old script: `rdb-lock.sh.bak-2026-11-12`.

## Machine-wide queue (owner rule 2026-11-17)

`slots.sh` holds one queue for all heavy work on this PC, in `$TMPDIR/jt-slots`:
- 2 slots. `jt.sh` and `heavy.sh <command>` (next build, full tsc, whole-package lint) each take one.
- Jest gets 2 workers, or 4 when no other slot is busy, CPU is under 40 % and at least 8 GB RAM is free. A caller-set `--maxWorkers`/`-w`/`--runInBand` wins.
- `gate.sh` (jest, full-jest, build, scoped-jest, auto, all) creates `excl`: new takers wait, the gate waits until both slots drain, then runs alone. Its own lanes inherit `GATE_EXCL_HELD=1` and take nothing.
- Lock order is always slot first, `rdb-lock.sh` second, so a queued run cannot deadlock with the gate.
- A dead holder's slot is reaped after its pid is gone (6 s grace). Clear a stuck queue with `rm -rf "$TMPDIR/jt-slots"` only when no test runs.
- `rdb-lock.sh` takes a slot too (no-op inside jt.sh/gate.sh). The PreToolUse hook `~/.claude/hooks/test-queue-wrap.js` rewrites raw `npx jest`/`next build`/`tsc`/`eslint`/`npm test|typecheck|build|lint` Bash commands into `heavy.sh` (jest gets `--maxWorkers=${JT_WORKERS:-2}`); other commands go to the RTK hook. PowerShell-tool commands are not wrapped.
Backups of the pre-queue scripts: `rdb-lock.sh.bak-2026-11-17`, `jt.sh.bak-2026-11-17`, `gate.sh.bak-2026-11-17`.

## Master tools (built 2026-11-24 from the open learn proposals)

- `regen-prisma-clients.sh [--check] [<token>...]`: both shared Prisma clients (main checkout and `<TEAM_SHARED_INSTALL_WORKTREE>`) against `origin/staging`. `--check` is read-only and compares the `schema.prisma` copy Prisma writes next to each client. The real run takes the whole queue (`slot_excl`), generates from a temp copy of the staging schema with a dummy `DATABASE_URL` (no database call), then checks again. Does nothing when both are current. Master only, never from an unmerged branch. The generate step itself is unproven until the next migration merge (the check and the no-op path are tested).
- `clean-worktrees.sh [--apply] [--unmerged] [<name>...]` (owner decision 223, learn R195): every removal now also deletes the worktree's local branch and prints `(local branch <b> deleted, was <sha>)`. `--unmerged` removes the NAMED worktrees even when unmerged or dirty (it prints how many tracked changes it discards and the head): it refuses without names and for the shared-install or gate worktree, and keeps the locked, held, rename-first and junction-unlink steps. Save what matters before you run it.
- `own-prisma-client.sh [--check]` (owner 2026-11-27, learn R189): from inside a batch worktree whose branch changes the Prisma schema. Once, it swaps the `server/node_modules` junction for a real folder of junctions into the shared install, with its own copy of `@prisma/client`, and writes the marker `.own-prisma-client`; every run then generates the client from the worktree's schema with a dummy `DATABASE_URL` and checks that the shared client did not change. About 100 MB per worktree; `clean-worktrees` unlinks the inner junctions (marker file) before it deletes the worktree. Refuses the main checkout, the shared-install and the gate worktree.
- `check-receipt.sh [--dry-run] <pr> '<command>' ...`: runs the one combined check of a PR from its worktree and posts the receipt `Check: PASS (head <sha>)` with one line per command. The caller names the commands (`jt.sh`, `heavy.sh`); the script only proves on which commit they ran. It refuses, and runs nothing, when a tracked file is modified or HEAD is not the PR head; a failed command, or a check that changed a tracked file, posts nothing. Fail fast (owner 2026-11-27, learn R190): every command that is not `jt.sh --rdb` runs first, the real-DB set only when they all passed, and nothing more starts after the first red. Exit 0 pass, 1 a command failed, 2 refused.
- `TESTDECK_NO_CACHE=1 bash ~/.claude/gate/jt.sh ...`: a run that proves a failure (the red run before a fix, a planted break, the rerun after the fix) sets it, so the answer is never a stored result of an earlier identical call. An identical no-cache run that is still in progress is joined (learn G44): the second caller waits for it and prints `jt: (joined an identical run)`, so a proof asked for twice runs once.
- `jt.sh [--rdb] --files-from <file>` (learn R109): the test files come from a file, one path per line (relative to the directory of the test config, or absolute; empty lines and lines that start with `#` are skipped). For a list that does not fit on one command line (one batch named 697 related test files). The runner gets a filter module (`jt-filter.js`) instead of file arguments; a listed file that did not run (no such file, or not a test of the config) turns the run red and is named.
- `jt.sh` and a jest that does not exit (learn G47): a test that leaves a handle open (a timer, a socket, a server) keeps jest alive after it wrote its result ("Jest did not exit one second after the test run has completed"); one such run held a real-database lane and a queue slot for 14 minutes. `jt.sh` stops jest and its child processes `JT_EXIT_WAIT` seconds (default 30) after the result file exists, keeps the run's own result and exit code, and prints `jt: jest did not exit after the run ...`. Warn mode: the run is not turned red; the line is the flag (it ends with the path of the raw log), and the leak still has to be closed in the test. With `--detectOpenHandles` the summary shows the first 20 lines of jest's open-handle report under `jt: open handles reported by jest:`, so the handle can be named without the raw log.
- `jt.sh ... -t <name>` (learn R23): `-t` is a regular expression on the full test name (describe blocks plus the test name). A name with `( ) [ ]` matches no test unless each is written with a backslash; jest then skips every test and exits 0. `jt.sh` turns such a run red and prints the reason.
- `late-log.sh <jest log>` (learn G32): exits 1 and prints the place when the log holds jest's line "Cannot log after tests are done" (a test left work running past its end; jest keeps such a run green). `jt.sh` calls it after every run and turns a green run red; the `jest`, `full-jest` and `scoped-jest` lanes of `gate.sh` fail on it too.
- `nits-lint.sh [--stdin] [--pr <number> | --base <ref>]`: read-only check of the open lines of the rolling nits issue (`TEAM_NITS_ISSUE`), run from the project after a fetch, before a brief is written from them. Prints `NO-TAG` (no `[reason: ...]` tag), `NO-FILE` (the cited path is not on the integration branch) or `PAST-END` (the cited line is past the end of the file); exit 1 when it printed any. `--stdin` checks a comment before it is posted. It does not check that a tag is the right one. With `--pr` (changed files from `gh pr diff --name-only`) or `--base` (`git diff --name-only <ref>...HEAD`) it also prints `IN-DIFF ... in-diff: fix it in this PR` for every open line whose path the PR changes and exits 1 (learn R192): run it on a batch's parked-list comment before it is posted. A line tagged `[reason: risky ...]` or `[reason: big]` prints `IN-DIFF-TAGGED <tag> ...` instead and does not fail (learn R193).
- `issue-lint.sh <issue>... | --stdin | --template` (owner 2026-11-24): an issue states `## Goal` and `## Expected results` with numbered lines `E1. <input or state> -> <expected outcome>`, so the builder, the tests and the reviewer check the same list. A result that says a behaviour stays as it is is written `E<n> (regression guard). ... -> ...` (learn R122). It prints `NO-GOAL`, `NO-RESULTS`, `NO-OUTCOME E<n>` (no `->`), `DUP E<n>` or `TEMPLATE`; an issue with no code change of its own carries `No-results: <reason>`. `--stdin` checks a body before it is filed, the numbers check issues before a claim, `--template` prints the sections. The machine key `TEAM_ISSUE_LINT` says what a problem does: `warn` (the default, exit 0), `block` (exit 1) or `off`. Every answer for a numbered issue is one line (`PASS`, `WAIVED`, `WARN` or `REFUSE`) in `issue-lint.log` in the reports folder. It checks the shape, not that a result is the right one.
- `gate.sh full-jest` (learn G38): the real-database harness step (`jest.harness.config.js`) now runs after a red main run too, and the lane prints `PASS: real-db harness tests` or `FAIL: real-db harness tests`. Before, a harness red stayed hidden behind any other red.
- `rdb-lock.sh` and lanes that are down (learn G48): a run that has to wait for a lane now prints one more line, `rdb-lock: not in use, its MySQL <version> or its Redis does not answer: lane C (MySQL :<port>, Redis :<port>), ...`. Before, a configured lane whose servers did not answer was skipped without a word (after a reboot only lane A ran for 34 hours). The script starts nothing; start the lane and waiting runs take it.
- `gate.sh warm`: builds or checks the gate's real-DB template alone on lane A (19 s when current). `full-jest` and `scoped-jest` now do the same before the workers start (`warm_template`; `GATE_NO_WARM=1` skips it): the main jest config builds no template in its global setup, so the first worker used to build it while the others waited on a 120 s lock.
- `freeze.sh on [minutes] <reason> | off | status`: release freeze. While it is on, `jt.sh`, `heavy.sh` and `rdb-lock.sh` refuse new runs outside the gate with exit 4 (the check sits in `slot_take` in `slots.sh`). Default 120 minutes, at most 480; it ends by itself, so a forgotten freeze cannot block work for ever. `FREEZE_OK=1` overrides. The gate is never frozen; runs already started are not stopped.
- `learn-metrics.mjs`: new fields `ratchetLaneRuns` and `ratchetLaneMin` (jest runs naming the `meta` or `scripts` folder or a golden, error-mapping or characterization file; an upper bound because mixed runs count whole). First numbers: B272 8 runs 13 min, B269 9 runs 5 min, B273 2 runs under 1 min, S20 1 run 1 min.
- Release preflight: in the repo, not here (`scripts/release.mjs` runs `server/scripts/migration-preflight.js` and `--write` refuses on an unjudged REVIEW; PR #3036).
Backups: `slots.sh.bak-2026-11-24`, `gate.sh.bak-2026-11-24`, `learn-metrics.mjs.bak-2026-11-24`.

### Merge guard (learn proposal G9, 2026-11-24)

`~/.claude/hooks/merge-guard.js` is a PreToolUse hook (Bash and the T3 tool `pull_request_merge`). It refuses a PR merge in the guarded repository (`MERGE_GUARD_REPOS`, else `TEAM_GH_REPO` from the project file `<project root>/.claude/team-setup.env` of the directory the hook runs in, the machine file `~/.claude/gate/team-setup.env`, or the environment, in that order) unless a review verdict comment approves the PR head. A clean merge of the base branch on top of an approved commit passes; a commit with changes of its own needs a delta review. A PR that needs no review passes with the comment `No-review (head <sha>): <reason>`. Check a PR by hand: `node ~/.claude/hooks/merge-guard.js --check <n> <owner/repo>`. Self-check: `node ~/.claude/hooks/merge-guard.selftest.js`.

Check receipt (2026-11-24): the guard asks the same question for the combined check. A head is covered by a `Check: PASS (head <sha>)` comment of `check-receipt.sh` that names it, by a receipt of an older commit when the head adds only merges of the base, or by the waiver `No-check (head <sha>): <reason>`. The machine key `TEAM_MERGE_GUARD_CHECK` says what a missing receipt does: `block` (the default, owner 2026-11-26: the merge is refused), `warn` (the merge passes and the orchestrator gets one line) or `off`. A receipt with a related-tests `WARN` line ran fewer related test files than the guard names and does not count unless `TEAM_RELATED_TESTS_MODE` is `warn` or `off`; a `CAPPED` line (the guard exited 3, over the shared file cap) states why and counts. Every answer is one line (`PASS`, `WARN` or `REFUSE`) in `merge-guard-check.log` in the project's reports folder; `--check` prints it as a second line.

Latest verdict per reviewer (learn G16, 2026-11-24): the first question passes on any approving verdict on the head, so a PR could merge while another reviewer's last verdict still asked for changes. With the machine key `TEAM_REVIEWERS` (comma list of the names the verdict comments use, for example `"Opus,Terra"`) every listed reviewer that has a verdict on the PR needs its latest verdict to approve the head, or a commit the head only merges the base onto. A verdict comment belongs to the listed name that comes first in its text; a comment that holds both an approve and a request for changes counts as a request for changes; a reviewer without a verdict on the PR is not asked for one. The exception names the head: the waiver `No-review (head <sha>): <reason>`, or `Ruling (head <sha>): <reason>` for the fix-loop exception of `orchestrate.md` step 6. The machine key `TEAM_MERGE_GUARD_REVIEWERS` is the mode: `warn` (the default), `block` or `off`; each answer is one line with the word `reviewers:` in `merge-guard-check.log`. Without `TEAM_REVIEWERS` the question is not asked. Not covered: a reviewer that must have a verdict on every PR.

`~/.claude/hooks/delivery-check.js` is a PostToolUse hook on the `Agent` tool. For a report that names `BRANCH:` and `HEAD:` it checks that the branch is at that commit, that the commit is pushed and that the branch's worktree has no modified tracked file; a mismatch adds one `delivery-check:` line to the orchestrator's context. It never blocks. Self-check: `node ~/.claude/hooks/delivery-check.selftest.js`. The source of record is the claude-team-setup repository (`hooks/`).

### Config and platform notes

- Every script reads its keys through `config.sh` (bash) or `config.mjs` (node): project file `<project root>/.claude/team-setup.env` (only its project keys; the worktree names and lanes only when nothing else sets them; see `config.sh`), then the machine file `~/.claude/gate/team-setup.env`, then the environment, then the default. `clean-worktrees.ps1` run directly (not through `clean-worktrees.sh`, which exports the keys) has its own small parser of the machine file: keep the `TEAM_*` values in it plain (no `$`).
- `slot_workers` in `slots.sh` reads free RAM from `/proc/meminfo` and CPU load from `powershell.exe`; where either is missing (macOS has no `/proc`, Linux has no PowerShell) a run gets 2 jest workers. Set `TD_WORKERS` to override.
