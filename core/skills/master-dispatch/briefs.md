# Brief rules for the Master

Read this file before you write a batch brief (`SKILL.md`, Dispatch step 6). Each line is a check you run before the brief or a line you put into it. The project overlay (`.claude/team/orchestrate.md`) adds its own.

## Before you write any brief

**Facts**

- **Premise.** Run each item's own grep on `origin/staging`, also before you file an issue from a `BUG:` line, an old note or a review answer. The body carries `Premise: <command on origin/staging> -> <what it showed>`, written from the output. An item with zero hits, or whose fix would change nothing, is ticked or sent back, never sent to a builder.
  - Fetch first and read every premise on the remote integration branch (`git grep` or `git show` on it), never in the working tree.
  - Counts come from that output, never from a guessed glob or an earlier report. What stays or is left after the batch is checked the same way.
  - A claim about behaviour is checked by reading or running the test that would show it. A correction posted to a running batch gets its own grep for each new code fact.
  - Compare each brief line with the Answered section of the decisions issue and the open issues of the same epic; drop or flag a line they contradict. An E line that names an error code names the guard that answers first. A hand-written fact in a data file or doc names its code line.
- **Main checkout.** At every tick and before a launch fast-forward it when it sits on the integration branch (`git merge --ff-only origin/<integration branch>`; `ticks.md`, "Main checkout drift"). Modified tracked files are no reason to skip it, as long as no incoming commit touches one of them: compare `git diff --name-only HEAD origin/<integration branch>` with `git diff --name-only HEAD`. A file in both lists: do not merge, say that the checkout is behind and name the file.
- **A code fact carries its grep (owner)** (a route, column, role or path exists, a role reads a route), or it is written as a question. `issue-lint.sh` warns `NO-PATH` or `NO-SYMBOL` for a backticked path or identifier that is not on the branch.
- **A Goal wider than its grep.** When the Goal names a state the grep cannot see, run one more grep per missed shape and write each count; every shape goes into the Expected results or Out of scope, or the Goal is narrowed. For a translation goal the live check reads the visible page text, not only the toasts.
- **"Only this path".** A claim that only one path writes, reaches or exposes a state names every writer of that field from `git grep` on that commit, each marked in or out with its reason; without that list the claim is not made.
- **Same shape.** When an item names a bug shape at `file:line`, grep that shape across the folder and write the count into the brief. For "N call sites" read the function they all call first: one change there may cover them all.
- **A measurable premise** ("the new method names fewer tests"): measure it before the brief, or make it step one with a stop.
- **Paste text** for a builder carries only a claim you checked against the row it changes and the newest ledger run for that item.
- A built-in `Plan` or `Explore` agent cannot write a file: ask for the full text in its final report, or use `general-purpose`.

**Expected results**

- **Goal and expected results (owner).** An issue the Master files passes `TEAM_ISSUE_LINT=block bash ~/.claude/gate/issue-lint.sh --stdin` first (`--template` prints the sections). Before a batch brief run `issue-lint.sh <N>...`: an issue with a `WARN` gets its goal and numbered results written into the body before the launch, or leaves the batch as `status: owner-decision` with the question. The brief quotes the `E<n>` lines, each as `<action> -> <outcome>`, never as prose.
- **A view a line names** is grepped for the thing the line says it shows; a test file or snapshot it names is looked up with `git ls-files` on `origin/staging`. A builder that finds a false line reports `STATUS: PARTIAL`; it does not narrow the line and report done.
- **One form on many panels.** A line that gives several panels one shared form names the behaviour each keeps (a pop-over closes by backdrop tap, Escape and close control, and focus returns to its trigger), one test case each. A width where the look changes gets a case for the new look.
- **Literal output** is copied from what the shared formatter returns, or written as "formatted by `<function>`".
- **A route change names its screen:** the page path that reaches the route, or "no page caller". A client change that sends an old route a new kind of input names what the route writes for it; when it writes a row that two lists or users share, a line runs two of them.
- **A result that stays as it is** is written `E<n> (regression guard). <input or state> -> <outcome that stays>`, also for a line copied from an older issue that already holds today; `red before` is only for behaviour you saw missing on `origin/staging`. Grep the existing cases for behaviour another E line changes: a case that pins the old behaviour is named as expected to flip.
- **A late change of behaviour.** One that a review fix adds after the E map goes in the PR body and the release fragment with every changed figure.
- **E lines against the limits.** Read each E line against the brief's limits (no server change, no migration, one package), and check that a numeric line can hold for the set it names. A line that needs a forbidden change is asked or split off before the launch; a split line is written into the issue that will own it, and the report says "owed to #<n>".
- **Every reader of a changed thing.** A fix that changes a figure, a guard, a shared field or flag, a query shape or a session-exit path lists every reader, caller and sibling site (server and client); each gets an E line or an Out of scope line with its reason.
- **Test weight follows risk (owner).** A critical area gets one test per E line, real DB where it matters. Outside it a change gets one test for its main E line; the brief names the line when the choice is not obvious, the others are `manual:` steps. A copy or style change gets a `manual:` E line and no test unless behaviour changes. A bug fix adds one case to the existing suite of its subject, never a new file named after the bug or batch. No new test reads source code as text; a test of a tooling script stays under 30 s alone. The brief names the proof suites of each area it changes or deletes.

