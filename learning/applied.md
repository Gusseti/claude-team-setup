# Applied SETUP proposals

Every proposal that changed this repository, with the commit that carries it. Until 2026-11-24 a SETUP proposal was applied only on the owner's word; since then a sure one is applied without asking and an unsure one waits for the weekly review (`learning/README.md`). Rejected proposals are listed at the end with the date.

## Applied through a learn commit

| # | From | What | Commit |
|---|---|---|---|
| R19 | B278 | Batch size: count the files (grep) before building or grouping; a group over about 15 files is one batch per issue, also for one issue alone, and a builder over the cap reports to the Master to split instead of building. B278 ran 89 files against the 15-file cap and took 90 minutes. Rules: `orchestrate.md` PR sizing, `SKILL.md` batch building. | ac10d1e |
| R20 | B278 | Staging reds: a staging red gets its own small fix PR at once, never an item in another batch, also when a batch caused or found it. A staging red sat over 2 hours inside a large batch in B278. Rules: `orchestrate.md` PR sizing, `SKILL.md` learn rule (1). | ac10d1e |

## Applied on 2026-11-24, second round (owner: "Apply all, with briefs.md" and "All as recommended")

The full text and evidence of each row is in the history of `learning/proposals-open.md` (last version with all rows: commit bc5b981). Rows that were one edit share a commit. `briefs.md` is the new file `core/skills/master-dispatch/briefs.md` (commit 4636957), read when a brief is written and outside the `SKILL.md` size cap.

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R1, R8, R25, R28, R34 | B273, B274, B287, B288, B293 | One proof set: related tests of each changed source file, importers on a changed signature, SQL or runtime behaviour (a new export pulls none), suites that assert a changed output, a rerun on the final head, and the PR body lists what ran and what did not. Over the related-tests limit the batch runs the touched area and the importers it names (owner decision). | `orchestrate.md` step 4, `SKILL.md` batch template | 85216bb |
| R2, R44, R46 | B272, B309, B307 | Old names are grepped across the whole repository, also for removed and moved content; a grep stands behind every "only", "all", "every", "no" or count claim and every number or identifier a comment names; reviewers grep their own claims. | `orchestrate.md` self-check (3), `reviewer.md` | cf3d651 |
| R26, R30, R31, R47, R65 | B287, B291, B292, B308, B319 | A test fails when one fix hunk alone is reverted; the PR body names the test per hunk and per interleaving and any branch without one; a moved test keeps the exact assertion, role and record state. | `orchestrate.md` self-check (6), `briefs.md` (test moves) | 81d801b |
| R4, R12, R17, R53, R61 | S20, S23, B285, B313, B317 | The Master checks the premise before a brief (each item's own grep, counts from grep output, a behaviour claim against its test, paste text, the shared callee before "N call sites"); a nit's suggested fix is a hint; a named bug shape is fixed across the folder; a tool the batch builds runs on its own leftovers. | `briefs.md`, `orchestrate.md` nits rule and self-check (15) | ae5622c |
| R40, R51 | B304, B312 | Each reviewer's verdict is its own PR comment, posted when the review ends, with the head SHA; the orchestrator's ruling is a separate comment; a late commit needs a delta verdict from every reviewer that ran. | `orchestrate.md` Reviews | 1e9e6c1 |
| R41, R55 | B305, B314 | The batch counts the open lines of its tracking comment against its report; the Master does the same count at intake and posts what a report calls dropped; the brief says nothing is dropped as low value. | `orchestrate.md`, `SKILL.md` Incoming reports, `briefs.md` | 176b463 |
| R42, R48, R57 | S25, S26, S27 | A rewritten doc paragraph is proven sentence by sentence (a row per sentence, the proof is the code line, greps cover the whole repository); the reviewer checks what a sentence says and a false statement is blocking. | `reviewer.md`, `briefs.md` | c0ea39f |
| R24 | B284 | A nit with a wrong premise is fixed only as far as the premise holds (owner decision: yes). | `orchestrate.md` nits rule | 108dfb0 |
| R43 | B306 | A review point that offers two fixes takes the smaller one; unasked code is a nits line. | `orchestrate.md` nits rule | b873027 |
| R33 | B289 | A changed list query carries a timing run on about 10,000 rows. | `orchestrate.md` self-check (16) | 972058d |
| R59 | B315 | A new checker gets edge-case fixtures, a planted negative and one run over the tree. | `orchestrate.md` self-check (9) | 385d7c5 |
| R63 | B316 | Read a shared sink before changing what it receives. | `orchestrate.md` self-check (17) | a2f05e6 |
| R58 | B315 | Text-only fixes use up no fix round; a leftover takes a reason tag of the brief. | `orchestrate.md` step 6 | 1b1478a |
| R56 | B314 | Leftover lines in the PR's own files go back to the builder before the merge (owner decision: option a). | `orchestrate.md` step 6 | 05956dd |
| R50 | B310 | A bug fix states its cause as proven or not proven; not proven leaves one tracked line (owner decision: option b). | `orchestrate.md` Lessons | e16e31d |
| R71 | S32 | A thread ticks a tracked line another thread left for it, with the PR number. | `orchestrate.md` sweep lane | f043dc7 |
| R62 | B316 | A batch never touches the labels or status of a rolling shared issue. | `orchestrate.md` Tracker | ec540d2 |
| R21 | B286 | A contract step is ready only when the release that adds its reader is live on production. | `orchestrate.md` schema work | 4c251ad |
| R11 | S22 | The sweep pre-launch count moves an item that touches more than about 3 files. | `SKILL.md` | 884c758 |
| R68 | B320 | A read-only check answers an owner question before it is passed on. | `SKILL.md` Incoming reports | 9c40dee |
| R38 | B302 | The full gate runs after 10 merged PRs or 2 hours, with threads alive; it waits for both queue slots (owner decision: option c with the trigger of b). A project whose own rules say "gate only when no builder is testing" must change that line too. | `SKILL.md` Status file | c89cdb2 |
| R45 | B307 | A reproduced bug in a file the PR changes is blocking and fixed in the PR (owner decision: option a). | `reviewer.md` | fd544c3 |
| R60 | S28 | No more sentence-by-sentence doc sweeps; a doc line is fixed when a guard or a reader reports it (owner decision: option c). | `briefs.md` | 857534c |
| R10 | B279 | An optional brief item is left out when its files overlap a red or a live batch. | `briefs.md` | 11fbf62 |
| R16 | B282 | A nits item deferred twice gets its own batch or is closed. | `briefs.md` | dfab558 |
| R29 | B288 | A one-line nit in a barred folder joins the next brief for that area (owner decision: option c). | `briefs.md` | ef05a6d |
| R18 | B285 | An item whose proof needs staging credentials is ticked after the proof is run. | `briefs.md` | df71a47 |
| R13 | B281 | Dependabot minor and patch bumps go as one combined batch PR. | `briefs.md` | ce5eab7 |
| R14 | B281 | A merged dependency bump is logged as `DEPS STALE` until the shared install is refreshed. | `briefs.md` | 4060ce0 |
| R15 | B281 | One staging smoke after a merged runtime dependency bump (owner decision: option a). | `briefs.md` | 1a09365 |
| R36 | B296 | A test-move batch names 8 to 10 files and about 50 reads. | `briefs.md` | c29e488 |
| R66 | B318 | A batch on a shared recorded file merges early, and only one such batch runs. | `briefs.md` | dcc67f8 |
| R69 | S33 | A dead-file sweep lists every candidate first. | `briefs.md` | 7cc86f6 |

Guards applied in the same round:

| # | From | Guard | Commit |
|---|---|---|---|
| G3, G11 | B272, S23 | `core/gate/nits-lint.sh`: a read-only check of the open lines of the rolling nits issue. It prints a line without a reason tag (G11) and a line whose cited file is gone from the integration branch or whose cited line is past the end (G3). Tested by the selftest on seven sample lines; not yet run against a real issue. It does not check that a tag is the right one for the item. | 5ecaa79 |

## Applied on 2026-11-24, third round (owner: "Apply all" and "Dry-run diff first, stop at round 2")

The full text and evidence of each row is in the history of `learning/proposals-open.md` (last version with these rows: commit 274aadc).

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R74, R77, R78, R81 | S34, B325, B327 | After a wait loop a test asserts the terminal state and fails with a message at the deadline; a race test fails its red run by an assertion within seconds, not by the test timeout; a flag or output mode the change touches has a test of that mode's output; an allow-list or baseline test fails on an addition and every row of a test table can fail. | `orchestrate.md` self-check (6) | eca056a |
| R84, R90 | B326, B328 | Before a codemod or scanner runs: a list of the call shapes it must handle with one fixture per shape, then a run over the whole target tree with its old and new output diffed. | `orchestrate.md` self-check (9) | b5e9142 |
| R73 | B322 | The builder greps the touched files and their test folder for a second copy of a predicate, query text or helper it edits. | `orchestrate.md` self-check (7) | 5ccdf86 |
| R85 | B326 (more evidence: R92, B328) | The changed behaviour (a limit, a default, a name, an exit code, a count) is grepped in the comments, file headers and docs of the touched folders, again after every fix round. | `orchestrate.md` self-check (14) | 062421c |
| R86 | B326 | A shared helper that gets a new cap or default: every caller that stores the result is listed with its column limit, and one longer text per stored column is tested. | `orchestrate.md` self-check (17) | 48959a4 |
| R75, R76 | S35 | A PR of docs and release-note fragments only runs no jest suite; a sweep report names the sections or lines of the small-problems issue it did not open. | `briefs.md` | 3a7acdf |
| R87, R91 | B326, B328 | A codemod batch gets a 120-minute box and its output is reviewed as a dry-run diff before it is applied; a batch stops and reports when a second fix round on a hand-written parser, tokenizer or scanner starts; the nudge also fires 2 boxes after the claim; a drain names a hard stop time (owner decision). | `briefs.md`, `orchestrate.md` step 6, `SKILL.md` learn rule (2) | 2a48e68 |
| R83 | B327 learn step | The nit ledger stays a pure table: guard lines go into the learn report only. | `learn.md` step 6b and weekly step 4b | 32668fa |
| R23 | B275, project nits issue comment 7118912898 | `jt.sh ... -t <name>` printed the whole suite as skipped and exited 0. Reproduced on a throwaway test file: nothing is lost on the way to the test runner; `-t` is a regular expression on the full test name, so a name with `( ) [ ]` matches no test. A `-t` run in which no test ran is now red and prints the reason (backslash before the special characters, or a plain part of the name). | `core/gate/jt.sh`, `core/gate/README.md`, two selftest checks | 48176c4 |

Guards applied in the same round:

| # | From | Guard | Commit |
|---|---|---|---|
| G32 | S34 | `core/gate/late-log.sh`: a jest log with the line "Cannot log after tests are done" fails. `jt.sh` turns a green run red on it and prints the place; the `jest`, `full-jest` and `scoped-jest` lanes of `gate.sh` fail too. Tested by three selftest cases and by `jt.sh` end to end against a stand-in jest; not yet seen on a real late log. The first full gate after the install can turn red on a suite that has logged late for some time. | b48ae3b |

## Applied on 2026-11-24, fourth round (owner, question dialog in the Master thread: "Approve all five")

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R107 | B330 | After a commit that only merges the integration branch into a pull request branch, the orchestrator reruns the suites that import a file the merge changed plus the type check, not the whole combined check. The review rule for a commit after the last verdict is unchanged. | `orchestrate.md` step 4 | 9e14026 |
| R110 | B338 | A batch whose open point is an owner question about a switch may merge into the integration branch with the recommended choice and says so in line one of its report; it waits for the answer when the change reaches production without a further gate. | `orchestrate.md` (Tracker), `briefs.md` | d9ff624 |

## Applied on 2026-11-24, fifth round (owner, question dialog in the team-setup thread: "Apply all 13", all four scripts, cap 36864)

The size cap of `core/commands/orchestrate.md` went from 32768 to 36864 bytes for this round (commit 658b9d3); the file is at 34470.

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R93 | project nits issue | A run that proves a failure (the red run before a fix, a planted break, the rerun after the fix) sets `TESTDECK_NO_CACHE=1`: a cached green proves nothing. | `core/commands/orchestrate.md` Builder self-check (6), `core/agents/tester.md`, `core/gate/README.md` | 374d7f8 |
| R99 | B333, B332 | A batch has a branch with one commit and an open PR within 20 minutes of the launch, or sends one line to the Master with the blocker. A brief asks for verdicts "on the final PR head", never "on the merge head". | `core/commands/orchestrate.md` step 1, `core/skills/master-dispatch/briefs.md` | 002a11a |
| R101 | B329 | A guard added to one writer lists every other writer of the same kind in the PR body, each as fixed, not needed (reason) or left (nits line). | `core/commands/orchestrate.md` Builder self-check (15) | 2fe1292 |
| R103 | B335 | A runnable command block added or edited in a docs file is run once (or its dry-run form) before the first review and the PR body names the run; when the house rules forbid the run, the PR body says so. | `core/commands/orchestrate.md` Builder self-check, new point (18) | e4e997d |
| R104 | B335 | Rule text leaves a project instruction file only when the issue asks; a batch that removes or moves such text says so in line one of its report and lists the paragraphs. | `core/commands/orchestrate.md` step 7, `core/skills/master-dispatch/briefs.md` | 8c027db |
| R105 | B332 | A work item that arrives after the launch is a new batch, unless no PR is open yet and it is in the same files. A measurable premise of an issue is measured before the brief, or is step one of the brief with a stop. | `core/commands/orchestrate.md` step 1, `core/skills/master-dispatch/briefs.md` | dc91ea5 |
| R106 | B332 | A scanner, matcher or codemod is tested on a generic name for over-match (a file called `index` or `setup`). | `core/commands/orchestrate.md` Builder self-check (9) | 0e27825 |
| R108 | B330 | After a fix commit the type check of the touched packages runs before a delta verdict is asked for. | `core/commands/orchestrate.md` step 6 | 21e5fd7 |
| R111 | B338 | An issue of the form "add or justify X at N sites": the decision table is posted on the issue before any build, what fits the time box is built, and the rest is one follow-up issue with its own goal and expected results. | `core/commands/orchestrate.md` step 1 | 5db07d8 |
| R112 | B342 | A fix idea written into an issue or a brief is marked untested with what to check, or the how is left out and only the result is stated. | `core/skills/master-dispatch/briefs.md` | 4462e08 |
| R114 | B340, B332 | A speed goal is judged by the test runner's per-suite time or by a wall-clock run booked in a quiet window; the target has a profile behind it. | `core/skills/master-dispatch/briefs.md` | bcd632e |
| R115 | B340 | A changed exit code or flag of a script: the rule files (the project overlay, the commands) count in the grep; the hits are updated in the same PR or listed as a follow-up. | `core/commands/orchestrate.md` Builder self-check (14) | e6f7a73 |
| R116 | B341 | A change to a command-line parser lists in the PR body every flag form whose meaning changes (the space form, the equals form, an unknown name); the dry runs asked of the dispatcher cover each. | `core/commands/orchestrate.md` Builder self-check (9) | dc9a955 |

Scripts and guards of the same round:

| # | From | What | Where | Commit | Tested how | Not tested |
|---|---|---|---|---|---|---|
| G38 | project nits issue | The full-run lane of the gate runs the real-database harness step after a red main run too and prints both results. | `core/gate/gate.sh` (lane `full-jest`) | 3e031cd | a text check in the selftest (8k) | the lane itself: it needs the test database and takes the whole queue; the first full gate after the install shows the new `PASS: real-db harness tests` line |
| G44, R96 | B339, B331 | With `TESTDECK_NO_CACHE=1` a run still joins an identical no-cache run in progress and still reads no stored result; its own result is stored for later cached runs. R96 (one test command per batch at a time) is covered by this and got no rule text. | `core/gate/jt.sh` (cache and dedupe block, `_jt_store`) | 52e1f34 | selftest 8j with a stand-in broker: the second of two identical no-cache runs joins and the runner starts once; a later no-cache run does not read the stored result; both checks fail against the old script | the real broker (its cache routes were read, not called): the first two identical proofs on the machine show `jt: (joined an identical run)`. A cached run and a no-cache run of the same command do not join each other. |
| R109 | B336 | `jt.sh --files-from <file>`: the test files come from a file, one path per line, through a filter module of the runner; a listed file that did not run is a red run. `check-receipt.sh` takes such a command unchanged; step 4 of `orchestrate.md` names the option. | `core/gate/jt.sh`, new `core/gate/jt-filter.js`, `core/commands/orchestrate.md` step 4 | 52e1f34 | selftest 8i (4 checks, a stand-in runner) and one live run with the real runner (version 30.5.2) on a throwaway folder: 1 of 2 suites ran from the list, a missing listed file gave exit 1 | a list of several hundred files, and a runner older than version 30 (the filter returns the older shape for it, by the version number only) |
| G16 | B301, B304, B305, B312, B322 | With the machine key `TEAM_REVIEWERS` the merge guard asks that the latest verdict of every listed reviewer with a verdict on the PR approves the head; the exception is a waiver or a `Ruling (head <sha>): <reason>` comment that names the head. Mode key `TEAM_MERGE_GUARD_REVIEWERS`, warn by default, logged with the word `reviewers:`. Without the list the guard behaves as before. | `core/hooks/merge-guard.js`, `core/hooks/merge-guard.selftest.js`, `core/commands/orchestrate.md` step 6, `config/team-setup.env.example` | 7c034e5 | self-check: the B301, B304, B305 and B312 cases, the ruling and the waiver, a name as a whole word, the machine file against the project file | a live merge (the key is not set on any machine yet). Not built: a reviewer that must have a verdict on every PR (the B322 case), and a comment-only commit after the verdicts still needs a delta verdict or a ruling. |

Still open after this round: G37 (the stale cached pass; reproduce first), G42 (wait until it is seen twice) and the evidence rows R79, R82, R88 and R92.

## Applied on 2026-11-24, sixth round (automatic: the first rows under the owner rule "implement this automatically; if unsure we take it on the weekly")

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R117 | B343 | Every premise check for an issue or a brief reads the remote integration branch after a fetch, never the working tree; before a launch the main checkout is fast-forwarded when it sits on that branch with no modified tracked file, else the dispatcher says that it is behind. | `core/skills/master-dispatch/briefs.md` ("Premise") | 82b975b |
| R118 | B343 | A rule or tool that lets a check be skipped, narrowed or replaced by a proof is tried on a diff of each kind it names before it is written down; an empty proof is no proof, and the PR body names the proof that ran. | `core/commands/orchestrate.md` Builder self-check, new point (19) | d24f896 |
| R119 | B347 | A new machine-wide check that can turn a green run red ships in warn mode first, or only after one full run of the project suites under it is clean. | `learning/README.md`, step 2 of the steps for a sure row | e5c3e17 |

The same commit e5c3e17 carries the owner rule itself: the procedure in `learning/README.md`, the learn step and the weekly review in `learn.md`, two lines of `SKILL.md` and the machine key `TEAM_SETUP_THREAD`. Marked `Weekly:` instead of applied: G37 (cause not proven). Four questions for the weekly review are at the top of `learning/proposals-open.md`.

## Applied on 2026-11-24, seventh round (automatic; rows sent by the Master after B344 and a hung run seen that evening)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R121 | B344 | No review is asked for until the PR body is final for the head under review: the map of every expected result to its test, the evidence and the check receipt line. | `core/commands/orchestrate.md` step 5 | a4499ce |
| R122 | B344 | An expected result that says a behaviour stays as it is is written `E<n> (regression guard). ...`; its test asserts the behaviour and need not fail without the change, and the reviewer does not block on that. Only the issue or the brief sets the mark. `issue-lint.sh` now counts such a line (it did not). | `core/rules/CLAUDE.md` (house rule "Expected results"), `core/commands/orchestrate.md` (Tracker), `core/agents/reviewer.md`, `core/skills/master-dispatch/briefs.md`, `core/gate/issue-lint.sh` | 2f2a665 |

Scripts and guards of the same round:

| # | From | What | Where | Commit | Tested how | Not tested |
|---|---|---|---|---|---|---|
| G47 | Master, B348 reproduction run | `jt.sh` stops jest and its child processes `JT_EXIT_WAIT` seconds (default 30) after the result file exists, keeps the run's own result and exit code and prints `jt: jest did not exit after the run ...`. Warn mode (R119): the run is not turned red. The flaky rerun goes through the same function. | `core/gate/jt.sh` (`_jt_run`, `_jt_kill_tree`) | 8ed3d01 | selftest 8l (3 checks, a stand-in runner that hangs after its result) and one live run with the real runner: a test that leaves a timer open, in band, returned after the limit with the line and exit 0, and no runner process was left | a hung run on the real-database path (the lane lock sees the nested `jt.sh` end normally, by reading); a non-Windows machine (the process tree is stopped another way there) |
| G48 (first half) | Master | A run that has to wait for a real-database lane prints which configured lanes do not answer. The wait message now comes before the give-up check. | `core/gate/rdb-lock-lanes4.sh` | e0a4c2a, 772e60b | selftest 8m (2 checks: three lanes with closed ports are named; lanes switched off with `RDB_LANES` are not) | a lane whose MySQL answers with another version (it is named the same way, by reading) |

Marked `Weekly:` instead of applied: the second half of G48 (a start command per lane that the lock script runs).

## Applied on 2026-11-24, eighth round (automatic; rows sent by the Master after B346)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R123 | B346 | A flake nobody has reproduced is not a batch item next to a critical issue. It gets a capture-only item: the builder adds the capture, the issue stays open, and it closes on the first capture that names the cause or after the number of green runs the item states. Placed in `briefs.md`, not `SKILL.md` (21 bytes free there). | `core/skills/master-dispatch/briefs.md` ("Lines by kind of work") | 00efe0c |
| R125 | B337, B338, B346 | The duplicate-logic point of the Builder self-check is widened, not doubled: point (7) already named a second copy of a predicate, guard or helper that is edited or comes from another file. It now also covers new code, the same file, statements, serialisers and responders, the folder of the touched files, and asks for the copy and the reason in the PR body. | `core/commands/orchestrate.md` Builder self-check (7) | ec55f2e |

## Applied on 2026-11-24, ninth round (automatic; rows sent by the Master after B348)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R126 | B348 | On a shared test database a test that renames or re-keys a row the cleanup finds by a prefix or a tracked id keeps that prefix or restores the row first, and a leak check counts what the suite created, not only the tracked ids. | `core/commands/orchestrate.md` Builder self-check (13), `core/agents/tester.md` | 9a5b7d1 |
| R127 | B348 | A fix brief for a red that puts the place of the cause out of scope (the test harness, a shared script) names the issue that owns the cause, or the issue is filed before the launch; the PR body says "cause stays open in #<n>". | `core/skills/master-dispatch/briefs.md` ("Lines by kind of work") | 85aa0eb |

Scripts and guards of the same round:

| # | From | What | Where | Commit | Tested how | Not tested |
|---|---|---|---|---|---|---|
| G47 (follow-up) | Master, a batch that ran with `--detectOpenHandles` and could not name its leak | The summary of `jt.sh` hid the open-handle report of the runner. It now prints the first 20 lines of that report under `jt: open handles reported by jest:`, and the "did not exit" line ends with the path of the raw log. Print only: no exit code changes. | `core/gate/jt.sh`, `core/gate/README.md` | f843911 | selftest 8l (2 more checks, a stand-in runner that prints a report) and one live run with the real runner: a test that leaves a timer open printed the report with the file and line of the timer | a report longer than 20 lines (the rest stays in the raw log, whose path a hung run prints) |

## Applied on 2026-11-25, tenth round (automatic; row sent by the Master after the owner asked about the errors shown on subagents)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R128 | Master, four batches measured (37 of 748 tool calls failed, none at the model service) | A house rule on how a subagent waits: the command in the foreground with a long `timeout`, or one foreground `until grep -qF ...; do sleep 5; done; tail` on the output file of a background command; never `sleep` and then read, never `Monitor`. The proposal put the loop in the background; it is a foreground command here, because a second background command leaves the subagent with the same wait. `orchestrate.md` states that `t3_background_wait` takes `taskIds` (a list) and that provider, model and options of `delegate_task` sit inside `target` (the old wording read as two top-level arguments). Checked in the setup thread's own shell: the loop with a short `sleep` runs in the foreground, `sleep 60; cat` is blocked with the message the row quotes, the output file of a background command ends with `[exited with code <n>]`, and both argument shapes match the tool schemas. Not checked inside a subagent. | `core/rules/CLAUDE.md` (house rule "Waiting for a command"), `core/commands/orchestrate.md` (T3 Code adapter) | e376af2 |

## Applied on 2026-11-25, eleventh round (automatic; rows sent by the Master after B351)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R129 | B351 | A fix of a test that depends on the clock greps its test folder for `new Date(` and `Date.now(` and pins every file that reads the live clock, or lists the files left. | `core/commands/orchestrate.md` Builder self-check (15), `core/agents/tester.md` | fa44aa6 |
| R130 | B351 | A date or clock helper that is written or changed runs over a sweep of instants before the first push (every hour over two years, both clock-change days), and the PR body gives the count of bad slots. Extends the scanner and codemod point (R106). | `core/commands/orchestrate.md` Builder self-check (9) | d655713 |

Not applied: R131 (marked `Weekly:` by the Master).

## Applied on 2026-11-25, twelfth round (owner answer to a `Weekly:` row)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R132 | B345 | Before the first push a builder runs only the new test files it wrote for E lines, once, through `jt.sh`, against the unchanged code; each must fail, and the report names that red run. The row loosened the owner rule of 2026-11-17 (builders do not run tests unless the brief says so), so it went to the owner, who answered "yes" on 2026-11-25. Placed in the house rules, not in `orchestrate.md` (842 bytes left there). | `core/rules/CLAUDE.md` (Checks, Expected results), `core/agents/backend.md`, `core/agents/frontend.md` | 443af0b |

## Applied on 2026-11-25, thirteenth round (automatic; rows sent by the Master after B352)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R133 | B352 | When two open PRs would change the same hunk, one batch owns it and the other brief says to wait for its merge; a batch that fixes a red integration branch goes at once and waits for nobody (the Master's note on the row). Placed in `briefs.md`, as the dispatcher compares the files before a launch, and because `orchestrate.md` has 842 bytes left. | `core/skills/master-dispatch/briefs.md` ("Lines by kind of work") | 4b75048 |

Not applied: R134 (marked `Weekly:` by the Master).

## Applied on 2026-11-25, fourteenth round (automatic; rows sent by the Master after B349)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R136 | B349 | Each new branch or error path in the diff has a test in the same PR, named in the PR body; a golden or snapshot that leaves out a table the change writes gets a section for it first. | `core/commands/orchestrate.md` Builder self-check (20) | 7fb8657 |

Not applied: R135 (BIG, the Master asks the owner) and R137 (marked `Weekly:` by the Master).


## Applied on 2026-11-25, fifteenth round (owner decision on a BIG row)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R135 | B349 | A reviewer whose last verdict is REQUEST CHANGES on an older head and that cannot run on the final head holds the merge: the PR stays open until it gives a verdict on the final head, or the owner decides; a `Ruling` comment does not replace that verdict. Owner decision 2026-11-25, option (a), by question dialog (project decisions file, row 46). Not changed: the merge guard still accepts a `Ruling (head <sha>)` comment for a reviewer that asks for changes (it runs in warn mode, and it cannot tell whether the reviewer could run); R131 (a reviewer that never gave any verdict) stays a weekly question. | `core/commands/orchestrate.md` step 5 (verdicts and late commits) | c29405f |


## Applied on 2026-11-25, sixteenth round (automatic; rows sent by the Master after B354 and B350)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R138 | B354 | A new scanner, matcher, guard or codemod gets one fixture per form it skips. Folded into the existing over-match sentence of point (9) (the cap left no room for a new point). | `core/commands/orchestrate.md` Builder self-check (9) | 568442f |
| R140 | B350 | A doc comment that promises a behaviour (never, only, always) is checked against its code before the push and after each fix of that code. Folded into point (14), which already greps changed behaviour in comments. | `core/commands/orchestrate.md` Builder self-check (14) | 0756da2 |

Not applied: R139 (BIG, the Master asks the owner).

## Applied on 2026-11-25, seventeenth round (automatic; row sent by the Master after B353)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R141 | B353 | A fix for a bug shape greps the sibling files of the same kind (route group, page type) as well as the folder; each hit is fixed in this PR or listed with its reason. Folded into point (15), which already had the folder grep and the list of sites left; the row proposed the fix-in-scope rule instead. | `core/commands/orchestrate.md` Builder self-check (15) | 2d0ffb9 |


## Applied on 2026-11-25, eighteenth round (automatic; rows sent by the Master after B360)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R142 | B355, B360 | A changed retry or error contract of a shared helper makes it a shared signature: its importers and the direct tests of each function it wraps are proof suites, never the narrowed set alone. Folded into the shared-signature sentence of the combined check; the sentence "A builder on a hard bug may run its own test files once if its brief says so" was dropped to make room, as the house rule Checks says the same. | `core/commands/orchestrate.md` Workflow 4 (combined check) | 9129e3c |
| R143 | B355, B360 | The learn step waits for the post-merge gate verdict when a gate run follows the merge; until then the escapes cell says `pending`, never 0, and the line is corrected when the verdict comes. | `core/skills/master-dispatch/learn.md` step 4 | ca89b5d |


## Applied on 2026-11-25, nineteenth round (automatic; row sent by the Master after B361)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R146 | B361 | The staging live check of a merged UI PR is sent after the batch final report, never in place of it. Folded into the live-check sentence of step 7. | `core/commands/orchestrate.md` step 7 | cdf4f7a |


## Applied on 2026-11-25, twentieth round (automatic; rows sent by the Master after B357 and B365)

Scripts and guards:

| # | From | What | Where | Commit | Tested how | Not tested |
|---|---|---|---|---|---|---|
| R148 (script part) | B365 | With the machine key `TEAM_RELATED_TESTS_CMD`, `check-receipt.sh` runs the project's related-tests guard on the receipt's head with `--ran-list`, fed with the test files its `jt.sh` runs ran (from their `result.json`), and adds the verdict as a receipt line. Warn mode by default (R119); `TEAM_RELATED_TESTS_MODE=block` fails the receipt. The row stays open for block mode and the `orchestrate.md` sentence. | `core/gate/check-receipt.sh`, `README.md`, `config/team-setup.env.example` | 0447352 | selftest 8c (3 cases: a guard fed with the files a stand-in jt run ran; warn mode; block mode) | the real project guard (its jest lookup was not run from here); a cached `jt.sh` result whose run folder was cleaned (its files are then missing from the list, so the guard warns) |

Not applied: R147 (cap of `SKILL.md`, see the weekly question).


## Applied on 2026-11-25, twenty-first round (owner answers in a question dialog, project decisions file rows 52 to 55)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| Cap (row 52) | owner | The Builder self-check moved out of `orchestrate.md` into `core/rules/builder-self-check.md` (installed as `~/.claude/builder-self-check.md`, cap 12288 bytes in the selftest); builder agents read the file, builder briefs name it. The same kind of split for `SKILL.md`: the every-tick checks moved to `skills/master-dispatch/ticks.md`. `orchestrate.md` 36819 to 29865 bytes, `SKILL.md` 16363 to 15755 bytes. | `core/rules/builder-self-check.md`, `core/commands/orchestrate.md`, `core/skills/master-dispatch/{SKILL.md,ticks.md,learn.md}`, `core/agents/{backend,frontend,migration,tester}.md`, `install.sh`, `scripts/selftest.sh`, `core/rules/AGENT-TEAM.md` | 61109ee |
| R139 | PR #3203, owner row 53 | A clean merge of `origin/<base>` with a passing check needs no new verdict. The guard half was already in the merge guard (`sameOwnChange`: the PR's own diff against the base must be the same at the reviewed commit and the head), so only the rule text changed. | `core/commands/orchestrate.md` (verdicts and late commits) | 61109ee |
| R131 | B351, owner row 54 | A listed reviewer that cannot run at all and has no verdict on the PR: merge on the other reviewer, write `Reviewer gap (head <sha>): <name> could not run: <error>` on the PR. After two batches the Master puts `REVIEWER OUT` in `master-status.md` and batches skip that reviewer. The R135 hold stays. | `core/commands/orchestrate.md`, `core/skills/master-dispatch/ticks.md` | 61109ee |
| R145 | B356, owner row 55 | The red run of the E-line tests happens in the builder's own worktree: tests first, run red, then the source change; never a second worktree or checkout. The cleanup script is unchanged. | `core/rules/CLAUDE.md` (Expected results) | 61109ee |
| R147 | B357 | A PR held for a reviewer's verdict is re-checked on every tick as soon as that reviewer gives a verdict on any PR or starts without an error. | `core/skills/master-dispatch/ticks.md` | 61109ee |
| R148 (sentence) | B365 | The receipt's related-tests line comes from the guard, never typed; each related test a WARN line names is run or listed in the PR body with a reason. | `core/commands/orchestrate.md` Workflow 4 | 61109ee |
| R149 | B364 | At close-out the Master reads the claim label on every issue the merge closed and removes one that stayed. | `core/skills/master-dispatch/ticks.md` | 61109ee |


## Applied on 2026-11-25, twenty-second round (owner decision, project decisions row 57)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R150 | owner 2026-11-25 | A leftover of a batch's own fix gets an issue and a batch only when it is medium or higher AND reproduced (a failing test or a user-visible effect); every other NITS line is one line on the parked list (new project key `TEAM_PARKED_ISSUE`), with no batch or sweep until the owner asks. NITS lines carry a priority and `reproduced` or `reasoned`; agents never file leftover issues; the Master sorts at close-out; a reviewer point below the bar is not chased with a new review round. | `core/rules/CLAUDE.md` (Small problems), `core/commands/orchestrate.md` (nits steps, project values), `core/skills/master-dispatch/{SKILL.md,ticks.md}`, `core/gate/config.{sh,mjs}`, `README.md`, `project-template/.claude/team-setup.env`, `scripts/selftest.sh` | 2bbb067 |


## Applied on 2026-11-25, twenty-third round (automatic; rows sent by the Master after B362 to B370)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R154 | B369 | A secret goes only into the command that uses it (`"$(cat <file>)"` or `< <file>`), is never printed to check it, and a redaction pattern is tested on a dummy value. Applied although secrets are a BIG area: it only tightens the rule. | `core/rules/CLAUDE.md` (Databases) | 3772ab9 |
| R151 | B368 | Before an owner question about a production step, the Master checks for a rehearsal on a non-production copy; without one every option that runs the step starts with "Not rehearsed, downtime not measured" and the recommended option is the rehearsal. Applied although production is a BIG area: it adds a question and loosens nothing. | `core/skills/master-dispatch/ticks.md` | bfed3c1 |
| R153 | B368 | A PR that adds or changes a production runbook step names its rehearsal in the step; "not measured" only keeps the step marked not ready. The reviewer asks for that line. | `core/commands/orchestrate.md` (safety paragraph), `core/agents/reviewer.md` | bfed3c1 |
| R155 | B366 | After a merge that changes a business rule a live smoke flow covers, the Master runs that smoke on staging as soon as the deploy shows the merge commit. | `core/skills/master-dispatch/ticks.md` | bfed3c1 |
| R156 | B370 | The reviewer checks a test that pins a business result against the rule in the issue or the brief, not against the code; code and test agreeing against the rule is blocking. | `core/agents/reviewer.md` | bfed3c1 |
| R158 | B370 | When the right behaviour behind a red is not clear, a diagnose-only batch (pinned failing test plus one owner question) comes first; a red with a clear cause gets its fix batch at once. | `core/skills/master-dispatch/ticks.md` | bfed3c1 |

Scripts and guards:

| # | From | What | Where | Commit | Tested how | Not tested |
|---|---|---|---|---|---|---|
| G60 | B369 | PreToolUse hook `secret-print-guard.js` (Bash and PowerShell) refuses a reader on a file of the secrets folder outside a substitution or an input redirect, and `echo`/`printf` of a value read from it. Block by default (a warning cannot take a leak back); `TEAM_SECRET_PRINT_GUARD=warn|off`, `TEAM_SECRETS_DIRS`. Registered in `settings/hooks.template.json`. | `core/hooks/secret-print-guard.js`, `settings/hooks.template.json`, `README.md` | 3772ab9 | `secret-print-guard.selftest.js` in the selftest: 8 refused and 7 allowed command shapes, the three modes through the hook itself | a reader through an alias, a script or a variable that holds the path (a text check cannot see it); a live session with the hook merged into `settings.json` |

Also in bfed3c1: the reviewer's NITS line format of R150 (priority, reproduced or reasoned), which the R150 commit missed. Not applied: R157 (`Weekly:`, review policy).


## Applied on 2026-11-25, twenty-fourth round (owner decisions, project decisions rows 63 to 65, 67 and 68)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R159 | owner 2026-11-25 | Each builder runs only the test files it wrote or changed, once, through `jt.sh`, before it commits, and fixes what is red; never the full suite, another builder's files, the type check or a build. Replaces "builders do not run tests" of 2026-11-17. The no-test lane is unchanged. | `core/rules/CLAUDE.md` (Checks), `core/agents/{backend,frontend,migration}.md`, `core/commands/orchestrate.md` step 4 | c356831 |
| R160 | owner 2026-11-25 | After a check or review fix, `check-receipt.sh --delta` runs only the fix's tests and posts `Delta check: PASS (head <sha>)` without the related-tests guard; the merge guard counts only a full receipt. A base-only merge on top of a full receipt still counts that receipt (learn B330 kept). | `core/gate/check-receipt.sh`, `core/hooks/merge-guard.js`, `orchestrate.md` step 4, selftests | c356831 |
| R161 | owner 2026-11-25 | The second reviewer runs in parallel and advises, never blocks: the PR merges on the Opus approval; its finding is fixed first only when Opus agrees it is a real bug, the rest is parked; no second round. Replaces the hold rule (R147) for it; R157 falls away. | `orchestrate.md` Reviews, `core/agents/reviewer.md` | c356831 |
| R162 | owner 2026-11-25 | Over 300 related files (`TEAM_RELATED_TESTS_CAP`) the PR check runs only the direct importers of the changed file and the tests of its own area; the guard gets the cap in its environment and the receipt line says capped; the full gate covers the rest. The project guard's matching mode comes through a project PR. | `orchestrate.md` step 4, `core/gate/check-receipt.sh`, README, selftest | 3e94766 |
| R163 | owner 2026-11-25 | One `jt.sh` run takes at most 8 jest workers (`TEAM_JT_MAX_WORKERS`) whatever the broker grants; a run inside the gate keeps its count. House rule "Machine-wide test queue" corrected. | `core/gate/jt.sh`, `core/rules/CLAUDE.md`, README, selftest (grant 21 runs with 8) | 3e94766 |

Also in c356831, Master brief rules (owner 2026-11-25): one feature issue per PR, one browser run on the final head (`core/skills/master-dispatch/briefs.md`). Not tested live: the delta flow on a real PR.

## Applied on 2026-11-26, twenty-fifth round (sent by the Master, high and reproduced)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| G61 | B381 | A jt.sh run in which jest writes no JSON result fails, even when jest exits 0; before, such a run passed and check-receipt.sh posted a passing receipt on a red head. | `core/gate/jt.sh`, selftest | 0ea6c4b |
| G62 | B383 | A jt.sh run in which a path pattern of the call matched no test file fails, one line per pattern, with a hint when Git Bash rewrote a leading slash (`/tests/meta/` reaches jest as `C:/Program Files/Git/tests/meta/`). Fail rather than warn: the run is a check receipt, and a warning on a green receipt is what let the folder drop out. Orchestrate step 4 and the house rule name the form without a leading slash. | `core/gate/jt.sh`, `core/commands/orchestrate.md`, `core/rules/CLAUDE.md`, selftest | a7c0b20 |
| G63 | owner 2026-11-26 (via the Master, B384) | check-receipt.sh runs the commands of one call in parallel lanes: jt.sh commands one at a time in one lane, heavy.sh commands at once, other commands in one lane; the machine queue bounds the heavy work; output per command as one block; receipt order and rules unchanged; `--serial` keeps the old run. Measured on one real call (jest, tests tsc ratchet, tests lint, three node checks; result cache off): 135 s before, 104 s after (31 s, 23 %). The 100 s tsc ratchet is the floor, and it waited about 17 s for a slot while jest and lint held both. | `core/gate/check-receipt.sh`, selftest | 6c53662 |

## Applied on 2026-11-26, twenty-sixth round (owner answers to the weekly review, project decisions row 115)

One commit, subject `learn(weekly-2026-11-26)`.

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R134 | B352 | A brief that bans a source change for a test names the one-line export as the allowed way to share a value. | `briefs.md` | `learn(weekly-2026-11-26)` |
| R144 | B356 | Each design frame of a design-led UI issue is its own E line, compared with the screenshot. | `briefs.md`, `builder-self-check.md` (21) | `learn(weekly-2026-11-26)` |
| R148 | B365 | Related tests in block mode: no receipt, and no merge on a receipt with a related-tests WARN line; a guard over the cap (exit 3) passes on a CAPPED line that states why. | `check-receipt.sh`, `merge-guard.js`, `orchestrate.md` | `learn(weekly-2026-11-26)` |
| Check receipt mode | weekly review | `TEAM_MERGE_GUARD_CHECK` defaults to `block` (80 PASS, 0 WARN in the log since 2026-11-24). | `merge-guard.js` | `learn(weekly-2026-11-26)` |
| R166 | weekly review 2026-11-26 | The "Guards wanted" note left the project nit ledger: every line moved to the section "Guards wanted" of the project list `learn-proposals-open.md` (no new issues; the park rule decides). The nit ledger now holds only categories and table rows. | project reports files (not in this repository) | `learn(weekly-2026-11-26)` |
| Third dispatch | weekly review | `backlog.sh` refuses a third batch on an issue with two partial batches and no sub-issues. | `backlog.sh`, `SKILL.md` | `learn(weekly-2026-11-26)` |

## Applied on 2026-11-26, twenty-seventh round (setup points of the weekly review, review issue #2970; automatic)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R164 | weekly review 2026-11-26 | The weekly issue lists every item of "Questions for the weekly review" in `learning/proposals-open.md` with its recommended answer, beside the `Weekly:` rows. Step 5 named rows and questions marked `Weekly:`, but the items of that section carry no such mark. | `learn.md` (weekly step 5) | `learn(weekly-r164)` |
| R165 | weekly review 2026-11-26 (ledger row B226 has 14 cells) | The learn step counts the cells of its ledger row before it appends: 13, and a `|` inside a cell is written as `/`. | `learn.md` (step 5) | `learn(weekly-r164)` |
| R167 | weekly review 2026-11-26 (first revert pass due 2026-12-07) | The age of a `(learn <id>)` tag is the date of the commit that added it (`git log -S`), so the 2-week revert pass can read it for every tag, also for ids that are not batch ids. The tags survived the move to this repository (96 distinct ids in `core/`). | `learn.md` (weekly step 4) | `learn(weekly-r164)` |
| R169 | B393 (PR receipt marked invalid; medium, reproduced) | `check-receipt.sh` fails a `jt.sh` command that exits 0 but prints no jest `Tests:` line with at least 1 test ("no jest totals"). The B393 receipt read PASS with the test line "jt: --maxWorkers=1" and a related-tests line that counted 0 files. A second case (B399, PR #3319, high, reproduced): a run that Testdeck stopped for low RAM and requeued ended with exit 0 and no totals, and a delta receipt read PASS. So `jt.sh` itself now exits 1 for a run without totals (the outermost call checks the output of the rest; `--listTests` excepted). | `check-receipt.sh`, `jt.sh`, selftest | `learn(weekly-2026-11-26)` |
| R168 | weekly review 2026-11-26 (owner wait 0 in all 76 batches) | Owner wait was never captured: `learn-metrics.mjs` does not compute it, and no ledger line marked an owner question or its answer. The Master now logs `OWNER-ASK B<n>` and `OWNER-ANSWER B<n>` in `dispatch-ledger.md`, and the learn step takes the minutes between them. | `SKILL.md` (report `owner`), `learn.md` (step 1) | `learn(weekly-r164)` |

## Applied on 2026-11-27, twenty-eighth round (learn steps of B371 to B398, scored by a Sonnet child; automatic)

Open for the weekly review from the same steps: R172, R174, R176 (`proposals-open.md`).

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R170 | B371 to B398 (28 briefs) | All 28 briefs say a non-blocking review point "goes under NITS" and "is not chased in a new round", and none repeats "fix nits in scope first" (`orchestrate.md`). The batches parked 264 nit lines on the parked list while closing 28 issues. Add one line to the shared block: "Before the review, fix every nit in a file the PR touches; a reviewer nit goes into the fix round when there is one; park only what carries a real reason." | `briefs.md` (Every batch) | `learn(b371-b398)` |
| R171 | B377, also B371 to B398 | 111 of the 115 `[reason: risky]` tags of B371 to B398 name no stock, auth, tenant or migration reason, and 31 of the 115 sit on a file under `tests/`, `docs/` or `changes/` (B377: 8, B383: 6), against the rule that a doc line in a touched file is fixed and never tagged. Require `[reason: risky: stock, auth, tenant or migration]`; the lint lists a bare `risky` and a `risky` on a docs line, and the batch fixes or retags before it posts. | `nits-lint.sh`, `orchestrate.md` (Fix nits in scope first), selftest | `learn(b371-b398)` |
| R173 | B374, B375, B376 | `minutes` is wall time, so the owner pause of 2026-11-25 14:52Z shows as 979, 574 and 948 minutes against a median of 57 over B371 to B398. Add `activeMin` (wall time minus gaps over 30 minutes without any transcript line) and put it in the ledger minutes cell. | `learn-metrics.mjs`, `learn.md` (step 1), selftest | `learn(b371-b398)` |
| R175 | B379 | The brief allowed no server change while E4 and E5 of the issue needed one: the issue stayed open, the owner was asked after the merge and a second batch followed (B382, 40 minutes, 2,607k tokens). Add: "Before the launch, read each E line against the scope limits of the brief; an E line that needs a forbidden change is asked or split before the launch." | `briefs.md` | `learn(b371-b398)` |
| R177 | B383, also B373, B384, B396 | Category timing-race: 9 of the 12 nits of B383 are a fixed millisecond wait before an assertion, and the category appears in 4 of the 28 batches with no line for it. Add: "no fixed wait before an assertion: wait for the effect itself; a 'nothing happened' assertion waits for the end of the operation first." | `builder-self-check.md` (22) | `learn(b371-b398)` |
| R178 | Master, 2026-11-26 (B403 blocked about 10 min) | The four test MySQL lanes died at about 22:40Z with a Master session restart: they had been started with nohup from its shell tool. rdb-lock now says in one line when a run falls back to a lane A that is down too (no lane answers), and the lanes README says to start the servers outside every agent session (PowerShell Win32_Process Create, a start-up task, setsid). The line for a waiting run that names down lanes was there already (G48). | `rdb-lock-lanes4.sh`, `config/test-lanes/README.md`, selftest | `learn(r178)` |
| G64 | B405 (parked list, low, reproduced) | check-receipt.sh copied the related-tests output with tee /dev/stderr, which reopens stderr and emptied a log file the caller appended stderr to. The output is now captured and then printed to stderr. Red on the old script: the earlier line of the log was gone. | `check-receipt.sh`, selftest | `fix(g64)` |

## Applied on 2026-11-27, twenty-ninth round (owner answers in the setup thread, question dialogs)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R172 | B373 | A broad `ps` and kill at about 12:40Z may have ended jest runs of other threads (1 batch, dispatch ledger 13:51Z). Add: "End only a process your own command started, by its process id; never by name or by a process-list filter. Another thread's run is not yours to stop." | `core/rules/CLAUDE.md` (Worktree) | `owner(2026-11-27)` |
| R174 | B375 | B375 changed the jest transformer; its check ran the related files only (239 test files of about 3,100), one suite no longer loaded, the full gate went red and a second PR followed (#3268). A PR that changes the test transformer, the test runner config or a global setup file runs every test file once (full suite, or a load-only pass) before the merge, outside the related-files cap. | `orchestrate.md` step 4 | `owner(2026-11-27)` |
| R176 | B380 | The Master sat in one owner dialog from 07:38Z to 12:05Z: the B380 report of 07:56Z was read at 12:11Z, the shared install refresh waited and no batch was launched. While a batch runs, a question that blocks no running batch is written as the end of the turn (or sent after the open reports are handled) instead of a dialog that holds the Master. | `SKILL.md` (report `owner`) | `owner(2026-11-27)` |
| R179 | owner 2026-11-27 (speed: batches spend 140 to 420 agent turns per issue) | Up to 3 small issues share one batch and PR (each about 50 changed lines or fewer, none risk: critical, risk: migration or type: security); a feature issue stays alone. | `briefs.md` | `owner(2026-11-27)` |
| R180 | owner 2026-11-27 (speed) | A commit after the last verdict that changes only comments, docs, release notes or test files and passes its check gets a No-review text-only or test-only comment instead of a delta review. Terra is not started any more (machine file terra-status.txt; the project overlay line is the Master's PR). | `orchestrate.md` (Reviews) | `owner(2026-11-27)` |
| R181 | owner 2026-11-27 (speed: 12 to 55 jest runs per batch, B375 142) | The ratchet lane runs once per PR in the full check, in a delta check only when a ratchet, golden or meta file changed; an unchanged command is not rerun; TESTDECK_NO_CACHE=1 needs a reason in the PR body. | `orchestrate.md` step 4 | `owner(2026-11-27)` |
| Sweep score | weekly review 2026-11-26 (owner 2026-11-27) | A sweep row scores k tokens per item fixed, not per closed issue. | `learn.md` step 5 | `owner(2026-11-27)` |

## Applied on 2026-11-27, thirtieth round (sent by the Master after the lanes 9.7.4 switch; automatic)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R183 | Master 2026-11-27 (client regenerate at about 07:24Z) | `regen-prisma-clients.sh --check` compared the schema copy byte for byte; prisma generate reformats that copy and the integration schema is not formatted, so both clients read STALE right after a good regenerate (equal under `diff -w`). The compare now ignores spaces and tabs on both sides. | `core/gate/regen-prisma-clients.sh` | `(learn R183)` |
| R184 | Master 2026-11-27 (lanes 9.7.4 step 3) | Two false findings (a stale client, a performance_schema need) came from proof runs in the main checkout, 606 commits behind the integration branch. `jt.sh` now warns when it runs in the main checkout (`TEAM_REPO`), and the lane README says to prove lanes from a worktree on the shared install. | `core/gate/jt.sh`, `config/test-lanes/README.md` | `(learn R184)` |
| R185 | Master 2026-11-27 (v1.15.0 gate on 50ac76457, 9 of 14 reds) | The lane move to 9.7.4 was proven with two stock-events suites; the release gate then found reds from the move: 9.7.4 defaults `@@explain_format` to TREE (plain EXPLAIN returns one text column) and has no built-in `MD5()` (error 1305). A lane version change now counts as done only after the full real-database folder set or a gate run passes on the new version; the lanes keep the server default `explain_format` (production parity). | `config/test-lanes/README.md` | `(learn R185)` |
| R186 | owner 2026-11-27 (lanes incident: the owner ended the idle lane servers to free memory, then a Start button of the test queue brought lane B up on 8.4, so `rdb-lock` had no 9.7 lane and a batch waited) | Lanes run on demand: with `TEAM_RDB_LANE_SCRIPTS` set, `rdb-lock` starts a free lane that is down when no running lane is free, every run records its use, and a detached watcher shuts down a lane nobody used for `TEAM_RDB_IDLE_MIN` minutes (default 15) under its lane lock. The plain lane script names start 9.7.4; the 8.4 scripts are `start-testdb-<x>-84.sh`. Owner answers: setup scripts own the start and stop (not the test queue), 15 minutes. | `core/gate/lanes-idle.sh`, `core/gate/rdb-lock-lanes4.sh`, `config/test-lanes/`, `config/team-setup.env.example`, selftest 8n | `(owner 2026-11-27)` |
| R187 | B409 (Master, 2026-11-27) | The rerun of a flaky suite got the stored FAIL back from the result cache in 3 s; a rerun only worked alone or with `TESTDECK_NO_CACHE=1`. `jt.sh` now stores only a passing run; a failing one only gives up its claim, so an identical rerun runs again. | `core/gate/jt.sh`, selftest 8j | `(learn R187)` |
| R188 | B409 (Master, 2026-11-27) | `clean-worktrees` skipped w409m as "unmerged", then as "local-ahead-of-remote", although its only own commit was a sync merge whose parents were both in the integration branch. A branch whose own commits are only two-parent merges of commits in the integration branch, each equal to git's automatic merge (`git merge-tree --write-tree`), now counts as merged; a merge with a hand edit does not. The held label now reads "held: a live session cwd or an open handle; for a finished thread, archive it in the app and retry": w409 was held although no process had its working directory there (read from each process), so an open handle (most likely the app that still lists the thread) holds it. | `core/gate/clean-worktrees.ps1`, `clean-worktrees.selftest.js` | `(learn R188)` |

## Applied on 2026-11-27, thirty-first round (owner decision 148, relayed by the Master; owner's words in the decisions file)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R189 | Owner decision 148 (2026-11-27) | A batch whose branch changes the Prisma schema could only test against the shared client, which every worktree reads through its `server/node_modules` junction, so a generate there would change the client under every other run. `own-prisma-client.sh` swaps that junction for a real folder of junctions into the shared install with its own copy of `@prisma/client` (a junctioned copy would still load the shared `.prisma`, because Node and jest resolve a junction to its real path), generates from the worktree's schema with a dummy `DATABASE_URL`, and fails when the shared client file changed. Proven on a throwaway worktree: a probe model reached the own client and not the shared one, both resolved paths stayed in the worktree, about 95 MB. `clean-worktrees` unlinks the inner junctions of such a folder (marker file) before it deletes the worktree; the old script stopped with RENAME-BACK FAILED on it. Real-DB tests run with `jt.sh --rdb` from the worktree as before. The Master still regenerates the shared clients after the merge. | `core/gate/own-prisma-client.sh`, `core/gate/clean-worktrees.ps1`, `clean-worktrees.selftest.js`, `core/commands/orchestrate.md`, `core/rules/CLAUDE.md`, `core/gate/README.md`, selftest 8o | `(learn R189)` |
| R190 | Owner decision 148 (2026-11-27) | A combined check ran the real-DB related set beside the type checks and guards, so a cheap red came back only after the long run. `check-receipt.sh` now runs two phases: every command that is not `jt.sh --rdb` first, then the real-DB set only when all of them passed; after the first red no further command starts (receipt line `NOT RUN (fail fast ...)`). A jt.sh run without jest totals counts as red at once. The one full related run stays on the merging head. Splitting one check across two lanes was not chosen. | `core/gate/check-receipt.sh`, `core/commands/orchestrate.md` step 4, selftest 8c | `(learn R190)` |
| R191 | Owner decision 148 (2026-11-27) | The review waited for the check. The one review now starts when the PR of the finished build is open, while the combined check runs; a red check whose fix changes code gets only a delta review of the fix commits, and a text-only or test-only fix keeps the `No-review` comment. The PR body is final before the review except the receipt line. | `core/commands/orchestrate.md` step 5 | `(learn R191)` |
| R192 | Owner decision 149 (2026-11-27), issue #3335 | Batches B199, B246 and B247 parked nits on lines their own PR had just written (`handoff-deferred` in the nit ledger). `nits-lint.sh --pr <n>` (or `--base <ref>`) reads the PR's changed files and fails every open NITS line whose path is one of them with `IN-DIFF ... in-diff: fix it in this PR (PR #<n>)`; the orchestrate rule runs it on the parked-list comment before it is posted. Lines outside the diff and `NITS: none` give the same result as before. | `core/gate/nits-lint.sh`, `core/commands/orchestrate.md`, `core/gate/README.md`, selftest 8b2 | `(learn R192)` |
| R193 | Master call (2026-11-27, autonomy rule: the recommended option), follow-up of R192 | R192 failed an in-diff NITS line even with a `[reason: risky ...]` or `[reason: big]` tag, which would force a risky or large change into a PR that only touched the file; the standing rule "Fix nits in scope first" already lets those two kinds go to the parked list. Such a line now prints `IN-DIFF-TAGGED <tag> <line>` and does not fail; an in-diff line without one of those tags (including `other-batch`) still fails. | `core/gate/nits-lint.sh`, `core/commands/orchestrate.md`, `core/gate/README.md`, selftest 8b2 | `(learn R193)` |
| R194 | Master, gate run on staging a4f3c3700 (2026-11-28) | `gate.sh all` failed in 292 s with "local test MySQL is not running on 127.0.0.1:3308": since the lanes run on demand (R186) the idle stop shuts lane A down, and the gate pins lane A (`RDB_FORCE_LANE=A`), a path that never started a lane. `rdb-lock-lanes4.sh` now starts a forced lane that is down, under its lock, the way it starts a free one. The same run printed a race-kit failure under "failing tests" that came from the previous gate's log, because jest never ran: `gate.sh all` and `full-jest` now delete the old log first, and the block says "(jest did not run ...)" when there is no log. | `core/gate/rdb-lock-lanes4.sh`, `core/gate/gate.sh`, `config/test-lanes/README.md`, selftest 8n and 8k2 | `(learn R194)` |
| R195 | Owner decision 223 (2026-11-28, relayed by the Master) | The owner found 1249 remote and 168 local branches: the repository kept merged PR branches and `clean-worktrees` deleted local branches without saying so, and 28 old unmerged worktrees had no safe way out (`git worktree remove` follows the junctions). `clean-worktrees` now prints the local branch it deletes with its last commit, and `--unmerged <name>...` removes named worktrees whether merged or clean, refusing without names and for the shared-install or gate worktree, with the same held check, rename-first step and junction unlink (inner `.own-prisma-client` junctions included). Proven on a scratch repository: a dirty unmerged worktree with a node_modules junction is removed, the junction target survives, its branch is gone, a held one is skipped. The orchestrate rule says the repository may now delete a head branch on merge, so a batch never pushes to a merged branch. | `core/gate/clean-worktrees.ps1`, `clean-worktrees.sh`, `clean-worktrees.selftest.js`, `core/commands/orchestrate.md`, `core/gate/README.md` | `(learn R195)` |

## Applied on 2026-11-29, thirty-second round (setup findings of batch B466, sent by the Master, automatic; and owner decision 234)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R196 | B466 (Master, 2026-11-29) | Three findings of one batch, each checked against the scripts first. (1) A check stopped with TaskStop left its commands running: the exit trap of `check-receipt.sh` ended only the lane subshells, and the commands under them (jest, tsc, next build) kept going. Each command now records its process id; the exit trap and a watchdog (for a hard kill that runs no trap) end every recorded process tree (`taskkill /T` on Windows, the child list elsewhere). (2) The check ran a type check and `next build` of the same folder side by side; the type check reads `.next/types`, which the build rewrites, so they raced. `heavy.sh` commands that start with the same `cd <dir>` now run one after the other; other folders still run in parallel. (3) `jt.sh` printed `jt: --maxWorkers=10` while jest got the caller's `--maxWorkers=2`: the line named the `JT_WORKERS` value from the environment. It now prints `jt: workers from the caller (<flag>)` when the caller passed a worker flag. | `core/gate/check-receipt.sh`, `core/gate/jt.sh`, `core/gate/README.md`, selftest (same-folder heavy pair serial, tree ended after TERM and after a hard kill, worker line) | this commit |
| R198 | Owner decision 234 (2026-11-29, relayed by the Master) | A 404-file real-DB run of one check held lane A alone for its whole run while lanes B to D were idle and nobody was queued. When phase 2 starts and the test broker reports a quiet machine (no running or queued job, no gate, pause, user mode or foreign load, at least `TEAM_RDB_SPLIT_RAM_GB` GB free RAM, default 8), `check-receipt.sh` splits the largest `jt.sh --rdb --files-from` list of at least `TEAM_RDB_SPLIT_MIN` files (default 60, 0 = off) into 2 shards of every second file with `--maxWorkers=4` each (one 8-worker run of RAM in all) that run at the same time; `rdb-lock` gives each its own lane, and the other `--rdb` commands run one after the other in a third lane beside them. The list is split by the script rather than with jest `--shard`, so `jt.sh` still fails a listed file that did not run. Each shard is its own receipt line with its own Tests line; the related-tests guard reads the result.json of both. Not split: `--serial`, a command with its own worker flag, `--shard` or `RDB_FORCE_LANE`; a busy machine or a broker that does not answer keeps the serial order. The parallel-lanes selftest case now reads the start times instead of a wall-clock limit that a loaded machine broke for the old and the new script alike. | `core/gate/check-receipt.sh`, `core/gate/README.md`, `README.md` (2 machine keys), `core/commands/orchestrate.md` step 4, selftest (split on a quiet broker, serial on a busy and a silent one) | this commit |
| R199 | Owner answer (2026-11-29, question dialog in the setup thread: "the integrated AI setting should use the Claude team repo", meaning Claude Code `settings.json`) | `~/.claude/settings.json` was the machine's own file: the installer only printed the hook block (or merged it with `--merge-hooks`), and the plugin list was never merged. `settings/hooks.template.json` is now the team source of `settings.json`: a new `settings` block names `env`, `permissions`, `enableWorkflows`, `autoCompactWindow` and `skipWorkflowUsageWarning`; every `install.sh --apply` merges the hooks (missing entries added), the plugins, the marketplaces and those keys (the named values set, the machine's own entries kept), with a backup first, and `--check` lists each team value that differs. Personal and machine keys stay out of the repository: theme, notifications, update channel, the dangerous-mode prompt, `autoMode` (its environment lines describe the machine) and the local mods marketplace (a path under the user profile). The values are the ones this machine already had, so the first install changed nothing here. `--merge-hooks` is still accepted. | `settings/hooks.template.json`, `settings/merge-settings.js`, `install.sh`, `README.md`, `CLAUDE.md`, selftest (team values set and own keys kept; drift listed by `--check` and cleared by `--apply`) | this commit |
| R200 | Owner order 2026-11-29 ("write to orchestrate master thread about issue and for it to fix it"), project issue #3462, measured by the Master (E1) | A full gate on a loaded PC (about 23 GB of 32 GB in use before any test) went down to 2.1 GB free RAM with 15 node processes using 8.2 GB; `jt.sh` and the gate took their worker grant without looking at RAM, and a 4 GB type check or build beside them is not a jest worker at all. `slots.sh` now has `slot_free_mb` and `slot_ram_workers`: `jt.sh` and every jest lane of `gate.sh` start at most `(free MB - TEAM_JT_RAM_RESERVE_MB) / TEAM_JT_WORKER_MB` workers (2048 and 700, at least 1; 8.7 GB free still carries 9, so a quiet PC keeps its grant) and print the cut. `slot_take` holds a second heavy job while another holds a slot and less than `TEAM_HEAVY_MIN_FREE_GB` (4) GB are free ("queue: waiting for RAM"); the first job never waits. `gate.sh all` left 2 workers to the build lane even when that lane skipped every package; it now does so only when `build_pkgs` names one. Selftest cases for each, with `TEAM_FAKE_FREE_MB` standing in for the free RAM. | 2026-11-29 | `core/gate/slots.sh`, `core/gate/jt.sh`, `core/gate/gate.sh`, `scripts/selftest.sh`, README key rows, `core/gate/README.md`, `core/rules/CLAUDE.md` |

## Applied on 2026-11-29, thirty-third round (learn steps of B480, B481 and B482, sent by the Master, automatic)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R201 | B480-1 (learn step of B480) | `learn-metrics.mjs` looked for "Master batch <id> " with a trailing space, so a brief that reads "Master batch B480. The" gave "session not found" and the learn steps of B480 and B481 each ran a patched scratch copy. The id now ends at any character that cannot continue it, so a period or the end of the text counts and B48 still never matches B480. A selftest case: a session whose brief puts a period after the id is found, the session of a longer id is not; red on the old script. | `core/gate/learn-metrics.mjs`, `scripts/selftest.sh` | this round |
| R202 | B481-1 (learn step of B481; escape #3469: the admin user page scrolled sideways at 390 px, found by the live check after the merge) | The builder self-check item (21) compared screenshots with design frames only. It now also says: on every page the builder changed, with or without a design, at 390 px `document.documentElement.scrollWidth` is at most `window.innerWidth`, because a screenshot does not show a sideways scroll. | `core/rules/builder-self-check.md` | this round |
| R203 | B482 (Master, 2026-11-29: "the check receipt starts separate heavy commands at the same time, so tsc raced the next build in admin/") | R196 ran `heavy.sh` commands of one folder one after the other only when the command itself started with `cd <dir>`. The receipt of PR #3470 wrote them as `bash ~/.claude/gate/heavy.sh sh -c "cd admin && ..."`, so lint, `next build` and `tsc` of `admin/` each got a lane of their own and the type check raced the build. The folder is now the first `cd <dir>` anywhere in the command, a trailing slash or `./` counted the same. Selftest case with the `sh -c` form, red on the old script. | `core/gate/check-receipt.sh`, `scripts/selftest.sh` | this round |

## Applied on 2026-11-29, thirty-fourth round (learn step of B484, sent by the Master, automatic; R205 and R206 by owner decisions 259 and 261; R207 from the learn step of B492; R208 by owner order; R209 to R211 by owner decisions on slop prevention; R212 and R213 from the learn steps of B497 and B498, R214 from the owner decision on B493-2)

| # | From | What | Where | Commit |
|---|---|---|---|---|
| R204 | B484-1 (learn step of B484; sweep PR #3473: 7 of its 17 parked nits were edge-case behaviour, and the builder check list had no line for it) | The builder self-check item (13) covered partial data and the slice boundary of fixtures only. It now also asks, for each function the builder changed, one test per boundary input it can meet: zero, a line already filled in part, a legacy row, a switch of tracking mode. | `core/rules/builder-self-check.md` | this round |
| R205 | B491-1 (learn step of B491, owner decision 259 at 22:16Z: a staging red on 2026-11-29 waited 32 min for its fix batch, brief ready 20:44Z, launched 21:16Z when a slot freed) | The load cap let nothing start while the batch threads were at the cap, so a staging-red fix waited behind GO batches although the red blocks every gate and merge. A staging-red fix batch now starts at once as one thread above the cap; nothing else may go above it. | `core/skills/master-dispatch/SKILL.md` | this round |
| R206 | B487-1 (learn step of B487, owner decision 261 at 22:46Z: the Opus review of PR #3479 raised an owner question, the PR merged, and the answer came as a second PR #3484) | The batch rules let a batch merge with an open owner question only when the question was about a switch, and the PR sizing rule said never a second PR. A batch with an open owner question now always merges when its checks and review pass, and an answer that comes later is built as a follow-up PR; PR sizing names this as its second exception. The wait for the answer before a change reaches production without a further gate stays. | `core/commands/orchestrate.md` | this round |
| R207 | B492-1 (learn step of B492: the batch stopped to ask for a staging login step although a standing approval and a login recipe covered it; the Master answered from that approval, no owner dialog) | The "One browser run" brief rule said only when the run happens. A brief for a live check on a deployed environment now also carries the approved login recipe the project overlay names and says the login needs no owner step. The recipe itself stays in the project, not in this repository. | `core/skills/master-dispatch/briefs.md` | this round |
| R208 | Owner order 2026-11-29 ("implement this nit system to the team repo", owner decision of the same day) | Builders listed every small problem, so the parked lists filled with lines that were gone or not worth a fix (72 open on the rolling list, 305 on the closed parked list). A NITS line is now listed only when it says what a user, the data or the next builder loses and its premise was checked on the integration branch; a failing line is counted as dropped with a one-word reason. A new triage tool runs a one-off pass: Haiku classifies, Sonnet re-checks every medium, high or risky line and a sample, and a tick plan ticks void and `won't fix` lines after a dry run. Six selftest cases, red without the tool, and one more red with the Sonnet guard removed. | `core/rules/CLAUDE.md`, `core/commands/orchestrate.md`, `core/skills/master-dispatch/SKILL.md`, `core/skills/master-dispatch/nit-triage.md`, `core/gate/nit-triage.mjs`, `core/gate/README.md`, `scripts/selftest.sh` | this round |
| R209 | Owner decision 2026-11-29 (slop prevention: reuse step) | The copy-paste check compares 12-line windows, so the same logic rewritten in other words got through. A builder whose diff adds a function, component, helper, service or file now reports `Reuse: <searched> -> <found and used, or none found>`, the PR body carries it, and the Opus reviewer blocks a new piece that duplicates existing code or a missing or false line. | `core/rules/CLAUDE.md`, `core/agents/reviewer.md`, `core/commands/orchestrate.md` | this round |
| R210 | Owner decisions 2026-11-29 (slop prevention: test-weakening guard and shortcut guard) | New `diff-guard.mjs`, run by `check-receipt.sh` on every receipt: it fails fewer expects, a new skip or only, a raised timeout, a looser matcher and a snapshot or golden change not named with a reason in the PR body's `Test changes` section, and a new empty catch, `as unknown as` or `eslint-disable` without a `shortcut:` comment; lines the base had are never flagged. Machine key `TEAM_DIFF_GUARDS` (block by default), and the builder self-check item (23). Selftest: a failing and a passing fixture diff per guard and two receipt cases, red without the tool. | `core/gate/diff-guard.mjs`, `core/gate/check-receipt.sh`, `core/rules/builder-self-check.md`, `config/team-setup.env.example`, `scripts/selftest.sh` | this round |
| R211 | Owner decision 2026-11-29 (slop prevention: monthly ponytail audit) | A monthly whole-repository `ponytail-audit` on the first Monday (a weekly schedule whose prompt checks the date) writes its findings as nit lines; `nit-triage.mjs extract --file` triages them like a parked list, never ticks them, and `merge` writes the worth-it lines for one comment on the parked list. | `core/skills/master-dispatch/monthly-audit.md`, `core/skills/master-dispatch/nit-triage.md`, `core/gate/nit-triage.mjs` | this round |
| R212 | B497-1 (learn step of B497: the Master filed #3489 from parked lines without a premise grep, and two of its three parts were already fixed on the integration branch) | The premise grep of the brief rules covered briefs only. It now also runs before the Master files an issue from parked or nit lines. The nit triage (R208) catches void lines on a whole list; this covers the single issue. | `core/skills/master-dispatch/briefs.md` | this round |
| R213 | B498-1 (learn step of B498: incomplete docs in 4 batches, B319, B488, B497 and B498; B498 changed an options-object signature and left its docs table without the row) | R57 asked to count the elements of a touched doc section against the source, but the builder self-check had no line for it. Item (14) now counts a docs table of a changed function's parameters or an options object's fields against the source, row by row. | `core/rules/builder-self-check.md` | this round |
| R214 | B493-2 (owner decision of 2026-11-30, taken as the setup recommendation while the owner was away; the owner may change it) | A batch merged with an E line read as "PASS apart from a known staging red", so the E line held on no head until a later gate. Step 6 now lets a red E line through only when the red comes from another PR (the diff touches none of the failing files) and its fix PR is already running; otherwise the batch waits for the fix and one gate run, and the report names the red and the fix PR. | `core/commands/orchestrate.md` | this round |
| R215 | B501-1 (learn step of B501: a sweep got all 10 of its lines, fixed 2, 656k tokens per fixed line against 152k to 225k on B490, B494 and B495; 4 lines were too big or needed production data, 1 was void) | The Master sorts a sweep's lines before launch (fix now, too big, needs production data, void) and gives the builder only the fix-now lines. | `core/skills/master-dispatch/briefs.md` | this round |
| R216 | B500-1 (learn step of B500: 11 edge-case nits in B493 to B500; B500's two were a deadline that fires mid-pause and a missing table on a failure path) | R204 asked for one test per boundary input, which reads as data only. The line now also asks for one test per error, timeout or abort branch a changed function adds. | `core/rules/builder-self-check.md` | this round |
| R217 | First nit triage (2026-11-30: 335 lines, 159 worth, none medium or high AND reproduced) and the weekly-review question "Reproduce-first batch", decided (b) by the owner's stand-in on 2026-11-30 (the owner may change it) | A risky medium or high line found only by reading stayed parked under the parking rule. Step 7 of the nit triage sends such lines to one reproduce batch per area, which writes one failing test per line and reports it (it becomes the reproduction of the line's new issue) or ticks the line not reproducible; it never fixes the code and opens no PR. | `core/skills/master-dispatch/nit-triage.md`, `core/skills/master-dispatch/SKILL.md` | this round |
| R218 | First nit triage (2026-11-30): the Haiku classifiers used 5 to 7 tool calls for 50 lines | The classifier reads the cited code for every line it ticks void or not-worth and names what it read; an unread line stays worth: unsure. | `core/skills/master-dispatch/nit-triage.md` | this round |
| R219 | B504 (the Master's first nit triage, about 01:47Z on 2026-11-30, ticked 5 lines won't fix while sweep B504 was fixing them; the sweep then marked them fixed in its PR) | `nit-triage.mjs extract --skip <regex>` leaves out the lines a running batch or sweep holds, and step 1 of the triage says to build that regex from the running briefs. | `core/gate/nit-triage.mjs`, `core/skills/master-dispatch/nit-triage.md` | this round |
| R220 | B504-1 (learn step of B504: its E2 named a real `next start` and was proven by a weaker check; learn S19 covered only e2e specs) | House rules, Expected results: an E line that names a real process is proven on that process, or it is `not run` and the status PARTIAL. | `core/rules/CLAUDE.md` | this round |
| R221 | B503-1 (learn step of B503, B499 the same gap: the live check covered list pages only, and B503 had changed the scan flow) | The live-check brief line copies the whole UI-work list (both accounts, desktop and phone, light and dark) and adds each write flow the change touches. | `core/skills/master-dispatch/briefs.md` | this round |
| R222 | B505-1 (PR #3497 of the first project merged 48 commits behind its base; owner decision of 2026-11-30, (b) file test only, taken by the owner's stand-in, the owner may change it) | The merge guard refuses a merge when a file the PR changes also changed on origin/<base> after the PR's merge base, and asks for a merge of the base plus a delta check. No commit cap. | `core/hooks/merge-guard.js` | this round |
| R223 | R1, the first reproduce batch (2026-11-30: 6 of 6 lines reproduced; it put the whole test code in its report and named two feeds it did not test) | The reproduce brief hands over the whole test code as the fix batch's starting red test, carries a reachable-today mark per line and a recommendation per owner question, and ends with a "Not checked" section (R1, R2). `learn-metrics.mjs` scores reproduce batches (`R<n>`, found by "Master reproduce batch R<n>"). | `core/skills/master-dispatch/nit-triage.md`, `core/gate/learn-metrics.mjs` | this round |
| R224 | B508-1 (learn step of B508: the fix closed the admin id leak in the company feeds, and the settings history kept it, found later as a parked line) | A data-leak fix greps the leaked field and its source through every read model, export and settings view of the same audience, and the PR lists each hit. | `core/rules/builder-self-check.md` | this round |
| R225 | B512 (the Master asked for the opt-in `offline-queue` browser spec as extra proof; it was red 0 of 2 and had not run since a test-only change 11 days before, so the red said nothing about the batch) | A spec the brief names as proof must have passed before: the brief gives its last green run or asks for a run on the base first; a red after a merge is first run five times on the merge parent (B515). | `core/skills/master-dispatch/briefs.md` | this round |
| R226 | B512 (incomplete sweep 3 times in one batch: one reader of a created-empty list flag was fixed, the tag, header total and toast went to the parked list; the same class in B194 and B508) | Builder self-check (3): a field, flag or condition whose meaning changes gets a grep of every reader and every gate that copies it (B511: a gate on bin purpose missed the SERIAL case; B517: a client fix of a flag left four server readers), and each reader gets the change or a named reason in the PR. | `core/rules/builder-self-check.md` | this round |
| R227 | B512 (E1 said no line shows an expected quantity; its test covered only the minus, so the Partial tag passed) | An E-line test covers every surface the line names. | `core/rules/CLAUDE.md` | this round |
| R228 | B514 (sweep 39: a reproduced logo line fixed at 1280 only, with no PARTIAL; E8 not built; the live-check PASS ran the ADMIN account in English at desktop width, the USER account and themes not shown) | A line fixed only in part is `STATUS: PARTIAL` with the open half named, and a live-check PASS names the account, width and theme of each page it ran; a batch whose live check runs after the merge reports done only after it (B517). | `core/rules/CLAUDE.md`, `core/skills/master-dispatch/briefs.md` | this round |
| R229 | B518 (a fix to how a bin count is applied left counts started before the deploy on the old baseline; they need a cancel and restart, which the batch put in its release note) | Builder self-check (24): a fix to a value a record stores at start says in its release-note fragment what happens to records opened before the deploy. | `core/rules/builder-self-check.md` | this round |
| R230 | B516 (the guard sweep of company read routes took its list from the router, but outside the two leak surfaces a route passed on a bare 2xx with no seeded rows; the batch named it in its own nits) | Builder self-check (25): a guard test that sweeps many routes, rows or files seeds data each one returns, or lists the ones it cannot seed as `not proven`. | `core/rules/builder-self-check.md` | this round |
| R231 | Weekly question "Reproduce at once for risky medium lines" (R1 to R5: 27 of 30 risky lines reproduced), decided (b) as owner decision 297 by the owner's stand-in on 2026-11-30 (the owner may revert it in the weekly review) | A medium line tagged risky stock, tenant or auth goes to the next free reproduce batch as soon as a batch reports it, without waiting for a nit triage; other lines keep the parking rule. A same-root-cause hit of the reproduce batch's own grep joins the fix issue with a red-first E line instead (learn R6). | `core/skills/master-dispatch/nit-triage.md` | this round |
| R232 | B525 (the fix moved more stock onto the holding bin, and an older pick gate that treats the holding row as an assigned bin now fires more often; parked for a reproduce batch) | Builder self-check (3), R226: a fix that makes a state more common also lists every reader that branches on that state. | `core/rules/builder-self-check.md` | this round |
| R233 | Cadence gate of 2026-11-30 on the first project (one flaky test failed; the gate output named only the test, so the Master could not grep the failure) | A red gate shard prints its jest log path and the first failure block. | `core/gate/gate.sh` | this round |
| R234 | R8 (2 of 3 lines were chosen by written reconciliation rules; the batch still wrote red tests for the alternative, and the owner stand-in changed both rules into one fix issue) | A line a written rule chose is ticked `not reproducible: rule <n>` but still gets a red test for the alternative and an owner question. | `core/skills/master-dispatch/nit-triage.md` | this round |
| R235 | B527 (the live check at 390 px opened the created-empty list as both accounts, but the gate path the fix changed sits behind a setting that is off on the demo tenant, so it was not run) | A live check of a path behind a setting that is off turns it on for a throwaway record and restores it, or marks the line not run and the status PARTIAL. | `core/skills/master-dispatch/briefs.md` | this round |

## Applied before this repository tracked proposals (2026-11-24)

Tools built on 2026-11-24 (owner: "build the tools"); details in `core/gate/README.md`, "Master tools":

| # | Tool | Where | Tested how | Not tested |
|---|---|---|---|---|
| T1 | Regenerate both shared ORM clients | `core/gate/regen-prisma-clients.sh` (`--check` is read-only) | check mode on both clients, the missing-token case, the no-op run, the trap chain | the generate step itself (batches were running tests and both clients were current); first real run is the next migration merge |
| T2 | Template warm-up before the gate | `core/gate/gate.sh` (`warm` mode; `full-jest` and `scoped-jest` call it first) | `gate.sh warm` on lane A: template ready in 19 s, 4 harness tests pass | inside a full gate run (none had run yet) |
| T3 | Freeze guard | `core/gate/freeze.sh`, the check in `slots.sh` `slot_take` | against a scratch freeze file: a frozen run exits 4 (also through `heavy.sh`), the override, a nested gate run, an expired file | a real freeze during a release |
| T4 | Release preflight gate | in the project repository: its release script and a migration preflight (merged 2026-11-24) | 75 tests (release script, preflight CLI on throwaway repositories), dry run prints the summary; one Opus review and 5 Terra rounds | a real `--write` with a migration that needs review (unit-tested only; filed as a nit) |
| T5 | Ratchet lane cost | `core/gate/learn-metrics.mjs` (`ratchetLaneRuns`, `ratchetLaneMin`) | pattern cases; B272 8 runs 13 min, B269 9 runs 5 min, B273 2 runs under 1 min, S20 1 run 1 min (upper bound) | none |
| G9 | Merge guard | `core/hooks/merge-guard.js`, a PreToolUse hook on Bash and the T3 merge tool | self-check (10 real comment shapes, a throwaway git repository), 11 real PRs through `--check`, 5 piped hook payloads, and one live refused `gh pr merge` | a refusal of the T3 merge tool in a live thread (piped only) |

Rule changes applied on 2026-11-24 (owner: apply the pending proposals; they are in the rule files and tagged `(learn ...)`): the ratchet lane per PR, verdicts posted as PR comments, the delta review for late commits, the 8 Master learn rules in `SKILL.md`, a reviewer nit must cite a diff line. G9 is the merge guard above: it refuses a merge in a guarded repository when no review verdict comment approves the PR head; a clean merge of the base on top of an approved commit passes; the waiver comment is `No-review (head <sha>): <reason>`.

## Rejected

| # | From | Proposal | Rejected | Reason |
|---|---|---|---|---|
| R137 | B349 | A fix brief that widens a shared write path names the callers whose suites the combined check must run. | 2026-11-26 | Owner: covered by R148, the related-tests guard now blocks a check that leaves a related suite out. |
| R124 | B346 | A risky nit in stock, auth, tenant or migration code goes to the nits issue, sweeps never take it, so it waits for a person. | 2026-11-24 | No rule change: the sweep step already says such lines are never swept and move into a real issue. |
| R157 | B362 | A time limit in the brief for a PR held for a second reviewer that is out. | 2026-11-25 | Covered by R161: the second reviewer advises and never blocks, so no PR is held for it. |
| R5 | B272, B275 | Follow-up fixes steered into an open PR run only the suites the fix names. | 2026-11-24 | Already covered: `orchestrate.md` step 4 says "do not rerun passing suites" and "rerun only failed files and the type check". |
| R7 | B269 | The third proposal of the B269 learn step. | 2026-11-24 | No text exists to apply; it is only in one project's learning ledger. |
| R27 | B290 | `issue-ledger.sh` skips umbrella issues the Master holds. | 2026-11-24 | Already covered: `orchestrate.md` Tracker says a parent whose sub-issues carry the work gets status `backlog`; the Master sets it with `issue-status.sh backlog <n>`. No script change. |
| R32 | B295 | A lighter review for test-only PRs. | 2026-11-24 | The evidence (B294, B297, B300, B308, S25, B309) supports today's rule: both reviewers on every PR. |
| B499-1 | B499 | Builder self-check item (24): list each changed function's boundary inputs and name a test for each in the PR body. | 2026-11-30 | Setup thread: duplicate of R204 (one test per boundary input), installed 2026-11-30 01:36Z, after B499 built; judge R204 over the next batches before adding more. |
| B509-1 | B509 | The live-check brief names the offline-queue Playwright spec whenever a diff touches the offline queue code. | 2026-11-30 | Setup thread: covered by R221 (the live-check brief adds each write flow the change touches, an offline replay named), which was not yet installed when B509 ran (install of c137dcc pending). A mapping from source files to a named spec is project data: the project overlay may add one. |
| R3-2 | R3 | A leak-fix brief runs the field grep across all read models before the batch launches. | 2026-11-30 | Setup thread: covered by R224 (the fix greps the leaked field through every read model of the same audience and lists each hit); R3-1 (a reachable mark per grep hit) was folded into R223 instead. |
| B507-1 | B507 | A scope cut that changes production-data reads or deletes needs an owner question before the Master logs it as a decision. | 2026-11-30 | Setup thread: the cut in question (decision 285) only deferred the removal of a read path that is safe to keep; it started no production action, and the production export and delete each still need their own owner OK. The overnight decision rule (decision 271) covers it. |
| B514-1 | B514 | The brief generator checks each "Not yours" line against merged PRs at brief time. | 2026-11-30 | Setup thread: the stale line named a batch that had already merged, so it only kept B514 off files that were free; it did no harm. The real risk, a batch that starts later in the same folder (B517), cannot be seen at brief time, and the merge guard stale-head check (R222) plus the merge of the base before the final commit (builder self-check 12) cover it. |
