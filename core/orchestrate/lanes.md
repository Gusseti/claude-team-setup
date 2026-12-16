# Orchestrate: No-test lane

Read this file at the step the pointer in `~/.claude/commands/orchestrate.md` names.

- **Sweep lane: retired (owner 2026-12-16).** Small leftovers get no thread of their own; a batch fixes the parked lines of the files it changes (`reviews.md`, "Parked lines of your files"). Still true for every list: an item that moves between issues is a verbatim unticked checkbox in the target and `moved to #<n>` in the source, never ticked; tick only what a merged PR fixed (learn B194) or what a batch verified needs no change (`no-action: <evidence>`, ticked by the Master); for a wording item grep the old term across the whole app and fix every hit in the same PR (learn S10).

- **No-test lane (owner rule 2026-11-16).** Low-risk only (not `risk: critical`; no migration, stock, auth, tenant, money, deletion, email or webhook code). Builders write code and tests but run no tests, build or gate, only the type check and the linter on what they touched (tools: overlay). The lane starts no local stack, so it runs no live check before the merge (`ui.md`). PR body `Tests: written, not run (no-test lane)`; batch title carries `no-test`. Tests first run in the release gate; a red there goes back as a bug.
