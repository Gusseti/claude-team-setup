# Builder self-check

Installed as `~/.claude/builder-self-check.md`. Every builder runs it on its own diff before the final commit. Size cap: 16384 bytes (`scripts/check-docs.sh`). The project overlay (`.claude/team/orchestrate.md`) adds its stack items by the same numbers. Read every item with its sub-points; skip only a point that has nothing to do with your diff.

**Names, claims and copies**

1. **Types.** No new type escape (written `any` or the like) and no untyped null: run the check the overlay names. A line a guard test reads (a Zero change cell, a registry, a baseline JSON): run that one guard once, when the brief names it, and name it in the report.
2. **Exports.** Every new `export`, and every export or alias your change leaves with no caller (removed switch, codemod, v2 arm): grep its name across the whole repository (the overlay lists the folders).
3. **Something changed, renamed, removed or moved.** Grep the old name or claim across the whole repository and update every hit: test file names and headers, snapshot folders, e2e stubs, docs rows, comments, screen wording, what still points at the old file. Screenshots and training pages of a changed screen: redo or list them.
   - A field, flag or condition whose meaning you change: grep every place that reads it, client and server, and every gate that copies the condition; each gets the change or a named reason in the PR.
   - A key, value or enum member you add: update each comment that lists the field's values.
   - A fix that makes a state more common (rows on a holding bin, an empty list): list every reader that branches on that state.
   - Before you write "only", "all", "every", "no" or a count, or name a number, limit or identifier in a comment, doc or exempt reason: grep it (test folder included) and list the hits in the PR body.
4. **A module whose export shape changed.** Grep tests for their mocks of it and update them (the overlay gives the pattern).
5. **New files** take the line endings of their neighbours (CRLF files are rewritten as bytes).

**Tests**

6. **Every branch, error path and fix hunk has a test that fails without it.**
   - Assert the refusal's own check (spy, distinct code or message), not only the status; cover the holder and retry paths. The PR body names the test per hunk, per interleaving of a concurrency or timing change, and any branch left without one.
   - A moved or rewritten test keeps the old assertion exactly (list, value, fixed clock) under the same role and record state.
   - After a wait loop assert the terminal state, and fail with a message at the deadline. A race test fails its red run by an assertion within seconds, never by the test timeout.
   - A red run proves an E line only when its own assertion fails; a load, import or missing-export error counts only for code that does not exist yet. A run that proves a failure sets `TESTDECK_NO_CACHE=1`.
   - A flag or output mode you touch (`--json`, `--apply`, quiet) has a test of that mode's output. An allow-list or baseline test fails on an addition, and every row of a test table can fail.
7. **A second copy** of a SQL predicate or statement, guard, helper, serialiser, responder or chart block: export or extract it now. Before the final commit grep the touched files, their folder and their test folder for a second copy of each one you add or edit, and the whole package for the name of each state writer you add: one shared copy, or name the copy and the reason in the PR body.
8. **A misleading name or a function over about 80 lines** that you touched: rename or split now.
9. **A codemod or script you wrote.** Dry run by default; read the diff of every file it would change; print changed and matched counts; a rerun on its own output is a no-op; lossy cases are refused and listed, never dropped silently.
   - A scanner, matcher, guard, lint rule or codemod gets one fixture per form it must see or skip: an alias of the callee, a `require` default import, string concatenation, a template literal, a renamed export key, a spread object, a name held in a variable, a constant that is also an SQL word, a unique or composite key; one generic name for over-match (`index`, `setup`) and a planted negative (the word only in a comment). Then one run over the whole current tree before the commit, each hit explained.
   - A change to a command-line parser: the PR body lists every flag form whose meaning changes (space form, equals form, unknown name).
   - A date or clock helper runs over a sweep of instants (every hour over two years, both clock-change days of each year); the PR body gives the count of bad slots.
10. **A new route, role, overlay or viewport** in a UI spec or matrix: add it to that matrix in the same PR.
11. **A value you change in a shared component or v2 arm** (size, border, focus colour, hard-coded colour): grep the old value in every file you touched and in the components that import them, and fix each hit in scope.
    - A fix for a data leak: grep that field, and the value it comes from, through every read model, export and settings view that serves the same audience; the PR lists each hit as fixed or out of scope. A hit whose write fails in that session is no leak: name the failure and report it as a `BUG:` line.
