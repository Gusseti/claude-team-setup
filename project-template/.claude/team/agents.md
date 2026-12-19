# Team rules: agents (project overlay)

Every subagent reads the section `## All agents` and the sections that fit its job before work. These rules add to the generic ones in `~/.claude/CLAUDE.md` ("Subagent house rules") and `~/.claude/orchestrate/` and, where they conflict, win. A project without this file uses the generic rules. Put only rules that name this project's stack or tools here; delete a section you do not need.

## All agents

The project tools behind the generic words (test runner, type check, build, whole-package lint, linter for touched files, ORM), how to find the tests of a source file, and commands no agent may run.

## Server code

Commands that must never run, what to lint and validate.

## Client code

What not to run, design-system notes.

## Schema changes

ORM and engine facts for rolling-deploy safety, migration style, engine syntax limits, offline validation command.

## Tests

The test database helper and any harness rule of this project.

## Reviews

The second reviewer, the tenant key, the writes that count as CRITICAL, the hosting config files.
