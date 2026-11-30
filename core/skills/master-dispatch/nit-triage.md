# Nit triage (owner decision 2026-11-29)

A one-off pass over the open lines of a parked nits list. It ticks the lines whose problem is gone and the lines that are real but not worth a fix, and keeps the rest open. The Master runs it when the owner asks; it is not part of the tick loop. New lines are held back at filing time by the worth test in the house rules ("Small problems"), so the list should not fill up again. The monthly audit (`monthly-audit.md`) sends its findings through the same steps.

The script is `~/.claude/gate/nit-triage.mjs` (usage at its head). Run every step from the project repository after `git fetch origin`. Every file goes to the reports folder as `<YYYY-MM-DD>-nit-triage-*`.

## Verdicts

Each open line gets one of three verdicts, judged against `origin/<integration branch>`, never against a worktree:

- `void`: the premise is gone. The cited file or code no longer exists, the code was already fixed, or the behaviour the line names no longer happens. The reason names the evidence (`gone: file deleted in #3412`, `fixed: guard at line 88`).
- `worth`: real, and leaving it costs something concrete: a user sees a wrong result or a blocked flow, data can be wrong, lost or leaked, or the next builder is misled (a comment that states a false rule, a flaky test that hides reds). A line that waits on an owner decision is `worth` with the reason `owner decision`. It stays open; a `worth` line that is medium or high and reproduced gets an issue and a batch as usual.
- `not-worth`: real, but leaving it costs nothing a user, the data or a builder would notice: style, naming, an unreachable path, a cold path that is a little slow, a test-only polish. It is ticked as `won't fix: <reason>`.

When unsure, choose `worth`: a wrong `worth` costs one more open line, a wrong tick loses a real problem. A line tagged `[reason: risky ...]` (stock, auth, tenant, migration) is ticked only after the Sonnet re-check agrees.

## Steps

1. Extract: `node ~/.claude/gate/nit-triage.mjs extract <issue> [<issue>...]`. It prints the open lines per issue and writes `...-lines.jsonl` plus chunk files of 50 lines.
2. Classify: one background `Agent` per chunk file, `model: "haiku"`, with the classifier brief below. Run them in parallel; each writes `<chunk file without .jsonl>-verdicts.jsonl`.
3. Re-check: `node ~/.claude/gate/nit-triage.mjs sample --lines <lines file> --verdicts <each Haiku verdicts file>`. It picks every medium, high or risky line and a fixed 10 % sample (at least 5) of the rest. Then ONE `Agent` with `model: "sonnet"` runs the re-check brief on that file and writes `...-recheck-verdicts.jsonl`. When the Sonnet agent disagrees on more than a quarter of the sampled low lines, re-run Sonnet on the whole chunk those lines came from before you merge.
4. Merge: `node ~/.claude/gate/nit-triage.mjs merge --lines <lines file> --verdicts <Haiku files...> --verdicts <Sonnet file>` (Sonnet last: it wins). It writes `...-report.md` and `...-plan.json`, and refuses to write them while a verdict line is malformed.
5. Read the report. Then run the tick commands: `node ~/.claude/gate/nit-triage.mjs apply --plan <plan file>` is a dry run; the same command with `--apply` edits the issue body and the comments. A line changed since step 1 is skipped and listed, never forced.
6. Tell the owner the counts in one line with the report path, and give the `worth` lines that are medium or high and reproduced their issues and batches as usual.

## Classifier brief (Haiku, one per chunk)

> Read-only. Classify each line of `<chunk file>` (one JSON object per line: key, text, sev, proof, risky) as `void`, `worth` or `not-worth` by the rules in `~/.claude/skills/master-dispatch/nit-triage.md`, section "Verdicts". Check each line against `origin/<integration branch>` only: `git show origin/<branch>:<path>`, `git grep -n <pattern> origin/<branch> -- <path>`, `git log origin/<branch> --oneline -3 -- <path>`. Never edit, check out, run tests, start agents or touch GitHub. Spend at most about 3 tool calls per line; when you cannot decide in that, answer `worth` with the reason `unsure`. Write `<chunk file without .jsonl>-verdicts.jsonl`, one JSON object per input line in the same order: `{"key": "<key>", "verdict": "void|worth|not-worth", "reason": "<one short line naming the evidence>", "by": "haiku"}`. Report only the counts per verdict and the file path.

## Re-check brief (Sonnet, one)

> Read-only. Each line of `<recheck file>` carries the Haiku verdict in `first`. Judge every line yourself by the rules in `~/.claude/skills/master-dispatch/nit-triage.md`, section "Verdicts", against `origin/<integration branch>` only, with the same tools and limits as the classifier brief. Write `<recheck file without .jsonl>-verdicts.jsonl` with your verdict for every line (`"by": "sonnet"`), also where you agree. Report the counts per verdict, how many low lines you changed, and the file path.
