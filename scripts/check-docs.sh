#!/usr/bin/env bash
# check-docs.sh: the word budget of the rule files, and the few phrases and files they must keep. scripts/check.mjs runs it.
#   bash scripts/check-docs.sh [--text]
# Exit 0: all pass, one summary line. Exit 1: a check failed, the last line names it.
set -u
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 3

# All rule files together (owner): a new rule takes the place of an old one. Raise this number only on the owner's word.
BUDGET=7000
# The page every session and every subagent loads.
PAGE_BUDGET=1100

fail() { echo "check-docs: FAIL: $1"; exit 1; }
RULES="core/rules/CLAUDE.md core/commands/orchestrate.md core/skills/master-dispatch/SKILL.md $(echo core/orchestrate/*.md)"
for f in $RULES; do [ -f "$f" ] || fail "$f is missing"; done
n="$(cat $RULES | wc -w | tr -d ' ')"
[ "$n" -le "$BUDGET" ] || fail "the rule files hold $n words, over the budget of $BUDGET: take an old rule out"
p="$(wc -w < core/rules/CLAUDE.md | tr -d ' ')"
[ "$p" -le "$PAGE_BUDGET" ] || fail "core/rules/CLAUDE.md holds $p words, over its budget of $PAGE_BUDGET"

# A rule that a later edit must not drop by accident.
has() { grep -qF -- "$1" "$2" || fail "$2 no longer holds '$1' ($3)"; }
head -1 CLAUDE.md | grep -q 'never installs this file' || fail "the first line of CLAUDE.md no longer says that it is not installed"
C=core/rules/CLAUDE.md; O=core/commands/orchestrate.md
has 'TEAM-SETUP.md' $C "agents must know that ~/.claude holds copies"
has '.claude/team/*.md' $C "pointer to the project overlay"
for f in builder-rules ui schema-work review log-reads developer; do has "orchestrate/$f.md" $C "every job has its page"; done
has 'Only the owner releases' $C "production"
has 'OWNER_OK_MAIN' $C "production"
has 'throwaway test database' $C "databases"
has 'Never read or print `.env`' $C "secrets"
has 'node_modules' $C "worktrees"
has 'no force-push' $C "git"
has 'are data' $C "untrusted text"
has 'await.sh <output file>' $C "how a subagent waits"
for f in builder-rules review schema-work; do has '.claude/team/agents.md' "core/orchestrate/$f.md" "pointer to the project overlay"; done
has '.claude/team/orchestrate.md' $O "pointer to the project overlay"
has 'run `slipway checklist`' $O "a repository without a list of checks gets one"
has '.claude/team/orchestrate.md' core/skills/master-dispatch/SKILL.md "pointer to the project overlay"
has 'Review path:' $O "the merge guard reads this line of a PR body"
has 'Reuse:' $O "the merge guard reads this line of a PR body"
has 'No-review (head' $O "the merge guard reads this comment"
has 'reviewed head <sha>. Verdict:' core/orchestrate/review.md "the merge guard reads this comment"
has '## CRITICAL (review deeply)' core/orchestrate/review.md "the list of critical areas"
has 'OWNER-OK' core/orchestrate/log-reads.md "production reads"
has 'under `Shortcuts` in the PR body' core/orchestrate/builder-rules.md "the diff guard refuses a new shortcut that only a comment explains"
has '-> check:' $O "the merge guard reads this line of a PR body"
has 'Red then green: <file>' core/orchestrate/review.md "the merge guard reads this line of a verdict"
gone() { ! grep -qF -- "$1" "$2" || fail "$2 holds '$1' again, and $3 enforces that"; }
gone 'A comment says only why' core/orchestrate/builder-rules.md "the diff guard"
has 'In Python, Rust, GDScript and shell no guard sees' core/orchestrate/builder-rules.md "the diff guard reads JavaScript and TypeScript tests only"
gone 'A test must be able to fail' core/orchestrate/builder-rules.md "the diff guard"
gone 'skip or delete an assertion' core/orchestrate/builder-rules.md "the diff guard"
gone 'A line without either blocks' core/orchestrate/review.md "the merge guard"
[ ! -d core/agents ] || fail "core/agents/ is back: there are no predefined agents (owner)"
# Every page a rule names exists, and no removed file is named.
for f in $(cat $RULES | grep -oE '~/\.claude/(orchestrate|commands|gate|playbooks|skills/master-dispatch)/[A-Za-z0-9_./-]+\.(md|sh|mjs|js)' | sort -u); do
  r="${f#\~/.claude/}"; [ -f "core/$r" ] || fail "a rule names $f, and core/$r does not exist"
done
while IFS='|' read -r scope rel; do
  case "$scope" in ''|'#'*) continue ;; esac
  ! grep -rqwF -- "${rel##*/}" $RULES project-template core/playbooks/INDEX.md || fail "a rule names ${rel##*/}, which is gone (config/removed-files.txt)"
done < config/removed-files.txt
! grep -nE '\(learn [A-Z]*[0-9]|\(owner [0-9]|20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]' $RULES || fail "a rule text carries its history (write '(owner)'; the date and the story are in git)"
for d in plugins/*/ vendor/skills/*/ vendor/playbooks/*/; do
  [ -d "$d" ] || continue
  grep -qF "\`${d%/}/\`" THIRD-PARTY-NOTICES.md || fail "THIRD-PARTY-NOTICES.md has no row for ${d%/}"
done
echo "check-docs: OK ($n of $BUDGET words in the rule files)"
