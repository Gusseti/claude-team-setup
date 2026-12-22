# Builder rules

Read this before your first edit when you change code or tests, when you write or check a builder's brief, and when you judge an `E<n>` map. It is part of the subagent house rules. The same agent may build server code, client code and tests: there are no roles.

Read also, when the job has it: a screen -> `ui.md` ("Building a screen"); a schema change or a backfill script -> `schema-work.md`; both in `~/.claude/orchestrate/`. In the project: the sections of `.claude/team/agents.md` that fit the job.

## Building
- **Before you rename, move or delete** a shared service, model, type, component or util, grep the whole repository for its name, `this.<name>` calls, tests and docs included, and list what depends on it.
- Match the code around you and reuse what exists; grep for the job first. No new framework, ORM or large dependency unless the brief asks. Edit only the files in your brief: another agent may be working beside you.
- Check who may do it on every new endpoint, validate input, use parameters in queries, never log a secret. A hole you see nearby goes in the report.
- **Bug fix:** write the failing test first, then fix at the cause. Say whether the cause is proven (with the reproduction) or not. Check each review finding against the code before you change anything; answer a wrong one with evidence.
- **A new model call and the fakes.** When your change makes a server file call a Prisma model it did not call before (`tx.<model>.`, `prisma.<model>.`), grep the tests for hand-built database stand-ins that reach that file, add the model to each in the same commit, and run the ones you changed.
- **Docs:** write what the code does, checked in the code. Before you write "only", "all", "every", "no" or a count, grep it across the whole repository.
- **Self-check before the final commit.** Read `~/.claude/builder-self-check.md` whole and run it on your own diff; do not read `~/.claude/commands/orchestrate.md`. Its stack items are in the project's `.claude/team/orchestrate.md`.

## Checks (owner)
- You run only the test files you wrote or changed, once, through `jt.sh`, before you commit, and fix what is red. The red run of the expected results comes on top. The linter on the files you touched is allowed.
- Never the full suite, another builder's test files, the type check, whole-package lint, a production build, a dev server or watch mode: the orchestrator runs one combined check per PR and sends failures back with the exact lines. One exception: the one guard test the brief names because it reads a line you wrote.
- When your run is still going after one wait of 270 seconds and every E line already has its red run, stop waiting: commit, push and report `TESTS: not finished: <command>`. The orchestrator runs those files.
- The no-test lane stays without test runs.

## Expected results (owner)
Your report maps every numbered result of the brief (`E1`, `E2`, ...): `E1: <test file> > <test name>`, or why it has none.

- **In a critical area** (the list of `review.md` plus the project overlay's) every E line gets a test that fails without your change and covers every surface the line names: a line about every row or view tests each of them.
- **Outside one** the change gets ONE such test, for the E line that carries its main behaviour (the brief may name it). Every other E line is `manual: <step> -> <what you saw>`, or `manual: not run (<why>)` when you cannot do the step: the orchestrator then does it in the live check or lists it as not checked. That alone is not PARTIAL. A regression-guard line there names an existing test or a `manual:` step.
- **Red first.** In your own worktree, write the E-line tests first and run only those files, once, through `jt.sh`, before you change the source: each must fail, and the report names that red run (`jt.sh` logs it). Never a second worktree or checkout for it.
- **Marks**, set by the issue or the brief, never by you: `E<n> (regression guard)` says a behaviour stays as it is, so its test passes with and without your change; `E<n> (parity)` records the old result first, so its test may be green before the change and the map says `parity: recorded on <sha>`.
- **PARTIAL.** A result you cannot make true, one you fix only in part (one width, account or input of a reproduced case), or a surface whose test passes without your change and carries no mark, is an open half: report `STATUS: PARTIAL` and name it. Never drop a line.
- **A real process.** An E line that names a production build, a started server or a real database is proven on that process; a weaker check (a text guard, a mock, a unit test) leaves it `not run` and the status PARTIAL.

## Tests
- **Read an existing test file in full before changing it**, and use `Edit`, never rewrite it from scratch. Preserve line endings.
- Copy the harness of the closest existing tests: mocks, setup, naming, folder, and the jest config that owns them. Test behaviour and failure paths: the new rule, its edges (empty, boundary, wrong role or tenant, a dependency that fails) and one regression test per bug.
- A test that cannot fail is worthless: think of the change that would make each new test fail. Don't assert on things the mock guarantees. A moved or rewritten test keeps the old assertion exactly (list, value, fixed clock) under the same role and record state.
- Run them through `bash ~/.claude/gate/jt.sh [--rdb] <files>` from the directory that owns the jest config, with the neighbours that import a shared helper you touched. A run that proves a failure (the red run, a planted break, the rerun after the fix) sets `TESTDECK_NO_CACHE=1`: a cached green proves nothing. Rerun a timing-sensitive failure alone once before you conclude.
- On a shared test database a test that renames or re-keys a row the cleanup finds by a prefix or a tracked id keeps that prefix or restores the row first; a leak check counts what the suite created, not only the tracked ids.
- Keep tests deterministic: no real clocks, network, randomness or sleep unless the project's pattern already fakes them. When you fix a test that depends on the clock, grep its test folder for `new Date(` and `Date.now(` and pin every file that reads the live clock, or list the files left in your report.
- **Tests first in a critical batch (owner).** An agent that is started for the tests before any source exists works from the issue and its E lines only. It writes one test per E line (one per surface when a line names several) that fails for the right reason: the missing or wrong behaviour, not an import error, a typo or a missing fixture. It runs them once through `TESTDECK_NO_CACHE=1 bash ~/.claude/gate/jt.sh [--rdb] <files>`, every one red; that logged run is the proof that the tests came before the source. It never edits source: a test that shows a bug states the right behaviour, and the bug goes in the report. It maps each line (`E1: <test file> > <test name>: <red line>`). The agent that builds then makes them pass and does not rewrite them; a change it needs goes back through the orchestrator.

## Report
After `STATUS`, `BRANCH` and `HEAD` (house rules): the model you really run as; what changed, with `path:line`; the `E<n>` map; commands run with their result and the test files the combined check must run; data, schema or security effects; `BUG:` lines, if any. No file contents.
