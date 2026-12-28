#!/usr/bin/env bash
# jt.sh: run jest and print only a short summary, so agents do not pull pages of jest output into context.
# usage (from the directory that owns the jest config, e.g. tests/):
#   bash ~/.claude/gate/jt.sh [--rdb] [--full] <jest args...>
#   --rdb   run through rdb-lock.sh (real-DB lane lock); same summary
#   --full  also print the raw jest output (only when the summary is not enough)
#   --files-from <file>  the test files come from a file, one path per line (relative to this directory or absolute;
#           empty lines and lines that start with # are skipped): for a list too long for one command line (learn R109).
#           A listed file that did not run fails the run.
# Output: one line per failing test "FAIL <file> > <test>: <first error line>" (max 30), suites that failed to run,
# then jest-style "Tests:" and "Test Suites:" lines. The raw log path is printed for drill-down with grep/sed.
# Exit code: jest's; 1 also when a green run logged after its tests were done (late-log.sh) or when a name filter
# (-t) matched no test, or when a file of --files-from did not run. A jest that does not exit after its run is stopped
# after JT_EXIT_WAIT seconds (default 30) and the run keeps its own result (learn G47). A run in which no test file
# finished for JT_STALL_SECS seconds (default 900) is stopped, red, and names the files that did not finish.
# A test file that passed on exactly the same content is left out (jt-proven.js, #5268); the "Tests:" line then says how many files ran
# and how many are proven. TESTDECK_NO_CACHE=1 runs every file. A run with --rdb and the gate always do.
# No totals (learn R169): a run that exits 0 but printed no "Tests:" line with at least 1 test exits 1. Twice a run
# ended that way (once after a Slipway low-RAM stop) and a check receipt read PASS. The outermost jt.sh runs the
# rest of this script as a child (JT_TOTALS_WRAP), which writes a copy of its output (_jt_tee), and checks that.
set -u
if [ -z "${JT_TOTALS_WRAP:-}" ]; then
  # The tests run with core.fsmonitor off, whatever the user's git config says: with it on, the first git command in a test's
  # fresh temp repository starts a watcher daemon (two more git commands in a GIT_TRACE count, one more process per repository).
  # Added after the caller's own GIT_CONFIG_* entries, so those stay.
  _jt_gc="${GIT_CONFIG_COUNT:-0}"; export "GIT_CONFIG_KEY_$_jt_gc=core.fsmonitor" "GIT_CONFIG_VALUE_$_jt_gc=false" GIT_CONFIG_COUNT=$((_jt_gc + 1))
  # Main checkout (learn R184): it can be hundreds of commits behind and lacks the shared install, so a proof run there gave
  # false findings. A warning, not a refusal: run proofs from a worktree on the shared install instead.
  [ -n "${TEAM_REPO:-}" ] || . "$(dirname "${BASH_SOURCE[0]}")/config.sh" 2>/dev/null
  _jt_top="$(git rev-parse --show-toplevel 2>/dev/null)"
  if [ -n "${TEAM_REPO:-}" ] && [ -n "$_jt_top" ] && [ "$(printf '%s' "${_jt_top%/}" | tr 'A-Z\\' 'a-z/')" = "$(printf '%s' "${TEAM_REPO%/}" | tr 'A-Z\\' 'a-z/')" ]; then
    echo "jt: warning: this run is in the main checkout ($_jt_top), which may be behind origin and has no shared install; run proofs from a worktree (learn R184)" >&2
  fi
  # learn B490: one line when node's major version is outside the project's engines.node range (tests on one major, the
  # deployed services on another).
  # Read once: its line is kept until node itself or a package.json it can come from changes. Only builtins on a kept answer.
  _jt_engines() {
    local d="$PWD" f files=() node c="${TEAM_TMP_DIR:-${TMPDIR:-/tmp}}/jt-engines" key was="" seen="" ok="" new=""
    local here="${BASH_SOURCE[0]%/*}"; [ "$here" != "${BASH_SOURCE[0]}" ] || here=.
    _jt_ne=""; hash node 2>/dev/null; node="${BASH_CMDS[node]:-}"
    while [ -n "$d" ]; do [ ! -f "$d/package.json" ] || files+=("$d/package.json"); d="${d%/*}"; done
    for f in ${_jt_top:+"$_jt_top"/*/package.json}; do [ ! -f "$f" ] || files+=("$f"); done
    key="${PWD//[^A-Za-z0-9]/_}"; [ ${#key} -le 150 ] || key="${key: -150}"; c="$c/$key"
    { IFS= read -r was; IFS= read -r seen; IFS= read -r _jt_ne; IFS= read -r ok; } 2>/dev/null < "$c"
    [ "$ok" = ok ] && [ "$was" = "$node" ] && [ "$seen" = "${files[*]}" ] && [ ! "$node" -nt "$c.node" ] && [ ! "$node" -ot "$c.node" ] || new=1
    for f in "${files[@]}" "$here/node-engines.mjs"; do [ "$f" -ot "$c.at" ] || new=1; done
    [ -n "$new" ] || return 0
    [ -d "${c%/*}" ] || mkdir -p "${c%/*}"
    : > "$c.at"   # before the read: a file that changes meanwhile is newer
    _jt_ne="$(node "$here/node-engines.mjs" 2>/dev/null)" || return 0
    [ -n "$node" ] && touch -r "$node" "$c.node" && printf '%s\n' "$node" "${files[*]}" "$_jt_ne" ok > "$c"
  } 2>/dev/null
  _jt_engines; [ -n "$_jt_ne" ] && echo "jt: $_jt_ne" >&2
  _jt_out="$(mktemp)"
  # Run timing (setup P4, owner 2026-12-07): the phases of this run go to a side file that jt-runlog.mjs record puts into
  # the run log as "tm" (ms): total, slot (queue wait), lane (real-DB lane wait), pre (npx and jest start-up before the
  # first suite), span (first suite start to last suite end), busy (sum of the suite times), run (wall time of jest), w, n.
  JT_TIMING_FILE="$(mktemp)"; export JT_TIMING_FILE; _jt_t0=$(date +%s%3N)
  JT_TOTALS_WRAP=1 JT_OUT_FILE="$_jt_out" bash "${BASH_SOURCE[0]}" "$@"; _jt_rc=$?
  # The copy (_jt_tee) is complete once its tee is gone.
  # The tee is not a child of this shell, so no `wait`. It is gone within milliseconds: look without starting a program for
  # 0.1 s, and only then sleep between looks.
  if { read -r _jt_tp < "$_jt_out.tee"; } 2>/dev/null; then
    _jt_until=$(( ${EPOCHREALTIME//[!0-9]/} + 100000 ))
    while kill -0 "$_jt_tp" 2>/dev/null; do [ "${EPOCHREALTIME//[!0-9]/}" -lt "$_jt_until" ] || sleep 0.1; done
  fi
  echo "total=$(( $(date +%s%3N) - _jt_t0 ))" >> "$JT_TIMING_FILE"
  case " $* " in *" --listTests"*) _jt_list=1 ;; *) _jt_list="" ;; esac
  if [ "$_jt_rc" -eq 0 ] && [ -z "$_jt_list" ] && ! sed 's/\x1b\[[0-9;]*m//g' "$_jt_out" | grep -qE '^Tests:.* [1-9][0-9]* total'; then
    echo "jt: the run printed no jest totals with at least 1 test, so it counts as failed (learn R169)"; _jt_rc=1
  fi
  # learn R182: one line per run in the worktree's git folder, so `jt-runlog.mjs check` can show that an E-line test
  # failed before the source change of its commit.
  # In the background, so the caller does not wait for it. No stream of the caller stays open in it, and it takes no
  # git index lock: the caller's next git command may run beside it.
  if [ -z "$_jt_list" ]; then
    ( trap '' HUP
      GIT_OPTIONAL_LOCKS=0 node "$(dirname "${BASH_SOURCE[0]}")/jt-runlog.mjs" record "$_jt_rc" "$@"
      rm -f "$JT_TIMING_FILE" ) >/dev/null 2>&1 </dev/null &
  else rm -f "$JT_TIMING_FILE"; fi
  rm -f "$_jt_out" "$_jt_out.tee"; exit "$_jt_rc"
fi
# _jt_tee: from here on the output also goes to the file the outer jt.sh checks. Called once the run has its turn (or a stored
# result), so a run that waits in the queue holds no tee.
_jt_tee() {
  [ -n "${JT_OUT_FILE:-}" ] || return 0
  exec 1> >(exec tee "$JT_OUT_FILE")
  echo $! > "$JT_OUT_FILE.tee"; unset JT_OUT_FILE
}
# _jt_tm <name> <value>: one timing fact for the run log (a no-op when no outer jt.sh made the side file).
_jt_tm() { [ -n "${JT_TIMING_FILE:-}" ] && echo "$1=$2" >> "$JT_TIMING_FILE"; return 0; }
# The nested jt.sh of the --rdb path: the time since its parent gave up the slot is the wait for a real-DB lane.
[ -n "${JT_LANE_T0:-}" ] && { _jt_tm lane $(( $(date +%s%3N) - JT_LANE_T0 )); unset JT_LANE_T0; }
JT_LIST=""; _jt_prev=""
for _a in "$@"; do
  case "$_a" in --files-from=*) JT_LIST="${_a#--files-from=}";; esac
  [ "$_jt_prev" = --files-from ] && JT_LIST="$_a"
  _jt_prev="$_a"
done
# learn B383: the path patterns of the call (positional arguments), checked after the run. A pattern that matched no
# test file fails the run: on Git Bash a leading slash (`/tests/meta/`) reaches jest as `C:/Program Files/Git/tests/meta/`,
# matches nothing, and the other files of the run passed alone.
JT_PATTERNS=""; _jt_skip=""; _jt_multi=""
for _a in "$@"; do
  if [ -n "$_jt_skip" ]; then _jt_skip=""; continue; fi
  case "$_a" in -*) _jt_multi="" ;; *) [ -n "$_jt_multi" ] && continue ;; esac
  case "$_a" in
    --selectProjects|--projects) _jt_multi=1 ;;
    --config|-c|--rootDir|--maxWorkers|-w|--testTimeout|--reporters|-t|--testNamePattern|--files-from|--cacheDirectory|--outputFile|--shard|--seed) _jt_skip=1 ;;
    -*) ;;
    *) JT_PATTERNS="$JT_PATTERNS$_a"$'\n' ;;
  esac
done
case " $* " in *" --files-from "*|*" --files-from="*)
  if ! grep -q '^[[:space:]]*[^#[:space:]]' "$JT_LIST" 2>/dev/null; then
    echo "jt: refused: the file of --files-from ('$JT_LIST') is missing or names no test file" >&2; exit 2
  fi ;;
esac
# learn B496: on Windows npx runs jest through cmd.exe, which refuses a command line over 8191 characters, and it did so
# only after the queue wait (about 190 test paths). Refuse here, before the queue; a long list goes through --files-from.
_jt_all="$*"
case "${OSTYPE:-}" in msys*|cygwin*) if [ "${#_jt_all}" -gt 6000 ]; then
  echo "jt: refused: the arguments are ${#_jt_all} characters, over the Windows command line limit (8191, with what jt adds); put the test files in a file, one path per line, and pass --files-from <file>" >&2; exit 2
fi ;; esac
# Refuse a run with no test path or pattern: it would run the whole suite (2600+ files) in a slot.
# The full suite belongs to gate.sh; JT_ALLOW_ALL=1 overrides for a deliberate whole-suite run (owner rule 2026-11-17).
if [ -z "${JT_ALLOW_ALL:-}" ] && [ -z "${GATE_EXCL_HELD:-}" ]; then
  _jt_has_target=""; _jt_skip=""
  for _a in "$@"; do
    if [ -n "$_jt_skip" ]; then _jt_skip=""; continue; fi
    case "$_a" in
      --rdb|--full) ;;
      --files-from=*) _jt_has_target=1 ;;
      --files-from) _jt_has_target=1; _jt_skip=1 ;;
      --config|-c|--rootDir|--selectProjects|--projects|--maxWorkers|-w|--testTimeout|--reporters|-t|--testNamePattern) _jt_skip=1 ;;
      -*) ;;
      *) _jt_has_target=1 ;;
    esac
  done
  if [ -z "$_jt_has_target" ]; then
    . "$(dirname "${BASH_SOURCE[0]}")/config.sh"
    echo "jt: refused: no test file or path pattern given, so jest would run the whole suite. Pass the test files or a path pattern (${TEAM_JT_FIND_HINT:-find them with the list command of your test runner, e.g. npx jest --listTests --findRelatedTests <src file>; a source folder outside the jest rootDir needs --roots}); the full suite runs only in gate.sh." >&2
    exit 2
  fi
fi
# A pattern is a case-insensitive regex on the whole path, so one that matches the folder the run starts in matches every
# test file: `writeOff.test` in worktree b1107-writeoff/tests/ ran all 3,679 files (2026-12-22).
if [ -z "${JT_ALLOW_ALL:-}" ] && [ -z "${GATE_EXCL_HELD:-}" ]; then
  shopt -q nocasematch; _jt_nc=$?; shopt -s nocasematch
  while IFS= read -r _a; do
    if [ -n "$_a" ] && [[ "$PWD/" =~ $_a ]]; then
      echo "jt: refused: the pattern '$_a' matches the folder of this run ($PWD/), so jest would run every test file. Pass a path inside this folder (page-level/<file>) or --files-from <list>." >&2; exit 2
    fi
  done <<< "$JT_PATTERNS"
  [ "$_jt_nc" = 0 ] || shopt -u nocasematch
fi
# Machine-wide queue (owner rule 2026-11-17, slots.sh): 2 slots shared with heavy.sh; gate.sh takes all of them.
# Take the slot BEFORE the rdb lane lock (same order as gate.sh, so they cannot deadlock).
. "$(dirname "${BASH_SOURCE[0]}")/slots.sh"
# Slipway phase 2 (docs/PLAN.md, "jt.sh token savers"): only while the broker answers. With a
# down broker or no testdeck-client.sh, jt.sh runs exactly as before. Inside a gate: no cache, no failed-first,
# no requeue. The tag lines ("jt: ...") only follow the summary.
JT_NESTED="${GATE_EXCL_HELD:-}${JT_SLOT_HELD:-}"
[ -z "$JT_NESTED" ] && { JT_CACHE_KEY=""; JT_CACHE_MARK=""; }
# _jt_store [exit code] [summary file]: stores the result under the cache key (without arguments it only gives up the
# claim), then gives up the claim of a no-cache run. A no-op without a key. Only a passing run is stored (learn R187:
# a flaky suite's rerun got the stored FAIL back in 3 s, so a rerun only worked with TESTDECK_NO_CACHE=1).
_jt_store() {
  if [ "${1:-}" = 0 ]; then [ -n "${JT_CACHE_KEY:-}" ] && td_cache_store "$JT_CACHE_KEY" "$@"
  else [ -n "${JT_CACHE_KEY:-}" ] && td_cache_store "$JT_CACHE_KEY"; fi
  [ -n "${JT_CACHE_MARK:-}" ] && td_cache_store "$JT_CACHE_MARK"
  return 0
}
# _jt_hit <answer> <tag>: prints a stored summary and its tag line, then exits with the stored exit code.
_jt_hit() {
  local head=${1%%$'\n'*} st code age
  read -r st code age <<<"$head"
  _jt_tee
  [ "$head" != "$1" ] && printf '%s\n' "${1#*$'\n'}"
  _jt_tm cache "$2"
  if [ "$2" = cached ]; then
    if [ "$age" -lt 60 ]; then age="${age}s"; elif [ "$age" -lt 3600 ]; then age="$((age / 60))m"
    else age="$((age / 3600))h$((age % 3600 / 60))m"; fi
    echo "jt: (cached $age ago; TESTDECK_NO_CACHE=1 reruns)"
  else
    echo "jt: ($2)"
  fi
  exit "${code:-1}"
}
# 1. Result cache and dedupe, before the slot: a hit or a joined identical run needs no slot. A miss makes this
# run the key's owner; the run that executes jest (this one, or the nested one on the --rdb path) stores it.
if [ -z "$JT_NESTED" ] && declare -F td_cache_key >/dev/null; then
  # The key holds the content of a --files-from list, not only its path.
  case " $* " in *" --full "*) ;; *) JT_CACHE_KEY=$(td_cache_key "$@" ${JT_LIST:+"list:$(sha1sum < "$JT_LIST")"}) || JT_CACHE_KEY="";; esac
fi
if [ -z "$JT_NESTED" ] && [ -n "$JT_CACHE_KEY" ] && [ -n "${TESTDECK_NO_CACHE:-}" ]; then
  # TESTDECK_NO_CACHE=1 (learn G44, R96): no stored result is read, but an identical run in progress is still joined,
  # so a failure or race proof that is asked for twice runs once. The broker answers a stored result before it looks
  # at claims, so these runs claim a key of their own that never holds a result. The owner stores under the plain
  # key, and a joined run takes that result only when it is younger than its own wait.
  JT_T0=$(date +%s); JT_MARK="$JT_CACHE_KEY-fresh"; JT_SAID=""
  while :; do
    JT_ANS=$(td_cache_lookup "$JT_MARK")
    case "${JT_ANS%%[ $'\n']*}" in
      miss) export JT_CACHE_KEY JT_CACHE_MARK="$JT_MARK"; break;;
      running) ;;
      *) JT_CACHE_KEY=""; break;;
    esac
    [ -z "$JT_SAID" ] && { echo "jt: an identical run is in progress; joining it" >&2; JT_SAID=1; }
    while [ "$(td_cache_wait "$JT_MARK")" = running ]; do :; done
    JT_ANS=$(td_cache_lookup "$JT_CACHE_KEY")
    read -r _jt_st _jt_code _jt_age <<<"${JT_ANS%%$'\n'*}"
    case "$_jt_st" in
      hit) [ "${_jt_age:-999999}" -le $(( $(date +%s) - JT_T0 )) ] && _jt_hit "$JT_ANS" "joined an identical run";;
      miss) td_cache_store "$JT_CACHE_KEY";; # that lookup claimed the plain key: give it back, then claim our own
    esac
  done
fi
if [ -z "$JT_NESTED" ] && [ -n "$JT_CACHE_KEY" ] && [ -z "${TESTDECK_NO_CACHE:-}" ]; then
  JT_ANS=$(td_cache_lookup "$JT_CACHE_KEY")
  JT_SAID=""
  while [ "${JT_ANS%%[ $'\n']*}" = running ]; do
    [ -z "$JT_SAID" ] && { echo "jt: an identical run is in progress; joining it" >&2; JT_SAID=1; }
    JT_ANS=$(td_cache_wait "$JT_CACHE_KEY")
    case "${JT_ANS%%[ $'\n']*}" in
      hit) _jt_hit "$JT_ANS" "joined an identical run";;
      running) ;;
      *) JT_ANS=$(td_cache_lookup "$JT_CACHE_KEY");;
    esac
  done
  case "${JT_ANS%%[ $'\n']*}" in
    hit) _jt_hit "$JT_ANS" cached;;
    miss) export JT_CACHE_KEY;;
    *) JT_CACHE_KEY="";;
  esac
fi
# 5. RAM requeue (docs/PHASE2.md): outside a gate this run says it can rerun. When the broker stopped it for low RAM,
# the jt.sh that owns the ticket releases it, queues again at the head and reruns; a nested jt.sh leaves that to
# the outer one (exit 75). At most 3 requeues per run.
JT_REQUEUES=0
_jt_requeue() {
  [ -z "${GATE_EXCL_HELD:-}" ] && [ "$JT_REQUEUES" -lt 3 ] && declare -F td_requeue_pending >/dev/null \
    && td_requeue_pending || return 1
  [ -n "$JT_NESTED" ] && exit 75
  echo "slipway: low RAM, this run was stopped and requeued" >&2
  local old=$TD_TICKET
  JT_REQUEUES=$((JT_REQUEUES + 1))
  td_release "$1"
  unset JT_SLOT_HELD
  # The last allowed requeue asks without requeue_ok: the guard then stops it as final instead of requeueing it.
  local ok=""
  [ "$JT_REQUEUES" -lt 3 ] && ok=1
  TD_REQUEUE_OK=$ok TD_REQUEUE_OF=$old slot_take
}
# _jt_own_workers <args>: _jt_own = the worker count the caller names, in any of jest's ways to write it, "" for none; a share of
# the cores ("50%") is counted out.
_jt_own_workers() {
  local a skip=""; _jt_own=""
  for a in "$@"; do
    [ -z "$skip" ] || { _jt_own="$a"; skip=""; continue; }
    case "$a" in --maxWorkers|-w) skip=1 ;; --maxWorkers=*|-w=*) _jt_own="${a#*=}" ;; --runInBand|-i) _jt_own=1 ;; esac
  done
  case "$_jt_own" in ""|%|*[!0-9%]*|*%?*) ;; *%)
    _jt_own=$(( 10#${_jt_own%\%} * $(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4) / 100 )); [ "$_jt_own" -ge 1 ] || _jt_own=1 ;; esac
}
# Slipway 1.0 job facts (T5; td_acquire sends them, 0.1.x ignores them): the test paths as the label, whether the run
# needs a DB lane, the suite count when every path names a test file (or the list's file count), and the most workers
# it will use, only when the caller names a count: the broker caps and sizes every other grant itself.
if [ -z "$JT_NESTED" ]; then
  TD_LABEL="${JT_LIST:+files from ${JT_LIST##*/} }$(printf '%s' "$JT_PATTERNS" | tr '\n' ' ')"
  TD_LABEL="${TD_LABEL% }"; TD_LABEL="${TD_LABEL:0:80}"
  TD_RDB=""; [ "${1:-}" = --rdb ] && TD_RDB=1
  TD_SUITES=""
  if [ -n "$JT_LIST" ]; then TD_SUITES="$(grep -c '^[[:space:]]*[^#[:space:]]' "$JT_LIST")"
  elif [ -n "$JT_PATTERNS" ]; then
    TD_SUITES=0
    while IFS= read -r _a; do
      # A folder ("meta/") counts its test files: without a count the broker gave a run of 107 files 2 workers (owner 2026-12-18).
      case "$_a" in '') ;; *.test.*|*.spec.*) TD_SUITES=$((TD_SUITES + 1)) ;;
        */) if [ -d "$_a" ]; then TD_SUITES=$((TD_SUITES + $(find "$_a" -name node_modules -prune -o -type f \( -name '*.test.*' -o -name '*.spec.*' \) -print | grep -c .))); else TD_SUITES=""; break; fi ;;
        *) TD_SUITES=""; break ;; esac
    done <<< "$JT_PATTERNS"
  fi
  _jt_own_workers "$@"; TD_MAX_WORKERS="$_jt_own"
  # Without a number of the caller the run is elastic: testdeck-runner.js asks Slipway all the time how many workers it may
  # use, so it grows when cores come free and gives some back when another job needs them (owner 2026-12-19).
  TD_ELASTIC=""; [ -z "$TD_MAX_WORKERS" ] && TD_ELASTIC=1
