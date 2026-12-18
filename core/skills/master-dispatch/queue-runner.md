# The merge queue runner (owner 2026-12-18)

Read this file when the owner asks to switch the merge queue on or off, or when a queue tick looks wrong. The queue itself is the script `~/.claude/gate/merge-queue.sh` (flow, keys and comment formats: `~/.claude/gate/README.md`, "Merge queue"). It is off by default. This file holds how the Master runs the trial.

## 1. Switching the trial on and off

On: add `TEAM_MERGE_QUEUE="on"` and the `TEAM_QUEUE_*` lines the project needs (the packages, their commands and the meta guards; the model is `config/team-setup.env.example` in the setup repository) to `~/.claude/gate/team-setup.env` by hand. Run `bash ~/.claude/gate/merge-queue.sh run --dry-run` once and read what it says. Then create the scheduled task with `schedule_task`: every 5 minutes, model Haiku, the prompt of section 2 word for word. New batches launched after that read `merge-queue.sh enabled` themselves; a batch already running reads it at its step 4.

Off: set the key to anything but `on` (or delete the line) and delete the scheduled task. A batch that finds the queue off lands as before, with `check-receipt.sh` and `land.sh`. Ready PRs still waiting in the queue at that moment are landed by hand or by their batch threads, which you wake with one message.

## 2. The runner prompt

```
Run the merge queue once. Do exactly this and nothing else.
1. Run `bash ~/.claude/gate/merge-queue.sh run` with run_in_background true and timeout 7200000 (the default of 30 minutes kills a long run in the middle), then wait for it with t3_background_wait. Read only the last 60 lines of its output file.
2. For each block from `RELAY-BEGIN batch=<B-number> pr=<n>` to `RELAY-END`: find the batch thread with t3_thread_list whose title holds that B-number, and send the text of the block to it with t3_thread_send, mode queue. If no thread is found, send the block to the Master thread instead; its id is the value of TEAM_MASTER_THREAD, read with `grep '^TEAM_MASTER_THREAD=' ~/.claude/gate/team-setup.env`.
3. If a PR merged or went red in this run, or the last output line starts with `QUEUE: STOPPED` and does not contain the word `unchanged`, send the Master thread ONE line about it (which PRs merged or went red, or the STOPPED line itself), mode queue.
4. If the last output line starts with `QUEUE: IDLE`, `QUEUE: WAITING`, `QUEUE: BUSY` or `QUEUE: OFF`, do nothing more and end.
5. If a person asks for the status in this thread, never answer from an earlier run: say whether your own run is still going, give its last output line with its time, and point to the Master thread for the rest.
Never merge anything, never edit any file, never run any other command, never read any other file.
```

## 3. Why a scheduled task and not a long-lived thread

A fresh session has no context to grow: a thread that waits for hours re-reads a longer history on every call. The runner holds no state, because the script keeps all of it (the PR comments and its own lock), so a crash of the runner or of the machine loses nothing: the next tick starts again. An idle tick is one cheap call with a one-line answer. The script lock stops two ticks from overlapping when a group takes longer than 5 minutes: the second one ends with `QUEUE: BUSY`.

## 4. Trial rules

- The trial covers the next 5 to 10 batches. Compare each batch's wall time and the check time with the measured baseline in the project's reports folder (`.claude/reports/2026-12-18-batch-phase-timing.md`).
- Stop the trial and report to the owner at once if a group merged something red: switch the queue off (section 1), say which PR, which check passed and which should have failed.
- A red or a conflict is the batch's to fix; a queue that keeps deferring the same PR is reported to the owner, not retried by hand.
- Every other merge rule (review per PR, the merge guard, the one fix round) stays as it is.
