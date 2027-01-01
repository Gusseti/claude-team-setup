#!/usr/bin/env bash
# check-receipt.sh: run the one combined check of a PR and post its receipt as a PR comment.
# usage (from the worktree of the PR branch, after the push):
#   bash ~/.claude/gate/check-receipt.sh [--dry-run] [--delta] [--all] [--serial] [--fresh] <pr number> ['<command>' ...]
#   bash ~/.claude/gate/check-receipt.sh --quick <pr number>
#   e.g. bash ~/.claude/gate/check-receipt.sh 123 'cd tests && bash ~/.claude/gate/jt.sh --rdb a.test.ts' \
#                                                 'cd server && bash ~/.claude/gate/heavy.sh npm run typecheck'
# The project's own checks (owner 2026-12-22): .claude/team/checks.json of the worktree lists the checks every PR gets, with the paths
# they are for (checks.mjs). A call without --delta adds the ones this diff needs; a typed command that is one of them runs once.
# The quick ones among them (guards, types, lint) run first, all at once, and a red one ends the call before anything long
# starts, with every fault and how to repair it. --quick runs only those, the diff guard and the red proof, and posts nothing:
# run it before the review and the full check. Its passes are kept for the full check of the same head.
# A test list too long for one command line goes into a file: 'cd tests && bash ~/.claude/gate/jt.sh --files-from <file>'.
# Each command is one bash command line, run from the top of the worktree.
# All at once (owner 2026-12-15, replaces the lanes of 2026-11-26): every command of a phase starts at once and the test
# broker decides who waits. jt.sh and heavy.sh ask it themselves. A command that names none of jt.sh, heavy.sh, rdb-lock.sh
# or gate.sh (a "plain" command: lint, tsc, a guard script) is run inside heavy.sh, so it has its own admission. Commands
# other than jt.sh that start with the same `cd <dir>` still run one after the other in the given order. What a plain
# command asks for: tsc and `next build` take the broker's flat RAM estimate (its ram_flat_gb); a lint asks for
# TEAM_PLAIN_LINT_RAM_MB (default 1024; measured 2026-12-15: 591 and 1211 MB) and every other plain command for
# TEAM_PLAIN_RAM_MB (default 700), sent as the most workers of 768 MB the job uses. RAM that an admitted job does not use
# yet stays promised in the broker, so two admissions never count the same free RAM. Without the broker the file queue of
# slots.sh bounds them. This script holds no slot itself, and each command takes at most one and gives it back when it
# ends, so no command waits for a slot another command of the same call holds while it waits too: no deadlock. Output:
# each command's output is kept and printed as one block when the command ends (a start line first), so two commands
# never interleave line by line.
# --all (owner 2026-12-22, for the check that runs beside the review): every command starts at once, also on a busy machine
# (the test broker shares the PC), and a red stops nothing, so one call names every red for the one fix round.
# --serial runs the commands one after the other in the given order, as before (for commands that write the same
# files in the worktree, such as two tools sharing one cache).
# Fail fast (owner 2026-11-27): the call runs in two phases. Phase 1 holds every command that is not a `jt.sh --rdb`
# run: type checks, lint, meta guards and the ratchet lane (jt.sh without --rdb). Phase 2, the real-DB set (every
# `jt.sh --rdb` command), starts only when all of phase 1 passed. Once any command has failed, no further command
# starts (receipt line "NOT RUN (fail fast ...)") and the running commands of the call are stopped by their process ids
# (owner 2026-12-15: they all start at once, so "start nothing more" alone would stop nothing). --serial keeps the
# given order inside each phase. So name the cheap checks and the real-DB set as separate commands.
# Both phases at once when quiet (owner order 2026-12-07, setup P4b): when the same quiet test as the split below holds at
# the start of the call (and the call has both cheap and real-DB commands, no --serial, TEAM_PARALLEL_PHASES not 0), phase 2
# starts together with phase 1 instead of after it (b624: 167 s cheap, then 274 s real-DB; together about 274 s). The first
# red stops the running commands of both phases. The receipt is posted only when every command passed, with the same
# lines. A busy machine or a silent broker keeps the two phases in order.
# Split when quiet (owner decision 234, 2026-11-29, amends the 2026-11-26 rule above): when phase 2 starts and the
# Slipway broker reports no running or queued job, no gate, no pause, no user mode, no foreign load and at least
# TEAM_RDB_SPLIT_RAM_GB (default 8) GB free RAM, the largest `jt.sh --rdb --files-from <file>` command whose file
# names at least TEAM_RDB_SPLIT_MIN (default 60; 0 turns the split off) test files runs as 2 shards at the same time,
# each with half of the files (every second line); the test broker sizes both (owner 2026-12-19); rdb-lock gives
# each shard its own lane. The other --rdb commands of the call start at once beside them.
# Not split: --serial, a command that names its own workers, --shard or RDB_FORCE_LANE, or a busy machine or a
# broker that does not answer. Each shard is its own receipt line with its own Tests line,
# and the symbol-tests line reads the result.json of both.
# The commands: the project's own checks, its related tests (below) and what the caller types on top (commands/orchestrate.md).
# A full check may be called without a typed command when the related tests are set up; --delta always needs one.
# Refused (exit 2, nothing runs) when a tracked file is modified or HEAD is not the PR head: a receipt must describe
# the commit that merges. When every command exits 0 it posts "Check: PASS (head <sha>)" with one line per command;
# hooks/merge-guard.js looks for that line. A failed command posts nothing. A check that changes a tracked file or
# moves HEAD gets no receipt either.
# Diff guards (owner decisions 2026-11-29; since owner 2026-12-06 they run BEFORE any command, learn B562-1: a finding in block mode ends the call with no command run): diff-guard.mjs reads the diff of HEAD against
# origin/<TEAM_INTEGRATION_BRANCH> and the PR body (test weakening and shortcuts on added lines; see its head) and adds
# one line. Machine key TEAM_DIFF_GUARDS: block (the default: a finding fails the receipt), warn (a WARN line) or off.
# Red proof (issue #23): after the commands passed (not on a delta check), red-proof.mjs runs the test files the PR adds or
# changes against the code as it was before the PR, in a copy outside the worktree, and adds one line: a new test that is
# green there too fails the check. Machine or project key TEAM_RED_PROOF: block (the default), warn (a WARN line) or off. The
# project file is read as it is at the merge base, so a switch counts once it is merged; a call that does not run it says so.
# A line that says NOT PROVEN, DECLARED or INFO fails nothing and is no pass; its head says what each means.
# Related tests, which the check runs by itself: the machine key TEAM_RELATED_TESTS_CMD names the project's
# command that lists the tests of the changed files. A full check calls it with `--list --split <folder>`; it writes the
# tests that need the real database to rdb.txt and the others to plain.txt, relative to TEAM_RELATED_RUN_DIR (default the
# top of the worktree), and each list becomes a jt.sh command of this check. The test files the PR adds or changes there
# run too: one that is in neither list and in no folder a command names goes to rdb.txt, where every test can run. A
# file that a typed list has is not run twice. A file the jest config leaves out unless an environment variable is set
# (jt-filter.js --left-out asks jest) is not run: the receipt names it, and one of the PR's own files ends the call until a
# typed command names it. A command that fails ends the call: no check without its related tests.
# Symbol tests (BIG 2): one more line from symbol-tests.mjs on the same run list; mode TEAM_SYMBOL_TESTS_MODE (see below).
# --delta (learn R160): a check after a fix that runs only the tests related to the fix commits. It posts
# "Delta check: PASS (head <sha>)", which hooks/merge-guard.js does not count, and adds no related tests: the
# full check runs once, on the head that merges.
# No totals (learn R169): a jt.sh command that exits 0 but prints no jest "Tests:" line with at least 1 test is a
# FAIL ("no jest totals"): B393 got a PASS receipt whose test line held only "jt: --maxWorkers=1".
# Red-first (owner 2026-12-06, learn B653-1): after the commands pass, `jt-runlog.mjs check` runs over the test files the branch adds or
# changes and adds one line; NO-RED is a WARN by default (TEAM_RED_FIRST_MODE: warn, block or off; see the block below).
# Untested changes (learn B835-1): with the machine key TEAM_UNTESTED_CHANGES_CMD the receipt adds the WARN line of the
# project's untested-changes command; it never fails the receipt (see the block below).
# Receipt resume (owner 2026-12-13; B838 ran the whole check three times for one PR, the third time on the same head
# because one command was red): a call for the same PR on the same head does not run a command again that passed in an
# earlier call on that head. Its line stays in the receipt as "PASS (kept: passed on this head at <time>, not run in
# this call)", and one INFO line gives the count, so a reader sees which commands ran in this call. A command that
# failed, was NOT RUN or is new in this call runs. A pass is kept only for the same head and the same command text, with
# the same content of the list file its `--files-from` names (a list that cannot be read is never kept), and only when
# the call that ran it ended on that head with no modified tracked file (this call refuses a modified tracked file
# before it reads the state). The diff-guard and symbol-tests lines are computed anew in every call; the
# run list they get also holds the test files of the kept commands, which the state stores per command. A --delta call
# and a full call share the state: a pass is a pass of that command on that head. State (this machine only, never in a
# repository): <TEAM_TMP_DIR>/check-receipt-state/<repository>/pr-<n>/<head>/<hash of the command text>/; the folders
# of the other heads of the PR are removed when a call sees a new head. --fresh forgets the kept results of this head
# and runs everything; the machine key TEAM_RECEIPT_RESUME=0 turns the resume off (nothing kept, nothing saved).
# --dry-run prints the comment instead of posting it. Exit: 0 pass, 1 a command failed, 2 refused or could not post.
set -u
gate="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
renv="${TEAM_RED_PROOF:-}"   # as the environment had it: config.sh puts the branch's project file over it
. "$gate/config.sh"
gh() { timeout -k 10 120 gh "$@"; }   # a call that hangs would keep the turn of a landing for ever
dry=""; delta=""; serial=""; fresh=""; all=""; quick=""
while :; do case "${1:-}" in --dry-run) dry=1; shift ;; --delta) delta=1; shift ;; --serial) serial=1; shift ;; --with-related) echo "check-receipt: refused: --with-related is gone: a full check runs the related tests by itself. Leave the option out." >&2; exit 2 ;; --fresh) fresh=1; shift ;; --all) all=1; shift ;; --quick) quick=1; shift ;; *) break ;; esac; done
pr="${1:-}"; [ "$#" -gt 0 ] && shift
case "$pr" in ''|*[!0-9]*) pr="" ;; esac
if [ -z "$pr" ] || { [ -n "$delta" ] && [ "$#" -lt 1 ]; } || { [ -n "$quick" ] && [ "$#" -gt 0 ]; }; then
  echo "usage: bash ~/.claude/gate/check-receipt.sh [--dry-run] [--delta] [--all] [--serial] [--fresh] <pr number> ['<command>' ...]  or  check-receipt.sh --quick <pr number>" >&2; exit 2
