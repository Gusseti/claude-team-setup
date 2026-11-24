# Team rules: orchestration (project overlay)

Read by `/orchestrate` and by the `master-dispatch` skill. These rules add to the generic ones in `~/.claude/commands/orchestrate.md` and `~/.claude/skills/master-dispatch/SKILL.md` and, where they conflict, win. Delete every section you do not need; a project without this file uses the generic rules. Put only rules that name this project's stack, tools or decisions here.

## Names behind the generic words

One line each: the test runner, the type check, the build, the linter, the ORM, and the folders the generic rules leave open (areas a sweep must not touch, where codemods live).

## Reviews

A second reviewer (name, model, how to tell whether it has quota), when the project uses one, and any review rule that sets a value for this project (for example which kinds of PR get which reviewer).

## Builder self-check and lanes

The stack items of the builder self-check (type escapes, mocks, the folders to grep for callers) and the tools of the no-test lane.

## Git, PRs, gate

Merge rules for migrations and schema changes, the exact build and test commands of the combined check, the extra ratchet or golden-file lane, and the proof suites that every PR of an area must run.

## Master dispatch additions

Lines the Master adds to a batch brief, status-file entries specific to this stack, the staging health command, report types beyond the generic ones, and learn rules that name this project's tools.

## Project lessons (stack-specific)

Lessons that only hold for this stack (shared installs, generated clients, test lanes, deploy checks).
