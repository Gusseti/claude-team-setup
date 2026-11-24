# Brief rules for the Master

Read this file before you write a batch or sweep brief (`SKILL.md`, Dispatch step 6). `SKILL.md` has a size cap because every Master session loads it; this file has none and is read only when a brief is written. Each line is either a check you run before the brief or a line you put into it. The project overlay (`.claude/team/orchestrate.md`) adds its own brief additions.

## Before you write any brief

- **Stale items.** Before a nits-issue brief, grep each cited `file:line` on `origin/staging` and drop stale items (learn B265). `bash ~/.claude/gate/nits-lint.sh` (from the project, after a fetch) lists the open lines whose file is gone, whose line is past the end, or that have no reason tag (learn G3, G11).
- **Premise.** Run each item's own grep on `origin/staging`: an item with zero hits, or whose fix would change nothing, is ticked or sent back, never sent to a builder. Counts in a brief come from that grep output, never from a guessed glob or an earlier report. A claim about behaviour is checked by reading or running the test that would show it, not by grepping the cited lines (learn S20, B276, B298).
- **Paste text.** Text you hand a builder to paste (a doc cell, a comment, a note) carries only a claim you checked against the row it changes and the newest dispatch-ledger run for that item (learn S23).
- **Same shape.** When an item names a bug shape at `file:line`, grep that shape across the folder and write the count into the brief. Before a brief for "N call sites", read the function they all call: one change there may cover them all (learn B313, B316).
- **Optional items.** An optional item is left out when its files are in an open staging red or in another live batch's brief (grep both before the launch). If it stays, the brief says the builder commits each finished item on its own, so a withdrawal keeps the done part (learn B279).
- **Deferred twice.** A nits item that two batches or sweeps left unfixed gets its own batch at the next launch, or is closed with a reason; count the deferrals with `grep -c "#<n>"` in `dispatch-ledger.md` (learn B282).
- **A small nit in a barred folder (owner 2026-11-24, learn B288).** A one-line nit in a folder a brief would bar goes into the next brief for the same area as a named file; it never gets a batch of its own.
- **Colour questions.** An owner question about a colour or token quotes the current CSS value (learn B265).
- **Migrations.** A migration brief says "scope first": a migration is named only after a read-only check shows it is needed (learn B270).

## Lines by kind of work

Add the lines of every kind that fits the batch.

- **Doc sweeps (owner 2026-11-24, learn S28).** Do not launch a sweep that proves a doc sentence by sentence: five of them opened 9, 6, 20, 11 and 9 tracked lines, about as many as they closed, at up to 4.7M tokens each. A doc line is fixed when a guard or a reader reports it; prefer a guard that fails when a doc names a file, component or route that no longer exists.
- **A rewritten doc paragraph.** "Every sentence of a paragraph you touch, kept or new, gets a row with the file and line of the code that does the thing (never a comment or a description string). Count the sentences against the rows before the push. A grep behind 'nothing', 'no', 'only', 'every' or 'all' covers the whole repository, the test folder included, and the row states the scope searched." The reviewer brief says: "check what a sentence says; a false statement is blocking" (learn S26, S27, S28).
- **Proof that needs credentials.** A nits item whose proof needs staging credentials the builder does not have is ticked only after its code merges and the proof is run; its line stays open until then, and the brief names who runs the proof (Master or owner) (learn B285).
- **Dependency bumps.** Dependabot minor and patch PRs go as ONE combined batch PR, proved in a fresh clone outside the repo with its own install; the shared install is never touched; a major bump gets options and a recommendation on its own PR only (learn B281).
- **After a dependency merge.** The shared installs are stale until a refresh with no thread running: log `DEPS STALE <packages>` in the dispatch ledger and the status file; no thread runs an install in the shared install (learn B281).
- **After a runtime dependency merge (owner 2026-11-24, learn B281).** Once the deploy is live, run one staging smoke of the path the bumped package serves (one mail send for a mail library); build and unit proof alone do not check that path.
- **Test moves.** A batch that only moves tests from one style to another names 8 to 10 files and about 50 text reads, one such batch per test area at a time. Its old-to-new table lists each old assertion with the role and the record state it ran under (learn B296, B305, B308).
- **A shared recorded file.** A batch that edits a shared recorded file (a registry, a golden, a generated doc table) merges the integration branch right after its first commit and again before the first review. Never run two such batches at once (learn B318).
- **Codemods, parsers and scanners (owner 2026-11-24, learn B326, B328).** A codemod batch gets a 120-minute box, and the brief says: "Put the codemod's output into the PR as a dry-run diff and get it reviewed before you apply it to the tree." Every brief for a hand-written parser, tokenizer or scanner says: "When a second fix round starts, stop and report to the Master with what is left." One codemod batch took 121 minutes and one parser batch 157 minutes on a 60-minute box.
- **A drain.** The message that asks threads to finish names a hard stop time; a thread still running then is interrupted with a handoff. The last thread of one drain held a machine-wide install for 2 hours (learn B328).
- **A PR of docs and release-note fragments only.** It runs no jest suite: its proof is the claim table, the doc guards and the fragment check. One doc sweep ran 26 test runs on 0 code files (learn S35).
- **Every sweep.** "Your report names the sections or lines of the small-problems issue you did not open." A side note is not enough: one sweep left a section of 113 lines unopened and the Master had to queue it by hand (learn S35).
- **Dead-file sweeps.** A sweep that removes dead files first lists every candidate with one importer search over the whole tree (relative and alias import forms, barrel exports, dynamic imports, test mocks) and deletes every proven-dead file in its own PR (learn S33).
- **Every batch.** "Nothing is dropped as low value: every finding you do not fix is a line in your nits comment, and your report links that comment" (learn B305).