fi
_jt_ts=$(date +%s%3N)
if [ -z "$JT_NESTED" ]; then TD_REQUEUE_OK=1 slot_take; else slot_take; fi
_jt_tee
[ -z "$JT_NESTED" ] && _jt_tm slot $(( $(date +%s%3N) - _jt_ts ))
if [ "${1:-}" = "--rdb" ]; then
  shift
  while :; do
    export JT_LANE_T0=$(date +%s%3N)
    RDB_JEST_GUARD=1 bash "$(dirname "${BASH_SOURCE[0]}")/rdb-lock.sh" bash "${BASH_SOURCE[0]}" "$@"
    JT_RC=$?
    _jt_requeue "$JT_RC" || break
  done
  # Gives up the claim when the nested run did not store a result (a no-op when it did).
  _jt_store
  # 75: the nested run was stopped for low RAM and printed no summary.
  [ "$JT_RC" -eq 75 ] && echo "jt: stopped by the Slipway RAM guard and not rerun (exit 75); no test result"
  exit $JT_RC
fi

FULL=0
if [ "${1:-}" = "--full" ]; then FULL=1; shift; fi
# The content key of this run, empty when every file has to run (see the header of jt-proven.js).
JT_PROVEN="$(dirname "${BASH_SOURCE[0]}")/jt-proven.js"; _jt_orig=("$@"); unset JT_PROVEN_KEY JT_PROVEN_OUT
if [ -z "$JT_NESTED${TESTDECK_NO_CACHE:-}" ] && [ "$FULL" -eq 0 ]; then
  . "$(dirname "${BASH_SOURCE[0]}")/config.sh"; export TEAM_TMP_DIR
  export JT_PROVEN_KEY="$(node "$JT_PROVEN" key "$@" 2>/dev/null)"
