#!/usr/bin/env bash
# check-receipt.sh: run the one combined check of a PR and post its receipt as a PR comment.
# usage (from the worktree of the PR branch, after the push):
#   bash ~/.claude/gate/check-receipt.sh [--dry-run] [--delta] <pr number> '<command>' ['<command>' ...]
#   e.g. bash ~/.claude/gate/check-receipt.sh 123 'cd tests && bash ~/.claude/gate/jt.sh --rdb a.test.ts' \
#                                                 'cd server && bash ~/.claude/gate/heavy.sh npm run typecheck'
# A test list too long for one command line goes into a file: 'cd tests && bash ~/.claude/gate/jt.sh --files-from <file>'.
# Each command is one bash command line, run from the top of the worktree; its output passes through unchanged.
# The script does not pick the commands: the caller names the proof suites and type checks (orchestrate.md, step 4).
# Refused (exit 2, nothing runs) when a tracked file is modified or HEAD is not the PR head: a receipt must describe
# the commit that merges. When every command exits 0 it posts "Check: PASS (head <sha>)" with one line per command;
# hooks/merge-guard.js looks for that line. A failed command posts nothing. A check that changes a tracked file or
# moves HEAD gets no receipt either.
# Related tests (learn R148, B365): when the machine key TEAM_RELATED_TESTS_CMD names the project's related-tests guard
# (a command that takes `--ran-list <file>` and exits 0 when every related test file is in that list), the receipt
# adds one line from it, run on the same head: the test files come from the result.json of every jt.sh run the
# commands made (jt.sh names its run folder: "full log <dir>/jest.log"), never from a typed list. Mode
# TEAM_RELATED_TESTS_MODE: `warn` (the default: a guard that does not pass adds a WARN line, the receipt still
# passes), `block` (it fails the receipt like a failed command) or `off`. Without the key there is no such line.
# Cap (learn R162): the guard gets TEAM_RELATED_TESTS_CAP (default 300) in its environment. Over the cap it checks only
# the tests that import the changed file directly plus the tests of its own area, and its last line starts with
# "capped" and names its full count; the receipt line then says "capped at <cap>". The full gate covers the rest.
# --delta (learn R160): a check after a fix that runs only the tests related to the fix commits. It posts
# "Delta check: PASS (head <sha>)", which hooks/merge-guard.js does not count, and runs no related-tests guard: the
# full check runs once, on the head that merges.
# --dry-run prints the comment instead of posting it. Exit: 0 pass, 1 a command failed, 2 refused or could not post.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
dry=""; delta=""
while :; do case "${1:-}" in --dry-run) dry=1; shift ;; --delta) delta=1; shift ;; *) break ;; esac; done
pr="${1:-}"; [ "$#" -gt 0 ] && shift
case "$pr" in ''|*[!0-9]*) pr="" ;; esac
if [ -z "$pr" ] || [ "$#" -lt 1 ]; then
  echo "usage: bash ~/.claude/gate/check-receipt.sh [--dry-run] [--delta] <pr number> '<command>' ['<command>' ...]" >&2; exit 2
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

lines=""; failed=""; allout=""
for c in "$@"; do
  echo "check-receipt: running: $c" >&2
  out="$(set -o pipefail; bash -c "$c" 2>&1 | tee /dev/stderr)"; rc=$?
  # The summary of a command is its jest "Tests:" line, else its last line with text; colour codes are dropped.
  clean="$(printf '%s\n' "$out" | sed 's/\x1b\[[0-9;]*m//g')"
  sum="$(printf '%s\n' "$clean" | grep -E '^Tests:' | tail -1)"
  [ -n "$sum" ] || sum="$(printf '%s\n' "$clean" | grep -v '^[[:space:]]*$' | tail -1)"
  allout="$allout$clean"$'\n'
  if [ "$rc" = 0 ]; then res="PASS"; else res="FAIL (exit $rc)"; failed=1; fi
  lines="$lines- $res: \`$c\`: ${sum:0:160}"$'\n'
done

if [ "$(git rev-parse HEAD)" != "$head" ] || dirty; then
  echo "check-receipt: refused: the check moved HEAD or changed a tracked file, so its result does not describe ${head:0:9}; no receipt" >&2; exit 2
fi
rmode="${TEAM_RELATED_TESTS_MODE:-warn}"
if [ -n "${TEAM_RELATED_TESTS_CMD:-}" ] && [ "$rmode" != off ] && [ -z "$failed" ] && [ -z "$delta" ]; then
  ranf="$(mktemp)"
  printf '%s\n' "$allout" | sed -n -E 's/.*[Ff]ull log ([^ ]*jest\.log).*/\1/p' | sort -u | while read -r lg; do
    rj="$(dirname "$lg")/result.json"; [ -r "$rj" ] || continue
    command -v cygpath >/dev/null 2>&1 && rj="$(cygpath -w "$rj")"
    node -e 'for (const r of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).testResults || []) console.log(r.name)' "$rj"
  done | sort -u > "$ranf"
  nran="$(grep -c . "$ranf")"
  rl="$(command -v cygpath >/dev/null 2>&1 && cygpath -w "$ranf" || echo "$ranf")"
  echo "check-receipt: related tests: $TEAM_RELATED_TESTS_CMD --ran-list <$nran files>" >&2
  rcap="${TEAM_RELATED_TESTS_CAP:-300}"
  rout="$(set -o pipefail; TEAM_RELATED_TESTS_CAP="$rcap" bash -c "$TEAM_RELATED_TESTS_CMD --ran-list \"\$1\"" _ "$rl" 2>&1 | tee /dev/stderr)"; rrc=$?
  rm -f "$ranf"
  rsum="$(printf '%s\n' "$rout" | sed 's/\x1b\[[0-9;]*m//g' | grep -v '^[[:space:]]*$' | tail -1)"
  if [ "$rrc" = 0 ]; then res="PASS"; elif [ "$rmode" = block ]; then res="FAIL (exit $rrc)"; failed=1; else res="WARN (exit $rrc)"; fi
  rlabel="related tests"; case "$rsum" in [Cc]apped*) rlabel="related tests, capped at $rcap" ;; esac
  lines="$lines- $res: $rlabel (guard on this head, $nran test files ran): ${rsum:0:160}"$'\n'
fi
if [ -n "$failed" ]; then
  printf 'Check: FAIL (head %s), nothing posted\n%s' "$head" "$lines"; exit 1
fi
kind="Check"; [ -n "$delta" ] && kind="Delta check"
body="$kind: PASS (head $head)"$'\n\n'"$lines"
if [ -n "$dry" ]; then printf '%s' "$body"; exit 0; fi
printf '%s' "$body" | gh pr comment "$pr" -R "$TEAM_GH_REPO" --body-file - >/dev/null || { echo "check-receipt: the check passed but the comment could not be posted on PR #$pr" >&2; exit 2; }
echo "check-receipt: posted \"$kind: PASS (head ${head:0:9})\" on PR #$pr"
