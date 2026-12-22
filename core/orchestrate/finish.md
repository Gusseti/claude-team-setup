# Orchestrate: review, fix round, landing, report

Read this file at Workflow step 3 of `~/.claude/commands/orchestrate.md`, and again before the report.

## Review, full check and live check, at the same time (owner)

- Start when every builder has committed and pushed and the PR is open, without waiting for a type check or a test first: in ONE turn, the review (path R), the full check with `--all` (`check.md`) and, for a changed screen, the live check (`ui.md`). The docs are written in parallel too.
- Ask for no review until the PR body is final for that head except the receipt line: the map of every `E<n>` to its test, and the evidence of each expected result. First run `node ~/.claude/gate/jt-runlog.mjs check <each E-line test file>` in the worktree; a `NO-RED` file goes back to its builder.
- A sentence in the PR body, release note, file header, comment or plan row that says all, every, only or "the one" about who writes or exposes something is checked with `git grep` on that head first and names what it leaves out.
- Path S: the same, and you read your own diff meanwhile and post `No-review (head <sha>): self (no critical area)`. Then the fix round, if anything is red, and the landing.

## One review, one fix round (owner)

1. Wait for all of them. Gather every finding of the verdict, blocking items and small fixes alike (an APPROVE's too), every red of the check and every defect of the live check as ONE list.
2. Each owning builder gets all of its items at once, with the report path, and fixes them in one commit, never one commit per finding. Text-only fixes (comment, hint, test name, release note) in the PR's files go into the same commit.
3. Run the type check of the touched packages.
4. Ask for ONE delta review of the final head that reads only the fix diff (`git diff <reviewed-head>..HEAD`): an Opus agent with `review.md` at `effort: "medium"`, high when the fix changed more than the findings asked for. A fix that changes only text or only tests gets the `No-review` comment instead.
5. You start no second fix round yourself. When the delta verdict still asks for changes, report the point to the Master with your view. The Master may order ONE second, small fix for a real fault (owner): that fix only, a delta review of its commit, the full check on that head, then the merge. A third or later one the Master may order too (owner), but only when all three hold: it is a few lines, the reviewer has already tried it, and nothing goes in that is worse than on staging; the Master tells the owner afterwards. Any other further round needs the owner. A red of the full check in `land.sh` after the fix round is not one: the owning builder fixes it, and a fix that changes code gets a delta review of its commits only. Apply the blocking bar to the delta verdict yourself: points new on code the first review already read, and unreachable or OFF-switch points, move to the PR body or a follow-up. With one reviewer the merge guard holds the PR until that reviewer approves the head; a `Ruling` comment opens it only when another verdict approves it.
6. A finding that still meets the bar after that: revert that task's commit and ship the rest, when the revert is clean and no other task of the PR builds on it. Otherwise the PR stays open and your report names the finding, the PR and the round count.

- A red E line blocks the merge unless the red comes from another PR (this diff touches none of the failing files) and a fix PR for it is already running; otherwise wait for that fix and one gate run. The report names the red and the fix PR.
- A codemod's output goes into the PR as a dry-run diff and is reviewed before it is applied to the tree. When a second fix round on a hand-written parser, tokenizer or scanner starts, stop and report to the Master with what is left.

## Landing (owner): one command, one wake-up

When the verdict or waiver is posted and the PR body is final, start from the PR's worktree with `run_in_background: true` and end your turn:

`bash ~/.claude/gate/land.sh <PR> --close <issue> [--close <issue>] --note '<what is done, for the issue>' -- '<check command>' ['<check command>' ...]`

It runs the full check with the commands of `check.md` (commands that passed on the same head are kept), asks the merge guard, merges into the integration branch, waits until the deploy is live, closes the named issues and takes the claim label off. Read only its last line:

- `LAND: DONE`
- `LAND: STOPPED at <step>`: nothing merged. Fix that step and start it again.
- `LAND: MERGED, NOT LIVE`: read the deployment by `log-reads.md`, then close the issues by hand.

Leave out `--close` for an issue that still needs its live check on staging or is only partly fixed. A migration PR is refused: it merges by hand by the migration rules. The script never merges into a production branch.

## Report

- Changes, models that ran, verify result, review verdict, claim audit, follow-ups, `BUG:` lines (at most 3, or none), each PR after the first with the PR sizing exception it used (or `none fits`; also in the ledger DONE line), decisions needed. Each decision has a recommended option, or `no recommendation, because <reason>`; a question without a recommendation waits for the owner. Ledger first.
- Name every test or spec that was written or changed but not run; an e2e spec proven only by a text guard is "not run".
- Rule text leaves a project instruction file only when the issue asks. A batch that removes or moves such text says so in line one of its report and lists the paragraphs.
- **Live check of a UI PR.** One that ran before the merge is enough, when the screens a later fix changed were looked at again (`ui.md`). One that runs on staging after the merge comes before the issue closes, and the batch is logged done only after it. It never replaces your report. A UI PR behind a work-mode lock, or one that changes a shared mount (providers, nav, app shell), also loads each changed shared page once on the lists company before the issue closes. A UI PR behind an OFF switch checks the OFF path (legacy page unchanged) and leaves the ON path to its switch issue.
- A turn that starts because your own background command ended does not end while the report is unsent: send it in that turn, or wait again on what still runs.
- **Close-out order:** send the DONE report to the Master (`t3_thread_send`, mode queue) first, then release your worktree and run `clean-worktrees.sh`.

## Bug fixes, codemods, flakes

- **Escape becomes a guard (owner).** A bug fix also adds the test, lint rule or ratchet that would have caught it, failing before the fix. When the bug escaped from an earlier batch, the PR body says which guard was missing. It states the cause as proven (with the reproduction) or not proven; not proven leaves one tracked line on what to capture at the next hit.
- **Codemods in the repo.** A batch that converts files by script commits it with a dry-run flag in the repository (the overlay names the folder), never in scratch, so the next slice of the umbrella issue reuses it.
- **Flake proof.** A flake fix proves itself by running the flaky file 3 times alone and its area once, never every neighbouring suite 3 times.