fi
# --files-from: jest gets no file arguments; jt-filter.js keeps the listed files of everything jest finds.
JT_FILTER=""
if [ -n "$JT_LIST" ]; then
  _jt_args=(); _jt_skip=""
  for _a in "$@"; do
    if [ -n "$_jt_skip" ]; then _jt_skip=""; continue; fi
    case "$_a" in --files-from) _jt_skip=1;; --files-from=*) ;; *) _jt_args+=("$_a");; esac
  done
  JT_FILTER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/jt-filter.js"
  export JT_FILES_FROM="$JT_LIST"
  if command -v cygpath >/dev/null 2>&1; then JT_FILTER=$(cygpath -w "$JT_FILTER"); JT_FILES_FROM=$(cygpath -w "$JT_LIST"); fi
  set -- --filter="$JT_FILTER" "${_jt_args[@]}"
elif [ -n "${JT_PROVEN_KEY:-}" ]; then
  _a="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/jt-filter.js"; command -v cygpath >/dev/null 2>&1 && _a=$(cygpath -w "$_a")
  unset JT_FILES_FROM; set -- --filter="$_a" "$@"
fi
# Project auto-select (owner answer 2026-11-25): with a multi-project jest config, jest builds a file map for every
# project on each run (11 s for 86 projects, 0.8 s for one). jt-projects.js names the projects that own the listed or
# given test files, and those a path pattern picks, and jest gets --selectProjects for them. Nothing is added when the
# caller names projects, a file has no named owner or the config cannot be read. JT_NO_SELECT=1 turns it off.
case " $* " in *" --selectProjects"*|*" --projects"*|*" --listTests "*) ;; *)
  if [ -z "${JT_NO_SELECT:-}" ]; then
    _jt_sel="$(node "$(dirname "${BASH_SOURCE[0]}")/jt-projects.js" "${JT_FILES_FROM:-}" "$@" 2>/dev/null)"
    if [ -n "$_jt_sel" ]; then
      read -r -a _jt_selp <<< "$_jt_sel"
      set -- "$@" --selectProjects "${_jt_selp[@]}"
      echo "jt: projects: ${#_jt_selp[@]} selected" >&2
    fi
  fi ;;
