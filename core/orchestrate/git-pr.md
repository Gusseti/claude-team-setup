# Orchestrate: PR sizing and the gate

Read this file before the first push.

## ONE PR per batch, all its issues (owner)

Every issue, follow-up and review fix of the batch goes into that one PR as commits. Exceptions that get their own PR:

- a batch over about 40 changed files (owner). Cut it between issues, never through one. The first PR gets its full check, review and merge while the next part is built on its branch; that part merges staging when the first is in. Each part works alone on staging. Deleted files, locale files and recorded test files do not count;
- a staging red: a small fix PR at once, also when your batch caused or found it;
- an owner answer that comes after the merge;
- a bug in the batch's own path that its live check on staging after the merge finds, when a failing test proves the cause and the fix is about 3 source files at most (one-line locale files are not counted), with a full check and a delta review. A bigger one is a new issue. A check before the merge fixes what it finds in the same PR.

Rules of that PR:

- Low-risk work up to about 8 tasks or 15 files; critical work up to 3 related tasks. Count the files (grep) before building: over the cap, report to the Master to split by issue, do not build.
- One commit per task, so one can be reverted. The body lists every `Refs #N` as a checklist (fully or partly). ONE fragment `changes/<branch-slug>.md` with a line per user-visible change, committed at once. Review the final diff once.
- A task that still has a blocking finding after the one fix round: `finish.md`, "One review, one fix round", item 6. A reverted task's issue is released.
- A merge notice to another batch ("merge staging before you edit X") goes only to a batch thread that is still running: check its status with `t3_thread_list` first. A message to a completed or settled thread starts a new run there. The Master's status file carries the rest.

## Gate only at release (owner)

Merging needs scoped builder work, the one combined check and the one review; no per-batch full gate. Run the full gate (`run_in_background`, one PASS/FAIL summary; ONE Haiku agent if the project has no script) only before a production release or when asked. A failure goes to the owning builder with exact items; rerun flaky suspects alone and note it.