fi
! lacks="$(team_project_lacks)" || { echo "check-receipt: refused: $lacks" >&2; exit 2; }
team_need TEAM_GH_REPO
# Another project has no related-test command: its checks are its checks.json, its TEAM_TEST_CMD and the typed ones.
if [ "$#" = 0 ] && [ -z "$quick" ] && [ -z "${TEAM_RELATED_TESTS_CMD:-}" ] && [ -z "$TEAM_OTHER_PROJECT" ]; then
  echo "check-receipt: refused: no test command. Type one, or set the machine key TEAM_RELATED_TESTS_CMD (the project's list of related tests)" >&2; exit 2
fi
top="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "check-receipt: refused: not inside a git worktree" >&2; exit 2; }
cd "$top" || exit 2
team_same_repo . || { echo "check-receipt: refused: this worktree belongs to$team_remotes, not to $TEAM_GH_REPO: write its own TEAM_GH_REPO=\"owner/name\" and TEAM_INTEGRATION_BRANCH into $top/.claude/team-setup.env" >&2; exit 2; }
if [ -n "$TEAM_OTHER_PROJECT" ] && [ "$#" = 0 ] && [ -z "$quick" ] && [ -z "${TEAM_TEST_CMD:-}" ] && [ ! -f .claude/team/checks.json ]; then
  echo "check-receipt: refused: this project has no check: write TEAM_TEST_CMD=\"<command that runs its tests>\" into $TEAM_PROJECT_ENV, or list its checks in $top/.claude/team/checks.json" >&2; exit 2
fi
dirty() { [ -n "$(git status --porcelain --untracked-files=no)" ]; }
head="$(git rev-parse HEAD)"
if dirty; then echo "check-receipt: refused: tracked files are modified; commit and push first" >&2; exit 2; fi
prhead="$(gh pr view "$pr" -R "$TEAM_GH_REPO" --json headRefOid -q .headRefOid)" || { echo "check-receipt: refused: could not read PR #$pr of $TEAM_GH_REPO" >&2; exit 2; }
if [ "$prhead" != "$head" ]; then
  echo "check-receipt: refused: HEAD ${head:0:9} is not the head of PR #$pr (${prhead:0:9}); push or pull first" >&2; exit 2
