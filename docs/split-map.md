# Split map: where every old rule line went

The 0.3.0 split moved project-specific rules out of the generic files into a project overlay (`.claude/team/*.md`) and the project `CLAUDE.md`. This table proves nothing was lost: one row for every non-empty line of the old files (as of commit `1f28faf`, plus the first project's `CLAUDE.md`), with where its text is now. `scripts/check-split-map.sh` fails when an old line has no row.

The learn step was retired on 2026-12-12 (owner decision): `core/skills/master-dispatch/learn.md` and the overlay template `learn.md` no longer exist, and `learning/README.md` is now a short note, so the rows that point there are history.

- **old file / line:** the file and 1-based line number at `1f28faf` (`git show 1f28faf:<old file>`); `project CLAUDE.md` is the project instructions file the first project used before the split.
- **now:** `core/...:N` is a line in this repository; `overlay .claude/team/...:N` is a line in the project overlay (kept in the project, not here); `project CLAUDE.md:N` is a line of the slimmed project file; `learning/...:N` is a line here. Several places mean the line was split. `dropped` means the text was an exact duplicate of a rule that stays (reason in the note).
- **note:** `kept` the whole line is unchanged; `moved` unchanged, now in an overlay; `split` its sentences are now in the places listed, some reworded to point at the overlay; other notes say what was reworded.
- Line numbers are those of the day of the split; later edits move them.
- `core/agents/` was removed on 2026-12-19 (owner: no predefined agents). Rows that point there are history; the rules that still hold are in `core/orchestrate/` (`builder-rules.md`, `schema-work.md`, `ui.md`, `review.md`, `log-reads.md`).

Totals: 703 rows; 55 with text in an overlay file; 35 with text in the slimmed project CLAUDE.md; 1 dropped.

| old file | line | now | note |
|---|---|---|---|
| commands/orchestrate.md | 1 | core/commands/orchestrate.md:1 | kept |
| commands/orchestrate.md | 2 | core/commands/orchestrate.md:2 | kept |
| commands/orchestrate.md | 3 | core/commands/orchestrate.md:3 | kept |
| commands/orchestrate.md | 4 | core/commands/orchestrate.md:4 | kept |
| commands/orchestrate.md | 6 | core/commands/orchestrate.md:6 | kept |
| commands/orchestrate.md | 8 | core/commands/orchestrate.md:8 | kept |
| commands/orchestrate.md | 10 | core/commands/orchestrate.md:10 | kept |
| commands/orchestrate.md | 12 | core/commands/orchestrate.md:14 | kept |
| commands/orchestrate.md | 14 | core/commands/orchestrate.md:16 | kept |
| commands/orchestrate.md | 16 | core/commands/orchestrate.md:18 | kept |
| commands/orchestrate.md | 18 | core/commands/orchestrate.md:20 | kept |
| commands/orchestrate.md | 20 | core/commands/orchestrate.md:22 | kept |
| commands/orchestrate.md | 22 | core/commands/orchestrate.md:24 | kept |
| commands/orchestrate.md | 24 | core/commands/orchestrate.md:26 | kept |
| commands/orchestrate.md | 26 | core/commands/orchestrate.md:28 | kept |
| commands/orchestrate.md | 28 | core/commands/orchestrate.md:30 | kept |
| commands/orchestrate.md | 30 | core/commands/orchestrate.md:32; overlay .claude/team/orchestrate.md:11 | split: one Opus review, verdict comments and the late-commit delta review stay generic; the Terra pairing, its quota file, the type-only rule are in the overlay |
| commands/orchestrate.md | 31 | core/commands/orchestrate.md:33 | kept |
| commands/orchestrate.md | 32 | core/commands/orchestrate.md:34 | kept |
| commands/orchestrate.md | 33 | core/commands/orchestrate.md:35; overlay .claude/team/orchestrate.md:16 | reworded: the codemod pattern name moved to the overlay |
| commands/orchestrate.md | 34 | core/commands/orchestrate.md:36; overlay .claude/team/orchestrate.md:15 | split |
| commands/orchestrate.md | 35 | core/commands/orchestrate.md:37 | kept |
| commands/orchestrate.md | 36 | core/commands/orchestrate.md:38; overlay .claude/team/orchestrate.md:17 | split |
| commands/orchestrate.md | 38 | core/commands/orchestrate.md:40 | kept |
| commands/orchestrate.md | 40 | core/commands/orchestrate.md:42 | kept |
| commands/orchestrate.md | 42 | core/commands/orchestrate.md:44 | kept |
| commands/orchestrate.md | 44 | core/commands/orchestrate.md:46 | kept |
| commands/orchestrate.md | 46 | core/commands/orchestrate.md:48 | kept |
| commands/orchestrate.md | 47 | core/commands/orchestrate.md:49 | kept |
| commands/orchestrate.md | 48 | core/commands/orchestrate.md:50 | kept |
| commands/orchestrate.md | 49 | core/commands/orchestrate.md:51 | kept |
| commands/orchestrate.md | 51 | core/commands/orchestrate.md:53 | kept |
| commands/orchestrate.md | 53 | core/commands/orchestrate.md:55 | kept |
| commands/orchestrate.md | 54 | core/commands/orchestrate.md:56 | kept; two sentences were replaced by the owner commit learn(R19, R20) after the split began |
| commands/orchestrate.md | 55 | core/commands/orchestrate.md:57 | kept |
| commands/orchestrate.md | 56 | overlay .claude/team/orchestrate.md:21 | moved |
| commands/orchestrate.md | 58 | core/commands/orchestrate.md:59 | kept |
| commands/orchestrate.md | 60 | core/commands/orchestrate.md:61 | kept |
| commands/orchestrate.md | 62 | core/commands/orchestrate.md:63 | kept |
| commands/orchestrate.md | 63 | core/commands/orchestrate.md:64 | kept |
| commands/orchestrate.md | 64 | core/commands/orchestrate.md:65 | kept |
| commands/orchestrate.md | 65 | core/commands/orchestrate.md:66; overlay .claude/team/orchestrate.md:16 | reworded: the issue number of the example moved to the overlay |
| commands/orchestrate.md | 66 | core/commands/orchestrate.md:67 | kept |
| commands/orchestrate.md | 67 | core/commands/orchestrate.md:68 | kept |
| commands/orchestrate.md | 68 | core/commands/orchestrate.md:69 | kept |
| commands/orchestrate.md | 69 | core/commands/orchestrate.md:70 | kept |
| commands/orchestrate.md | 71 | core/commands/orchestrate.md:72 | kept |
| commands/orchestrate.md | 73 | core/commands/orchestrate.md:74 | kept |
| commands/orchestrate.md | 74 | core/commands/orchestrate.md:75; overlay .claude/team/orchestrate.md:22 | split: the process stays, the exact commands and the ratchet lane are in the overlay |
| commands/orchestrate.md | 75 | core/commands/orchestrate.md:76 | kept |
| commands/orchestrate.md | 76 | core/commands/orchestrate.md:77 | kept |
| commands/orchestrate.md | 77 | core/commands/orchestrate.md:78 | kept |
| commands/orchestrate.md | 78 | core/commands/orchestrate.md:79 | kept |
| commands/orchestrate.md | 80 | core/commands/orchestrate.md:81 | kept |
| commands/orchestrate.md | 82 | core/commands/orchestrate.md:83 | kept |
| commands/orchestrate.md | 84 | core/commands/orchestrate.md:85 | kept |
| commands/orchestrate.md | 86 | core/commands/orchestrate.md:87 | kept |
| commands/orchestrate.md | 88 | overlay .claude/team/orchestrate.md:34 | moved |
| commands/orchestrate.md | 90 | overlay .claude/team/orchestrate.md:36 | moved |
| commands/orchestrate.md | 91 | core/commands/orchestrate.md:91 | kept |
| commands/orchestrate.md | 92 | core/commands/orchestrate.md:92; overlay .claude/team/orchestrate.md:16 | reworded: folder and umbrella issue moved to the overlay |
| commands/orchestrate.md | 93 | overlay .claude/team/orchestrate.md:37 | moved |
| commands/orchestrate.md | 94 | core/commands/orchestrate.md:93 | kept |
| commands/orchestrate.md | 95 | overlay .claude/team/orchestrate.md:38 | moved |
| commands/orchestrate.md | 96 | overlay .claude/team/orchestrate.md:39 | moved |
| skills/master-dispatch/SKILL.md | 1 | core/skills/master-dispatch/SKILL.md:1 | kept |
| skills/master-dispatch/SKILL.md | 2 | core/skills/master-dispatch/SKILL.md:2 | kept |
| skills/master-dispatch/SKILL.md | 3 | core/skills/master-dispatch/SKILL.md:3 | kept |
| skills/master-dispatch/SKILL.md | 4 | core/skills/master-dispatch/SKILL.md:4 | kept |
| skills/master-dispatch/SKILL.md | 6 | core/skills/master-dispatch/SKILL.md:6 | kept |
| skills/master-dispatch/SKILL.md | 8 | core/skills/master-dispatch/SKILL.md:8 | kept |
| skills/master-dispatch/SKILL.md | 10 | core/skills/master-dispatch/SKILL.md:10 | kept |
| skills/master-dispatch/SKILL.md | 12 | core/skills/master-dispatch/SKILL.md:14 | kept |
| skills/master-dispatch/SKILL.md | 14 | core/skills/master-dispatch/SKILL.md:16 | kept |
| skills/master-dispatch/SKILL.md | 15 | core/skills/master-dispatch/SKILL.md:17 | kept |
| skills/master-dispatch/SKILL.md | 16 | core/skills/master-dispatch/SKILL.md:18; overlay .claude/team/orchestrate.md:7 | reworded: the protected folders moved to the overlay |
| skills/master-dispatch/SKILL.md | 18 | core/skills/master-dispatch/SKILL.md:20 | kept |
| skills/master-dispatch/SKILL.md | 20 | core/skills/master-dispatch/SKILL.md:22 | kept |
| skills/master-dispatch/SKILL.md | 22 | core/skills/master-dispatch/SKILL.md:24 | kept |
| skills/master-dispatch/SKILL.md | 24 | core/skills/master-dispatch/SKILL.md:26 | kept |
| skills/master-dispatch/SKILL.md | 25 | core/skills/master-dispatch/SKILL.md:27 | kept |
| skills/master-dispatch/SKILL.md | 26 | core/skills/master-dispatch/SKILL.md:28 | kept |
| skills/master-dispatch/SKILL.md | 27 | core/skills/master-dispatch/SKILL.md:29 | kept |
| skills/master-dispatch/SKILL.md | 28 | core/skills/master-dispatch/SKILL.md:30 | kept |
| skills/master-dispatch/SKILL.md | 29 | core/skills/master-dispatch/SKILL.md:31 | kept |
| skills/master-dispatch/SKILL.md | 31 | core/skills/master-dispatch/SKILL.md:33 | kept |
| skills/master-dispatch/SKILL.md | 33 | core/skills/master-dispatch/SKILL.md:35 | kept |
| skills/master-dispatch/SKILL.md | 35 | core/skills/master-dispatch/SKILL.md:37 | kept |
| skills/master-dispatch/SKILL.md | 36 | core/skills/master-dispatch/SKILL.md:38 | kept |
| skills/master-dispatch/SKILL.md | 37 | core/skills/master-dispatch/SKILL.md:39 | kept |
| skills/master-dispatch/SKILL.md | 38 | core/skills/master-dispatch/SKILL.md:40 | kept |
| skills/master-dispatch/SKILL.md | 39 | core/skills/master-dispatch/SKILL.md:41 | split |
| skills/master-dispatch/SKILL.md | 40 | core/skills/master-dispatch/SKILL.md:42 | kept |
| skills/master-dispatch/SKILL.md | 41 | core/skills/master-dispatch/SKILL.md:43; overlay .claude/team/orchestrate.md:26 | split |
| skills/master-dispatch/SKILL.md | 42 | core/skills/master-dispatch/SKILL.md:44 | kept |
| skills/master-dispatch/SKILL.md | 44 | core/skills/master-dispatch/SKILL.md:46 | kept |
| skills/master-dispatch/SKILL.md | 46 | core/skills/master-dispatch/SKILL.md:48 | kept |
| skills/master-dispatch/SKILL.md | 47 | core/skills/master-dispatch/SKILL.md:49 | kept |
| skills/master-dispatch/SKILL.md | 48 | core/skills/master-dispatch/SKILL.md:50 | kept |
| skills/master-dispatch/SKILL.md | 49 | core/skills/master-dispatch/SKILL.md:51 | kept |
| skills/master-dispatch/SKILL.md | 50 | core/skills/master-dispatch/SKILL.md:52 | kept |
| skills/master-dispatch/SKILL.md | 51 | core/skills/master-dispatch/SKILL.md:53; overlay .claude/team/orchestrate.md:27 | split: the Terra part is a brief addition in the overlay |
| skills/master-dispatch/SKILL.md | 52 | overlay .claude/team/orchestrate.md:27 | split |
| skills/master-dispatch/SKILL.md | 53 | core/skills/master-dispatch/SKILL.md:54 | kept |
| skills/master-dispatch/SKILL.md | 54 | core/skills/master-dispatch/SKILL.md:55; overlay .claude/team/orchestrate.md:27 | split: the migration-merge sentence moved to the overlay; the overlay file is named in the generic text |
| skills/master-dispatch/SKILL.md | 55 | core/skills/master-dispatch/SKILL.md:56 | kept |
| skills/master-dispatch/SKILL.md | 56 | core/skills/master-dispatch/SKILL.md:57 | kept |
| skills/master-dispatch/SKILL.md | 57 | core/skills/master-dispatch/SKILL.md:58 | kept |
| skills/master-dispatch/SKILL.md | 58 | core/skills/master-dispatch/SKILL.md:59 | kept |
| skills/master-dispatch/SKILL.md | 59 | core/skills/master-dispatch/SKILL.md:60 | kept |
| skills/master-dispatch/SKILL.md | 60 | core/skills/master-dispatch/SKILL.md:61 | kept |
| skills/master-dispatch/SKILL.md | 61 | core/skills/master-dispatch/SKILL.md:62 | kept |
| skills/master-dispatch/SKILL.md | 62 | overlay .claude/team/orchestrate.md:27 | split |
| skills/master-dispatch/SKILL.md | 63 | core/skills/master-dispatch/SKILL.md:64 | kept |
| skills/master-dispatch/SKILL.md | 64 | core/skills/master-dispatch/SKILL.md:65 | kept |
| skills/master-dispatch/SKILL.md | 65 | core/skills/master-dispatch/SKILL.md:66 | kept |
| skills/master-dispatch/SKILL.md | 66 | core/skills/master-dispatch/SKILL.md:67 | kept |
| skills/master-dispatch/SKILL.md | 68 | core/skills/master-dispatch/SKILL.md:69 | kept |
| skills/master-dispatch/SKILL.md | 70 | core/skills/master-dispatch/SKILL.md:71 | kept |
| skills/master-dispatch/SKILL.md | 72 | core/skills/master-dispatch/SKILL.md:73; overlay .claude/team/orchestrate.md:28 | split: stack-specific entries moved to the overlay |
| skills/master-dispatch/SKILL.md | 74 | core/skills/master-dispatch/SKILL.md:75; overlay .claude/team/orchestrate.md:29 | reworded: endpoint path and deployment command moved to the overlay |
| skills/master-dispatch/SKILL.md | 76 | core/skills/master-dispatch/SKILL.md:77 | kept |
| skills/master-dispatch/SKILL.md | 78 | core/skills/master-dispatch/SKILL.md:79 | kept |
| skills/master-dispatch/SKILL.md | 79 | core/skills/master-dispatch/SKILL.md:80 | kept |
| skills/master-dispatch/SKILL.md | 80 | overlay .claude/team/orchestrate.md:30 | moved to the overlay (generated-client recipe) |
| skills/master-dispatch/SKILL.md | 81 | core/skills/master-dispatch/SKILL.md:81 | kept |
| skills/master-dispatch/SKILL.md | 82 | core/skills/master-dispatch/SKILL.md:82 | kept |
| skills/master-dispatch/SKILL.md | 83 | core/skills/master-dispatch/SKILL.md:83; learning/README.md:30 | reworded (learning in two lists): a GUARD line becomes a low-priority issue, not a comment; a SETUP proposal is never applied without the owner |
| skills/master-dispatch/SKILL.md | 85 | core/skills/master-dispatch/SKILL.md:85 | kept |
| skills/master-dispatch/SKILL.md | 87 | core/skills/master-dispatch/SKILL.md:87 | kept |
| skills/master-dispatch/SKILL.md | 89 | core/skills/master-dispatch/SKILL.md:89 | kept |
| skills/master-dispatch/SKILL.md | 91 | core/skills/master-dispatch/SKILL.md:91; overlay .claude/team/orchestrate.md:31 | heading shortened; the real-DB sentence moved to the overlay |
| skills/master-dispatch/SKILL.md | 93 | overlay .claude/team/orchestrate.md:31; core/skills/master-dispatch/SKILL.md:93 | split |
| skills/master-dispatch/SKILL.md | 95 | core/skills/master-dispatch/SKILL.md:95 | kept |
| skills/master-dispatch/SKILL.md | 97 | core/skills/master-dispatch/SKILL.md:97 | split |
| skills/master-dispatch/SKILL.md | 99 | core/skills/master-dispatch/SKILL.md:99 | kept |
| skills/master-dispatch/SKILL.md | 101 | core/skills/master-dispatch/SKILL.md:101 | kept |
| skills/master-dispatch/SKILL.md | 103 | core/skills/master-dispatch/SKILL.md:103 | kept |
| skills/master-dispatch/SKILL.md | 105 | core/skills/master-dispatch/SKILL.md:105 | kept |
| skills/master-dispatch/SKILL.md | 107 | core/skills/master-dispatch/SKILL.md:107; overlay .claude/team/orchestrate.md:32 | split: rules (6) and (8) have a stack part that moved to the overlay |
| skills/master-dispatch/SKILL.md | 109 | core/skills/master-dispatch/SKILL.md:109 | kept |
| skills/master-dispatch/SKILL.md | 110 | core/skills/master-dispatch/SKILL.md:110 | kept |
| skills/master-dispatch/SKILL.md | 111 | core/skills/master-dispatch/SKILL.md:111 | kept |
| skills/master-dispatch/SKILL.md | 112 | core/skills/master-dispatch/SKILL.md:112 | kept |
| skills/master-dispatch/learn.md | 1 | core/skills/master-dispatch/learn.md:1 | kept |
| skills/master-dispatch/learn.md | 3 | core/skills/master-dispatch/learn.md:3 | kept |
| skills/master-dispatch/learn.md | 5 | core/skills/master-dispatch/learn.md:7 | kept |
| skills/master-dispatch/learn.md | 7 | core/skills/master-dispatch/learn.md:9 | extended: the proposal lists are editable files |
| skills/master-dispatch/learn.md | 9 | core/skills/master-dispatch/learn.md:11 | kept |
| skills/master-dispatch/learn.md | 10 | core/skills/master-dispatch/learn.md:12 | kept |
| skills/master-dispatch/learn.md | 11 | core/skills/master-dispatch/learn.md:13; overlay .claude/team/learn.md:7 | split |
| skills/master-dispatch/learn.md | 12 | core/skills/master-dispatch/learn.md:14 | kept |
| skills/master-dispatch/learn.md | 13 | core/skills/master-dispatch/learn.md:15 | kept |
| skills/master-dispatch/learn.md | 14 | core/skills/master-dispatch/learn.md:16 | kept |
| skills/master-dispatch/learn.md | 15 | core/skills/master-dispatch/learn.md:17 | kept |
| skills/master-dispatch/learn.md | 16 | core/skills/master-dispatch/learn.md:18 | kept |
| skills/master-dispatch/learn.md | 17 | core/skills/master-dispatch/learn.md:19 | kept |
| skills/master-dispatch/learn.md | 18 | core/skills/master-dispatch/learn.md:20 | kept |
| skills/master-dispatch/learn.md | 19 | core/skills/master-dispatch/learn.md:21 | kept |
| skills/master-dispatch/learn.md | 20 | core/skills/master-dispatch/learn.md:22 | kept |
| skills/master-dispatch/learn.md | 21 | core/skills/master-dispatch/learn.md:23 | kept |
| skills/master-dispatch/learn.md | 22 | core/skills/master-dispatch/learn.md:24 | reworded: a missing check line is filed as a proposal, not added by the learn step |
| skills/master-dispatch/learn.md | 23 | core/skills/master-dispatch/learn.md:25 | split |
| skills/master-dispatch/learn.md | 24 | core/skills/master-dispatch/learn.md:28; core/skills/master-dispatch/learn.md:26; learning/README.md:33 | replaced: the learn step no longer applies a SMALL change; it files a proposal and the owner applies it |
| skills/master-dispatch/learn.md | 25 | core/skills/master-dispatch/learn.md:29 | kept |
| skills/master-dispatch/learn.md | 26 | core/skills/master-dispatch/learn.md:30; learning/README.md:17 | reworded: guards become issues (label TEAM_LEARN_LABEL) instead of a comment on the bug issue |
| skills/master-dispatch/learn.md | 27 | core/skills/master-dispatch/learn.md:31; learning/README.md:45 | reworded: a BIG proposal is not applied, as before; it also gets the view "Owner decides" |
| skills/master-dispatch/learn.md | 28 | core/skills/master-dispatch/learn.md:32 | reworded: logs filed proposals, not applied changes |
| skills/master-dispatch/learn.md | 30 | core/skills/master-dispatch/learn.md:34 | reworded: the report lists proposals filed, not changes applied |
| skills/master-dispatch/learn.md | 32 | core/skills/master-dispatch/learn.md:36 | kept |
| skills/master-dispatch/learn.md | 34 | core/skills/master-dispatch/learn.md:38 | kept |
| skills/master-dispatch/learn.md | 36 | core/skills/master-dispatch/learn.md:40; overlay .claude/team/learn.md:11 | split: the task id and the pause instruction moved to the overlay |
| skills/master-dispatch/learn.md | 38 | core/skills/master-dispatch/learn.md:42 | kept |
| skills/master-dispatch/learn.md | 39 | core/skills/master-dispatch/learn.md:43 | kept |
| skills/master-dispatch/learn.md | 40 | core/skills/master-dispatch/learn.md:44 | kept |
| skills/master-dispatch/learn.md | 41 | core/skills/master-dispatch/learn.md:45 | reworded: the weekly review proposes the removal, it no longer edits the rule file |
| skills/master-dispatch/learn.md | 42 | core/skills/master-dispatch/learn.md:46 | reworded: proposes, no longer edits |
| skills/master-dispatch/learn.md | 43 | core/skills/master-dispatch/learn.md:47; overlay .claude/team/learn.md:12 | split: the label names moved to the overlay |
| skills/master-dispatch/learn.md | 44 | core/skills/master-dispatch/learn.md:48 | kept |
| agents/backend.md | 1 | core/agents/backend.md:1 | kept |
| agents/backend.md | 2 | core/agents/backend.md:2 | kept |
| agents/backend.md | 3 | core/agents/backend.md:3 | kept |
| agents/backend.md | 4 | core/agents/backend.md:4 | kept |
| agents/backend.md | 5 | core/agents/backend.md:5 | kept |
| agents/backend.md | 6 | core/agents/backend.md:6 | kept |
| agents/backend.md | 7 | core/agents/backend.md:7 | kept |
| agents/backend.md | 8 | core/agents/backend.md:8 | kept |
| agents/backend.md | 9 | core/agents/backend.md:9 | kept |
| agents/backend.md | 11 | core/agents/backend.md:11 | kept |
| agents/backend.md | 13 | core/agents/backend.md:15 | kept |
| agents/backend.md | 14 | core/agents/backend.md:16 | kept |
| agents/backend.md | 15 | core/agents/backend.md:17 | kept |
| agents/backend.md | 17 | core/agents/backend.md:19 | kept |
| agents/backend.md | 18 | core/agents/backend.md:20 | kept |
| agents/backend.md | 19 | core/agents/backend.md:21; overlay .claude/team/agents.md:15 | reworded: the ORM commands are named in the overlay |
| agents/backend.md | 21 | core/agents/backend.md:23 | kept |
| agents/backend.md | 22 | core/agents/backend.md:24; overlay .claude/team/agents.md:16 | reworded: lock and engine rules moved to the overlay |
| agents/backend.md | 23 | overlay .claude/team/agents.md:17 | split |
| agents/backend.md | 24 | core/agents/backend.md:26 | kept |
| agents/backend.md | 26 | core/agents/backend.md:28 | kept |
| agents/backend.md | 27 | core/agents/backend.md:29 | kept |
| agents/backend.md | 29 | core/agents/backend.md:31 | kept |
| agents/backend.md | 30 | core/agents/backend.md:32 | kept |
| agents/backend.md | 31 | core/agents/backend.md:33 | kept |
| agents/backend.md | 32 | core/agents/backend.md:34 | kept |
| agents/backend.md | 33 | core/agents/backend.md:35 | kept |
| agents/backend.md | 34 | core/agents/backend.md:36 | kept |
| agents/backend.md | 35 | core/agents/backend.md:37; overlay .claude/team/agents.md:18 | reworded: tool names moved to the overlay |
| agents/backend.md | 36 | core/agents/backend.md:38 | kept |
| agents/backend.md | 38 | core/agents/backend.md:40 | kept |
| agents/backend.md | 39 | core/agents/backend.md:41 | kept |
| agents/backend.md | 40 | core/agents/backend.md:42 | kept |
| agents/backend.md | 41 | core/agents/backend.md:43 | kept |
| agents/backend.md | 42 | core/agents/backend.md:44 | kept |
| agents/backend.md | 44 | core/agents/backend.md:46 | kept |
| agents/backend.md | 45 | core/agents/backend.md:47 | kept |
| agents/backend.md | 47 | core/agents/backend.md:49 | kept |
| agents/backend.md | 48 | core/agents/backend.md:50 | kept |
| agents/backend.md | 50 | core/agents/backend.md:52 | kept |
| agents/backend.md | 51 | core/agents/backend.md:53 | kept |
| agents/backend.md | 52 | core/agents/backend.md:54 | kept |
| agents/backend.md | 54 | core/agents/backend.md:56 | kept |
| agents/backend.md | 55 | core/agents/backend.md:57 | kept |
| agents/backend.md | 57 | core/agents/backend.md:59 | kept |
| agents/backend.md | 58 | core/agents/backend.md:60 | kept |
| agents/backend.md | 60 | core/agents/backend.md:62 | kept |
| agents/backend.md | 61 | core/agents/backend.md:63 | kept |
| agents/backend.md | 63 | core/agents/backend.md:65 | kept |
| agents/backend.md | 64 | core/agents/backend.md:66 | kept |
| agents/backend.md | 66 | core/agents/backend.md:68 | kept |
| agents/backend.md | 67 | core/agents/backend.md:69 | kept |
| agents/backend.md | 68 | core/agents/backend.md:70 | kept |
| agents/backend.md | 69 | core/agents/backend.md:71 | kept |
| agents/backend.md | 71 | core/agents/backend.md:73 | kept |
| agents/backend.md | 72 | core/agents/backend.md:74; overlay .claude/team/agents.md:11 | reworded: 'Prisma' became 'generated client'; the ORM commands are named in the overlay |
| agents/check.md | 1 | core/agents/check.md:1 | kept |
| agents/check.md | 2 | core/agents/check.md:2 | kept |
| agents/check.md | 3 | core/agents/check.md:3 | kept |
| agents/check.md | 4 | core/agents/check.md:4 | kept |
| agents/check.md | 5 | core/agents/check.md:5 | kept |
| agents/check.md | 6 | core/agents/check.md:6 | kept |
| agents/check.md | 7 | core/agents/check.md:7 | kept |
| agents/check.md | 8 | core/agents/check.md:8 | kept |
| agents/check.md | 9 | core/agents/check.md:9 | kept |
| agents/check.md | 11 | core/agents/check.md:11 | kept |
| agents/check.md | 13 | core/agents/check.md:15 | kept |
| agents/check.md | 14 | core/agents/check.md:16 | kept |
| agents/check.md | 15 | core/agents/check.md:17 | kept |
| agents/check.md | 16 | core/agents/check.md:18 | kept |
| agents/check.md | 17 | core/agents/check.md:19 | kept |
| agents/check.md | 19 | core/agents/check.md:21 | kept |
| agents/check.md | 20 | core/agents/check.md:22 | kept |
| agents/check.md | 22 | core/agents/check.md:24 | kept |
| agents/check.md | 23 | core/agents/check.md:25 | kept |
| agents/check.md | 25 | core/agents/check.md:27 | kept |
| agents/check.md | 26 | core/agents/check.md:28 | kept |
| agents/check.md | 27 | core/agents/check.md:29 | kept |
| agents/check.md | 28 | core/agents/check.md:30 | kept |
| agents/check.md | 30 | core/agents/check.md:32 | kept |
| agents/check.md | 31 | core/agents/check.md:33 | kept |
| agents/check.md | 33 | core/agents/check.md:35 | kept |
| agents/check.md | 34 | core/agents/check.md:36 | kept |
| agents/check.md | 36 | core/agents/check.md:38 | kept |
| agents/check.md | 37 | core/agents/check.md:39 | kept |
| agents/check.md | 38 | core/agents/check.md:40 | kept |
| agents/check.md | 39 | core/agents/check.md:41 | kept |
| agents/check.md | 41 | core/agents/check.md:43 | kept |
| agents/check.md | 42 | core/agents/check.md:44 | kept |
| agents/check.md | 44 | core/agents/check.md:46 | kept |
| agents/check.md | 45 | core/agents/check.md:47 | kept |
| agents/check.md | 46 | core/agents/check.md:48 | kept |
| agents/check.md | 47 | core/agents/check.md:49 | kept |
| agents/check.md | 49 | core/agents/check.md:51 | kept |
| agents/check.md | 50 | core/agents/check.md:52; overlay .claude/team/agents.md:11 | reworded: 'Prisma' became 'generated client'; the ORM commands are named in the overlay |
| agents/documenter.md | 1 | core/agents/documenter.md:1 | kept |
| agents/documenter.md | 2 | core/agents/documenter.md:2 | kept |
| agents/documenter.md | 3 | core/agents/documenter.md:3 | kept |
| agents/documenter.md | 4 | core/agents/documenter.md:4 | kept |
| agents/documenter.md | 5 | core/agents/documenter.md:5 | kept |
| agents/documenter.md | 6 | core/agents/documenter.md:6 | kept |
| agents/documenter.md | 7 | core/agents/documenter.md:7 | kept |
| agents/documenter.md | 8 | core/agents/documenter.md:8 | kept |
| agents/documenter.md | 9 | core/agents/documenter.md:9 | kept |
| agents/documenter.md | 11 | core/agents/documenter.md:11 | kept |
| agents/documenter.md | 13 | core/agents/documenter.md:15 | kept |
| agents/documenter.md | 14 | core/agents/documenter.md:16 | kept |
| agents/documenter.md | 16 | core/agents/documenter.md:18 | kept |
| agents/documenter.md | 17 | core/agents/documenter.md:19 | kept |
| agents/documenter.md | 18 | core/agents/documenter.md:20 | kept |
| agents/documenter.md | 19 | core/agents/documenter.md:21 | kept |
| agents/documenter.md | 20 | core/agents/documenter.md:22 | kept |
| agents/documenter.md | 21 | core/agents/documenter.md:23 | kept |
| agents/documenter.md | 22 | core/agents/documenter.md:24 | kept |
| agents/documenter.md | 23 | core/agents/documenter.md:25 | kept |
| agents/documenter.md | 24 | core/agents/documenter.md:26 | kept |
| agents/documenter.md | 25 | core/agents/documenter.md:27 | kept |
| agents/documenter.md | 26 | core/agents/documenter.md:28 | kept |
| agents/documenter.md | 28 | core/agents/documenter.md:30 | kept |
| agents/documenter.md | 29 | core/agents/documenter.md:31 | kept |
| agents/documenter.md | 30 | core/agents/documenter.md:32 | kept |
| agents/documenter.md | 31 | core/agents/documenter.md:33 | kept |
| agents/documenter.md | 33 | core/agents/documenter.md:35 | kept |
| agents/documenter.md | 34 | core/agents/documenter.md:36 | kept |
| agents/documenter.md | 35 | core/agents/documenter.md:37 | kept |
| agents/documenter.md | 37 | core/agents/documenter.md:39 | kept |
| agents/documenter.md | 38 | core/agents/documenter.md:40 | kept |
| agents/documenter.md | 40 | core/agents/documenter.md:42 | kept |
| agents/documenter.md | 41 | core/agents/documenter.md:43 | kept |
| agents/documenter.md | 42 | core/agents/documenter.md:44 | kept |
| agents/documenter.md | 43 | core/agents/documenter.md:45 | kept |
| agents/documenter.md | 45 | core/agents/documenter.md:47 | kept |
| agents/documenter.md | 46 | core/agents/documenter.md:48; overlay .claude/team/agents.md:11 | reworded: 'Prisma' became 'generated client'; the ORM commands are named in the overlay |
| agents/explorer.md | 1 | core/agents/explorer.md:1 | kept |
| agents/explorer.md | 2 | core/agents/explorer.md:2 | kept |
| agents/explorer.md | 3 | core/agents/explorer.md:3 | kept |
| agents/explorer.md | 4 | core/agents/explorer.md:4 | kept |
| agents/explorer.md | 5 | core/agents/explorer.md:5 | kept |
| agents/explorer.md | 6 | core/agents/explorer.md:6 | kept |
| agents/explorer.md | 7 | core/agents/explorer.md:7 | kept |
| agents/explorer.md | 8 | core/agents/explorer.md:8 | kept |
| agents/explorer.md | 9 | core/agents/explorer.md:9 | kept |
| agents/explorer.md | 10 | core/agents/explorer.md:10 | kept |
| agents/explorer.md | 12 | core/agents/explorer.md:12 | kept |
| agents/explorer.md | 14 | core/agents/explorer.md:16 | kept |
| agents/explorer.md | 15 | core/agents/explorer.md:17 | kept |
| agents/explorer.md | 16 | core/agents/explorer.md:18 | kept |
| agents/explorer.md | 18 | core/agents/explorer.md:20 | kept |
| agents/explorer.md | 19 | core/agents/explorer.md:21 | kept |
| agents/explorer.md | 20 | core/agents/explorer.md:22 | kept |
| agents/explorer.md | 22 | core/agents/explorer.md:24 | kept |
| agents/explorer.md | 23 | core/agents/explorer.md:25 | kept |
| agents/explorer.md | 24 | core/agents/explorer.md:26 | kept |
| agents/explorer.md | 25 | core/agents/explorer.md:27 | kept |
| agents/explorer.md | 26 | core/agents/explorer.md:28 | kept |
| agents/explorer.md | 27 | core/agents/explorer.md:29 | kept |
| agents/explorer.md | 29 | core/agents/explorer.md:31 | kept |
| agents/explorer.md | 30 | core/agents/explorer.md:32 | kept |
| agents/explorer.md | 32 | core/agents/explorer.md:34 | kept |
| agents/explorer.md | 33 | core/agents/explorer.md:35 | kept |
| agents/explorer.md | 34 | core/agents/explorer.md:36 | kept |
| agents/explorer.md | 36 | core/agents/explorer.md:38 | kept |
| agents/explorer.md | 37 | core/agents/explorer.md:39 | kept |
| agents/explorer.md | 39 | core/agents/explorer.md:41 | kept |
| agents/explorer.md | 40 | core/agents/explorer.md:42 | kept |
| agents/explorer.md | 41 | core/agents/explorer.md:43 | kept |
| agents/explorer.md | 43 | core/agents/explorer.md:45 | kept |
| agents/explorer.md | 44 | core/agents/explorer.md:46 | kept |
| agents/explorer.md | 46 | core/agents/explorer.md:48 | kept |
| agents/explorer.md | 47 | core/agents/explorer.md:49 | kept |
| agents/explorer.md | 49 | core/agents/explorer.md:51 | kept |
| agents/explorer.md | 50 | core/agents/explorer.md:52 | kept |
| agents/explorer.md | 51 | core/agents/explorer.md:53 | kept |
| agents/explorer.md | 53 | core/agents/explorer.md:55 | kept |
| agents/explorer.md | 55 | core/agents/explorer.md:57 | kept |
| agents/explorer.md | 57 | core/agents/explorer.md:59 | kept |
| agents/explorer.md | 58 | core/agents/explorer.md:60; overlay .claude/team/agents.md:11 | reworded: 'Prisma' became 'generated client'; the ORM commands are named in the overlay |
| agents/frontend.md | 1 | core/agents/frontend.md:1 | kept |
| agents/frontend.md | 2 | core/agents/frontend.md:2 | kept |
| agents/frontend.md | 3 | core/agents/frontend.md:3 | kept |
| agents/frontend.md | 4 | core/agents/frontend.md:4 | kept |
| agents/frontend.md | 5 | core/agents/frontend.md:5 | kept |
| agents/frontend.md | 6 | core/agents/frontend.md:6 | kept |
| agents/frontend.md | 7 | core/agents/frontend.md:7 | kept |
| agents/frontend.md | 8 | core/agents/frontend.md:8 | kept |
| agents/frontend.md | 9 | core/agents/frontend.md:9 | kept |
| agents/frontend.md | 11 | core/agents/frontend.md:11 | kept |
| agents/frontend.md | 13 | core/agents/frontend.md:15 | kept |
| agents/frontend.md | 14 | core/agents/frontend.md:16 | kept |
| agents/frontend.md | 15 | core/agents/frontend.md:17 | kept |
| agents/frontend.md | 16 | core/agents/frontend.md:18 | kept |
| agents/frontend.md | 17 | core/agents/frontend.md:19 | kept |
| agents/frontend.md | 18 | core/agents/frontend.md:20 | kept |
| agents/frontend.md | 20 | core/agents/frontend.md:22 | kept |
| agents/frontend.md | 21 | core/agents/frontend.md:23 | kept |
| agents/frontend.md | 23 | core/agents/frontend.md:25 | kept |
| agents/frontend.md | 24 | core/agents/frontend.md:26 | kept |
| agents/frontend.md | 25 | core/agents/frontend.md:27 | kept |
| agents/frontend.md | 26 | core/agents/frontend.md:28 | kept |
| agents/frontend.md | 27 | core/agents/frontend.md:29 | kept |
| agents/frontend.md | 28 | core/agents/frontend.md:30 | kept |
| agents/frontend.md | 30 | core/agents/frontend.md:32 | kept |
| agents/frontend.md | 31 | core/agents/frontend.md:33 | kept |
| agents/frontend.md | 32 | core/agents/frontend.md:34 | kept |
| agents/frontend.md | 34 | core/agents/frontend.md:36 | kept |
| agents/frontend.md | 35 | core/agents/frontend.md:37 | kept |
| agents/frontend.md | 37 | core/agents/frontend.md:39 | kept |
| agents/frontend.md | 38 | core/agents/frontend.md:40 | kept |
| agents/frontend.md | 39 | core/agents/frontend.md:41 | kept |
| agents/frontend.md | 40 | core/agents/frontend.md:42 | kept |
| agents/frontend.md | 41 | core/agents/frontend.md:43 | kept |
| agents/frontend.md | 42 | core/agents/frontend.md:44; overlay .claude/team/agents.md:22 | reworded: tool names moved to the overlay |
| agents/frontend.md | 43 | core/agents/frontend.md:45 | kept |
| agents/frontend.md | 45 | core/agents/frontend.md:47 | kept |
| agents/frontend.md | 46 | core/agents/frontend.md:48 | kept |
| agents/frontend.md | 47 | core/agents/frontend.md:49 | kept |
| agents/frontend.md | 48 | core/agents/frontend.md:50 | kept |
| agents/frontend.md | 49 | core/agents/frontend.md:51 | kept |
| agents/frontend.md | 50 | core/agents/frontend.md:52 | kept |
| agents/frontend.md | 52 | core/agents/frontend.md:54 | kept |
| agents/frontend.md | 53 | core/agents/frontend.md:55 | kept |
| agents/frontend.md | 55 | core/agents/frontend.md:57 | kept |
| agents/frontend.md | 56 | core/agents/frontend.md:58 | kept |
| agents/frontend.md | 58 | core/agents/frontend.md:60 | kept |
| agents/frontend.md | 59 | core/agents/frontend.md:61 | kept |
| agents/frontend.md | 60 | core/agents/frontend.md:62 | kept |
| agents/frontend.md | 62 | core/agents/frontend.md:64 | kept |
| agents/frontend.md | 63 | core/agents/frontend.md:65 | kept |
| agents/frontend.md | 65 | core/agents/frontend.md:67 | kept |
| agents/frontend.md | 66 | core/agents/frontend.md:68 | kept |
| agents/frontend.md | 68 | core/agents/frontend.md:70 | kept |
| agents/frontend.md | 69 | core/agents/frontend.md:71 | kept |
| agents/frontend.md | 71 | core/agents/frontend.md:73 | kept |
| agents/frontend.md | 72 | core/agents/frontend.md:74 | kept |
| agents/frontend.md | 74 | core/agents/frontend.md:76 | kept |
| agents/frontend.md | 75 | core/agents/frontend.md:77 | kept |
| agents/frontend.md | 76 | core/agents/frontend.md:78 | kept |
| agents/frontend.md | 77 | core/agents/frontend.md:79 | kept |
| agents/frontend.md | 79 | core/agents/frontend.md:81 | kept |
| agents/frontend.md | 80 | core/agents/frontend.md:82; overlay .claude/team/agents.md:11 | reworded: 'Prisma' became 'generated client'; the ORM commands are named in the overlay |
| agents/migration.md | 1 | core/agents/migration.md:1 | kept |
| agents/migration.md | 2 | core/agents/migration.md:2 | kept |
| agents/migration.md | 3 | core/agents/migration.md:3 | kept |
| agents/migration.md | 4 | core/agents/migration.md:4 | kept |
| agents/migration.md | 5 | core/agents/migration.md:5 | kept |
| agents/migration.md | 6 | core/agents/migration.md:6 | kept |
| agents/migration.md | 7 | core/agents/migration.md:7 | kept |
| agents/migration.md | 8 | core/agents/migration.md:8 | kept |
| agents/migration.md | 9 | core/agents/migration.md:9 | kept |
| agents/migration.md | 11 | core/agents/migration.md:11 | kept |
| agents/migration.md | 13 | core/agents/migration.md:15 | kept |
| agents/migration.md | 14 | core/agents/migration.md:16; overlay .claude/team/agents.md:26 | reworded: the ORM commands are named in the overlay |
| agents/migration.md | 16 | core/agents/migration.md:18 | kept |
| agents/migration.md | 17 | core/agents/migration.md:19 | kept |
| agents/migration.md | 18 | core/agents/migration.md:20 | kept |
| agents/migration.md | 19 | core/agents/migration.md:21 | kept |
| agents/migration.md | 21 | core/agents/migration.md:23 | kept |
| agents/migration.md | 22 | core/agents/migration.md:24 | kept |
| agents/migration.md | 23 | core/agents/migration.md:25; overlay .claude/team/agents.md:27 | reworded: the ORM name moved to the overlay |
| agents/migration.md | 24 | core/agents/migration.md:26 | kept |
| agents/migration.md | 25 | core/agents/migration.md:27 | kept |
| agents/migration.md | 26 | core/agents/migration.md:28 | kept |
| agents/migration.md | 28 | core/agents/migration.md:30 | kept |
| agents/migration.md | 29 | core/agents/migration.md:31 | kept |
| agents/migration.md | 31 | core/agents/migration.md:33 | kept |
| agents/migration.md | 32 | core/agents/migration.md:34; overlay .claude/team/agents.md:28 | reworded: engine DDL examples moved to the overlay |
| agents/migration.md | 33 | core/agents/migration.md:35; overlay .claude/team/agents.md:29 | reworded: engine syntax facts moved to the overlay |
| agents/migration.md | 34 | core/agents/migration.md:36 | kept |
| agents/migration.md | 35 | core/agents/migration.md:37 | kept |
| agents/migration.md | 36 | core/agents/migration.md:38 | kept |
| agents/migration.md | 37 | core/agents/migration.md:39 | kept |
| agents/migration.md | 39 | core/agents/migration.md:41 | kept |
| agents/migration.md | 40 | core/agents/migration.md:42 | kept |
| agents/migration.md | 41 | core/agents/migration.md:43 | kept |
| agents/migration.md | 42 | core/agents/migration.md:44 | kept |
| agents/migration.md | 44 | core/agents/migration.md:46 | kept |
| agents/migration.md | 45 | core/agents/migration.md:47; overlay .claude/team/agents.md:30 | reworded: tool names moved to the overlay |
| agents/migration.md | 47 | core/agents/migration.md:49 | kept |
| agents/migration.md | 48 | core/agents/migration.md:50 | kept |
| agents/migration.md | 49 | core/agents/migration.md:51 | kept |
| agents/migration.md | 50 | core/agents/migration.md:52 | kept |
| agents/migration.md | 51 | core/agents/migration.md:53 | kept |
| agents/migration.md | 53 | core/agents/migration.md:55 | kept |
| agents/migration.md | 54 | core/agents/migration.md:56 | kept |
| agents/migration.md | 56 | core/agents/migration.md:58 | kept |
| agents/migration.md | 57 | core/agents/migration.md:59 | kept |
| agents/migration.md | 59 | core/agents/migration.md:61 | kept |
| agents/migration.md | 60 | core/agents/migration.md:62 | kept |
| agents/migration.md | 62 | core/agents/migration.md:64 | kept |
| agents/migration.md | 63 | core/agents/migration.md:65 | kept |
| agents/migration.md | 65 | core/agents/migration.md:67 | kept |
| agents/migration.md | 66 | core/agents/migration.md:68 | kept |
| agents/migration.md | 68 | core/agents/migration.md:70 | kept |
| agents/migration.md | 69 | core/agents/migration.md:71 | kept |
| agents/migration.md | 71 | core/agents/migration.md:73 | kept |
| agents/migration.md | 73 | core/agents/migration.md:75 | kept |
| agents/migration.md | 74 | core/agents/migration.md:76 | kept |
| agents/migration.md | 76 | core/agents/migration.md:78 | kept |
| agents/migration.md | 77 | core/agents/migration.md:79 | kept |
| agents/migration.md | 79 | core/agents/migration.md:81 | kept |
| agents/migration.md | 80 | core/agents/migration.md:82 | kept |
| agents/migration.md | 81 | core/agents/migration.md:83 | kept |
| agents/migration.md | 82 | core/agents/migration.md:84 | kept |
| agents/migration.md | 84 | core/agents/migration.md:86 | kept |
| agents/migration.md | 85 | core/agents/migration.md:87; overlay .claude/team/agents.md:11 | reworded: 'Prisma' became 'generated client'; the ORM commands are named in the overlay |
| agents/quick.md | 1 | core/agents/quick.md:1 | kept |
| agents/quick.md | 2 | core/agents/quick.md:2 | kept |
| agents/quick.md | 3 | core/agents/quick.md:3 | kept |
| agents/quick.md | 4 | core/agents/quick.md:4 | kept |
| agents/quick.md | 5 | core/agents/quick.md:5 | kept |
| agents/quick.md | 6 | core/agents/quick.md:6 | kept |
| agents/quick.md | 7 | core/agents/quick.md:7 | kept |
| agents/quick.md | 8 | core/agents/quick.md:8 | kept |
| agents/quick.md | 9 | core/agents/quick.md:9 | kept |
| agents/quick.md | 11 | core/agents/quick.md:11 | kept |
| agents/quick.md | 13 | core/agents/quick.md:15 | kept |
| agents/quick.md | 14 | core/agents/quick.md:16 | kept |
| agents/quick.md | 15 | core/agents/quick.md:17 | kept |
| agents/quick.md | 16 | core/agents/quick.md:18 | kept |
| agents/quick.md | 17 | core/agents/quick.md:19 | kept |
| agents/quick.md | 18 | core/agents/quick.md:20 | kept |
| agents/quick.md | 20 | core/agents/quick.md:22 | kept |
| agents/quick.md | 22 | core/agents/quick.md:24 | kept |
| agents/quick.md | 23 | core/agents/quick.md:25 | kept |
| agents/quick.md | 24 | core/agents/quick.md:26 | kept |
| agents/quick.md | 25 | core/agents/quick.md:27 | kept |
| agents/quick.md | 26 | core/agents/quick.md:28 | kept |
| agents/quick.md | 27 | core/agents/quick.md:29 | kept |
| agents/quick.md | 28 | core/agents/quick.md:30 | kept |
| agents/quick.md | 30 | core/agents/quick.md:32 | kept |
| agents/quick.md | 31 | core/agents/quick.md:33 | kept |
| agents/quick.md | 33 | core/agents/quick.md:35 | kept |
| agents/quick.md | 34 | core/agents/quick.md:36 | kept |
| agents/quick.md | 35 | core/agents/quick.md:37 | kept |
| agents/quick.md | 36 | core/agents/quick.md:38 | kept |
| agents/quick.md | 37 | core/agents/quick.md:39 | kept |
| agents/quick.md | 39 | core/agents/quick.md:41 | kept |
| agents/quick.md | 40 | core/agents/quick.md:42 | kept |
| agents/quick.md | 42 | core/agents/quick.md:44 | kept |
| agents/quick.md | 43 | core/agents/quick.md:45 | kept |
| agents/quick.md | 45 | core/agents/quick.md:47 | kept |
| agents/quick.md | 46 | core/agents/quick.md:48 | kept |
| agents/quick.md | 47 | core/agents/quick.md:49 | kept |
| agents/quick.md | 49 | core/agents/quick.md:51 | kept |
| agents/quick.md | 50 | core/agents/quick.md:52 | kept |
| agents/quick.md | 52 | core/agents/quick.md:54 | kept |
| agents/quick.md | 53 | core/agents/quick.md:55 | kept |
| agents/quick.md | 55 | core/agents/quick.md:57 | kept |
| agents/quick.md | 56 | core/agents/quick.md:58 | kept |
| agents/quick.md | 58 | core/agents/quick.md:60 | kept |
| agents/quick.md | 59 | core/agents/quick.md:61 | kept |
| agents/quick.md | 60 | core/agents/quick.md:62 | kept |
| agents/quick.md | 61 | core/agents/quick.md:63 | kept |
| agents/quick.md | 63 | core/agents/quick.md:65 | kept |
| agents/quick.md | 64 | core/agents/quick.md:66; overlay .claude/team/agents.md:11 | reworded: 'Prisma' became 'generated client'; the ORM commands are named in the overlay |
| agents/reviewer.md | 1 | core/agents/reviewer.md:1 | kept |
| agents/reviewer.md | 2 | core/agents/reviewer.md:2 | kept |
| agents/reviewer.md | 3 | core/agents/reviewer.md:3 | kept |
| agents/reviewer.md | 4 | core/agents/reviewer.md:4 | kept |
| agents/reviewer.md | 5 | core/agents/reviewer.md:5 | kept |
| agents/reviewer.md | 6 | core/agents/reviewer.md:6 | kept |
| agents/reviewer.md | 7 | core/agents/reviewer.md:7 | kept |
| agents/reviewer.md | 8 | core/agents/reviewer.md:8 | kept |
| agents/reviewer.md | 9 | core/agents/reviewer.md:9 | kept |
| agents/reviewer.md | 10 | core/agents/reviewer.md:10 | kept |
| agents/reviewer.md | 12 | core/agents/reviewer.md:12 | kept |
| agents/reviewer.md | 14 | core/agents/reviewer.md:16 | kept |
| agents/reviewer.md | 15 | core/agents/reviewer.md:17; overlay .claude/team/agents.md:38 | reworded: the second reviewer moved to the overlay |
| agents/reviewer.md | 17 | core/agents/reviewer.md:19 | kept |
| agents/reviewer.md | 18 | core/agents/reviewer.md:20 | kept |
| agents/reviewer.md | 19 | core/agents/reviewer.md:21 | kept |
| agents/reviewer.md | 20 | core/agents/reviewer.md:22 | kept |
| agents/reviewer.md | 21 | core/agents/reviewer.md:23 | kept |
| agents/reviewer.md | 23 | core/agents/reviewer.md:25 | kept |
| agents/reviewer.md | 24 | core/agents/reviewer.md:26 | kept |
| agents/reviewer.md | 26 | core/agents/reviewer.md:28 | kept |
| agents/reviewer.md | 27 | core/agents/reviewer.md:29 | kept |
| agents/reviewer.md | 29 | core/agents/reviewer.md:31 | kept |
| agents/reviewer.md | 30 | core/agents/reviewer.md:32; overlay .claude/team/agents.md:39 | reworded: the tenant key name moved to the overlay |
| agents/reviewer.md | 31 | core/agents/reviewer.md:33; overlay .claude/team/agents.md:40 | reworded: the stock and ledger terms moved to the overlay |
| agents/reviewer.md | 32 | core/agents/reviewer.md:34 | kept |
| agents/reviewer.md | 33 | core/agents/reviewer.md:35 | kept |
| agents/reviewer.md | 34 | core/agents/reviewer.md:36 | kept |
| agents/reviewer.md | 35 | core/agents/reviewer.md:37; overlay .claude/team/agents.md:41 | reworded: the host name moved to the overlay |
| agents/reviewer.md | 36 | core/agents/reviewer.md:38 | kept |
| agents/reviewer.md | 38 | core/agents/reviewer.md:40 | kept |
| agents/reviewer.md | 40 | core/agents/reviewer.md:42 | kept |
| agents/reviewer.md | 42 | core/agents/reviewer.md:44 | kept |
| agents/reviewer.md | 44 | core/agents/reviewer.md:46 | kept |
| agents/reviewer.md | 45 | core/agents/reviewer.md:47 | kept |
| agents/reviewer.md | 46 | core/agents/reviewer.md:48 | kept |
| agents/reviewer.md | 48 | core/agents/reviewer.md:50 | kept |
| agents/reviewer.md | 49 | core/agents/reviewer.md:51 | kept |
| agents/reviewer.md | 51 | core/agents/reviewer.md:53 | kept |
| agents/reviewer.md | 52 | core/agents/reviewer.md:54 | kept |
| agents/reviewer.md | 53 | core/agents/reviewer.md:55 | kept |
| agents/reviewer.md | 54 | core/agents/reviewer.md:56 | kept |
| agents/reviewer.md | 55 | core/agents/reviewer.md:57 | kept |
| agents/reviewer.md | 56 | core/agents/reviewer.md:58 | kept |
| agents/reviewer.md | 58 | core/agents/reviewer.md:60 | kept |
| agents/reviewer.md | 59 | core/agents/reviewer.md:61 | kept |
| agents/reviewer.md | 60 | core/agents/reviewer.md:62 | kept |
| agents/reviewer.md | 61 | core/agents/reviewer.md:63 | kept |
| agents/reviewer.md | 63 | core/agents/reviewer.md:65 | kept |
| agents/reviewer.md | 64 | core/agents/reviewer.md:66 | kept |
| agents/reviewer.md | 66 | core/agents/reviewer.md:68 | kept |
| agents/reviewer.md | 67 | core/agents/reviewer.md:69 | kept |
| agents/reviewer.md | 68 | core/agents/reviewer.md:70 | kept |
| agents/reviewer.md | 69 | core/agents/reviewer.md:71 | kept |
| agents/reviewer.md | 71 | core/agents/reviewer.md:73 | kept |
| agents/reviewer.md | 72 | core/agents/reviewer.md:74 | kept |
| agents/reviewer.md | 74 | core/agents/reviewer.md:76 | kept |
| agents/reviewer.md | 75 | core/agents/reviewer.md:77 | kept |
| agents/reviewer.md | 77 | core/agents/reviewer.md:79 | kept |
| agents/reviewer.md | 78 | core/agents/reviewer.md:80 | kept |
| agents/reviewer.md | 80 | core/agents/reviewer.md:82 | kept |
| agents/reviewer.md | 81 | core/agents/reviewer.md:83 | kept |
| agents/reviewer.md | 82 | core/agents/reviewer.md:84 | kept |
| agents/reviewer.md | 83 | core/agents/reviewer.md:85 | kept |
| agents/reviewer.md | 85 | core/agents/reviewer.md:87 | kept |
| agents/reviewer.md | 86 | core/agents/reviewer.md:88 | kept |
| agents/tester.md | 1 | core/agents/tester.md:1 | kept |
| agents/tester.md | 2 | core/agents/tester.md:2 | kept |
| agents/tester.md | 3 | core/agents/tester.md:3 | kept |
| agents/tester.md | 4 | core/agents/tester.md:4 | kept |
| agents/tester.md | 5 | core/agents/tester.md:5 | kept |
| agents/tester.md | 6 | core/agents/tester.md:6 | kept |
| agents/tester.md | 7 | core/agents/tester.md:7 | kept |
| agents/tester.md | 8 | core/agents/tester.md:8 | kept |
| agents/tester.md | 9 | core/agents/tester.md:9 | kept |
| agents/tester.md | 11 | core/agents/tester.md:11 | kept |
| agents/tester.md | 13 | core/agents/tester.md:15 | kept |
| agents/tester.md | 14 | core/agents/tester.md:16 | kept |
| agents/tester.md | 15 | core/agents/tester.md:17 | kept |
| agents/tester.md | 16 | core/agents/tester.md:18 | kept |
| agents/tester.md | 17 | core/agents/tester.md:19; overlay .claude/team/agents.md:34 | reworded: the helper path moved to the overlay |
| agents/tester.md | 19 | core/agents/tester.md:21 | kept |
| agents/tester.md | 20 | core/agents/tester.md:22 | kept |
| agents/tester.md | 21 | core/agents/tester.md:23 | kept |
| agents/tester.md | 22 | core/agents/tester.md:24 | kept |
| agents/tester.md | 23 | core/agents/tester.md:25 | kept |
| agents/tester.md | 24 | core/agents/tester.md:26 | kept |
| agents/tester.md | 26 | core/agents/tester.md:28 | kept |
| agents/tester.md | 27 | core/agents/tester.md:29 | kept |
| agents/tester.md | 28 | core/agents/tester.md:30 | kept |
| agents/tester.md | 29 | core/agents/tester.md:31 | kept |
| agents/tester.md | 30 | core/agents/tester.md:32 | kept |
| agents/tester.md | 32 | core/agents/tester.md:34 | kept |
| agents/tester.md | 33 | core/agents/tester.md:35 | kept |
| agents/tester.md | 35 | core/agents/tester.md:37 | kept |
| agents/tester.md | 36 | core/agents/tester.md:38 | kept |
| agents/tester.md | 38 | core/agents/tester.md:40 | kept |
| agents/tester.md | 39 | core/agents/tester.md:41 | kept |
| agents/tester.md | 41 | core/agents/tester.md:43 | kept |
| agents/tester.md | 42 | core/agents/tester.md:44 | kept |
| agents/tester.md | 44 | core/agents/tester.md:46 | kept |
| agents/tester.md | 45 | core/agents/tester.md:47 | kept |
| agents/tester.md | 47 | core/agents/tester.md:49 | kept |
| agents/tester.md | 48 | core/agents/tester.md:50 | kept |
| agents/tester.md | 50 | core/agents/tester.md:52 | kept |
| agents/tester.md | 51 | core/agents/tester.md:53 | kept |
| agents/tester.md | 52 | core/agents/tester.md:54 | kept |
| agents/tester.md | 53 | core/agents/tester.md:55 | kept |
| agents/tester.md | 55 | core/agents/tester.md:57 | kept |
| agents/tester.md | 56 | core/agents/tester.md:58; overlay .claude/team/agents.md:11 | reworded: 'Prisma' became 'generated client'; the ORM commands are named in the overlay |
| claude/CLAUDE.md | 1 | core/rules/CLAUDE.md:1 | kept |
| claude/CLAUDE.md | 2 | core/rules/CLAUDE.md:2 | kept |
| claude/CLAUDE.md | 3 | core/rules/CLAUDE.md:3 | kept |
| claude/CLAUDE.md | 5 | core/rules/CLAUDE.md:5 | kept |
| claude/CLAUDE.md | 6 | core/rules/CLAUDE.md:6 | kept |
| claude/CLAUDE.md | 8 | core/rules/CLAUDE.md:8 | kept |
| claude/CLAUDE.md | 9 | core/rules/CLAUDE.md:10 | kept |
| claude/CLAUDE.md | 11 | core/rules/CLAUDE.md:12 | kept |
| claude/CLAUDE.md | 12 | core/rules/CLAUDE.md:13 | kept |
| claude/CLAUDE.md | 13 | core/rules/CLAUDE.md:14 | kept |
| claude/CLAUDE.md | 14 | core/rules/CLAUDE.md:15; overlay .claude/team/agents.md:8 | reworded: tool names moved to the overlay |
| claude/CLAUDE.md | 15 | core/rules/CLAUDE.md:16; overlay .claude/team/agents.md:9 | reworded: the exact find-tests command moved to the overlay |
| claude/CLAUDE.md | 16 | core/rules/CLAUDE.md:17; overlay .claude/team/agents.md:10 | split |
| claude/CLAUDE.md | 17 | core/rules/CLAUDE.md:18 | kept |
| claude/CLAUDE.md | 18 | core/rules/CLAUDE.md:19; overlay .claude/team/agents.md:11 | reworded: the ORM commands moved to the overlay |
| claude/CLAUDE.md | 19 | core/rules/CLAUDE.md:20 | kept |
| claude/CLAUDE.md | 20 | core/rules/CLAUDE.md:21 | kept |
| claude/CLAUDE.md | 21 | core/rules/CLAUDE.md:22 | kept |
| claude/CLAUDE.md | 22 | core/rules/CLAUDE.md:23 | split |
| claude/CLAUDE.md | 23 | core/rules/CLAUDE.md:24 | kept |
| claude/CLAUDE.md | 24 | core/rules/CLAUDE.md:25 | kept |
| claude/CLAUDE.md | 25 | core/rules/CLAUDE.md:26 | kept |
| claude/CLAUDE.md | 27 | core/rules/CLAUDE.md:28 | kept |
| project CLAUDE.md | 1 | project CLAUDE.md:1 | kept |
| project CLAUDE.md | 3 | project CLAUDE.md:5 | kept |
| project CLAUDE.md | 5 | project CLAUDE.md:7 | kept |
| project CLAUDE.md | 7 | project CLAUDE.md:9; core/commands/orchestrate.md:20; core/commands/orchestrate.md:22 | split: the PR and review sentence stays in the project; the tier and effort sentences duplicate core orchestrate.md and are removed here |
| project CLAUDE.md | 9 | project CLAUDE.md:11 | kept |
| project CLAUDE.md | 11 | project CLAUDE.md:13; core/commands/orchestrate.md:48; core/commands/orchestrate.md:49; core/commands/orchestrate.md:50 | split: tracker, standard and Notion stay in the project; claim, release and ledger steps duplicate core orchestrate.md (Tracker) and are removed here |
| project CLAUDE.md | 13 | project CLAUDE.md:15 | kept |
| project CLAUDE.md | 14 | project CLAUDE.md:16 | kept |
| project CLAUDE.md | 15 | project CLAUDE.md:17 | kept |
| project CLAUDE.md | 16 | project CLAUDE.md:18 | kept |
| project CLAUDE.md | 18 | project CLAUDE.md:20 | kept |
| project CLAUDE.md | 20 | project CLAUDE.md:22; core/commands/orchestrate.md:68 | split: the folders of this project stay; the generic worktree steps duplicate core orchestrate.md and are removed here |
| project CLAUDE.md | 22 | project CLAUDE.md:24 | kept |
| project CLAUDE.md | 24 | project CLAUDE.md:26 | kept |
| project CLAUDE.md | 26 | project CLAUDE.md:28 | kept |
| project CLAUDE.md | 27 | project CLAUDE.md:29 | kept |
| project CLAUDE.md | 28 | project CLAUDE.md:30 | kept |
| project CLAUDE.md | 29 | project CLAUDE.md:31 | kept |
| project CLAUDE.md | 30 | project CLAUDE.md:32 | kept |
| project CLAUDE.md | 31 | project CLAUDE.md:33 | kept |
| project CLAUDE.md | 32 | project CLAUDE.md:34 | kept |
| project CLAUDE.md | 33 | project CLAUDE.md:35 | kept |
| project CLAUDE.md | 35 | dropped | exact duplicate of core/commands/orchestrate.md "By reference" and core/agents/reviewer.md "Report delivery" |
| project CLAUDE.md | 37 | project CLAUDE.md:37 | kept |
| project CLAUDE.md | 38 | project CLAUDE.md:38 | kept |
| project CLAUDE.md | 39 | project CLAUDE.md:39 | kept |
| project CLAUDE.md | 40 | project CLAUDE.md:40 | kept |
| project CLAUDE.md | 42 | project CLAUDE.md:42 | kept |
| project CLAUDE.md | 43 | project CLAUDE.md:43 | kept |
| project CLAUDE.md | 44 | project CLAUDE.md:44 | kept |
| project CLAUDE.md | 45 | project CLAUDE.md:45 | kept |
| project CLAUDE.md | 46 | project CLAUDE.md:46 | kept |
| project CLAUDE.md | 47 | project CLAUDE.md:47 | kept |
| project CLAUDE.md | 48 | project CLAUDE.md:48 | kept |
| project CLAUDE.md | 49 | project CLAUDE.md:49 | kept |
| project CLAUDE.md | 50 | project CLAUDE.md:50 | kept |
