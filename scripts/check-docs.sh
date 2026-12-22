#!/usr/bin/env bash
# check-docs.sh: the size budgets of the rule files and the phrases and links they must keep. scripts/check.mjs runs it.
#
#   bash scripts/check-docs.sh [--text]         check the files as they are now
#   bash scripts/check-docs.sh --budget <file>  print the size budget of <file> in bytes
#
# Exit 0: all pass, one summary line. Exit 1: a check failed, the last line names it. Exit 3: wrong use.
set -u
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 3

# The size budgets (our own rule: these files are loaded into every session that uses them). This table is the one place
# the numbers are written.
BUDGETS='core/commands/orchestrate.md=45056
core/skills/master-dispatch/SKILL.md=20480
core/rules/builder-self-check.md=16384'

if [ "${1:-}" = --budget ]; then
  while IFS='=' read -r p max; do [ "$p" = "${2:-}" ] && { echo "$max"; exit 0; }; done <<< "$BUDGETS"
  echo "check-docs: no size budget for '${2:-}'" >&2; exit 3
fi
[ "${1:-}" = --text ] && shift
[ $# -eq 0 ] || { echo "check-docs: unknown argument '$1' (use no argument, or --budget <file>)" >&2; exit 3; }

# ---- the checks ---------------------------------------------------------------------------------------------------
fail() { echo "check-docs: FAIL: $1"; exit 1; }
while IFS='=' read -r p max; do
  [ -f "$p" ] || fail "$p is missing (it has a size budget)"
  sz="$(wc -c < "$p" | tr -d ' ')"
  [ "$sz" -le "$max" ] || fail "$p is $sz bytes, over its budget of $max bytes"
done <<< "$BUDGETS"

# Phrases and links: a rule that a later edit must not drop by accident.
has() { grep -q -- "$1" "$2" || fail "$2 no longer holds '$1' ($3)"; }
hasnot() { ! grep -q -- "$1" "$2" || fail "$2 holds '$1' ($3)"; }
head -1 CLAUDE.md | grep -q 'never installs this file' || fail "the first line of CLAUDE.md no longer says that it is not installed"
has 'TEAM-SETUP.md' core/rules/CLAUDE.md "CLAUDE.team.md points agents to TEAM-SETUP.md"
has '.claude/team/orchestrate.md' core/commands/orchestrate.md "pointer to the project overlay"
has '.claude/team/orchestrate.md' core/skills/master-dispatch/SKILL.md "pointer to the project overlay"
has '.claude/team/agents.md' core/rules/CLAUDE.md "pointer to the project overlay"
[ ! -d core/agents ] || fail "core/agents/ is back: there are no predefined agents (owner 2026-12-19)"
! grep -rnE 'agents/(quick|check|documenter|explorer|frontend|backend|migration|tester|reviewer|railway|sentry)\.md' core project-template settings || fail "a rule names the file of a role that is gone"
for f in builder-rules review; do has '.claude/team/agents.md' "core/orchestrate/$f.md" "pointer to the project overlay"; done
for f in builder-rules schema-work ui review log-reads; do
  [ -f "core/orchestrate/$f.md" ] || fail "core/orchestrate/$f.md is missing (the rule file of a job)"
  has "$f.md" core/commands/orchestrate.md "orchestrate.md names the rule file of each job"
done
has 'CRITICAL (review deeply' core/orchestrate/review.md "the list of critical areas lives in review.md"
! grep -rqiE 'learn step|learn-queue|learn-ledger|learn-metrics|learning-ledger|nit-ledger|learn-proposals|TEAM_SETUP_THREAD|TEAM_LEARN_LABEL|subagent_type: "learn"' core config project-template settings install.sh \
  || fail "an instruction of the retired learn step is back (grep the words of this line in core/, config/, project-template/, settings/)"
! grep -rqE 'NITS:|TEAM_NITS_ISSUE|TEAM_PARKED_ISSUE|nits-lint|nit-triage' core config project-template settings \
  || fail "the list of small problems is back (owner 2026-12-19: there is none)"
! grep -rqiE 'setup thread|weekly review|learn row|weekly question|learn-weekly' core/commands core/orchestrate core/skills core/rules project-template \
  || fail "an instruction file names the setup thread, the weekly review or a learn row (prompt audit 2, NM1)"
for f in reviews lanes ui tracker git-pr build check finish developer; do
  [ -f "core/orchestrate/$f.md" ] || fail "core/orchestrate/$f.md is missing (an on-demand file of orchestrate.md)"
  has "orchestrate/$f.md" core/commands/orchestrate.md "orchestrate.md points at its nine on-demand files"
done
for f in builder-rules archify; do
  [ -f "core/orchestrate/$f.md" ] || fail "core/orchestrate/$f.md is missing (CLAUDE.team.md points at it)"
  has "orchestrate/$f.md" core/rules/CLAUDE.md "CLAUDE.team.md points at the rules that moved out of it"
done
has 'await.sh <output file>' core/rules/CLAUDE.md "the waiting rule caps one wait at 270 s"
hasnot 'at most 600000' core/rules/CLAUDE.md "the waiting rule caps one wait at 270 s"
for n in 1 2 4 13 25; do has "^$n\\. \\*\\*" core/rules/builder-self-check.md "the self-check list keeps its numbers: project overlays name items by number"; done
! grep -rnE '\(learn [A-Z]*[0-9]|\(owner [0-9]' core/commands core/orchestrate core/rules/builder-self-check.md core/skills/master-dispatch/SKILL.md core/skills/master-dispatch/briefs.md core/skills/master-dispatch/ticks.md \
  || fail "a rule text carries its history again (owner 2026-12-22: write '(owner)', the date and the story are in git)"
for d in plugins/*/ vendor/skills/*/ vendor/playbooks/*/; do
  [ -d "$d" ] || continue
  grep -qF "\`${d%/}/\`" THIRD-PARTY-NOTICES.md || fail "THIRD-PARTY-NOTICES.md has no row for ${d%/}"
done

echo "check-docs: OK (size budgets and rule-text phrases)"