fi
# Receipt resume (owner 2026-12-13, see the head of this file): the state folder of this head. A new head drops the
# folders of the other heads of this PR; --fresh drops the one of this head.
resume="${TEAM_RECEIPT_RESUME:-1}"
sroot="$TEAM_TMP_DIR/check-receipt-state/${TEAM_GH_REPO//[!A-Za-z0-9._-]/_}/pr-$pr"; st="$sroot/$head"
if [ "$resume" != 0 ]; then
  for d in "$sroot"/*/; do [ -d "$d" ] && [ "$d" != "$st/" ] && rm -rf "$d"; done
  [ -z "$fresh" ] || rm -rf "$st"
fi
# skey <command text>: the name of the state folder of a command.
skey() { printf '%s' "$1" | git hash-object --stdin; }

# Diff guard first (owner 2026-12-06, learn B562-1): it reads only the diff and the PR body, so a gap in the PR body (a raised
# test timeout the body does not name, a shortcut with no reason) ends the call before any command runs; it used to fail
# only after the full jest run (B562: 4 reruns, B672 and B680 too). Its line is added to the receipt after the commands.
dmode="${TEAM_DIFF_GUARDS:-block}"; dgline=""; dgextra=""
if [ "$dmode" != off ]; then
  dgb="$(mktemp)"
  if gh pr view "$pr" -R "$TEAM_GH_REPO" --json body -q .body > "$dgb" 2>/dev/null; then
    dg="$(dirname "${BASH_SOURCE[0]}")/diff-guard.mjs"; dgf="$dgb"
    command -v cygpath >/dev/null 2>&1 && { dg="$(cygpath -w "$dg")"; dgf="$(cygpath -w "$dgb")"; }
    dout="$(node "$dg" --body-file "$dgf" 2>&1)"; drc=$?
  else dout="diff-guard: could not read the body of PR #$pr"; drc=2; fi
  rm -f "$dgb"
  printf '%s\n' "$dout" >&2
  dsum="$(printf '%s\n' "$dout" | grep -v '^[[:space:]]*$' | tail -1)"
  dfail=""
  if [ "$drc" = 0 ]; then dres="PASS"; elif [ "$dmode" = warn ]; then dres="WARN (exit $drc)"; else dres="FAIL (exit $drc)"; dfail=1; fi
  dgline="- $dres: diff guards (test weakening, empty tests, comments, shortcuts): ${dsum:0:200}"$'\n'
  dgextra="$(printf '%s\n' "$dout" | grep -E '^(TEST-|ASSERT-|COMMENT|SHORTCUT |WARN )' | head -10 | sed 's/^/  - /')"
  [ -z "$dgextra" ] || dgextra+=$'\n'
  if [ -n "$dfail" ] && [ -z "$quick" ]; then
    printf 'Check: FAIL (head %s), nothing posted (the diff guard failed before any command ran)\n%s%s' "$head" "$dgline" "$dgextra"; exit 1
  fi
fi

run="$(mktemp -d)"
# tree_of and kill_tree <pid>: a process with its descendants.
. "$(dirname "${BASH_SOURCE[0]}")/kill-tree.sh" || exit 1
# learn R196: a stopped call (TaskStop, Ctrl+C, a killed shell) left its jest, real-DB lane and queue slot running
# (B466). Every command's process is recorded; the exit trap ends their trees, and a watchdog does the same when
# this shell is killed without running its traps.
kill_trees() { local p; for p in $(cat "$run/pids" 2>/dev/null); do [ -e "/proc/$p" ] && kill_tree "$p"; done; }
trap 'kill_trees; kill $(jobs -p) 2>/dev/null; rm -rf "$run"' EXIT
trap 'exit 130' INT TERM HUP
( while kill -0 $$ 2>/dev/null; do team_nap 3; done; kill_trees; rm -rf "$run" ) >/dev/null 2>&1 </dev/null &
# The red proof switch: the project file counts as it is at the merge base, so a PR cannot turn off its own check.
rbase="$(git merge-base "origin/$TEAM_INTEGRATION_BRANCH" HEAD 2>/dev/null)"; renvf="$TEAM_PROJECT_ENV"
case "$renvf" in "$top"/*) git show "${rbase:-no-merge-base}:${renvf#"$top"/}" > "$run/base.env" 2>/dev/null; renvf="$run/base.env" ;; esac
rmode="$(export TEAM_PROJECT_ENV="$renvf"; unset TEAM_RED_PROOF; [ -z "$renv" ] || export TEAM_RED_PROOF="$renv"; . "$gate/config.sh" > /dev/null 2>&1; printf '%s' "${TEAM_RED_PROOF:-block}")"
rsrc="this computer's settings"; ! grep -qE "^[[:space:]]*(export[[:space:]]+)?TEAM_RED_PROOF=[\"']?off" "$renvf" 2>/dev/null || rsrc="project file"
# jest_run <command>: a run of jt.sh, typed as itself or as slipway test.
jest_run() { [[ $1 =~ jt\.sh|slipway(\.sh)?\ +test|slipway-test\.sh ]]; }
# no_totals <output file>: a jt.sh run that printed no jest "Tests:" line with at least 1 test (learn R169).
no_totals() { ! sed 's/\x1b\[[0-9;]*m//g' "$1" | grep -qE '^Tests:.* [1-9][0-9]* total'; }
# stop_other <index>: a command failed; end the running commands of the call (fail fast).
# Only this call's own commands, by the process id run_one recorded; a command that has not started sees the failed file.
stop_other() {
  local j
  for j in "${!cmds[@]}"; do
    [ -s "$run/$j.pid" ] && [ ! -e "$run/$j.rc" ] || continue
    stop_mark "$j" "${phase[$1]:-}"; echo "check-receipt: [$j] stopped (fail fast: [$1] failed): ${cmds[$j]}" >&2
    kill_tree "$(cat "$run/$j.pid")"
  done
}
# red <index>: a command failed. Fail fast: note it and stop the others; with --all the others run on.
red() { [ -z "$all" ] || return 0; echo "${phase[$1]:-}" > "$run/failed"; stop_other "$1"; }
# stop_mark <index> <phase of the failed command>: the exit code word of a stopped command, for its receipt line.
stop_mark() { if [ "${phase[$1]:-}" = "$2" ]; then echo stopped; else echo stopped-other; fi > "$run/$1.stopped"; }
# start_command <command> <output file>: starts it in the background (its pid in $!). A plain command goes through
# heavy.sh for its own admission (see "All at once" above); the others queue themselves. A script that starts jt.sh itself
# belongs to the others: inside a place of 1 worker its 91 test files ran one by one for 9 to 12 minutes (owner 2026-12-19).
start_command() {
  local kind=lint mb="" w=""
  # The project's tests use the graphics card (TEAM_TEST_GPU), here as in `slipway test`.
  if [ "${TEAM_TEST_GPU:-}" = 1 ] && { jest_run "$1" || [ "$1" = "${TEAM_TEST_CMD:-}" ]; }; then local -x TD_GPU=1; fi
  if jest_run "$1" || [[ $1 =~ (heavy|rdb-lock|gate)\.sh|core-set\.mjs ]]; then bash -c "$1" > "$2" 2>&1 & return; fi
  case "$1" in
    *"next build"*) kind=build ;;
    *tsc*|*typecheck*) kind=tsc ;;
    *lint*) mb="${TEAM_PLAIN_LINT_RAM_MB:-1024}" ;;
    *) mb="${TEAM_PLAIN_RAM_MB:-700}" ;;
  esac
  case "$mb" in ''|*[!0-9]*) ;; *) w=$(( (mb + 767) / 768 )) ;; esac
  TD_KIND=$kind TD_MAX_WORKERS=$w JT_WORKERS="${JT_WORKERS:-2}" bash "$gate/heavy.sh" bash -c "$1" > "$2" 2>&1 &
}
# run_one <index> <command>: runs one command, keeps its output and exit code, prints it as one block when it ends.
# Fail fast (owner 2026-11-27): once a command of the call has failed, a command that has not started yet does not
# start (its exit code is "skip"); a command already running is stopped by stop_other.
run_one() {
  local s=$SECONDS rc ff
  if [ -e "$run/failed" ]; then
    echo skip > "$run/$1.rc"; echo "check-receipt: [$1] not started (an earlier command failed): $2" >&2; return
  fi
  echo "check-receipt: [$1] started: $2" >&2
  start_command "$2" "$run/$1.out"
  local cp=$!; echo "$cp" >> "$run/pids"; echo "$cp" > "$run/$1.pid"
  # A red that came between the check above and the pid record: stop (stop_other saw no pid yet).
  if [ -e "$run/failed" ]; then ff="$(cat "$run/failed" 2>/dev/null)"; stop_mark "$1" "$ff"; kill_tree "$cp"; fi
  wait "$cp"; rc=$?
  [ -e "$run/$1.stopped" ] && rc="$(cat "$run/$1.stopped")"
  echo "$rc" > "$run/$1.rc"
  case "$rc:$2" in
    stopped*) ;;
    0:*) jest_run "$2" && no_totals "$run/$1.out" && red "$1" ;;
    *) red "$1" ;;
  esac
  # The watchdog removed the run folder (this call was stopped): give up instead of waiting for a lock that cannot be made.
  until mkdir "$run/print.lock" 2>/dev/null; do [ -d "$run" ] || return 1; sleep 0.2; done
  { echo "check-receipt: [$1] ended, exit $rc, $((SECONDS-s)) s: $2"; cat "$run/$1.out"; } >&2
  rmdir "$run/print.lock"
}
# lanes <index>...: runs the given commands, all at once or (--serial) one after the other. Commands that are not jt.sh
# and share a folder (their first `cd <dir>`, also inside `sh -c "cd <dir> && ..."`; a trailing slash or ./ counts the
# same) run one after the other in the given order (learn R196: a type check and `next build` of one package raced on its
# generated .next/types; learn B482: the sh -c form escaped that and raced again in admin/).
lanes() {
  local i lp=()
  if [ -n "$serial" ]; then
    for i in "$@"; do run_one "$i" "${cmds[$i]}"; done
    return
  fi
  local -A hl=(); local k cdre=$'(^|[\x22\x27 (])cd[[:space:]]+([^\x22\x27[:space:]&;|)]+)'
  for i in "$@"; do
    k="#$i"
    if ! jest_run "${cmds[$i]}" && [[ ${cmds[$i]} =~ $cdre ]]; then k="${BASH_REMATCH[2]%/}"; k="${k#./}"; fi
    hl[$k]="${hl[$k]:-} $i"
  done
  for k in "${!hl[@]}"; do ( for i in ${hl[$k]}; do run_one "$i" "${cmds[$i]}"; done ) & lp+=($!); done
  [ "${#lp[@]}" = 0 ] || wait "${lp[@]}"   # never a bare wait: the watchdog is a job too
}
# rdb_list <index>: the file of a `--files-from` real-DB command that may be split, as a path from here; fails if none.
rdb_list() {
  case "${cmds[$1]}" in *--maxWorkers*|*" -w "*|*--runInBand*|*--shard*|*RDB_FORCE_LANE*) return 1 ;; esac
  list_file "${cmds[$1]}"
}
# list_file <command>: the readable file its `--files-from` names, as a path from here; fails if none.
list_file() {
  local c="$1" f d=""
  case "$c" in *"--files-from "*) f="${c#*--files-from }" ;; *"--files-from="*) f="${c#*--files-from=}" ;; *) return 1 ;; esac
  f="${f%%[ ;&|]*}"; f="${f//[\"\']/}"
  case "$f" in /*|[A-Za-z]:*) ;; *) case "$c" in "cd "*) d="${c#cd }"; d="${d%%[ &;|]*}/" ;; esac; f="$top/$d$f" ;; esac
  [ -r "$f" ] && printf '%s\n' "$f"
}
# rdb_quiet: 0 when the broker answers and reports a quiet machine (see "Split when quiet" above).
rdb_quiet() {
  curl -s --connect-timeout 1 --max-time 3 "http://127.0.0.1:${TESTDECK_PORT:-47123}/status" 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => { try { const j = JSON.parse(s);
      const q = !(j.running || []).length && !(j.queue || []).length && !j.gates_held && !j.paused && !j.user_mode &&
        !j.foreign_busy && ((j.load || {}).ram_free_gb || 0) >= Number(process.argv[1]);
      process.exit(q ? 0 : 1) } catch (e) { process.exit(1) } })' "${TEAM_RDB_SPLIT_RAM_GB:-8}"
}
cmds=("$@")
# The project's own checks: they go in front of the typed commands, the quick ones first (quick_n of them).
checks="$gate/checks.mjs"; command -v cygpath >/dev/null 2>&1 && checks="$(cygpath -w "$checks")"
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s\n' "$1"; fi; }
quick_n=0
if [ -z "$delta" ]; then
  [ "$#" = 0 ] && : > "$run/typed" || printf '%s\0' "$@" > "$run/typed"
  pbase="$(git merge-base "origin/$TEAM_INTEGRATION_BRANCH" HEAD)" && node "$checks" plan "$pbase" "$(native "$run/typed")" > "$run/plan" \
    || { echo "check-receipt: refused: could not read the project's checks (.claude/team/checks.json)" >&2; exit 2; }
  pq=(); pf=()
  while IFS=$'\t' read -r what a b; do
    case "$what:$a" in
      check:quick) pq+=("$b") ;;
      check:*) [ -n "$quick" ] || pf+=("$b") ;;
      drop:*) unset "cmds[$a]"; echo "check-receipt: typed command left out, the project's check \"$b\" is the same" >&2 ;;
    esac
  done < "$run/plan"
  quick_n=${#pq[@]}; cmds=("${pq[@]}" "${pf[@]}" "${cmds[@]}")
  if [ -n "$TEAM_OTHER_PROJECT" ] && [ -z "$quick" ] && [ -n "${TEAM_TEST_CMD:-}" ]; then
    planned="$(printf '%s\n' "${cmds[@]}")"
    for v in HOME USERPROFILE TEAM_REPO; do val="${!v:-$HOME}"; planned="${planned//\$\{$v\}/$val}"; planned="${planned//\$$v/$val}"; done
    printf '%s\n' "$planned" | grep -qxF -- "$TEAM_TEST_CMD" || cmds+=("$TEAM_TEST_CMD")
  fi
  if [ -n "$quick" ] && [ "$quick_n" = 0 ]; then
    echo "check-receipt: --quick: the project lists no quick check for this diff (.claude/team/checks.json)"
    [ "$rmode" != off ] || { echo "- INFO: red proof: off ($rsrc)"; [ -z "${dfail:-}" ]; exit $?; }
  fi
fi
# show_faults <index>: every fault of a failed command, and how to repair it.
show_faults() { echo "== ${cmds[$1]}"; node "$checks" faults "$(native "$run/$1.out")"; }
# Related tests (see the head of this file). The lists stay in the state folder of this head, so a second call on it keeps their passes.
if [ -z "$quick$delta" ] && [ -n "${TEAM_RELATED_TESTS_CMD:-}" ]; then
  # Built in the folder of this call and moved at the end: another check on this head may have the same lists in the queue.
  wl="$run/lists"; wdir="${TEAM_RELATED_RUN_DIR:-.}"; mkdir -p "$wl"
  if ! bash -c "$TEAM_RELATED_TESTS_CMD --list --split \"\$1\"" _ "$(native "$wl")" > "$run/related.out" 2>&1 || [ ! -f "$wl/rdb.txt" ] || [ ! -f "$wl/plain.txt" ]; then
    tail -5 "$run/related.out" >&2; echo "check-receipt: refused: could not list the related tests ($TEAM_RELATED_TESTS_CMD --list --split <folder>, its last lines are above)" >&2; exit 2
  fi
  (cd "$wdir" 2>/dev/null && git -c core.quotePath=false diff --name-only --relative --no-renames --diff-filter=AM "$pbase" HEAD) | grep -E '\.(test|spec)\.[cm]?[jt]sx?$' > "$run/own.txt"
  # What the jest config itself leaves out (a file that runs only with an environment variable set) joins no list, where it would
  # make the run red. A typed command that names it runs it; else it is named, and one of the PR's own files ends the call.
  cat "$wl/rdb.txt" "$wl/plain.txt" "$run/own.txt" | sort -u > "$run/wanted.txt"; : > "$run/leftout.txt"; unrun=()
  if [ -s "$run/wanted.txt" ]; then
    (cd "$wdir" && node "$(native "$gate/jt-filter.js")" --left-out "$(native "$run/wanted.txt")" ${TEAM_TMP_DIR:+--cacheDirectory="$(native "$TEAM_TMP_DIR/jest-cache-jt-$(git rev-parse --show-toplevel | tr -d '\n' | sha1sum | cut -c1-12)")"}) > "$run/leftout.txt" \
      || { echo "check-receipt: refused: could not ask jest which related tests it runs (its error is above)" >&2; exit 2; }
  fi
  while IFS= read -r wf; do
    for wc in "${cmds[@]}"; do
      jest_run "$wc" || continue
      [[ ! " $wc " =~ [\ \"\'/]"$wf"[\ \"\'] ]] || continue 2
      wl2="$(list_file "$wc")" && tr -d '\r' < "$wl2" | sed 's/^\.\///' | grep -qxF -- "$wf" && continue 2
    done
    ! grep -qxF -- "$wf" "$run/own.txt" || { echo "check-receipt: refused: this PR adds or changes $wf, which the jest config leaves out without a switch: type it as a command with its switch in front, such as 'cd $wdir && <VARIABLE>=1 bash ~/.claude/gate/jt.sh --rdb $wf'" >&2; exit 2; }
    unrun+=("$wf")
  done < "$run/leftout.txt"
  for wk in rdb plain own; do
    f="$wl/$wk.txt"; [ $wk != own ] || f="$run/own.txt"
    grep -vxFf "$run/leftout.txt" "$f" > "$run/left.txt"; cat "$run/left.txt" > "$f"
  done
  nrel="$(cat "$wl/rdb.txt" "$wl/plain.txt" | grep -c .)"; nown=0
  while IFS= read -r wf; do
    ! grep -qxF -- "$wf" "$wl/rdb.txt" "$wl/plain.txt" || continue
    for wc in "${cmds[@]}"; do jest_run "$wc" || continue; case " $wc " in *" ${wf%%/*}/ "*|*" $wdir/${wf%%/*}/ "*) continue 2 ;; esac; done
    echo "$wf" >> "$wl/rdb.txt"; nown=$((nown + 1))
  done < "$run/own.txt"
  relinfo="- INFO: this check runs the $nrel related test file(s) the project lists and $nown more that the PR adds or changes"$'\n'
  [ "${#unrun[@]}" = 0 ] || relinfo="$relinfo- INFO: ${#unrun[@]} related test file(s) not run, because the jest config leaves them out without a switch: $(printf '%s, ' "${unrun[@]}" | sed 's/, $//')"$'\n'
  # A file that a plain `cd <run folder> && bash <jt.sh> [--rdb] --files-from <file>` command of this call already runs is not
  # added again (2026-12-18: one check ran about 450 files twice). Any other form of the command drops nothing.
  for wc in "${cmds[@]}"; do
    [[ "$wc" =~ ^cd\ \"?${wdir//./\\.}\"?\ \&\&\ bash\ [^\ \;\&\|]*jt\.sh\"?(\ --rdb)?\ --files-from[\ =][^\ \;\&\|]+$ ]] || continue
    wk=plain; [ -z "${BASH_REMATCH[1]}" ] || wk=rdb
    wf="$(list_file "$wc")" || continue
    tr -d '\r' < "$wf" | sed 's/^\.\///' | grep . > "$run/listed.txt" || continue
    grep -vxFf "$run/listed.txt" "$wl/$wk.txt" > "$run/left.txt"; mv "$run/left.txt" "$wl/$wk.txt"
  done
  if [ "$resume" != 0 ]; then mkdir -p "$st/lists" && mv -f "$wl/rdb.txt" "$wl/plain.txt" "$st/lists/" || exit 2; wl="$st/lists"; fi
  [ ! -s "$wl/plain.txt" ] || cmds+=("cd \"$wdir\" && bash \"$gate/jt.sh\" --files-from \"$wl/plain.txt\"")
  [ ! -s "$wl/rdb.txt" ] || cmds+=("cd \"$wdir\" && bash \"$gate/jt.sh\" --rdb --files-from \"$wl/rdb.txt\"")
fi
if [ "${#cmds[@]}" = 0 ] && [ -z "$quick" ]; then
  echo "check-receipt: refused: this diff needs no check of the project and has no related test, so there is nothing to run. Type a test command, or post \"No-check (head ${head:0:9}): <reason>\" on the PR" >&2; exit 2
fi
# Two phases (owner 2026-11-27): first every cheap command (type checks, lint, guards and every jt.sh run without
# --rdb), then the real-DB set (every jt.sh --rdb command), which starts only when the whole first phase passed.
# Receipt resume (owner 2026-12-13): a command that passed in an earlier call on this head is kept and joins no phase.
# slist holds the content hash of each command's `--files-from` list as it is now, before anything runs.
declare -A kept=() slist=()
for i in "${!cmds[@]}"; do
  c="${cmds[$i]}"; k="$st/$(skey "$c")"; lh=""
  case "$c" in *--files-from*) lh="$(list_file "$c")" && lh="$(git hash-object --no-filters "$lh")" || lh=unreadable ;; esac
  slist[${k##*/}]="$lh"
  if [ "$resume" != 0 ] && [ "$lh" != unreadable ] && [ -f "$k/cmd" ] && [ "$(cat "$k/cmd")" = "$c" ] && [ "$(cat "$k/list" 2>/dev/null)" = "$lh" ]; then
    kept[$i]="$k"; echo "check-receipt: [$i] kept, not run (passed on this head at $(cat "$k/at")): $c" >&2
  fi
