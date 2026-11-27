#!/usr/bin/env bash
# check-receipt.sh: run the one combined check of a PR and post its receipt as a PR comment.
# usage (from the worktree of the PR branch, after the push):
#   bash ~/.claude/gate/check-receipt.sh [--dry-run] [--delta] [--serial] <pr number> '<command>' ['<command>' ...]
#   e.g. bash ~/.claude/gate/check-receipt.sh 123 'cd tests && bash ~/.claude/gate/jt.sh --rdb a.test.ts' \
#                                                 'cd server && bash ~/.claude/gate/heavy.sh npm run typecheck'
# A test list too long for one command line goes into a file: 'cd tests && bash ~/.claude/gate/jt.sh --files-from <file>'.
# Each command is one bash command line, run from the top of the worktree.
# Parallel lanes (owner 2026-11-26): the commands run at the same time in three lanes. Every jt.sh command runs in one
# lane, one after the other (two jest runs at once took the PC to 15 MB free RAM); every heavy.sh command starts at
# once; every other command runs in one lane, one after the other, beside them. The machine queue alone bounds the
# heavy work: jt.sh and heavy.sh each wait for a slot as they always did. This script holds no slot itself, and
# each command takes at most one and gives it back when it ends, so no command waits for a slot another command of
# the same call holds while it waits too: no deadlock. A call asks for at most one jt.sh slot at a time plus one per
# heavy.sh command, each queued in order like any other thread's request. Output: each command's output is kept and
# printed as one block when the command ends (a start line first), so two commands never interleave line by line.
# --serial runs the commands one after the other in the given order, as before (for commands that write the same
# files in the worktree, such as two tools sharing one cache).
# Fail fast (owner 2026-11-27): the call runs in two phases. Phase 1 holds every command that is not a `jt.sh --rdb`
# run: type checks, lint, meta guards and the ratchet lane (jt.sh without --rdb). Phase 2, the real-DB set (every
# `jt.sh --rdb` command), starts only when all of phase 1 passed. Once any command has failed, no further command
# starts (receipt line "NOT RUN (fail fast ...)"); commands already running end on their own. --serial keeps the
# given order inside each phase. So name the cheap checks and the real-DB set as separate commands.
# The script does not pick the commands: the caller names the proof suites and type checks (orchestrate.md, step 4).
# Refused (exit 2, nothing runs) when a tracked file is modified or HEAD is not the PR head: a receipt must describe
# the commit that merges. When every command exits 0 it posts "Check: PASS (head <sha>)" with one line per command;
# hooks/merge-guard.js looks for that line. A failed command posts nothing. A check that changes a tracked file or
# moves HEAD gets no receipt either.
# Related tests (learn R148, B365): when the machine key TEAM_RELATED_TESTS_CMD names the project's related-tests guard
# (a command that takes `--ran-list <file>` and exits 0 when every related test file is in that list), the receipt
# adds one line from it, run on the same head: the test files come from the result.json of every jt.sh run the
# commands made (jt.sh names its run folder: "full log <dir>/jest.log"), never from a typed list. Mode
# TEAM_RELATED_TESTS_MODE: `block` (the default, owner 2026-11-26: a guard that does not pass fails the receipt like a
# failed command), `warn` (it adds a WARN line and the receipt still passes) or `off`. Without the key there is no such
# line.
# Cap (learn R162): the guard gets TEAM_RELATED_TESTS_CAP (default 300) in its environment. Over the cap it checks only
# the tests that import the changed file directly plus the tests of its own area, and its last line starts with
# "capped" and names its full count; the receipt line then says "capped at <cap>". The full gate covers the rest.
# A guard that exits 3 could not compare within the cap: the receipt passes and states why on its line
# ("CAPPED (exit 3)" plus the guard's own words), the one reason a receipt may cover fewer related files (learn R148).
# --delta (learn R160): a check after a fix that runs only the tests related to the fix commits. It posts
# "Delta check: PASS (head <sha>)", which hooks/merge-guard.js does not count, and runs no related-tests guard: the
# full check runs once, on the head that merges.
# No totals (learn R169): a jt.sh command that exits 0 but prints no jest "Tests:" line with at least 1 test is a
# FAIL ("no jest totals"): B393 got a PASS receipt whose test line held only "jt: --maxWorkers=1".
# --dry-run prints the comment instead of posting it. Exit: 0 pass, 1 a command failed, 2 refused or could not post.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
dry=""; delta=""; serial=""
while :; do case "${1:-}" in --dry-run) dry=1; shift ;; --delta) delta=1; shift ;; --serial) serial=1; shift ;; *) break ;; esac; done
pr="${1:-}"; [ "$#" -gt 0 ] && shift
case "$pr" in ''|*[!0-9]*) pr="" ;; esac
if [ -z "$pr" ] || [ "$#" -lt 1 ]; then
  echo "usage: bash ~/.claude/gate/check-receipt.sh [--dry-run] [--delta] [--serial] <pr number> '<command>' ['<command>' ...]" >&2; exit 2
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