esac
_jt_wcaller=""
case " $* " in *" --runInBand "*|*" -i "*) _jt_wcaller="the caller" ;; *" --maxWorkers"*|*" -w "*|*" -w="*) _jt_wcaller="the caller"
 # Slipway decides the workers (owner 2026-12-23): a number of the caller only lowers what it grants.
 _jt_own_workers "$@"
 if [ -n "${TD_TICKET:-}" ] && [ -n "${TD_WORKERS:-}" ] && [ -z "${GATE_EXCL_HELD:-}" ] && ! [ "$_jt_own" -le "$TD_WORKERS" ] 2>/dev/null; then
  _jt_wcaller="Slipway, which granted fewer than the caller named"
  _jt_args=(); _jt_skip=""
  for _a in "$@"; do
    if [ -n "$_jt_skip" ]; then _jt_skip=""; continue; fi
    case "$_a" in --maxWorkers|-w) _jt_skip=1 ;; --maxWorkers=*|-w=*) ;; *) _jt_args+=("$_a") ;; esac
  done
  set -- --maxWorkers="$TD_WORKERS" "${_jt_args[@]}"
 fi ;; *)
 if [ -n "${TD_TICKET:-}" ] && [ -n "${TD_WORKERS:-}" ] && [ -z "${GATE_EXCL_HELD:-}" ]; then
  # Owner 2026-11-30: a broker grant is the worker count, unchanged. The broker caps a job and sizes it by free cores
  # and RAM; the cap and the RAM cut below hold only without it, and inside the gate.
  JT_WORKERS=$TD_WORKERS
 else
  : "${JT_WORKERS:=$( [ -n "${GATE_EXCL_HELD:-}" ] && echo 4 || slot_workers )}"
  # One test run of a batch gets at most TEAM_JT_MAX_WORKERS (default 8; owner 2026-11-25, learn R163: 21 workers
  # took about 10 GB). Inside a gate the gate's own count stays.
  if [ -z "${GATE_EXCL_HELD:-}" ]; then
    [ -n "${TEAM_JT_MAX_WORKERS:-}" ] || . "$(dirname "${BASH_SOURCE[0]}")/config.sh"
    _jt_cap="${TEAM_JT_MAX_WORKERS:-8}"
    case "$JT_WORKERS$_jt_cap" in *[!0-9]*) ;; *) [ "$JT_WORKERS" -gt "$_jt_cap" ] && JT_WORKERS=$_jt_cap ;; esac
  fi
  # #3462 E2: never more workers than the free RAM carries (slots.sh slot_ram_workers), inside a gate too. A quiet PC
  # keeps its grant: 8.7 GB free carries 9.
  _jt_ram="$(slot_ram_workers)"
  if [ -n "$_jt_ram" ] && [ "$JT_WORKERS" -gt "$_jt_ram" ] 2>/dev/null; then
    echo "jt: $(slot_free_mb) MB free RAM carries $_jt_ram worker(s), not $JT_WORKERS (TEAM_JT_WORKER_MB ${TEAM_JT_WORKER_MB:-700}, reserve ${TEAM_JT_RAM_RESERVE_MB:-2048} MB)" >&2
    JT_WORKERS=$_jt_ram
  fi
 fi
  set -- --maxWorkers="$JT_WORKERS" "$@";; esac