done
cheap=(); rdb=(); declare -A phase=()
# The quick checks first, all at once; every one runs to its end, and a red one stops the rest of the call.
if [ "$quick_n" -gt 0 ]; then
  fast=(); for ((i = 0; i < quick_n; i++)); do [ -n "${kept[$i]:-}" ] || { fast+=("$i"); phase[$i]=quick; }; done
  # They take minutes, so they go in front in the machine-wide queue (measured 2026-12-22: 13 minutes of waiting for 2.5 of work).
  was="$all"; all=1; export TD_FIRST=1
  [ "${#fast[@]}" = 0 ] || lanes "${fast[@]}"
  all="$was"; unset TD_FIRST; [ -d "$run" ] || exit 130
  bad=(); for i in "${fast[@]}"; do
    [ "$(cat "$run/$i.rc" 2>/dev/null)" = 0 ] || { bad+=("$i"); continue; }
    jest_run "${cmds[$i]}" && no_totals "$run/$i.out" && bad+=("$i")
  done
  if [ "${#bad[@]}" -gt 0 ]; then
    echo quick > "$run/failed"; echo "QUICK CHECKS: ${#bad[@]} of $quick_n red. Everything they found:"
    for i in "${bad[@]}"; do show_faults "$i"; done
  fi
fi
for i in "${!cmds[@]}"; do [ -z "${kept[$i]:-}" ] && [ -z "${phase[$i]:-}" ] || continue; if jest_run "${cmds[$i]}" && [[ ${cmds[$i]} = *--rdb* ]]; then rdb+=("$i"); phase[$i]=rdb; else cheap+=("$i"); phase[$i]=cheap; fi; done
# Both phases at once (owner order 2026-12-07): decided once, before anything runs; the split below reuses the answer.
par=""; quiet=""
if [ -z "$serial" ] && [ "${#rdb[@]}" -gt 0 ] && [ "${#cheap[@]}" -gt 0 ] && [ "${TEAM_PARALLEL_PHASES:-1}" != 0 ]; then
  if rdb_quiet; then
    par=1; quiet=1; echo "check-receipt: quiet machine: the real-DB set starts together with the cheap commands (owner order 2026-12-07)" >&2
  elif [ -n "$all" ]; then
    par=1; echo "check-receipt: --all: the real-DB set starts together with the cheap commands" >&2
  fi
