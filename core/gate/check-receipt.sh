#!/usr/bin/env bash
# check-receipt.sh: run the one combined check of a PR and post its receipt as a PR comment.
# usage (from the worktree of the PR branch, after the push):
#   bash ~/.claude/gate/check-receipt.sh [--dry-run] <pr number> '<command>' ['<command>' ...]
#   e.g. bash ~/.claude/gate/check-receipt.sh 123 'cd tests && bash ~/.claude/gate/jt.sh --rdb a.test.ts' \
#                                                 'cd server && bash ~/.claude/gate/heavy.sh npm run typecheck'
# A test list too long for one command line goes into a file: 'cd tests && bash ~/.claude/gate/jt.sh --files-from <file>'.
# Each command is one bash command line, run from the top of the worktree; its output passes through unchanged.
# The script does not pick the commands: the caller names the proof suites and type checks (orchestrate.md, step 4).
# Refused (exit 2, nothing runs) when a tracked file is modified or HEAD is not the PR head: a receipt must describe
# the commit that merges. When every command exits 0 it posts "Check: PASS (head <sha>)" with one line per command;
# hooks/merge-guard.js looks for that line. A failed command posts nothing. A check that changes a tracked file or
# moves HEAD gets no receipt either.
# --dry-run prints the comment instead of posting it. Exit: 0 pass, 1 a command failed, 2 refused or could not post.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
dry=""; [ "${1:-}" = "--dry-run" ] && { dry=1; shift; }
pr="${1:-}"; [ "$#" -gt 0 ] && shift
case "$pr" in ''|*[!0-9]*) pr="" ;; esac
if [ -z "$pr" ] || [ "$#" -lt 1 ]; then
  echo "usage: bash ~/.claude/gate/check-receipt.sh [--dry-run] <pr number> '<command>' ['<command>' ...]" >&2; exit 2
fi
team_need TEAM_GH_REPO
top="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "check-receipt: refused: not inside a git worktree" >&2; exit 2; }
cd "$top" || exit 2
dirty() { [ -n "$(git status --porcelain --untracked-files=no)" ]; }
head="$(git rev-parse HEAD)"
if dirty; then echo "check-receipt: refused: tracked files are modified; commit and push first" >&2; exit 2; fi
prhead="$(gh pr view "$pr" -R "$TEAM_GH_REPO" --json headRefOid -q .headRefOid)" || { echo "check-receipt: refused: could not read PR #$pr of $TEAM_GH_REPO" >&2; exit 2; }
if [ "$prhead" != "$head" ]; then
  echo "check-receipt: refused: HEAD ${head:0:9} is not the head of PR #$pr (${prhead:0:9}); push or pull first" >&2; exit 2
fi

lines=""; failed=""
for c in "$@"; do
  echo "check-receipt: running: $c" >&2
  out="$(set -o pipefail; bash -c "$c" 2>&1 | tee /dev/stderr)"; rc=$?
  # The summary of a command is its jest "Tests:" line, else its last line with text; colour codes are dropped.
  clean="$(printf '%s\n' "$out" | sed 's/\x1b\[[0-9;]*m//g')"
  sum="$(printf '%s\n' "$clean" | grep -E '^Tests:' | tail -1)"
  [ -n "$sum" ] || sum="$(printf '%s\n' "$clean" | grep -v '^[[:space:]]*$' | tail -1)"
  if [ "$rc" = 0 ]; then res="PASS"; else res="FAIL (exit $rc)"; failed=1; fi
  lines="$lines- $res: \`$c\`: ${sum:0:160}"$'\n'
done

if [ "$(git rev-parse HEAD)" != "$head" ] || dirty; then
  echo "check-receipt: refused: the check moved HEAD or changed a tracked file, so its result does not describe ${head:0:9}; no receipt" >&2; exit 2
fi
if [ -n "$failed" ]; then
  printf 'Check: FAIL (head %s), nothing posted\n%s' "$head" "$lines"; exit 1
fi
body="Check: PASS (head $head)"$'\n\n'"$lines"
if [ -n "$dry" ]; then printf '%s' "$body"; exit 0; fi
printf '%s' "$body" | gh pr comment "$pr" -R "$TEAM_GH_REPO" --body-file - >/dev/null || { echo "check-receipt: the check passed but the comment could not be posted on PR #$pr" >&2; exit 2; }
echo "check-receipt: posted \"Check: PASS (head ${head:0:9})\" on PR #$pr"