# learn R196: with the caller's own flag the line named the broker's JT_WORKERS from the environment (B466 saw 10 while
# --maxWorkers=2 ran); it now says what jest gets.
if [ -n "$_jt_wcaller" ]; then
  echo "jt: workers from $_jt_wcaller ($(printf '%s\n' "$@" | grep -m1 -E '^(--maxWorkers|-w$|-w=|--runInBand$|-i$)'))" >&2
else echo "jt: --maxWorkers=$JT_WORKERS" >&2; fi

# The runner that follows Slipway's worker count; without an answer from Slipway it keeps the number above.
JT_RUNNER="$(dirname "${BASH_SOURCE[0]}")/testdeck-runner.js"
if [ -n "${TD_TICKET:-}" ] && [ -z "${GATE_EXCL_HELD:-}$_jt_wcaller" ] && [ -r "$JT_RUNNER" ]; then
  case " $* " in *" --runner"*|*" --listTests"*) ;; *)
    command -v cygpath >/dev/null 2>&1 && JT_RUNNER=$(cygpath -w "$JT_RUNNER")
    set -- --runner="$JT_RUNNER" "$@";;
  esac
fi

DIR="${TMPDIR:-/tmp}/jt-$$-$(date +%s)"
mkdir -p "$DIR"
JSON="$DIR/result.json"; LOG="$DIR/jest.log"
JSONP="$JSON"; command -v cygpath >/dev/null 2>&1 && JSONP="$(cygpath -w "$JSON")"
if [ -n "${JT_PROVEN_KEY:-}" ]; then
  export JT_PROVEN_OUT="$DIR/proven.txt"; command -v cygpath >/dev/null 2>&1 && JT_PROVEN_OUT="$(cygpath -w "$DIR/proven.txt")"
fi
# T3: the broker gets this run's exact log, so it reads that file instead of listing the pattern.
if [ -n "${TD_TICKET:-}" ] && [ -z "${GATE_EXCL_HELD:-}" ] && declare -F td_started >/dev/null; then
  _a="$LOG"; command -v cygpath >/dev/null 2>&1 && _a="$(cygpath -w "$LOG")"; td_started "$_a"
fi
# 4. Failed-first, outside a gate: the suites that failed last time (same requester and cwd) run first. The
# sequencer only sorts, and prints the suite count for Slipway's progress bar; skipped when the caller picks a
# sequencer, shards or only lists tests.
JT_SEQ="$(dirname "${BASH_SOURCE[0]}")/testdeck-sequencer.js"
if [ -n "${TD_TICKET:-}" ] && [ -z "${GATE_EXCL_HELD:-}" ] && [ -r "$JT_SEQ" ] && declare -F td_failed_first >/dev/null; then
  case " $* " in
    *" --testSequencer"*|*" --shard"*|*" --listTests"*) ;;
    *)
      unset TESTDECK_FIRST_FILE
      td_failed_first > "$DIR/first.txt" && [ -s "$DIR/first.txt" ] && export TESTDECK_FIRST_FILE="$DIR/first.txt"
      if command -v cygpath >/dev/null 2>&1; then
        JT_SEQ=$(cygpath -w "$JT_SEQ")
        [ -n "${TESTDECK_FIRST_FILE:-}" ] && TESTDECK_FIRST_FILE=$(cygpath -w "$TESTDECK_FIRST_FILE")
      fi
      set -- --testSequencer="$JT_SEQ" "$@";;
  esac
fi
# Slipway counts finished suites from the PASS/FAIL lines in the log. Inside an AI agent jest 30 picks its agent
# reporter, which prints failing suites only, so ask for the default one; the summary above comes from the JSON
# result either way. Skipped when the caller picks reporters.
if [ -n "${TD_TICKET:-}" ]; then
  case " $* " in *" --reporters"*) ;; *) set -- --reporters=default "$@"; JT_STALL_WATCH=1;; esac