fi
[ -n "$par" ] || { lanes "${cheap[@]}"; [ -d "$run" ] || exit 130; }   # stopped: the watchdog ended the trees and removed the run folder; write no receipt
order=("${!cmds[@]}"); declare -A label=() note=(); split=""; smin="${TEAM_RDB_SPLIT_MIN:-60}"
if [ -z "$serial" ] && [ "${#rdb[@]}" -gt 0 ] && [ ! -e "$run/failed" ] && [ "$smin" != 0 ] && [ -z "${RDB_FORCE_LANE:-}" ]; then
  best=""; bn=0; bf=""
  for i in "${rdb[@]}"; do
    lf="$(rdb_list "$i")" || continue
    n="$(grep -cvE '^[[:space:]]*(#|$)' "$lf")"; [ "$n" -gt "$bn" ] && { best=$i; bn=$n; bf=$lf; }
  done
  if [ -n "$best" ] && [ "$bn" -ge "$smin" ]; then
    if [ -n "$quiet" ] || rdb_quiet; then
      grep -vE '^[[:space:]]*(#|$)' "$bf" | awk -v a="$run/shard1.txt" -v b="$run/shard2.txt" 'NR % 2 { print > a; next } { print > b }'
      c="${cmds[$best]}"; n2=${#cmds[@]}; lf="${c#*--files-from}"; lf="${lf#[ =]}"; lf="${lf%%[ ;&|]*}"
      cmds[$n2]="${c/"$lf"/"$run/shard2.txt"}"; cmds[$best]="${c/"$lf"/"$run/shard1.txt"}"
      label[$best]="$c"; note[$best]=" (shard 1/2: $(grep -c . "$run/shard1.txt") of $bn files)"
      label[$n2]="$c"; note[$n2]=" (shard 2/2: $(grep -c . "$run/shard2.txt") of $bn files)"
      order=(); for i in "${!cmds[@]}"; do [ "$i" = "$n2" ] && continue; order+=("$i"); [ "$i" = "$best" ] && order+=("$n2"); done
      split=1; phase[$n2]=rdb; echo "check-receipt: quiet machine: the real-DB list of [$best] ($bn files) runs as 2 shards on 2 lanes (owner decision 234)" >&2
    else
      echo "check-receipt: machine busy or test broker silent: the real-DB list is not split" >&2
    fi
  fi
fi
rdb_phase() {
  if [ -n "$split" ]; then
    local rest=() sp
    for i in "${rdb[@]}"; do [ "$i" = "$best" ] || rest+=("$i"); done
    ( run_one "$best" "${cmds[$best]}" ) & sp=($!)
    ( run_one "$n2" "${cmds[$n2]}" ) & sp+=($!)
    ( lanes "${rest[@]}" ) & sp+=($!)
    wait "${sp[@]}"
  else
    lanes "${rdb[@]}"
  fi
}
if [ -n "$par" ]; then
  ( lanes "${cheap[@]}" ) & pp=($!)
  ( rdb_phase ) & pp+=($!)
  wait "${pp[@]}"
else rdb_phase; fi
[ -d "$run" ] || exit 130

# ran_of <output text>: the test files of the jt.sh runs that text names ("full log <dir>/jest.log"), from the
# result.json of each run.
ran_of() {
  printf '%s\n' "$1" | sed -n -E 's/.*[Ff]ull log ([^ ]*jest\.log).*/\1/p' | sort -u | while read -r lg; do
    rj="$(dirname "$lg")/result.json"; [ -r "$rj" ] || continue
    # the files jt.sh left out because they passed on this content (jt-proven.js)
    sed -n 's/^proven\t//p' "$(dirname "$lg")/proven.txt" 2>/dev/null
    command -v cygpath >/dev/null 2>&1 && rj="$(cygpath -w "$rj")"
    node -e 'for (const r of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).testResults || []) console.log(r.name)' "$rj"
  done
}
# The receipt keeps the order the caller gave. A kept command gets its saved line; a command that passed in this call
# is noted for the resume state (stext, ssum, its test files in <hash>.ran), one that did not in sbad.
lines=""; failed=""; nkept=0; declare -A stext=() ssum=() sbad=(); : > "$run/ran.all"
for i in "${order[@]}"; do
  c="${cmds[$i]}"
  if [ -n "${kept[$i]:-}" ]; then
    k="${kept[$i]}"; nkept=$((nkept + 1)); cat "$k/ran" >> "$run/ran.all" 2>/dev/null
    lines="$lines- PASS (kept: passed on this head at $(cat "$k/at"), not run in this call): \`$c\`: $(cat "$k/sum")"$'\n'
    continue
  fi
  rc="$(cat "$run/$i.rc" 2>/dev/null)"; [ -n "$rc" ] || rc=1
  out="$(cat "$run/$i.out" 2>/dev/null)"
  # The summary of a command is its jest "Tests:" line, else its last line with text; colour codes are dropped.
  clean="$(printf '%s\n' "$out" | sed 's/\x1b\[[0-9;]*m//g')"
  sum="$(printf '%s\n' "$clean" | grep -E '^Tests:' | tail -1)"
  # The queue's own lines are no summary (a silent type check would otherwise show "queue: waiting ...").
  [ -n "$sum" ] || sum="$(printf '%s\n' "$clean" | grep -vE '^[[:space:]]*$|^(queue|slipway|testdeck): ' | tail -1)"
  if [ "$rc" = 0 ]; then res="PASS"; elif [ "$rc" = skip ]; then res="NOT RUN (fail fast: an earlier command failed)"; sum=""; failed=1; elif [ "$rc" = stopped-other ]; then res="NOT RUN (fail fast: stopped, a command of the other phase failed)"; sum=""; failed=1; elif [ "$rc" = stopped ]; then res="NOT RUN (fail fast: stopped, another command failed)"; sum=""; failed=1; else res="FAIL (exit $rc)"; failed=1; fi
  if [ "$rc" = 0 ] && jest_run "$c" && no_totals "$run/$i.out"; then res="FAIL (no jest totals, learn R169)"; failed=1; fi
  lines="$lines- $res: \`${label[$i]:-$c}\`${note[$i]:-}: ${sum:0:400}"$'\n'
  # The state is keyed by the text the caller gave: the two shards of a split command share one key.
  kh="$(skey "${label[$i]:-$c}")"
  if [ "$res" = PASS ]; then
    stext[$kh]="${label[$i]:-$c}"; ssum[$kh]="${ssum[$kh]:+${ssum[$kh]} + }${sum:0:400}"
    ran_of "$clean" | tee -a "$run/ran.all" >> "$run/$kh.ran"
  else sbad[$kh]=1; fi
done
[ "$nkept" = 0 ] || lines="- INFO: $nkept of ${#order[@]} command lines are passes kept from an earlier call on this head (marked \"kept\", with the time each passed); the other $((${#order[@]} - nkept)) ran in this call"$'\n'"$lines"

if [ "$(git rev-parse HEAD)" != "$head" ] || dirty; then
  echo "check-receipt: refused: the check moved HEAD or changed a tracked file, so its result does not describe ${head:0:9}; no receipt" >&2; exit 2
fi
# Resume state: a command whose every line passed in this call is saved for this head. It is saved only here, after the
# refusal above: a call that moved HEAD or left a modified tracked file saves nothing. A red call saves its passes too.
# The `cmd` file is written last: a folder without it is never read.
if [ "$resume" != 0 ]; then
  sat="$(date -u '+%Y-%m-%d %H:%M UTC')"
  for kh in "${!stext[@]}"; do
    [ -z "${sbad[$kh]:-}" ] && [ "${slist[$kh]:-}" != unreadable ] && mkdir -p "$st/$kh" || continue
    printf '%s\n' "$sat" > "$st/$kh/at"; printf '%s\n' "${ssum[$kh]}" > "$st/$kh/sum"; printf '%s\n' "${slist[$kh]:-}" > "$st/$kh/list"
    sort -u "$run/$kh.ran" > "$st/$kh/ran"; printf '%s' "${stext[$kh]}" > "$st/$kh/cmd"
  done
fi
# Red proof (see the head of this file). It writes nothing in the worktree and takes its own places in the queue.
rpline=""
if [ "$rmode" = off ]; then rpline="- INFO: red proof: off ($rsrc)"$'\n'
elif [ -n "$delta" ]; then rpline="- INFO: red proof: not run (a delta check)"$'\n'
elif [ -n "$failed" ]; then rpline="- INFO: red proof: not run (a command failed)"$'\n'
else
  echo "check-receipt: red proof: the PR's new tests run against the code as it was before" >&2
  if gh pr view "$pr" -R "$TEAM_GH_REPO" --json body -q .body > "$run/body" 2>/dev/null; then
    rp=(node "$(native "$gate/red-proof.mjs")" --body-file "$(native "$run/body")")
    [ "$resume" = 0 ] || ! mkdir -p "$st" || rp+=(--cache "$(native "$st")")
    rout="$("${rp[@]}")"; rrc=$?
  else rout="red-proof: could not read the body of PR #$pr"; rrc=2; fi
  printf '%s\n' "$rout" >&2
  rsum="$(printf '%s\n' "$rout" | grep -v '^[[:space:]]*$' | tail -1)"; rsum="${rsum#red-proof: }"
  if [ "$rrc" != 0 ] && [ "$rmode" = warn ]; then rres="WARN (exit $rrc)"
  elif [ "$rrc" != 0 ]; then rres="FAIL (exit $rrc)"; failed=1
  else case "$rsum" in "PASS:"*) rres=PASS ;; "DECLARED:"*) rres=DECLARED ;; "NOTHING:"*) rres=INFO ;; *) rres="NOT PROVEN" ;; esac; fi
  rpline="- $rres: red proof: ${rsum#*: }"$'\n'"$(printf '%s\n' "$rout" | grep -E '^(RED-PROOF|NAMED RED-PROOF|UNPROVEN) ' | head -10 | sed 's/^/  - /')"
  rpline="${rpline%$'\n'}"$'\n'
