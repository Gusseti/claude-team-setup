# Orchestrate: tracker (claim, close the loop, expected results, ledger)

Read this file before the first claim and again before the first close.

## Claim before any work

- Never work an unclaimed issue, and check first that nobody has it. Claimed means: the claim label (also the older `agent: claude` and `status: in-progress`), the native GitHub status In progress, or, with several people on the project, an issue assigned to another person or carrying another person's claim label.
- At the claim: the label, `bash ~/.claude/gate/issue-status.sh progress <N>...` and the comment `Claimed: branch <name>`. When the PR is open and under review: `issue-status.sh review <N>...`.
- Never touch issues with the cloud claim label (`TEAM_CLAIM_LABEL_CLOUD`). Never assign the owner on an agent claim (`--add-assignee` only for `status: owner-action`/`owner-decision`).

## Close the loop on every merge, same step

- PR bodies say `Refs #N` and whether the PR fully or partly fixes it (`Closes #N` does nothing: only `main` merges auto-close).
- Read the E map of the PR before you close. An E line that is `not run` keeps the issue open as partly done, with the line named. Only a line the issue's own text defers to later work does not hold it; the close comment then names the line and the issue or phase that owes it.
- Done: `gh issue close N --comment "Merged in #PR: ..."` (this sets the native status by itself). Closed means merged into staging with tests and the one review, not gated or deployed.
- Not done: comment exactly what is NOT done or verified. Unless a builder is still on it, remove the claim label (and an old `status: in-progress`) and run `issue-status.sh todo <N>`, or `backlog <N>` when it is blocked, waits on the owner or is a parent whose sub-issues carry the work.
- A guard issue (a test, lint rule or spec that must catch a fault) closes only when the default check of a pull request runs the new guard: grep the check script for its name. A run by hand or behind an opt-in flag does not count.
- On a shared issue a batch edits only its own comment, never labels or status.

## Goal and expected results (owner)

- An issue states `## Goal` and `## Expected results`, numbered `E1. <input or state> -> <outcome>` (`bash ~/.claude/gate/issue-lint.sh --template`; no code change of its own: `No-results: <reason>`).
- Before filing pipe the body through `issue-lint.sh --stdin` with `TEAM_ISSUE_LINT=block` (warn mode exits 0); before a claim run `issue-lint.sh <N>...`. An issue it flags is not started: write the missing parts into the body from its evidence, or make it `status: owner-decision` with the question.
- The brief carries the E lines verbatim. In a critical area each E gets a test that fails without the change; outside one the change gets one such test and its other E lines a `manual:` step. A result that says a behaviour stays as it is is written `E<n> (regression guard). ...`. The PR body maps every `E<n>` to its test or `manual:` step.
- **Conditions for another issue.** What the batch or its review leaves for another issue is a comment there, as expected results numbered on from the highest `E<n>` in that issue and its comments, posted before the batch reports. A phrase in the PR body or a checkbox is not enough.

## Ledger and owner questions

- At the end of every batch and before every status and final report run `bash ~/.claude/gate/issue-ledger.sh` and act on every line; the final report has a claim audit (claimed, closed, noted, released).
- Owner follow-ups become `status: owner-action`/`owner-decision` issues with the exact step or question.
- A batch with an open owner question merges into the integration branch when its checks and review pass (a question about a switch with the recommended choice); line one of its report says so, and a later answer is built as a follow-up PR. It waits for the answer when the change reaches production without a further gate.
