# Monthly audit (owner decision 2026-11-29)

A whole-repository `ponytail-audit` once a month, on the first Monday, looking for duplicate logic and for code to merge, split or delete. Only findings that are worth real work reach the owner. The Master runs it; nothing else in the tick loop changes.

## Schedule

The project schedules one task, weekly on Monday morning, that sends the Master this prompt (a cron line cannot say "first Monday", so the prompt checks the date):

> Monthly audit: if today's day of the month is above 7, reply "not the first Monday" and stop. Otherwise run the monthly audit in `~/.claude/skills/master-dispatch/monthly-audit.md`, steps 1 to 3.

## Steps

1. Fetch: `git fetch origin`, then run the audit on a clean checkout of `origin/<integration branch>`. Never run it on a worktree a batch uses.
2. Audit: one background `Agent` per area, in parallel, `model: "opus"` (owner 2026-11-29: judgement decides how many findings are false). The areas are the top-level code folders the project overlay names (for example server, client, admin, tests). One agent cannot read a whole repository: in the first audit (2026-11-30, four area agents, 3 to 15 findings each) every area ran out of read budget and left a large part unread. So each month every area agent starts with the parts its area left unread last month, from `<reports folder>/monthly-audit-coverage.md`, and the whole repository is covered over a few months. Brief per area:
   > Read-only. Follow `<TEAM_SETUP_REPO>/plugins/ponytail/skills/ponytail-audit/SKILL.md` (write the real path here; the plugin itself is off) over `<area>/` at `origin/<integration branch>`. Start with these parts, unread last month: `<list from monthly-audit-coverage.md, or "none">`. Focus on duplicate logic (the same rule written twice in other words, not only copied text), and on code to merge, split or delete. Use `git grep` for searches across many files (an unused-export scan without `rg` timed out in the first audit). Stop at 5 findings, the ones that save the most work or prevent a wrong result. Write the full report to `<reports folder>/<YYYY-MM-DD>-ponytail-audit-<area>.md`. Append a section `## <YYYY-MM-DD> <area>` to `<reports folder>/monthly-audit-coverage.md` that lists the folders you did not read. Never edit code, open issues or start agents. Report the counts and the paths.
3. Read the reports and tell the owner the findings worth doing, at most 5 in all, one plain line each, with the report path. An issue is filed only on the owner's yes; nothing else is kept (owner 2026-12-19: no list of small problems).