fi
if [ -n "$quick" ]; then
  [ -z "${dfail:-}" ] || { failed=1; echo "The diff guard found:"; printf '%s' "$dgextra"; }
  printf 'Quick checks: %s (head %s), nothing posted\n%s%s%s' "$([ -n "$failed" ] && echo FAIL || echo PASS)" "$head" "$lines" "$dgline" "$rpline"
  [ -z "$failed" ] || exit 1
  # The review comes next: tell the Slipway app, for its Jobs page only. Short time limits, and every failure is ignored.
  if . "$gate/testdeck-client.sh" 2>/dev/null; then
    _td_esc rt "$(timeout 10 gh pr view "$pr" -R "$TEAM_GH_REPO" --json title -q .title 2>/dev/null)"; _td_esc rf "$(basename "$top")"
    _td_post /change "{\"step\":\"review\",\"folder\":\"$rf\",\"pr\":$pr,\"title\":\"$rt\"}" 2 >/dev/null 2>&1
  fi
  exit 0
fi
# A red proof that failed still gets the diff guard's line: every command before it passed.
if [ -n "$dgline" ] && { [ -z "$failed" ] || [ -n "$rpline" ]; }; then lines="$lines$dgline$dgextra"; fi
lines="$lines$rpline"
[ -z "$failed" ] && lines="$lines${relinfo:-}"
# Red-first line (owner 2026-12-06, learn B653-1; learn R182): `jt-runlog.mjs check` over the test files the branch adds or
# changes. A file with no failing run logged before the source change of its commit (NO-RED) is reported; the written
# step in orchestrate.md was easy to skip. Machine key TEAM_RED_FIRST_MODE: `warn` (the default: a WARN line, the receipt
# passes; the check is per file and a mixed commit can give a false NO-RED), `block` or `off`. Not on a delta check.
fmode="${TEAM_RED_FIRST_MODE:-warn}"
if [ "$fmode" != off ] && [ -z "$failed" ] && [ -z "$delta" ]; then
  fbase="$(git merge-base "origin/$TEAM_INTEGRATION_BRANCH" HEAD 2>/dev/null)"
  mapfile -t ftests < <([ -n "$fbase" ] && git diff --name-only --diff-filter=AM "$fbase" HEAD 2>/dev/null | grep -E '\.(test|spec|pw)\.')
  if [ "${#ftests[@]}" -gt 0 ]; then
    fj="$(dirname "${BASH_SOURCE[0]}")/jt-runlog.mjs"; command -v cygpath >/dev/null 2>&1 && fj="$(cygpath -w "$fj")"
    fout="$(node "$fj" check "${ftests[@]}" 2>&1)"; frc=$?
    printf '%s\n' "$fout" >&2
    fnored="$(printf '%s\n' "$fout" | sed -n 's/^NO-RED  *\([^:]*\):.*$/\1/p' | tr '\n' ',' | sed 's/,$//; s/,/, /g')"
    if [ "$frc" = 0 ]; then fres="PASS"; elif [ "$fmode" = block ]; then fres="FAIL (exit $frc)"; failed=1; else fres="WARN (exit $frc)"; fi
    if [ "$frc" = 0 ]; then lines="$lines- $fres: red-first check (${#ftests[@]} test files)"$'\n'
    else lines="$lines- $fres: red-first check: no failing run before the source change of ${fnored:-a test file}"$'\n'; fi
  fi
