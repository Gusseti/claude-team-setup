# Team rules: agents (project overlay)

Every subagent reads the section `## All agents` and the section for its own role before work. These rules add to the generic ones in `~/.claude/agents/<role>.md` and `~/.claude/CLAUDE.md` ("Subagent house rules") and, where they conflict, win. A project without this file uses the generic rules. Put only rules that name this project's stack or tools here; delete a section you do not need.

## All agents

The project tools behind the generic words (test runner, type check, build, whole-package lint, linter for touched files, ORM), how to find the tests of a source file, and commands no agent may run.

## backend

Commands that must never run, migration safety header, offline validation command, lint on touched files.

## frontend

Lint on touched files, what not to run, design-system notes.

## migration

ORM and engine facts for rolling-deploy safety, migration style, engine syntax limits, offline validation command.

## tester

The test database helper and any harness rule of this project.

## reviewer

The second reviewer, the tenant key, the writes that count as CRITICAL, the hosting config files.

## check

Project-specific check commands, when the generic detection is not enough.

## documenter

Project documentation targets (design doc, API reference, runbooks).

## explorer

Folders worth knowing, folders to skip.

## quick

Project chores that are safe to hand to the small model.
