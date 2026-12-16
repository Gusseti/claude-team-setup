#!/usr/bin/env bash
# check-docs.sh: the check for a change that touches only rule text (Markdown). It replaces the full selftest for such a
# change: selftest.sh tests the scripts, the hooks and the installer, and a change of rule text cannot break those.
#
#   bash scripts/check-docs.sh                  look at what differs from HEAD (working tree, index and untracked files)
#   bash scripts/check-docs.sh --budget <file>  print the size budget of <file> in bytes (selftest.sh reads it here)
#
# Exit 0: every changed file is a .md file and every check below passes; one summary line.
# Exit 2: the change is not docs-only; the line names the first file that says so. Run bash scripts/selftest.sh instead.
#         Not docs-only is: a file that is not .md; a .md file added or removed under core/, vendor/ or plugins/ (the
#         install list changes); a changed YAML front matter of a .md file there (front matter is configuration of an
#         agent, command or skill, not text, and selftest.sh asserts it).
# Exit 1: a check failed or a file is over its budget; the last line names it.
# Exit 3: wrong use, or no HEAD commit to compare with.
# The checks, cheapest first: the size budgets, the phrases and links that selftest.sh asserts on the installed copies of
# the Markdown files (here on their sources under core/), then check-no-secrets.sh, check-generic.sh and check-split-map.sh.
set -u
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 3

# The size budgets (our own rule: these files are loaded into every session that uses them). This table is the one place
# the numbers are written: selftest.sh asks for them with --budget.
BUDGETS='core/commands/orchestrate.md=45056
core/skills/master-dispatch/SKILL.md=20480
core/rules/builder-self-check.md=16384'

if [ "${1:-}" = --budget ]; then
  while IFS='=' read -r p max; do [ "$p" = "${2:-}" ] && { echo "$max"; exit 0; }; done <<< "$BUDGETS"
  echo "check-docs: no size budget for '${2:-}'" >&2; exit 3
fi
[ $# -eq 0 ] || { echo "check-docs: unknown argument '$1' (use no argument, or --budget <file>)" >&2; exit 3; }
git rev-parse --verify -q HEAD >/dev/null 2>&1 || { echo "check-docs: no HEAD commit to compare with" >&2; exit 3; }

# ---- 1. docs-only? ---------------------------------------------------------------------------------------------------
notdocs() { echo "check-docs: not docs-only: $1. Run: bash scripts/selftest.sh"; exit 2; }
fm() { tr -d '\r' | awk 'NR==1 && $0!="---"{exit} NR>1 && $0=="---"{exit} {print}'; }   # the front matter block, or nothing
changed="$( { git -c core.quotePath=false diff --name-only --no-renames HEAD; git -c core.quotePath=false ls-files -o --exclude-standard; } | sort -u)"
n=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  n=$((n+1))
  case "$f" in *.md) ;; *) notdocs "$f is not a .md file" ;; esac
  case "$f" in core/*|vendor/*|plugins/*) ;; *) continue ;; esac
  if [ ! -f "$f" ] || ! git cat-file -e "HEAD:$f" 2>/dev/null; then notdocs "$f is added or removed (the install list changes)"; fi
  [ "$(git show "HEAD:$f" | fm)" = "$(fm < "$f")" ] || notdocs "the front matter of $f changed (configuration, not text)"
done <<< "$changed"

# ---- 2. the checks ---------------------------------------------------------------------------------------------------
fail() { echo "check-docs: FAIL: $1"; exit 1; }
while IFS='=' read -r p max; do
  [ -f "$p" ] || fail "$p is missing (it has a size budget)"
  sz="$(wc -c < "$p" | tr -d ' ')"
  [ "$sz" -le "$max" ] || fail "$p is $sz bytes, over its budget of $max bytes"
done <<< "$BUDGETS"

# Phrases and links. Each one is the source-side twin of a selftest.sh assertion (named in brackets), so that a rule text
# change cannot pass here and fail there.
has() { grep -q -- "$1" "$2" || fail "$2 no longer holds '$1' ($3)"; }
hasnot() { ! grep -q -- "$1" "$2" || fail "$2 holds '$1' ($3)"; }
head -1 CLAUDE.md | grep -q 'never installs this file' || fail "the first line of CLAUDE.md no longer says that it is not installed"
has 'TEAM-SETUP.md' core/rules/CLAUDE.md "CLAUDE.team.md points agents to TEAM-SETUP.md"
has '.claude/team/orchestrate.md' core/commands/orchestrate.md "pointer to the project overlay"
has '.claude/team/orchestrate.md' core/skills/master-dispatch/SKILL.md "pointer to the project overlay"
has '.claude/team/agents.md' core/rules/CLAUDE.md "pointer to the project overlay"
for a in core/agents/*.md; do has '.claude/team/agents.md' "$a" "pointer to the project overlay"; done
! grep -rqiE 'learn step|learn-queue|learn-ledger|learn-metrics|learning-ledger|nit-ledger|learn-proposals|TEAM_SETUP_THREAD|TEAM_LEARN_LABEL|subagent_type: "learn"' core config project-template settings install.sh \
  || fail "an instruction of the retired learn step is back (grep the words of this line in core/, config/, project-template/, settings/)"
has '(learn B' core/commands/orchestrate.md "the learned rules keep their tags"
has '(learn R' core/rules/CLAUDE.md "the learned rules keep their tags"
! grep -rqiE 'setup thread|weekly review|learn row|weekly question|learn-weekly' core/commands core/orchestrate core/skills core/rules core/agents project-template \
  || fail "an instruction file names the setup thread, the weekly review or a learn row (prompt audit 2, NM1)"
for f in reviews lanes ui tracker git-pr build check finish developer; do
  [ -f "core/orchestrate/$f.md" ] || fail "core/orchestrate/$f.md is missing (an on-demand file of orchestrate.md)"
  has "orchestrate/$f.md" core/commands/orchestrate.md "orchestrate.md points at its nine on-demand files"
done
has 'timeout 270' core/rules/CLAUDE.md "the waiting rule caps one wait at 270 s"
hasnot 'at most 600000' core/rules/CLAUDE.md "the waiting rule caps one wait at 270 s"
has '(13) fixtures' core/rules/builder-self-check.md "the self-check list lives in builder-self-check.md"
hasnot '(13) fixtures' core/commands/orchestrate.md "orchestrate.md no longer holds the self-check list"
for d in plugins/*/ vendor/skills/*/ vendor/playbooks/*/; do
  [ -d "$d" ] || continue
  grep -qF "\`${d%/}/\`" THIRD-PARTY-NOTICES.md || fail "THIRD-PARTY-NOTICES.md has no row for ${d%/}"
done

for c in check-no-secrets check-generic check-split-map; do
  out="$(bash "scripts/$c.sh" 2>&1)" || { printf '%s\n' "$out"; fail "scripts/$c.sh"; }
done

echo "check-docs: OK ($n changed file(s), all Markdown; size budgets, rule-text phrases, secrets, generic and split map pass)"