fi
# A jest cache folder of our own per worktree, made before every run: in the shared default folder (<temp>/jest) a
# cache subfolder vanished while runs wrote to it, and runs failed with ENOENT on open or rename (2026-11-30, about 12
# runs at once). Skipped when the caller passes --cacheDirectory.
case " $* " in *" --cacheDirectory"*) ;; *)
  . "$(dirname "${BASH_SOURCE[0]}")/config.sh"
  _jt_top="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
  JT_CACHE_DIR="${JT_CACHE_DIR:-$TEAM_TMP_DIR/jest-cache-jt-$(printf '%s' "$_jt_top" | sha1sum | cut -c1-12)}"
  mkdir -p "$JT_CACHE_DIR" && set -- --cacheDirectory="$JT_CACHE_DIR" "$@";;
esac

# learn G47: a test that leaves a handle open (a timer, a socket, a server) keeps jest alive after it wrote its result
# ("Jest did not exit one second after the test run has completed"). One such run held a real-database lane and a queue
# slot for 14 minutes while three other runs waited. _jt_run stops jest JT_EXIT_WAIT seconds (default 30) after the result
# file exists and sets JT_HUNG; the exit code is then the result's own. Warn mode (learn R119): the run keeps its result
# and the summary names the leak.
JT_HUNG=""
# _jt_kill_tree <pid>: the process and its descendants (jest and its workers).
_jt_kill_tree() {
  local w="" c
  { read -r w < "/proc/$1/winpid"; } 2>/dev/null
  if [ -n "$w" ] && command -v taskkill >/dev/null 2>&1; then
    MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' taskkill /PID "$w" /T /F >/dev/null 2>&1
  else
    for c in $(ps -o pid= --ppid "$1" 2>/dev/null); do _jt_kill_tree "$c"; done
  fi
  kill "$1" 2>/dev/null
}
# jest starts straight in node: npx costs about 2 s per run. npx stays for a package whose jest is not in a node_modules above it.
_jt_jest=(npx jest); _jt_up="$PWD"
while :; do
  [ -f "$_jt_up/node_modules/jest/bin/jest.js" ] && { _jt_jest=(node "$_jt_up/node_modules/jest/bin/jest.js"); break; }
  case "$_jt_up" in ""|/|/?) break ;; esac
  _jt_up="${_jt_up%/*}"
