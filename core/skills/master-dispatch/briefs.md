# Brief rules for the Master

Read this file before you write a batch or sweep brief (`SKILL.md`, Dispatch step 6). `SKILL.md` has a size cap because every Master session loads it; this file has none and is read only when a brief is written. Each line is either a check you run before the brief or a line you put into it. The project overlay (`.claude/team/orchestrate.md`) adds its own brief additions.

## Before you write any brief

- **Stale items.** Before a nits-issue brief, grep each cited `file:line` on `origin/staging` and drop stale items (learn B265).
- **Colour questions.** An owner question about a colour or token quotes the current CSS value (learn B265).
- **Migrations.** A migration brief says "scope first": a migration is named only after a read-only check shows it is needed (learn B270).

## Lines by kind of work

Add the lines of every kind that fits the batch.
