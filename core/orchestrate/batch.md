# A Master batch: the rules that are the same for every batch

Read this when your first message says "Master batch B<n>". The message itself holds only what is special to the batch: the issues, what the Master checked, who works beside you, the branch, the review path and the proof. Where the two differ, the message wins.

## Before you start
- Read `~/.claude/commands/orchestrate.md` and run the batch by it, with the project's CLAUDE.md and `.claude/team/orchestrate.md`.
- The severity in the message sets the effort: `EFFORT=medium` means your builders run at medium too, else high.
- The Master checked the premise on the commit it names. What the message calls "from the audit" is read in the code, not run: search again yourself. A premise that does not hold: say so in the issue with the proof, close it and build nothing.
- Read the first lines of `master-status.md` (`head -8`) only before a real-DB run or a merge.
- Build only the issues of the message. An issue that grows past its size is left out with a line to the Master: do not hold the others for it. For a `status: owner-decision` issue read its comments first; build only if it is answered.

## While you work
- One builder subagent per part, at the same time, with disjoint file lists. Stay out of the files of the batches the message names; when you need one, make the smallest possible change and merge the integration branch before the check.
- One PR for the whole batch, one commit per issue, up to about 30 changed files. A bigger batch makes a second PR (`git-pr.md`, owner). Push the first commit and open a draft PR within 20 minutes. The time box runs from the claim to an open, complete PR: 60 minutes in a normal batch, 90 in any other, unless the message says so.
- When all builders have pushed and the PR body is final, start the review (or your own read on path S), the full check with `check-receipt.sh --all` and, for a changed screen, the live check in ONE turn, then ONE fix round, then `land.sh` (`check.md`, `ui.md`, `finish.md`).
- You may merge your own PR into the integration branch when the project's CLAUDE.md allows. Nothing goes to production, and no request goes to production.
- Small problems: fix the small and safe ones in the files you change and drop the others. Only a real bug goes into the report, as `BUG: path:line - what goes wrong, and for whom - <reproduced|reasoned>`, at most 3.
- The ledger is `<main root>/.claude/reports/dispatch-ledger.md`, and there is no other. Append to it only a login claim (`ui.md`) and your DONE line.
- Usage limit hit: write `.claude/reports/<YYYY-MM-DD>-B<n>-handoff.md` with what is done and left, send the report, stop.

## Report
Only when the owner is needed, a migration PR is ready, or the batch ends: `t3_thread_send` to the thread `TEAM_MASTER_THREAD` of `~/.claude/gate/team-setup.env`, mode `queue`, at most 6 lines:

```
Report B<n>: <owner | migration-ready | done | blocked>
PR: #<n> merged | open head <sha> (migration yes/no)
Tests: <what ran or did not>
Review: Opus <verdict> | self (no critical area)
Open: <parts left with issue numbers, BUG lines, or "none">
Owner: <exact question with options, or "none">
```

Then close or note every issue, release the claims, run `clean-worktrees.sh --apply` and stop. The thread is not used again.
