# Orchestrate: no-test lane, checkbox lists

- **No-test lane (owner).** Low-risk only (not `risk: critical`; no migration, stock, auth, tenant, money, deletion, email or webhook code). Builders write code and tests but run no tests, build or gate, only the type check and the linter on what they touched (tools: overlay). The lane starts no local stack, so it runs no live check before the merge (`ui.md`). PR body `Tests: written, not run (no-test lane)`; the batch title carries `no-test`. The tests first run in the release gate; a red there goes back as a bug.

- **Every list of checkboxes.** An item that moves between issues is a verbatim unticked checkbox in the target and `moved to #<n>` in the source, never ticked. Tick only what a merged PR fixed, or what a batch verified needs no change (`no-action: <evidence>`, ticked by the Master). For a wording item grep the old term across the whole app and fix every hit in the same PR.
