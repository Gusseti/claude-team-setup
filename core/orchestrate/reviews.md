# Orchestrate: verdicts, late commits, small problems

Read this file before you ask for the review.

## Verdicts on the PR

- The reviewer's verdict is its own PR comment, posted when the review ends (reviewer, verdict, head SHA, blocking items); your ruling is a separate one. A PR without a verdict or a waiver is not reviewed.
- A commit after the verdict gets a delta verdict from an Opus reviewer before the merge. Exceptions: a commit that changes only comments, docs or release notes, or only test files, and passes its check, gets `No-review (head <sha>): text-only` or `No-review (head <sha>): test-only`; a clean merge of `origin/<base>` with a passing check needs nothing. The merge guard refuses a head with own changes after the reviewed one.
- A reviewer whose last verdict is REQUEST CHANGES on an older head and that cannot run on the final head holds the merge: the PR stays open until a verdict on the final head exists, or the owner decides. A `Ruling` comment does not replace that verdict.

## Small problems (owner): no list

- Before the review the batch fixes the small problems in the files its PR already changes, when the fix is small (about 30 lines) and safe: one pass, one commit. The review's small fixes go into the one fix round. Everything else is dropped: not written down, not counted, not posted on an issue.
- A suggested fix is a hint: check its path and premise against the code first, and fix only the part the code supports. A point that offers two fixes takes the smaller, text before code. A text-only fix in a file the PR touches is made before the merge, with its waiver comment. Never start a new review round for a small point.

## A missing test on a critical path (owner)

When the reviewer lists a `Missing tests` item on a critical path, run that mutation before the merge, in the PR's worktree with no uncommitted tracked change:

1. Make the change the item describes with `Edit`.
2. Run the named suites once through `jt.sh` with `TESTDECK_NO_CACHE=1` (a cached green proves nothing; the mutation run is the reason the PR body names).
3. Take the change back with the reverse `Edit`, never with `git checkout`, `restore` or `stash`. `git diff --quiet` must pass before anything else runs.

A run that stays green means the test is missing, and it is written in this PR. Elsewhere the item follows the fix round.

## What is passed on

A batch never files an issue for a leftover. Its report names only: work that must close before an OFF switch is turned on (one line per switch), a staging red, an owner step, an expected result that is not met, and at most 3 `BUG:` lines in the format of the house rules ("Small problems"). The Master files an issue for a `BUG:` line that holds on `origin/<integration branch>`, or drops it.
