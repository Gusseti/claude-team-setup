# Global Agent Team (index)

This file is a map only. It holds no rules, so it cannot contradict them. Rules live in:

| What | Where |
|---|---|
| Rules every subagent follows (checks, worktree, databases, git, file edits, untrusted content, saved files, turn budget, report) | "Subagent house rules" in `~/.claude/CLAUDE.team.md` (auto-loaded into every subagent) |
| How the lead triages, dispatches, tracks issues, merges and releases | `~/.claude/commands/orchestrate.md` (`/orchestrate`); the rules of one step (reviews, tracker, PR sizing, build and worktrees, the check, finish, lanes, UI) are read on demand from `~/.claude/orchestrate/*.md` |
| Which tests a builder runs and how it proves each expected result | `~/.claude/orchestrate/builder-rules.md` (read before the first edit) |
| What every builder checks on its own diff before the final commit | `~/.claude/builder-self-check.md` |
| What the Master checks on every tick | `~/.claude/skills/master-dispatch/ticks.md` |
| Project-specific workflow (branches, tracker, gate, builder checklist) | the repo's own `CLAUDE.md`; it overrides the orchestrator |
| Project rule overlay (stack, tools and decisions the generic rules leave open) | `<project>/.claude/team/orchestrate.md` and `agents.md`; they add to the generic rules and win |

## No roles (owner 2026-12-19)
There are no predefined agents. Every subagent is the built-in `general-purpose`; the brief says the job and names its rule file, and the call names the model.

| Job | Model | Rule file in `~/.claude/orchestrate/` |
|---|---|---|
| look-up, small specified edit, check run, simple docs | Haiku, medium | none; the brief is enough |
| server code, client code, tests | Sonnet, high | `builder-rules.md`; a screen also `ui.md` |
| database schema, backfill script | Sonnet, high; Opus when it destroys data | `schema-work.md` and `builder-rules.md` |
| review of a change in a critical area | Opus, high | `review.md` |
| Railway and Sentry reads | Haiku, medium | `log-reads.md` |

## Commands (`~/.claude/commands/`)
- `/orchestrate <task>`: the lead. Runs in the main session (subagents lack `AskUserQuestion`, `Workflow`, `EnterPlanMode`).
- `/team-review [range]`: run the reviewer on current changes.

## Hooks and scripts
- `hooks/agent-model-announce.js` (PreToolUse on `Agent`): prints agent, model (frontmatter or override) and task at dispatch. Warns on drift only when an Output template hardcodes a model name; the current templates use a placeholder, so agents report the model they really run as. `FALLBACK_MODELS` in the hook is used only when a file has no `model:` line.
- `hooks/run-checks.js` (PreToolUse on Bash and PowerShell): runs the checks named in its command in one process, so a command starts one program (owner 2026-12-21); a check joins by exporting `hook(input)`.
- `hooks/merge-guard.js` (PreToolUse on Bash and the T3 merge tool): refuses a PR merge without an approving review verdict on the head; warns (or, in block mode, refuses) without a check receipt of `gate/check-receipt.sh` and, with a reviewer list (`TEAM_REVIEWERS`), when a reviewer's latest verdict does not approve the head. It also refuses a PR body without a `Review path:` line, or without a `Reuse:` line when the diff adds a file that is not a `.md` file (mode `TEAM_MERGE_GUARD_BODY`, default `block`).
- `hooks/role-guard.js` (PreToolUse on Bash, PowerShell, Skill and the T3 launch tool; also git's pre-push: `git-hooks/pre-push` for a machine whose global `core.hooksPath` is that folder, or a project's own hook that calls it with `--pre-push`): who may release. A developer's computer cannot push to the production or integration branch, merge into production, tag, release or use the Master; the owner's agent needs `OWNER_OK_MAIN="<the owner's words>"` in the command (owner 2026-12-16). `merge-guard.js` asks it for a merge into `main`, and refuses another person's PR that changes the owner's CODEOWNERS files without their GitHub approval. It judges every merge of a command, so write the PR number, never a variable. Keys: `TEAM_ROLE`, `TEAM_OWNER_LOGIN`. No off switch.
- `hooks/worktree-guard.js` (PreToolUse on Bash and PowerShell): refuses `git worktree remove` and a recursive delete under the worktrees folder; `gate/clean-worktrees.sh` is the one removal path (learn S49-3). Mode: `TEAM_WORKTREE_GUARD`.
- `hooks/batch-size-guard.js` (PreToolUse on the T3 launch tool): refuses a batch thread with one issue and no `ALONE: <reason>` line, and every sweep thread (owner 2026-12-16).
- `hooks/delivery-check.js` (PostToolUse on `Agent`): one line to the lead when a report names a branch that is not committed and pushed.
- `hooks/checks.js` (Stop hook): typecheck + lint when the working tree changed. Disable: `CLAUDE_TEAM_CHECKS=0`.
- `git-hooks/pre-commit` -> `hooks/precommit.js`: typecheck + lint + tests before every commit, every repo. Bypass once: `git commit --no-verify`. Disable: `CLAUDE_TEAM_PRECOMMIT=0`.
- `gate/`: `gate.sh` (full verification gate), `new-worktree.sh`, `clean-worktrees.sh`, `issue-ledger.sh` (open issues vs merged PRs), `rdb-lock.sh` (machine-wide lock for real-DB test runs), `land.sh` (check, merge into the integration branch, deploy wait and issue close in one command), `merge-queue.sh` (optional merge queue, off by default: batches call `ready`, a scheduled runner checks and merges a group of up to 5 PRs; `gate/README.md`, "Merge queue"). Backups of replaced instruction files are kept there too (`*.bak-<date>`).

## Settings worth knowing
- `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=2` in `~/.claude/settings.json` caps nesting at 2 layers (lead -> agent -> one more layer).
- Agent teams (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`) are deliberately not used: higher cost, no nesting, no `/resume`.

## Skills in use
- `impeccable` (github.com/pbakaus/impeccable; an unmodified copy in the team-setup repository under `vendor/skills/`, installed by its `install.sh`): used for every UI job; `docs/design.md` stays the design source of truth.
- `github-issues` (github/awesome-copilot): issue creation and labels.
- `code-review-and-quality` (github.com/addyosmani/agent-skills; an unmodified copy under `vendor/skills/`): the method of every review. Not preloaded since 2026-12-07 (7.7K tokens per review): `orchestrate/review.md` carries its process and names the skill for the rest; the section "Review method" there says where the house rules win (risk triage, blocking bar, one PR per batch, read-only, the verdict format).
- Playbooks (`~/.claude/playbooks/`, unmodified copies under `vendor/playbooks/`; `INDEX.md` is ours): npm package check, pre-release review, security audit, codebase onboarding. Not skills: nothing loads them until the index says so (owner 2026-12-16).
- `archify` (github.com/tt-a1i/archify; an unmodified copy under `vendor/skills/`): interactive diagrams and a static architecture check, on request, and offered once when a multi-step feature is planned (rule in `CLAUDE.team.md`, details in `orchestrate/archify.md`). The companion `archify-pr` is not installed.
- The caveman, ponytail and superpowers plugins are off (owner 2026-12-16): their start texts went into every session and every subagent. "Working style" in `CLAUDE.team.md` keeps the lines that matter; the full skills stay readable under `plugins/` of the setup repository.
- The compaction point is 400,000 tokens (owner 2026-12-17): `CLAUDE_CODE_AUTO_COMPACT_WINDOW` in `settings.json`.
