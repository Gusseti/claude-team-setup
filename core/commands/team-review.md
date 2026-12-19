---
description: Run one Opus review on the current changes (working tree or branch) and report a triaged verdict.
argument-hint: "[optional: diff range, e.g. main...HEAD, or a path]"
---

Start one `general-purpose` agent with `model: "opus"`, `effort: "high"` and the instruction to read `~/.claude/orchestrate/review.md` first and follow it.

Scope: $ARGUMENTS (if empty, review the current working changes — `git diff` plus staged).

Give the reviewer a tight brief telling it exactly what to review, then relay its verdict back to me verbatim-ish (Verdict, Blocking, Non-blocking, Missing tests). Do not fix anything yourself — if I want fixes I'll ask, or I'll run `/orchestrate`. Keep your own commentary minimal; the reviewer's report is the deliverable.