done
# _jt_run <result file> <log file> <jest args...>: runs jest and returns its exit code.
_jt_run() {
  local json="$1" log="$2" pid watch rc
  shift 2
  "${_jt_jest[@]}" "$@" > "$log" 2>&1 &
  pid=$!
  # The watcher writes nowhere: a process that holds the caller's pipe open would delay every captured run.
  (
    n=0; done_n=0; last=$SECONDS; seen=$SECONDS
    while kill -0 "$pid" 2>/dev/null; do
      # A test in an endless loop blocks its worker, so jest's own timeout never fires: one held a lane and 2.8 GB for
      # two runs of about an hour (owner 2026-12-10). The default reporter prints one PASS or FAIL line per suite. A
      # run whose first suite is not done yet is left alone: a single long suite prints nothing until it ends.
      if [ -n "${JT_STALL_WATCH:-}" ] && [ ! -s "$json" ] && [ $((SECONDS - seen)) -ge "${JT_STALL_POLL:-30}" ]; then
        seen=$SECONDS
        c=$(grep -acE '^(PASS|FAIL) ' "$log")
        if [ "$c" != "$done_n" ]; then done_n=$c; last=$SECONDS
        elif [ "$c" -gt 0 ] && [ $((SECONDS - last)) -ge "${JT_STALL_SECS:-900}" ]; then
          : > "$json.stalled"; _jt_kill_tree "$pid"; exit 0
        fi
      fi
      if [ -s "$json" ]; then
        n=$((n + 2))
        if [ "$n" -gt "${JT_EXIT_WAIT:-30}" ]; then : > "$json.hung"; _jt_kill_tree "$pid"; exit 0; fi
      fi
      team_nap 2
    done
  ) >/dev/null 2>&1 </dev/null &
  watch=$!
  wait "$pid"; rc=$?
  kill "$watch" 2>/dev/null; wait "$watch" 2>/dev/null
  if [ -e "$json.hung" ]; then
    rm -f "$json.hung"; JT_HUNG=1
    if grep -q '"success":true' "$json"; then rc=0; else rc=1; fi
  fi
  [ -e "$json.stalled" ] && { JT_STALLED=1; [ "$rc" -eq 0 ] && rc=1; }
  return "$rc"
}
JT_STALLED=""
# _jt_note <exit code>: what `slipway why` needs of a red run, and of a green one after a red in this folder (why-note.mjs).
# Best effort: it never changes the exit code, and a green run without an earlier red starts nothing more. A run that `why`
# itself starts leaves nothing (SLIPWAY_WHY_RUN). The hash of the code is taken beside jest's start, so it costs no time.
_jt_note() {
  [ -z "${SLIPWAY_WHY_RUN:-}" ] || return 0
  [ -n "${_jt_tree_pid:-}" ] && wait "$_jt_tree_pid" 2>/dev/null
  local mark="${PWD//[^A-Za-z0-9]/_}"
  [ ${#mark} -gt 180 ] && mark="${mark: -180}"
  mark="${TMPDIR:-/tmp}/jt-red/$mark"
  [ "$1" -ne 0 ] || [ -f "$mark" ] || return 0
  node "$(dirname "${BASH_SOURCE[0]}")/why-note.mjs" "$1" "$DIR" "$mark" "${TD_TICKET:-}" "${_jt_orig[@]}" >/dev/null 2>&1
  return 0
}
_jt_tree_pid=""
if [ -z "${SLIPWAY_WHY_RUN:-}" ]; then
  node "$(dirname "${BASH_SOURCE[0]}")/why-note.mjs" tree > "$DIR/tree" 2>/dev/null </dev/null &
  _jt_tree_pid=$!
fi

while :; do
[ "$JT_REQUEUES" -gt 0 ] && rm -f "$JSON" "$DIR/proven.txt"
_jt_tr=$(date +%s%3N)
_jt_run "$JSON" "$LOG" --json --outputFile="$JSONP" "$@"
CODE=$?
_jt_tr_end=$(date +%s%3N)
[ -n "${TD_TICKET:-}" ] && _jt_requeue "$CODE" || break
done
# Run timing (setup P4): jest's own clock gives the start-up before the first suite and the time the suites took.
_jt_tm run $(( _jt_tr_end - _jt_tr )); _jt_tm w "${JT_WORKERS:-0}"
[ -s "$JSON" ] && _jt_tm_json=$(JT_JSON="$JSONP" JT_T0="$_jt_tr" node -e '
try {
  const r = JSON.parse(require("fs").readFileSync(process.env.JT_JSON, "utf8")), t = r.testResults || [];
  const st = t.filter((x) => x.startTime && x.endTime);
  if (st.length) {
    const a = Math.min(...st.map((x) => x.startTime)), b = Math.max(...st.map((x) => x.endTime));
    console.log("pre=" + (a - Number(process.env.JT_T0)) + "\nspan=" + (b - a) + "\nbusy=" + st.reduce((s, x) => s + (x.endTime - x.startTime), 0) + "\nn=" + t.length);
  }
} catch (e) {}' 2>/dev/null) && [ -n "$_jt_tm_json" ] && { [ -n "${JT_TIMING_FILE:-}" ] && echo "$_jt_tm_json" >> "$JT_TIMING_FILE"; }
[ "$FULL" -eq 1 ] && cat "$LOG"

if [ ! -s "$JSON" ]; then
  # learn B381: no result is never a pass. A jest that ends with exit 0 before it writes its result (a teardown that
  # exits the process mid-run) would otherwise give a green run, and check-receipt.sh would post a receipt for it.
  echo "jt: jest wrote no JSON result (exit $CODE), so the run counts as failed. Last 20 log lines:"
  [ "$CODE" -eq 0 ] && CODE=1
  if [ -n "$JT_STALLED" ]; then
    echo "jt: STALLED: no test file finished for ${JT_STALL_SECS:-900} s (JT_STALL_SECS), so the run was stopped. A test file hangs, most likely in an endless loop; do not rerun the list, run the file alone:"
    # The files of the list without a PASS or FAIL line (at most 20); a file whose tests are all skipped prints none either.
    if [ -n "$JT_LIST" ]; then
      grep -aE '^(PASS|FAIL) ' "$LOG" | tr '\\' '/' > "$DIR/finished.txt"
      tr -d '\r' < "$JT_LIST" | grep -vE '^[[:space:]]*(#|$)' | while IFS= read -r _a; do
        grep -qF "${_a##*tests/}" "$DIR/finished.txt" || echo "jt:   not finished: $_a"
      done | head -20
    fi
  fi
  tail -n 20 "$LOG" | sed -E $'s/\033\\[[0-9;]*m//g'
  echo "jt: full log $LOG"
  [ -d "${TEAM_TMP_DIR:-/tmp}/jt-proven" ] && { export TEAM_TMP_DIR; node "$JT_PROVEN" drop 2>/dev/null; }
  _jt_store
  _jt_note "$CODE"
  exit "$CODE"
fi

# learn G32: a log line after the tests are done fails the run (jest itself keeps such a run green).
LATE="$(bash "$(dirname "${BASH_SOURCE[0]}")/late-log.sh" "$LOG")" || { [ "$CODE" -eq 0 ] && CODE=1; }

# learn R23: -t is a regular expression on the full test name. A name with ( ) or [ ] matches no test; jest then
# skips every test and exits 0. A name filter that ran no test is a red run, with the reason.
NOMATCH=""
case " $* " in *" -t "*|*" -t="*|*" --testNamePattern"*)
  if grep -q '"numPassedTests":0,' "$JSON" && grep -q '"numFailedTests":0,' "$JSON" && ! grep -q '"numPendingTests":0,' "$JSON"; then
    NOMATCH="jt: the name filter matched no test, so every test was skipped. -t is a regular expression on the full test name: put a backslash before ( ) [ ] . * + ? |, or pass a plain part of the name."
    [ "$CODE" -eq 0 ] && CODE=1
  fi ;;
esac

# learn G47: with --detectOpenHandles jest names the open handles in its log; the summary would hide that report, so a
# batch could not name the leak. Its first 20 lines are printed.
OPENH="$(sed -E $'s/\033\\[[0-9;]*m//g' "$LOG" | grep -m1 -A 19 'Jest has detected the following')"

# learn R109: a file of --files-from that did not run (no such file, or not a test of this config) is a red run.
NOTRUN=""
if [ -n "$JT_FILTER" ]; then NOTRUN="$(node "$JT_FILTER" --not-run "$JSONP")" || { [ "$CODE" -eq 0 ] && CODE=1; }; fi

# learn B383: a path pattern of the call that matched no test file of the run (jest matches it as a regular
# expression on the file path, either slash) is a red run, one line per pattern.
UNMATCHED=""
if [ -n "$JT_PATTERNS" ]; then
  # The Git Bash root (e.g. C:/Program Files/Git): a pattern that already arrives rewritten starts with it.
  UNMATCHED="$(JT_MSYS_ROOT="$(cygpath -m / 2>/dev/null)" JT_JSON="$JSONP" JT_PATTERNS="$JT_PATTERNS" node -e '
const fs = require("fs");
const out = process.env.JT_PROVEN_OUT;
const left = out && fs.existsSync(out) ? fs.readFileSync(out, "utf8").split("\n").filter((l) => l.startsWith("proven\t")).map((l) => l.slice(7)) : [];
const names = [...(JSON.parse(fs.readFileSync(process.env.JT_JSON, "utf8")).testResults || []).map((t) => t.name), ...left].flatMap((f) => [f, f.replace(/\\/g, "/")]);
// A result without test files is the case jest handles itself ("No tests found" fails the run, or --passWithNoTests); then only a
// file that exists is named here, because the jest config leaves it out.
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
for (const p of process.env.JT_PATTERNS.split("\n").filter(Boolean)) {
  if (!names.length && !isFile(p)) continue;
  let re; try { re = new RegExp(p, "i"); } catch { re = null; }
  if (names.some((n) => (re ? re.test(n) : n.includes(p)))) continue;
  const root = (process.env.JT_MSYS_ROOT || "").replace(/\/+$/, "");
  const bare = p.startsWith("/") ? p : root && p.toLowerCase().startsWith(root.toLowerCase() + "/") ? p.slice(root.length) : "";
  const hint = isFile(p) ? ": the file is there, but the jest config leaves it out, which can depend on an environment variable" : bare ? ": Git Bash rewrites a leading slash to a Windows path before jest sees it, so write it without the slash (" + bare.replace(/^\/+/, "") + ")" : "";
  console.log(`jt: the pattern "${p}" matched no test file, so the run counts as failed${hint}`);
}')"
  [ -n "$UNMATCHED" ] && [ "$CODE" -eq 0 ] && CODE=1
fi

{
JT_JSON="$JSONP" node -e '
const fs = require("fs"), path = require("path");
const r = JSON.parse(fs.readFileSync(process.env.JT_JSON, "utf8"));
const strip = s => String(s || "").replace(/\u001b\[[0-9;]*m/g, "");
const first = s => strip(s).split("\n").map(l => l.trim()).filter(l => l && !/^at /.test(l)).slice(0, 3).join(" | ").slice(0, 300);
const rel = f => path.relative(process.cwd(), f).replace(/\\/g, "/");
let shown = 0, more = 0;
for (const t of r.testResults || []) {
  const fails = (t.assertionResults || []).filter(a => a.status === "failed");
  if (t.status === "failed" && fails.length === 0) {
    if (shown < 30) { console.log(`SUITE FAIL ${rel(t.name)}: ${first(t.message)}`); shown++; } else more++;
  }
  for (const a of fails) {
    if (shown < 30) { console.log(`FAIL ${rel(t.name)} > ${a.fullName}: ${first((a.failureMessages || [])[0])}`); shown++; } else more++;
  }
}
if (more) console.log(`... ${more} more failures not shown`);
const n = (v, w) => v ? `${v} ${w}, ` : "";
console.log(`Test Suites: ${n(r.numFailedTestSuites, "failed")}${n(r.numPendingTestSuites, "skipped")}${r.numPassedTestSuites} passed, ${r.numTotalTestSuites} total`);
const out = process.env.JT_PROVEN_OUT;
const left = out && fs.existsSync(out) ? fs.readFileSync(out, "utf8").split("\n").filter((l) => l.startsWith("proven\t")).length : 0;
// A file that ran no test at all, often because an environment variable is not set: the receipt of a check shows this line.
const idle = (r.testResults || []).filter((t) => t.status !== "failed" && (t.assertionResults || []).length && t.assertionResults.every((a) => a.status === "pending" || a.status === "todo")).map((t) => rel(t.name));
console.log(`Tests:       ${n(r.numFailedTests, "failed")}${n(r.numPendingTests + (r.numTodoTests || 0), "skipped")}${r.numPassedTests} passed, ${r.numTotalTests} total${left ? ` (${r.numTotalTestSuites} file${r.numTotalTestSuites === 1 ? "" : "s"} ran, ${left} proven on this content)` : ""}${idle.length ? ` (all skipped in ${idle.slice(0, 3).join(", ")}${idle.length > 3 ? ` and ${idle.length - 3} more` : ""})` : ""}`);
'
if grep -q '"numTotalTestSuites":0' "$JSON"; then
  echo "jt: no suites ran. Last 5 log lines:"; tail -n 5 "$LOG" | sed -E $'s/\033\\[[0-9;]*m//g'
fi
[ -n "$LATE" ] && echo "$LATE"
[ -n "$NOMATCH" ] && echo "$NOMATCH"
[ -n "$NOTRUN" ] && echo "$NOTRUN"
[ -n "$UNMATCHED" ] && echo "$UNMATCHED"
[ -n "$JT_HUNG" ] && echo "jt: jest did not exit after the run (a test left a handle open: a timer, a socket or a server) and was stopped after ${JT_EXIT_WAIT:-30} s. The result above is the run's own; find the handle with --detectOpenHandles and close it. Full log $LOG"
[ -n "$OPENH" ] && { echo "jt: open handles reported by jest:"; echo "$OPENH"; }
if [ "$CODE" -ne 0 ]; then echo "jt: exit $CODE, full log $LOG$([ "$CODE" = 1 ] && echo " (does clean staging fail too: slipway why)")"; else echo "jt: pass, full log $LOG (run folder with result.json)"; fi
} | tee "$DIR/summary.txt"

# Slipway tag lines after the summary (appended to summary.txt too, so a cache hit replays them), then the store.
_jt_tag() { echo "$1"; echo "$1" >> "$DIR/summary.txt"; }
# _jt_failed <json path (Windows form)> [status]: the suites with that status (default failed), relative to $PWD
# with slashes, one per line.
_jt_failed() {
  JT_JSON="$1" JT_STATUS="${2:-failed}" node -e '
const fs = require("fs"), path = require("path");
let r = {};
try { r = JSON.parse(fs.readFileSync(process.env.JT_JSON, "utf8")); } catch (e) { process.exit(1); }
for (const t of r.testResults || []) if (t.status === process.env.JT_STATUS) console.log(path.relative(process.cwd(), t.name).replace(/\\/g, "/"));
'
}
_jt_after() {
  local -a failing=() passed=() still=() cfg=()
  local s flaky rj rjp
  # Config-selecting arguments stay in the rerun, so the suites run under the same config.
  while [ $# -gt 0 ]; do
    case "$1" in
      --config=*|--rootDir=*|--selectProjects=*|--projects=*) cfg+=("$1");;
      --config|-c|--rootDir|--selectProjects|--projects) cfg+=("$1" "${2:-}"); shift;;
    esac
    shift
  done
  [ "$CODE" -ne 0 ] && mapfile -t failing < <(_jt_failed "$JSONP")
  still=("${failing[@]}")
  # 2. Flaky rerun: when every failing suite is on the flaky list, rerun only those once, alone and in band.
  if [ ${#failing[@]} -gt 0 ] && flaky=$(td_flaky_list) && [ -n "$flaky" ]; then
    for s in "${failing[@]}"; do td_in_list "$s" "$flaky" || { flaky=""; break; }; done
    if [ -n "$flaky" ]; then
      rj="$DIR/rerun.json"; rjp="$rj"; command -v cygpath >/dev/null 2>&1 && rjp="$(cygpath -w "$rj")"
      _jt_run "$rj" "$DIR/rerun.log" --json --outputFile="$rjp" --runInBand "${cfg[@]}" --runTestsByPath "${failing[@]}"
      # Only a suite the rerun lists as passed counts as passed; a missing result file or a suite that did not run
      # counts as failed twice.
      [ -s "$rj" ] && mapfile -t passed < <(_jt_failed "$rjp" passed)
      still=()
      for s in "${failing[@]}"; do
        if printf '%s\n' "${passed[@]}" | grep -qxF -- "$s"; then
          _jt_tag "jt: flaky, passed on rerun: $s"
        else
          still+=("$s"); _jt_tag "jt: flaky, failed twice: $s"
        fi
      done
      [ ${#still[@]} -eq 0 ] && CODE=0
    fi
  fi
  # A run that left out proven files is not stored: the stored answer would outlive a store that was switched off since.
  if grep -q '^proven' "$DIR/proven.txt" 2>/dev/null; then _jt_store; else _jt_store "$CODE" "$DIR/summary.txt"; fi
  return 0
}
[ -n "${TD_TICKET:-}" ] && declare -F td_flaky_list >/dev/null && _jt_after "$@"
# A red file loses every note it has, whatever kind of run this was. A proven file that ran as a control and is red: the store
# cannot be trusted, so it goes off.
_jt_store_dir="${TEAM_TMP_DIR:-/tmp}/jt-proven"
if [ "$CODE" -ne 0 ] && [ -d "$_jt_store_dir" ]; then
  export TEAM_TMP_DIR; node "$JT_PROVEN" red "$JSONP" 2>/dev/null
  _a=""; [ -s "$DIR/proven.txt" ] && _a="$(_jt_failed "$JSONP" | while IFS= read -r _s; do tr '\\' '/' < "$DIR/proven.txt" | grep -E '^control' | grep -qF "/$_s" && echo "$_s"; done | tr '\n' ' ')"
  if [ -n "$_a" ]; then
    node "$JT_PROVEN" off "red on content it passed on: $_a" 2>/dev/null
    _jt_tag "jt: CONTROL RED: ${_a}passed before on exactly this content. Test files are no longer left out on this computer: find out why, then delete $_jt_store_dir/OFF"
  fi
fi
if [ -n "${JT_PROVEN_KEY:-}" ] && [ -z "$JT_HUNG$JT_STALLED$LATE$NOMATCH" ]; then
  node "$JT_PROVEN" store "$JT_PROVEN_KEY" "$JSONP" "${_jt_orig[@]}" 2>/dev/null
fi
_jt_note "$CODE"
exit "$CODE"
