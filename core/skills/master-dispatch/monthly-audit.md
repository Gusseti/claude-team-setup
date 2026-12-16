# Monthly audit (owner decision 2026-11-29)

A whole-repository `ponytail-audit` once a month, on the first Monday, looking for duplicate logic and for code to merge, split or delete. Its findings go through the nit triage (`nit-triage.md` in this folder), so only real ones become work. The Master runs it; nothing else in the tick loop changes.

## Schedule

The project schedules one task, weekly on Monday morning, that sends the Master this prompt (a cron line cannot say "first Monday", so the prompt checks the date):

> Monthly audit: if today's day of the month is above 7, reply "not the first Monday" and stop. Otherwise run the monthly audit in `~/.claude/skills/master-dispatch/monthly-audit.md`, steps 1 to 5.

## Steps

1. Fetch: `git fetch origin`, then run the audit on a clean checkout of `origin/<integration branch>`. Never run it on a worktree a batch uses.
2. Audit: one background `Agent` per area, in parallel, `model: "opus"` (owner 2026-11-29: judgement decides how many findings are false; the triage re-check stays on Sonnet). The areas are the top-level code folders the project overlay names (for example server, client, admin, tests). One agent cannot read a whole repository: in the first audit (2026-11-30, four area agents, 3 to 15 findings each) every area ran out of read budget and left a large part unread. So each month every area agent starts with the parts its area left unread last month, from `<reports folder>/monthly-audit-coverage.md`, and the whole repository is covered over a few months. Brief per area:
   > Read-only. Follow `<TEAM_SETUP_REPO>/plugins/ponytail/skills/ponytail-audit/SKILL.md` (write the real path here; the plugin itself is off) over `<area>/` at `origin/<integration branch>`. Start with these parts, unread last month: `<list from monthly-audit-coverage.md, or "none">`. Focus on duplicate logic (the same rule written twice in other words, not only copied text), and on code to merge, split or delete. Use `git grep` for searches across many files (an unused-export scan without `rg` timed out in the first audit). Stop at 20 findings. Write the full report to `<reports folder>/<YYYY-MM-DD>-ponytail-audit-<area>.md`. Append every finding you would act on as one nit line to `<reports folder>/<YYYY-MM-DD>-audit-findings.md`: `- [ ] path:line - problem - suggested fix - <low|medium|high> - reasoned`. The problem part says what a user, the data or the next builder loses if it stays (the worth test of the house rules). Append a section `## <YYYY-MM-DD> <area>` to `<reports folder>/monthly-audit-coverage.md` that lists the folders you did not read. Never edit code, open issues or start agents. Report the counts and the paths.
3. Triage: `node ~/.claude/gate/nit-triage.mjs extract --file <findings file>`, then steps 2 to 4 of `nit-triage.md` (Haiku per chunk, `sample`, one Sonnet re-check, `merge`). Findings files are never ticked: `merge` writes the worth-it lines to `<prefix>-worth.md`.
4. Post: the lines of `<prefix>-worth.md` as one comment on the parked list (`TEAM_PARKED_ISSUE`), headed `### From the monthly audit <YYYY-MM-DD>`, after `nits-lint.sh --stdin` passes on them. As with every parked line, one that is medium or high AND reproduced gets an issue and a batch; audit findings are reasoned, so they stay parked until a batch takes them.
5. Tell the owner in one line: findings, worth-it lines posted, void and not-worth counts, and the report path.