12. **Base.** Merge `origin/<base>` and rerun the touched suites before the final commit.
13. **Fixtures and boundaries.**
    - Fixtures and shared test helpers cover partial data and the slice boundary. A client mock of a server answer is typed by the server's answer type or built from a recorded answer. A new read of a field of a typed object: grep its hand-built fixtures and set it.
    - Each function you changed has one test per boundary input it can meet (zero, a line already filled in part, a legacy row, a switch of tracking mode, a row that another line points at in each state) and one per error, timeout or abort branch it adds.
    - A count or dialog the user sees is tested with nothing and with only part to change, a loop with the user leaving mid-run, a free-text parser with the delimiter and the keyword inside the data.
    - On a shared test database a test that renames or re-keys a row the cleanup finds keeps that prefix or restores the row first; a leak check counts what the suite created.

**Docs, siblings and special cases**

14. **Comments and docs you made false.** Grep the behaviour you changed (a limit, a default, a function name, an exit code, a count) in the comments, file headers and docs of the touched folders and fix each line, again after the fix round. A doc comment that promises a behaviour (never, only, always) is checked against its code. A docs table of parameters or option fields is counted against the source. A changed exit code or flag of a script: the rule files count too.
15. **A bug shape has siblings.** Grep the shape across the folder and its siblings of the same kind (route group, page type); fix every site through one shared helper, or list each site left with its reason. A sibling whose fix is one index hint, or that shows the same role-gated field through the same helper, is fixed in this PR (a cold timing in the PR body for the index).
    - A quantity, pack or count input fix: grep every such input in the client. A new render of a field uses the formatter of its other renders.
    - A warning, guard or check you add to one writer: list every writer of the same table or state in the PR body as fixed, not needed (reason) or left (reason).
    - A codemod or guard you build runs on your own leftover sites first. A fix of a test that depends on the clock: grep its folder for `new Date(` and `Date.now(` and pin every file that reads the live clock, or list the files left.
16. **Changed SQL of a list path** (paging, sort, count): time it on about 10,000 seeded rows, before and after, also cold (no `ANALYZE`), in the PR body.
17. **What a shared sink receives** (logger, error tracker, audit writer): read how it uses the value and the test that pins it before you change it. A shared helper that gets a new cap or default: list every caller that stores the result with its column limit, and test one longer text per stored column.
18. **A runnable command block in a docs file:** run it once (or its dry-run form) before the review and name the run in the PR body; when the house rules forbid the run, say so there.
19. **A rule or tool that lets a check be skipped, narrowed or replaced by a proof:** try it on a diff of each kind it names; an empty proof is no proof, and the PR body names the proof that ran.
20. **A changed condition, or a value added to a shared union,** has a test in this PR, named in the PR body. A changed write route also saves the unchanged value (no change, no event). A UI that closes or clears on an action keeps the input on a refused or capped path. A session, lock or auth write tests two tabs at once. A golden that leaves out a table the change writes gets a section first.
21. **UI.** Each design frame the brief lists (390 px and each desktop breakpoint) has its own E line, and your screenshot is compared with that frame, layout, folded sections and labels included; a design-led brief without these lines goes in the report. On every page you changed, at 390 px, `document.documentElement.scrollWidth` is at most `window.innerWidth`. A colour or chart change: screenshots of each changed chart in light and dark with the pairs it draws together.
22. **No fixed wait before an assertion:** wait for the effect itself; a "nothing happened" assertion waits for the end of the operation first.
23. **Diff guard.** An added empty catch, `as unknown as` or eslint-disable carries `shortcut: <reason>` on its line or the line above. A test file that loses `expect` calls or gains a skip, a raised timeout or a looser matcher, and a changed snapshot or golden file, is named with its reason in the PR body's `Test changes` section. The receipt fails otherwise.
24. **A fix to a value a record stores when it starts** (a count baseline, a list or order snapshot): the release-note fragment says what happens to records opened before the deploy (left as they are, repaired, or cancel and restart).
25. **A guard test that sweeps many routes, rows or files** seeds data that each one returns, or lists each one it cannot seed as `not proven`.
26. **A "must not contain" assertion** uses a marker that cannot occur by chance (a long unique string, never short digits or hex).
27. **`line-clamp-N`:** a display class (`block`, `inline`, `flex`, `grid`) beside it switches the clamp off; grep your changed class strings and drop it.
