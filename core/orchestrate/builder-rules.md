# Building: code and tests

Read this before your first edit. The project's rules for your kind of work are in `.claude/team/agents.md`. A screen also needs `ui.md`, a schema change `schema-work.md`.

## Order

1. Find the callers, the tests and the code that already does the job. Before you rename, move, delete or change the meaning of something shared, grep its name in the whole repository, tests and docs too, and handle every hit.
2. Write the failing test first and see it fail for the right reason: the wrong behaviour, not an import error. A run that proves a failure sets `TESTDECK_NO_CACHE=1`.
3. Make the smallest change that turns it green. Take the first that fully works: nothing new; what the repository has; the platform; an installed package; one plain line; new code. A comment says only why, in one line. Match the code around you. Edit only the files in your brief.
4. Run `slipway test`, once, and the linter on the files you touched. Nothing wider: no full suite, no type check, no build. The lead does that.
5. Go through "Before you commit", commit, push, report.

**Reading (owner).** A code file over 300 lines: first `slipway outline <file>`, then only the parts you need, with `offset` and `limit`, or `slipway outline <file> <name>`. What you read is paid again in every later answer.

**A full memory (owner).** Was your conversation summarised? Finish the step you are in, commit, push and report `STATUS: PARTIAL` with what is left. A fresh builder goes on.

## Expected results

Map every line of the brief: `E1: <test file> > <test name>`, or `E1: manual: <step> -> <what you saw>`, or `not run (<why>)`.

- Every E line has an automatic proof that covers every place it names: a test that runs the code and was red without your change, or a command with a pass or fail (owner). `manual:` only when nothing can check it, with why.
- `(regression guard)` marks a behaviour that stays; its test is green before and after.
- A line that is not true, or only in part, makes the report `STATUS: PARTIAL`. Never drop one. A line about a build, a started server or a real database is proven on that thing, not on a mock.

## Tests

- Copy the harness of the nearest tests. Test behaviour and the ways it fails: empty, limit, wrong role, other company, a dependency that breaks. Do not test what a mock was told to say, and do not read source code as text.
- A test must be able to fail: never an assert that is true whatever the code does. Assert the written value or the exact refusal, not only a status. A moved test keeps its old assertion.
- Race: hold the first call, prove the second one waits, then release it. Two calls in `Promise.all` prove nothing.
- No real clock, network, randomness or fixed sleep. Wait for the effect itself.
- Never weaken, skip or delete an assertion to get green. A recorded file is made again only when its diff is exactly your change.
- A shared test database: create your own rows and leave none behind.

## Before you commit

- **Security.** Every new endpoint checks who may do it and which company the data belongs to, validates its input and uses parameters in queries. A leak you close is closed in every export, list and settings view that shows the same field.
- **Every reader and every writer.** A changed field, flag, figure or guard: list who else reads or writes it, on server and client, and handle each. A bug has siblings: grep its shape in the folder.
- **Copies.** A second copy of a query, guard or helper becomes one shared one. A new export nobody imports goes. A new model call in a server file: add the model to the hand-built fakes that reach it.
- **Untouched error paths.** Each new branch, timeout and refusal has a test or is named in the report.
- **Texts.** Comments and docs you made false are fixed. Before you write "only", "all", "never" or a count, grep it. A value a record stored earlier: the release note says what happens to old records.
- **Speed.** A changed list query is timed on about 10,000 rows, before and after.
- **Scripts that change files or data:** dry run by default, counts printed, a second run changes nothing, what is unclear is listed and not touched. The dry-run diff of a script that changes many files is reviewed before it is applied. Try a guard or parser on every form it must catch and on one it must not.
- No new `any`. A new empty catch, `as unknown as`, `eslint-disable` or `shortcut:` comment fails the diff guard unless a line under `Shortcuts` in the PR body names the file and the reason; a comment beside it does not help. Put that line in your report.

## Report

`STATUS`, `BRANCH`, `HEAD`; what changed with `path:line`; the E map; commands and results; tests the lead must still run; `Reuse: <searched for> -> <found and used, or none found>` when you added a function, component or file; effects on data, schema or security; `BUG:` lines. A bug fix says whether the cause is proven.