run="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$run"' EXIT
# no_totals <output file>: a jt.sh run that printed no jest "Tests:" line with at least 1 test (learn R169).
no_totals() { ! sed 's/\x1b\[[0-9;]*m//g' "$1" | grep -qE '^Tests:.* [1-9][0-9]* total'; }
# run_one <index> <command>: runs one command, keeps its output and exit code, prints it as one block when it ends.
# Fail fast (owner 2026-11-27): once a command of the call has failed, a command that has not started yet does not
# start (its exit code is "skip"); a command already running ends on its own.
run_one() {
  local s=$SECONDS rc
  if [ -e "$run/failed" ]; then
    echo skip > "$run/$1.rc"; echo "check-receipt: [$1] not started (an earlier command failed): $2" >&2; return
  fi
  echo "check-receipt: [$1] started: $2" >&2
  bash -c "$2" > "$run/$1.out" 2>&1; rc=$?
  echo "$rc" > "$run/$1.rc"
  case "$rc:$2" in 0:*jt.sh*) no_totals "$run/$1.out" && : > "$run/failed" ;; 0:*) ;; *) : > "$run/failed" ;; esac
  until mkdir "$run/print.lock" 2>/dev/null; do sleep 0.2; done
  { echo "check-receipt: [$1] ended, exit $rc, $((SECONDS-s)) s: $2"; cat "$run/$1.out"; } >&2
  rmdir "$run/print.lock"
}
# lanes <index>...: runs the given commands, in the three parallel lanes or (--serial) one after the other.
lanes() {
  local i
  if [ -n "$serial" ]; then
    for i in "$@"; do run_one "$i" "${cmds[$i]}"; done
    return
  fi
  ( for i in "$@"; do case "${cmds[$i]}" in *jt.sh*) run_one "$i" "${cmds[$i]}" ;; esac; done ) &
  for i in "$@"; do case "${cmds[$i]}" in *jt.sh*) ;; *heavy.sh*) run_one "$i" "${cmds[$i]}" & ;; esac; done
  ( for i in "$@"; do case "${cmds[$i]}" in *jt.sh*|*heavy.sh*) ;; *) run_one "$i" "${cmds[$i]}" ;; esac; done ) &
  wait
}
cmds=("$@")
# Two phases (owner 2026-11-27): first every cheap command (type checks, lint, guards and every jt.sh run without
# --rdb), then the real-DB set (every jt.sh --rdb command), which starts only when the whole first phase passed.
cheap=(); rdb=()
for i in "${!cmds[@]}"; do case "${cmds[$i]}" in *jt.sh*--rdb*) rdb+=("$i") ;; *) cheap+=("$i") ;; esac; done
lanes "${cheap[@]}"
lanes "${rdb[@]}"

# The receipt keeps the order the caller gave.
lines=""; failed=""; allout=""
for i in "${!cmds[@]}"; do
  c="${cmds[$i]}"
  rc="$(cat "$run/$i.rc" 2>/dev/null)"; [ -n "$rc" ] || rc=1
  out="$(cat "$run/$i.out" 2>/dev/null)"
  # The summary of a command is its jest "Tests:" line, else its last line with text; colour codes are dropped.
  clean="$(printf '%s\n' "$out" | sed 's/\x1b\[[0-9;]*m//g')"
  sum="$(printf '%s\n' "$clean" | grep -E '^Tests:' | tail -1)"
  [ -n "$sum" ] || sum="$(printf '%s\n' "$clean" | grep -v '^[[:space:]]*$' | tail -1)"
  allout="$allout$clean"$'\n'
  if [ "$rc" = 0 ]; then res="PASS"; elif [ "$rc" = skip ]; then res="NOT RUN (fail fast: an earlier command failed)"; sum=""; failed=1; else res="FAIL (exit $rc)"; failed=1; fi
  case "$c" in *jt.sh*)
    if [ "$rc" = 0 ] && no_totals "$run/$i.out"; then
      res="FAIL (no jest totals, learn R169)"; failed=1
    fi ;;
  esac
  lines="$lines- $res: \`$c\`: ${sum:0:160}"$'\n'
done

if [ "$(git rev-parse HEAD)" != "$head" ] || dirty; then
  echo "check-receipt: refused: the check moved HEAD or changed a tracked file, so its result does not describe ${head:0:9}; no receipt" >&2; exit 2
fi
rmode="${TEAM_RELATED_TESTS_MODE:-block}"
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
  # Captured first, then copied to stderr: tee /dev/stderr reopens stderr and empties a log file it is redirected to.
  rout="$(TEAM_RELATED_TESTS_CAP="$rcap" bash -c "$TEAM_RELATED_TESTS_CMD --ran-list \"\$1\"" _ "$rl" 2>&1)"; rrc=$?
  printf '%s\n' "$rout" >&2
  rm -f "$ranf"
  rsum="$(printf '%s\n' "$rout" | sed 's/\x1b\[[0-9;]*m//g' | grep -v '^[[:space:]]*$' | tail -1)"
  if [ "$rrc" = 0 ]; then res="PASS"; elif [ "$rrc" = 3 ]; then res="CAPPED (exit 3)"; elif [ "$rmode" = warn ]; then res="WARN (exit $rrc)"; else res="FAIL (exit $rrc)"; failed=1; fi
  rlabel="related tests"; case "$rrc:$rsum" in 3:*|*:[Cc]apped*) rlabel="related tests, capped at $rcap" ;; esac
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
