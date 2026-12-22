# Orchestrate: the checks of a PR

Read this file before you start the check (`~/.claude/commands/orchestrate.md`, Workflow steps 3 to 5).

## Order

1. **Each builder** runs only the test files it wrote or changed, once, before it commits. A changed browser spec (`*.pw.ts`) runs through the overlay's e2e command before the commit, or the report names it `not run` with the reason.
2. **All at once (owner).** When every builder of the PR has committed and pushed and the PR body is final, start in ONE turn, in the background:
   - the review (path R), or read your own diff and post the waiver (path S);
   - the full check: `bash ~/.claude/gate/check-receipt.sh --all <PR> '<command>' ...`, from the type checks to the related tests. `--all` starts every command at once and stops at no red, so one call names every red;
   - the live check of a PR that changes a screen, in a worktree of its own (`ui.md`).

   Before it, merge the integration branch into yours and push, so another batch that merged a file you also change does not cost a second full check. Then run `node ~/.claude/gate/diff-guard.mjs --pr <n>` in the worktree (seconds) and name in the PR body what it lists: a refusal after the test run costs the whole run.
3. **Wait for all of them.** The review findings, the reds and the defects of the live check go into the one fix round together (`finish.md`).
4. **Landing.** `land.sh` with the same commands. Verdict fine and check green on that head: every command is kept and the PR merges at once. After a fix round the head is new, so the full check runs on it. No PR merges without a full receipt on its head, except as "After a new commit" and the `No-check` comment below allow.

Never start a second full check on a head while one still runs, and never rerun an unchanged command to see it pass again.

## What the full check runs

Every PR, critical ones too, gets this light list and nothing wider; the release gate runs everything (owner). The commands are in the overlay.

- (1) The test files the PR adds or changes and the proof suites the brief names.
- (2) The direct related tests: those that import a changed file directly, through a facade, a route file or a test helper, or read it as text or by SQL text (the project's related-tests check when the overlay names one, else grep the importers). Never the transitive set, never capped.
- (3) The project's cheap guards.
- (4) Script suites, whole-source walkers, goldens, error-mapping and characterization suites only when the diff changes what they guard.
- One type check and lint per touched package; a production build only for a package the diff changes; browser specs only when a page or component changed.

Never whole folders, and no extra suite for a changed signature, business rule or output. A list too long for one command line goes into a file, one path per line: `jt.sh --files-from <file>`. A folder pattern has no leading slash. The PR body lists the suites that ran, and those left out with the reason.

## The receipt

- `check-receipt.sh` runs from the PR's worktree after the push. It refuses a HEAD that is not the PR head and posts `Check: PASS (head <sha>)`, which the merge guard looks for. It also runs the diff guard (`TEAM_DIFF_GUARDS`, default `block`); the PR body carries each builder's `Reuse:` line and, where the guard needs one, a `Test changes` section.
- **Fail fast**, in every call without `--all` (`land.sh` too). Give the cheap checks (type checks, lint, meta guards as `jt.sh` without `--rdb`) and the real-DB set (`jt.sh --rdb`) as separate commands. On a quiet machine the script starts both together, and a red in one stops the other; on a busy one the real-DB set starts only when every cheap command passed. Never split one check across lanes yourself; the script does it.
- With `TEAM_RELATED_TESTS_CMD` set the receipt adds its related-tests line from the guard; never type that line. A related test it names that did not run fails the receipt: run it. Only the cap passes, on a CAPPED line that states why. The `symbol tests` line is information only.
- A PR with nothing to check gets the comment `No-check (head <sha>): <reason>`; a head after a full receipt that adds only `.md` files gets `No-check (head <sha>): text-only`.

## After a red

- Send the reds back to the owning builder with the exact lines. A fix makes a new head, and the check runs again there.
- A red that needs no code change (a flake rerun alone, a missing related test added to the list): call the script again on the same head. It keeps the commands that passed and runs only the failed, the not run and the new ones; a changed command text or list file runs again; `--fresh` runs everything.
- A failing file that an open flake issue names is rerun alone on the final head: both runs go in the receipt and its log lines go to that issue in the same batch. It is never dropped from the check.

## After a new commit

- **A review fix:** you run the tests related to the fix commits and the type check as `check-receipt.sh --delta`; the full check then runs once, in `land.sh`, on the head that merges.
- **A clean merge of the integration branch on top of a full receipt:** the guard still counts the full receipt. When the merge brings no test file and no file that the branch itself changes, run `check-receipt.sh --delta` with the suites that import a file the merge changed plus the type check. Any other merge runs the full check again (owner).
- **A delta check after a new commit** runs the cheap guards only when a ratchet, golden or meta file changed.
- **A PR that `land.sh` refuses** (a migration, a held path): run the full check yourself with `check-receipt.sh` on the final head, then merge by hand by the migration rules.
- `TESTDECK_NO_CACHE=1` needs a reason in the PR body.
- `(N files ran, M proven on this content)` behind the totals is a full pass: the M files passed on exactly this content earlier (`jt-proven.js`). `jt: CONTROL RED` is a finding, not a flake to run away: find what the test reads outside the repository, then tell the Master.
- A PR that changes the test transformer, the test runner config or a global setup or teardown file runs every test file once before the merge (the full suite or a load-only pass), outside the related set.
