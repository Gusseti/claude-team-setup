# Schema changes and backfill scripts

The goal: no data is lost, and the code of the previous release keeps working while the new one starts. Read `builder-rules.md` too, and "Schema changes" in the project's `.claude/team/agents.md`.

## You write, you never run

No migration, seed, backfill, generate or migrate command, not locally either: a local `.env` may point at a real database, and the generated client is shared. Check offline with the command of the overlay. The deploy applies migrations. When tests need the new schema, report `REGENERATE: needed`; the lead runs `bash ~/.claude/gate/own-prisma-client.sh` in the batch worktree.

## Before you write

- **Census.** Grep every column, table, index or enum value you change or drop in source, raw SQL, scripts, seeds, tests and the client. List each reader and writer with `file:line`. Something you should drop still has one: stop, `STATUS: BLOCKED`, with the list.
- **Data check.** A read-only SQL file in the reports folder, one statement per thing the migration takes for granted (duplicates, NULLs, values outside the new set); each returns a count that must be 0. The Master runs it on staging before the merge, and the checks of a new column after the deploy; production needs the owner's yes.

## Safe during the deploy

The previous release runs against the new schema for a while. Check these against its code, never assume:

- Dropping a column the old generated client still selects breaks every read of that table, even when nobody uses the value.
- A new NOT NULL column without a default breaks the old inserts. A rename breaks both sides.

So do it in two releases: add the new shape as nullable or with a default, fill it, move readers and writers; drop the old shape only when the release that reads the new one is live on production. Say plainly when a change is not safe, and give the order.

## The migration

- One concern per file, in the style of the latest ones: short lock timeout, online DDL, only syntax of the project's engine. The schema file and the SQL describe the same result.
- Above a destructive statement stands what is lost and which data check proves it is safe.
- Raise the guard that pins the newest migration in the same branch.

## Backfills

Dry run by default; writing needs `--apply` and a confirmed host. A second run writes 0 rows. Work in batches and print changed, skipped and rejected rows with the reason. Give the script its row in the project's inventory.

## Report

Migrations (name, what, destructive or not), census, deploy safety with the code you checked, the data check file, owner steps in order, `REGENERATE: needed | not needed`. A step before the production release also goes into the release note fragment.