**Owner questions**

- **A switch question.** The brief says: "If the batch ends with an owner question about whether a behaviour sits behind a switch, merge into the integration branch with the recommended choice and say so in line one of the report; wait for the answer only when the change reaches production without a further gate."
- **Never a builder's choice:** who may see or do what goes to the owner as a question before the issue closes. For a branch that keeps personal data or adds privacy text the owner decides before the launch, or the Master writes the less-data branch.
- **An unnamed stock case.** The batch rules on it when the issue's purpose decides it (no double promise of stock) and says so in line one of its report and in the PR body; the Master asks first only when the ruling changes a figure a user can already see.
- A question about a colour or token quotes the current CSS value.

**Scope and size**

- **Overlap.** Compare the files of the new items with those of the open PRs of the other batches. When two would change the same hunk, one batch (the one nearer its merge) owns it and the other brief says "wait for the merge of PR #<n>, then merge `origin/<base>`". A batch that fixes a red integration branch goes at once. When one batch changes routes another builds against, both briefs say so, and the changing batch sends the Master the new fields, statuses and error codes when it first pushes them; the Master forwards them.
- **Optional items** are left out when their files are in an open staging red or in another live batch; else the builder commits each finished item on its own.
- **A late item** goes to a new batch, unless the running one has no open PR yet and the item is in the same files.
- **One feature issue per PR (owner).** Up to 3 small issues share one batch and PR: each about 50 changed lines or fewer, none labelled `risk: critical`, `risk: migration` or `type: security`.
- **A size cap** (files, strings, E lines) is checked when the issue is filed and repeated in the brief as a number.
- **A fix idea is not a decision.** Mark it as untested and name what to check, or state only the result wanted.
- **A migration brief** says "scope first": a migration is named only after a read-only check shows it is needed.
- **A job that is live on production** names the production value of its switch, read read-only by the Master at launch.

## Lines by kind of work

Add the lines of every kind that fits the batch.

- **Every batch.** "A branch with one commit and an open PR within 20 minutes of the launch, or one line to the Master with the blocker." "Fix the small and safe problems in the files you change before the review; drop the rest without writing them down; report only a real bug, as a `BUG:` line." Ask for verdicts "on the final PR head", never "on the merge head".

**Docs and rules**

- **Doc proofs (owner).** No batch that proves a doc sentence by sentence. A doc line is fixed when a guard or a reader reports it; prefer a guard that fails when a doc names a file, component or route that no longer exists.
- **A rewritten doc paragraph.** "Every sentence of a paragraph you touch, kept or new, gets a row with the file and line of the code that does the thing (never a comment or a description string). Count the sentences against the rows before the push. A grep behind 'nothing', 'no', 'only', 'every' or 'all' covers the whole repository, the test folder included, and the row states the scope searched." The reviewer brief: "check what a sentence says; a false statement is blocking".
- **A PR of docs and release-note fragments only** runs no jest suite: its proof is the claim table, the doc guards and the fragment check.
- **A trim of a project instruction file** is asked for only when the issue does; the owner hears of it before the merge.

**Dependencies**

- Dependabot minor and patch PRs go as ONE combined batch PR, proved in a fresh clone outside the repo with its own install; the shared install is never touched. A major bump gets options and a recommendation on its own PR only.
- After the merge the shared installs are stale until a refresh with no thread running: log `DEPS STALE <packages>` in the ledger and the status file. After a runtime dependency, once the deploy is live, run one staging smoke of the path the package serves (one mail send for a mail library).

**Tests, guards, flakes**