fi
# ran_files: the test files of every jt.sh run the commands of this call made and of the kept commands (collected in
# the receipt loop above; this point is reached only when every command passed).
ran_files() { sort -u "$run/ran.all"; }
# Symbol tests (weekly review 2026-11-30, BIG 2; learn B484, B488): symbol-tests.mjs lists the test files that name a
# symbol the diff declares or changes (a rule constant, a function, a shared test helper, a changed file's name) and did
# not run. Mode TEAM_SYMBOL_TESTS_MODE: `warn` (the default for its first week: a WARN line, the receipt passes), `block`
# or `off`. Over TEAM_RELATED_TESTS_CAP files it passes as CAPPED and says so.
smode="${TEAM_SYMBOL_TESTS_MODE:-warn}"
if [ "$smode" != off ] && [ -z "$failed" ] && [ -z "$delta" ]; then
  sranf="$(mktemp)"
  ran_files > "$sranf"
  sl="$sranf"; sg="$(dirname "${BASH_SOURCE[0]}")/symbol-tests.mjs"
  command -v cygpath >/dev/null 2>&1 && { sl="$(cygpath -w "$sranf")"; sg="$(cygpath -w "$sg")"; }
  sout="$(TEAM_RELATED_TESTS_CAP="${TEAM_RELATED_TESTS_CAP:-300}" node "$sg" --ran-list "$sl" 2>&1)"; syrc=$?
  rm -f "$sranf"
  printf '%s\n' "$sout" >&2
  ssum="$(printf '%s\n' "$sout" | grep -v '^[[:space:]]*$' | tail -1)"
  if [ "$syrc" = 0 ]; then res="PASS"; elif [ "$syrc" = 3 ]; then res="CAPPED (exit 3)"; elif [ "$smode" = block ]; then res="FAIL (exit $syrc)"; failed=1; else res="WARN (exit $syrc)"; fi
  lines="$lines- $res: symbol tests: ${ssum#symbol tests: }"$'\n'
