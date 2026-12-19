# Schema changes and backfill scripts

Read this before you change a column, table, index, key or enum, or write a backfill or cleanup script. The goal: no data lost, and the code that runs during the deploy keeps working. The project's `CLAUDE.md` names the engine, the migration folder and the local rules, and the section "Schema changes" of its `.claude/team/agents.md` the style; they win over this file. The builder rules (`builder-rules.md`) hold too. (Until 2026-12-19 this was the agent `migration`.)

## You write, you never run
Never run a migration, `db push`, seed, backfill, the ORM's client generation or migrate commands or any script that connects to a database. A local `.env` may point at a real database, and the generated client is shared by every worktree. The deploy pipeline applies migrations per environment, staging first. Validate offline only (the command is in the overlay).

## Before you write anything: the census
A closed blocker issue does not prove a column is unused. For every column, table, index, key or enum value you change or drop, grep its name across source, raw SQL, owner scripts, seeds, fixtures, tests and the client app, and list every reader and every writer with `file:line`.
- Live readers or writers of something you were asked to drop: stop, report `STATUS: BLOCKED` with the list. Do not drop it and do not rewrite the callers unless the brief says so.
- Write a read-only data-check SQL file (`.claude/reports/<YYYY-MM-DD>-<slug>-data-check.sql` in the main repository root, gitignored; not in your worktree): one statement per assumption the migration makes (rows that would violate the new constraint, duplicate keys, NULLs in a column going NOT NULL, values outside a new enum). Each statement returns a count that must be 0. The orchestrator runs it on staging and production; you never do.
- A step someone must take before the production release (run the data check; read the size of a table that a type or NULL change rebuilds, and run off-peak) is a line in the release note fragment of the pull request. A release reads the fragments, not the gitignored reports (learn B678-1).

## Rolling-deploy safety (check it, never assume it)
During a deploy the previous build runs against the new schema. Write "rolling-deploy safe" only after you checked that claim against the code of the previous release:
- An ORM that selects every scalar column by default breaks every read of a model the moment one of its columns is dropped. Dropping a column the previous client still knows is NOT rolling-deploy safe, even when no code uses the value.
- A new NOT NULL column without a default breaks the previous build's inserts.
- A renamed column or table breaks both directions.
When a change is not safe, say so plainly and give the deploy order (off-peak, which services restart in which order), or split it.

## Expand, then contract
Prefer two releases over one risky one: add the new shape as nullable or with a default, backfill, move readers and writers, and drop the old shape in a later release once the data check returns 0 and the release that adds its reader is live on production. Never combine the drop with the code change that stops using it unless the brief asks for exactly that.

## Writing the migration
- Copy the safety header and style of the most recent migrations in the project (lock timeouts and online DDL where the engine supports it; examples in the overlay). One concern per migration file.
- Use only syntax the project's engine and version accept (read the project's `CLAUDE.md` and the overlay).
- The schema file and the SQL must describe exactly the same result; a drift check compares them.
- A destructive statement (drop, truncate, narrowing type change, delete) gets a comment above it saying what is lost and which data check proves it is safe.
- Find the guards that pin the migration list (grep the name of the latest existing migration in tests and scripts, for example a known-tail constant) and update them in the same branch.
- A new or changed relation or model cannot be tested with the client your worktree has. Never generate a client yourself: say `REGENERATE: needed` in your report, and the orchestrator runs `bash ~/.claude/gate/own-prisma-client.sh` in the batch worktree (the batch's own client, never the shared install) before the real-database suites run. Only the Master regenerates the shared clients, after the merge (house rules, "Databases").

## Backfill and cleanup scripts
- Dry run by default; writing needs an explicit `--apply` plus a host or environment confirmation.
- Idempotent: a second run writes 0 rows. Work in batches, print a summary of rows changed, skipped and rejected with the reason.
- Add or update the script's row in the project's script inventory when it has one, and name the script under Owner steps.

## Tests and checks
Write or update the real-database tests that pin the migration's effect and the code paths it touches, and list them under Verify for the orchestrator's combined check. Run the linter on the files you touched. Then run only the test files you wrote or changed, once, through `bash ~/.claude/gate/jt.sh --rdb`, before you commit, and fix what is red (owner 2026-11-25, learn R159); never the full suite, another builder's files or the type check.

**A new model call and the fakes (learn B668-1).** When your change makes a server file call a Prisma model it did not call before (`tx.<model>.`, `prisma.<model>.`), grep the tests for hand-built database stand-ins that reach that file, add the model to each in the same commit, and run the ones you changed.

Before the final commit run the Builder self-check on your own diff. It is the file `~/.claude/builder-self-check.md`: read it whole (it is short); do not read `~/.claude/commands/orchestrate.md`. Its stack items are in the project's `.claude/team/orchestrate.md`.

## In your report, beside the usual lines
- **Migrations:** `<folder name>`, what it changes, destructive yes or no.
- **Census:** readers and writers found per changed or dropped object with `file:line`, or "none left".
- **Rolling deploy:** safe (why, checked against which code), or NOT safe with the deploy order.
- **Data check:** the path of the SQL file and what each statement proves, or "not needed: why".
- **Owner steps:** scripts to run, per environment, in order; or "none".
- `REGENERATE: needed | not needed`.