- **Test moves.** 8 to 10 files and about 50 text reads per batch, one such batch per test area at a time. The old-to-new table lists each old assertion with its role and record state.
- **A shared recorded file** (a registry, a golden, a generated doc table, a count baseline): merge the integration branch right after the first commit and again before the review; a second batch on it waits for the first one's merge.
- **A flake nobody has reproduced** gets a capture-only item, never a place next to a critical issue: the builder adds a log line, a timing or the name of the slow step and nothing else. It names suspects as suspects and says "find the cause first, never raise a timeout or add a retry". The capture-only item closes on the first capture that names the cause, or after the number of green runs it states. A flake issue that gets a fix closes only after one green full gate run on staging with that fix. In the final check a failing file of an open flake issue is rerun alone on the final head, both runs in the receipt, its log lines on that issue.
- **A red whose cause is out of scope** names the issue that owns the cause (file it before the launch) and asks for the line "cause stays open in #<n>" in the PR body.
- **A new guard that finds a live bug.** A fix of about 3 source lines goes into the same PR as its own commit. A bigger one is filed, the guard lists that site as a known exception with the number, and the PR body says "cause stays open in #<n>".
- **A test that needs a value from the source** uses a one-line `export` of it, also under a ban on source changes; it never copies a private regex, constant or list.
- **A path that keeps leaving follow-ups (owner).** When two fixes in a row in the same files each leave a medium line, the next batch first writes one test matrix of every state against every input, reports the red cells and fixes from them.

**Code by script, write paths, speed**

- **Codemods, parsers and scanners (owner).** A codemod batch gets a 120-minute box and: "Put the codemod's output into the PR as a dry-run diff and get it reviewed before you apply it to the tree." A hand-written parser, tokenizer or scanner: "When a second fix round starts, stop and report to the Master with what is left."
- **Dead files.** First list every candidate with one importer search over the whole tree (relative and alias imports, barrel exports, dynamic imports, test mocks), then delete every proven-dead file in its own PR.
- **A cross-cutting write-path change (owner)** sizes its fallout first: after the source change, one run of the real-DB suites that name the changed paths, no fix, with the red count in the PR body. Above 10 red suites the test fallout is a batch of its own.
- **A speed goal** is judged by the test runner's own per-suite time or by a wall-clock run in a quiet window, and its target has a profile behind it.
- **A document parser (owner).** Ask the owner for one anonymised sample or a variant list before the build (no customer content in any file); the test covers each variant.

**Screens and live checks**

- **A design-led UI issue.** Each design frame (the phone frame at 390 px and each desktop breakpoint) has its own `E<n>` line, and the builder compares its screenshot with the design before the PR. A colour or chart change names each chart and the pairs it draws together, looked at in light and dark.
- **A role-gated field.** A fix that shows or hides a field by role names the sibling pages that show the same field as E lines; the batch fixes them when they use the same helper and need no design choice, and lists the others with the reason.
- **One browser run (owner)**, never one per fix round: beside the review on a local stack when the results show in the UI and the overlay names one, with a second look only at the pages a fix changed; otherwise on staging after the merge (`~/.claude/orchestrate/ui.md`). The brief copies the UI list of `orchestrate.md` (both accounts, desktop and phone width, light and dark) and adds each write flow the change touches (a scan, a save, an offline replay). The PASS line names the account, width and theme of each page; a combination it did not run is `not checked`. It also covers each page that imports a changed shared component.
  - On staging: confirm that staging and the test company can reach the path. One they cannot reach gets `Live check: not run (<why>), proven by <test>`, which alone makes no batch PARTIAL; a path staging can only fake is `synthetic keys only`. The batch reports done and closes the issue only after the deploy wait and that check.
  - **Accounts (owner).** The brief names a login of its own for the batch from the overlay's list and the approved login recipe, and says that the login needs no owner step.
  - **Records and switches.** A live check that creates records on the demo tenant deletes them, or lists each one it leaves and who removes it. It records a switch's value before the first write and ends at that value. A changed path behind a setting that is off: turn it on for a throwaway record and restore it, or mark the line `not run`, and the status is PARTIAL.
  - **A spec named as the proof** must have passed before: say when it last ran green, or ask for one run on the base first. A spec that goes red after a merge is first run on the merge parent, five times in a row (`--repeat-each=5`), before anyone reads the source.
- **Proof that needs credentials** the builder does not have: the item is ticked only after its code merges and the proof is run, and the brief names who runs it (Master or owner).

**Stopping threads.** The message that asks threads to finish names a hard stop time; a thread still running then is interrupted with a handoff.