fi
# Untested changes (learn B835-1, B834-2; owner 2026-12-12: a warning, never a block): TEAM_UNTESTED_CHANGES_CMD names
# the project's command that lists changed source with no test in the PR. Its first line that starts with WARN (else
# its last line) goes on the receipt: PASS when it exits 0 and prints no WARN line, else WARN. Without the key there is
# no such line. Not on a delta check.
if [ -n "${TEAM_UNTESTED_CHANGES_CMD:-}" ] && [ -z "$failed" ] && [ -z "$delta" ]; then
  uout="$(bash -c "$TEAM_UNTESTED_CHANGES_CMD" 2>&1)"; urc=$?
  printf '%s\n' "$uout" >&2
  uclean="$(printf '%s\n' "$uout" | sed 's/\x1b\[[0-9;]*m//g' | grep -v '^[[:space:]]*$')"
  usum="$(printf '%s\n' "$uclean" | grep -m1 '^WARN')"
  if [ "$urc" = 0 ] && [ -z "$usum" ]; then res="PASS"; else res="WARN (exit $urc)"; fi
  [ -n "$usum" ] || usum="$(printf '%s\n' "$uclean" | tail -1)"
  usum="${usum#WARN}"; usum="${usum#:}"; usum="${usum# }"
  lines="$lines- $res: untested changes: ${usum:0:200}"$'\n'
fi
# Receipt note (learn R263): TEAM_CORE_PATHS_CMD names a project command whose last output line says what the diff
# touches (for example its core files). The line is information: a failing command adds a WARN line, never a FAIL. It gets the
# lines of this receipt in RECEIPT_LINES; in a full check its first line that starts with WARN becomes a line of its own.
if [ -n "${TEAM_CORE_PATHS_CMD:-}" ] && [ -z "$failed" ]; then
  cout="$(RECEIPT_LINES="$lines" bash -c "$TEAM_CORE_PATHS_CMD" 2>&1)"; crc=$?
  printf '%s\n' "$cout" >&2
  csum="$(printf '%s\n' "$cout" | sed 's/\x1b\[[0-9;]*m//g' | grep -v '^[[:space:]]*$' | tail -1)"
  if [ "$crc" = 0 ]; then res="INFO"; else res="WARN (exit $crc)"; fi
  lines="$lines- $res: core paths: ${csum:0:200}"$'\n'
  cwarn="$(printf '%s\n' "$cout" | grep -m1 '^WARN')"
  [ -z "$cwarn" ] || [ -n "$delta" ] || { cwarn="${cwarn#WARN}"; cwarn="${cwarn#:}"; lines="$lines- WARN: ${cwarn# }"$'\n'; }
fi
if [ -n "$failed" ]; then
  printf 'Check: FAIL (head %s), nothing posted\n%s' "$head" "$lines"; exit 1
fi
kind="Check"; [ -n "$delta" ] && kind="Delta check"
body="$kind: PASS (head $head)"$'\n\n'"$lines"
if [ -n "$dry" ]; then printf '%s' "$body"; exit 0; fi
printf '%s' "$body" | gh pr comment "$pr" -R "$TEAM_GH_REPO" --body-file - >/dev/null || { echo "check-receipt: the check passed but the comment could not be posted on PR #$pr" >&2; exit 2; }
echo "check-receipt: posted \"$kind: PASS (head ${head:0:9})\" on PR #$pr"
