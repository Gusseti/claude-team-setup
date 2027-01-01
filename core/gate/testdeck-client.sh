# testdeck-client.sh: bash client for the Slipway broker. Source it; do not run it.
# Functions only, safe to source under `set -u`. Every network call is bounded (connect timeout 1 s), so
# nothing hangs when the broker is down or dies mid-wait: td_acquire then returns 1 and the caller falls back
# to the file queue in slots.sh. Parsing and escaping use bash builtins only (no jq, few forks: every fork is
# slow in Git Bash on a loaded PC).
#
#   td_up                    0 when the broker answers on 127.0.0.1:${TESTDECK_PORT:-47123}
#   td_acquire [kind]        0 granted (exports TD_TICKET, TD_WORKERS, JT_WORKERS; starts heartbeats),
#                            1 broker unreachable or lost, 3 cancelled in the Slipway queue
#   td_started [log] [pid] [phase] [lane]
#                            updates the running ticket: the jest log (a glob, or this run's exact path), the Windows
#                            pid, and (Slipway 1.0) the phase ("lane-wait", "run") and the DB lane; "" keeps a value
#   td_release [exit code]   releases the ticket and stops the heartbeats; "requeue" = nothing ran, it asks again
#   td_status                prints the broker status as one line
# Environment: TESTDECK_PORT, TESTDECK_REQUESTER, TD_KIND, TD_COMMAND, TD_FIRST=1 (one of the quick
# checks of a landing, set by check-receipt.sh), TESTDECK_TEAM (who asks, so the jobs of one thread stay together; default the T3
# thread, else the Claude session). Slipway 1.0 job facts, sent when set (0.1.x ignores them): TD_LABEL (a short name for the
# window), TD_RDB=1 (needs a DB lane), TD_SUITES (suite count), TD_MAX_WORKERS (the most workers this job uses), TD_ELASTIC=1 (its
# worker count may change while it runs: testdeck-runner.js), TD_GPU=1 (uses the graphics card: gpu-turn.sh).

command -v team_nap >/dev/null 2>&1 || . "$(dirname "${BASH_SOURCE[0]}")/nap.sh"
_td_url() { printf 'http://127.0.0.1:%s' "${TESTDECK_PORT:-47123}"; }

# _td_post <path> <json> <max seconds>: prints the response body; non-zero when the broker cannot be reached.
_td_post() {
  curl -s --connect-timeout 1 --max-time "$3" -H 'Content-Type: application/json' \
    -X POST --data-binary "$2" "$(_td_url)$1" 2>/dev/null
}

# _td_ask <var> <path> <json> <max seconds>: the same POST by this shell itself, body in var: a waiting job then holds no
# curl and no subshell (measured 2026-12-22: 93 waiting jobs held 672 bash processes).
_td_ask() {
  local LC_ALL=C _fd _line _body="" _ok=""   # C: Content-Length counts bytes
  printf -v "$1" '%s' ""
  { exec {_fd}<>"/dev/tcp/127.0.0.1/${TESTDECK_PORT:-47123}"; } 2>/dev/null || return 1
  # A broker that closes the connection must not end this script.
  trap '' PIPE
  printf 'POST %s HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s' \
    "$2" "${#3}" "$3" 2>/dev/null >&"$_fd"
  trap - PIPE
  {
    while IFS= read -r -t "$4" -u "$_fd" _line; do [ "$_line" = $'\r' ] && { _ok=1; break; }; done
    [ -n "$_ok" ] && IFS= read -r -d '' -t "$4" -u "$_fd" _body
  } 2>/dev/null
  exec {_fd}>&-
  printf -v "$1" '%s' "$_body"
  [ -n "$_body" ]
}

# _td_get <var> <json> <key>: sets var to a flat string or integer field of the JSON, "" when missing.
_td_get() {
  local _re="\"$3\":\"([^\"]*)\"" _ren="\"$3\":(-?[0-9]+)"
  if [[ $2 =~ $_re ]] || [[ $2 =~ $_ren ]]; then
    printf -v "$1" '%s' "${BASH_REMATCH[1]}"
  else
    printf -v "$1" '%s' ""
  fi
}

# _td_esc <var> <text>: sets var to text as a JSON string body (backslashes and quotes escaped, control
# characters as spaces).
_td_esc() {
  local _s=$2 _bs='\' _q='"'
  _s=${_s//"$_bs"/"$_bs$_bs"}
  _s=${_s//"$_q"/"$_bs$_q"}
  _s=${_s//[$'\001'-$'\037']/ }
  printf -v "$1" '%s' "$_s"
}

# _td_cmdline <var>: this shell's command line with spaces for NULs (builtin read of /proc).
_td_cmdline() {
  local -a _a=()
  mapfile -d '' _a < "/proc/$$/cmdline" 2>/dev/null
  printf -v "$1" '%s' "${_a[*]}"
}

_td_kind() {
  if [ -n "${TD_KIND:-}" ]; then printf '%s' "$TD_KIND"; return; fi
  case "${0##*/}" in jt.sh|rdb-lock.sh) printf jest; return;; esac
  local cl
  _td_cmdline cl
  case " $cl " in
    *" next build"*|*cargo*) printf build;;
    *tsc*|*typecheck*) printf tsc;;
    *lint*|*eslint*) printf lint;;
    *) printf build;;
  esac
}

_td_requester() {
  if [ -n "${TESTDECK_REQUESTER:-}" ]; then printf '%s' "$TESTDECK_REQUESTER"; return; fi
  local top
  top=$(git rev-parse --show-toplevel 2>/dev/null)
  if [ -n "$top" ]; then printf '%s' "${top##*/}"; else printf '%s' "${PWD##*/}"; fi
}

# _td_log_glob <msys pid>: where a jt.sh run by that shell writes its jest log.
_td_log_glob() {
  local tmp="${TMPDIR:-/tmp}" sep=/
  if command -v cygpath >/dev/null 2>&1; then tmp=$(cygpath -w "$tmp"); sep='\'; fi
  printf '%s%sjt-%s-*%sjest.log' "$tmp" "$sep" "$1" "$sep"
}

# Reaps dead slot dirs with slots.sh's _slot_reap (when sourced by slots.sh). The broker counts every slot dir it
# did not create as busy, so a dead one would block queued clients until it is reaped.
_td_reap() {
  declare -F _slot_reap >/dev/null && [ -n "${SLOTDIR:-}" ] || return 0
  local d
  for d in "$SLOTDIR"/[0-9]* "$SLOTDIR/excl" "$SLOTDIR"/gpu/*; do _slot_reap "$d"; done
  return 0
}

td_up() {
  curl -s --connect-timeout 1 --max-time 2 "$(_td_url)/health" 2>/dev/null | grep -q '"app":"testdeck"'
}

td_acquire() {
  local kind="${1:-}" from=$SECONDS body full back resp st seen="" said=0 p eta why w="" lg=null lb cmd req tm tip told="" paths
  local cwd=$PWD tmp="${TMPDIR:-/tmp}" sep=/
  command -v curl >/dev/null 2>&1 || return 1
  [ -n "$kind" ] || kind=$(_td_kind)
  if command -v cygpath >/dev/null 2>&1; then
    paths=$(cygpath -w "$PWD" "$tmp")
    cwd=${paths%%$'\n'*}
    tmp=${paths#*$'\n'}
    sep='\'
  fi
  # Windows pid with the builtin read: an external `cat` may be rewritten by a hook in agent shells.
  { read -r w < "/proc/$$/winpid"; } 2>/dev/null
  if [ -n "${TD_COMMAND:-}" ]; then cmd=$TD_COMMAND; else _td_cmdline cmd; fi
  req=$(_td_requester)
  _td_esc tm "${TESTDECK_TEAM:-${T3CODE_THREAD_ID:-${CLAUDE_CODE_SESSION_ID:-}}}"
  _td_esc kind "$kind"
  _td_esc cwd "$cwd"
  _td_esc cmd "$cmd"
  _td_esc req "$req"
  if [ "$kind" = jest ]; then
    _td_esc lg "$tmp${sep}jt-$$-*${sep}jest.log"
    lg="\"$lg\""
  fi
  body="{\"kind\":\"$kind\",\"cwd\":\"$cwd\",\"command\":\"$cmd\",\"requester\":\"$req\",\"team\":\"$tm\",\"shell_pid\":$$,\"win_pid\":${w:-null},\"log_glob\":$lg"
  # RAM requeue (docs/PHASE2.md): TD_REQUEUE_OK=1 = this caller can rerun its command; TD_REQUEUE_OF = the ticket
  # this request replaces (it goes to the queue head).
  [ -n "${TD_REQUEUE_OK:-}" ] && body+=",\"requeue_ok\":true"
  case "${TD_REQUEUE_OF:-}" in ''|*[!0-9]*) ;; *) body+=",\"requeue_of\":$TD_REQUEUE_OF";; esac
  # Slipway 1.0 job facts (T5): the window shows the label, a DB-lane job gets its lane warmed while it queues, and
  # the admission reserves cores for no more workers than the job will use.
  if [ -n "${TD_LABEL:-}" ]; then _td_esc lb "$TD_LABEL"; body+=",\"label\":\"$lb\""; fi
  [ -n "${TD_FIRST:-}" ] && body+=",\"first\":true"
  [ -n "${TD_RDB:-}" ] && body+=",\"rdb\":true"
  [ -n "${TD_ELASTIC:-}" ] && body+=",\"elastic\":true"
  [ "${TD_GPU:-}" = 1 ] && body+=",\"gpu\":true"
  case "${TD_SUITES:-}" in ''|*[!0-9]*) ;; *) body+=",\"suites\":$TD_SUITES";; esac
  case "${TD_MAX_WORKERS:-}" in ''|*[!0-9]*|0) ;; *) body+=",\"max_workers\":$TD_MAX_WORKERS";; esac
  body+="}"
  full="$body"
  TD_TICKET=""
  while :; do
    # Before the first request and every re-poll, so dead dirs cannot keep a queued request waiting.
    _td_reap
    _td_ask resp /acquire "$body" 30
    _td_get st "$resp" status
    case "$st" in
      granted)
        _td_get TD_TICKET "$resp" ticket
        _td_get TD_WORKERS "$resp" workers
        JT_WORKERS=$TD_WORKERS
        export TD_TICKET TD_WORKERS JT_WORKERS
        _td_hb_start
        return 0;;
      waiting)
        _td_get TD_TICKET "$resp" ticket
        _td_get p "$resp" position
        _td_get eta "$resp" eta_secs
        _td_get why "$resp" why
        # Slipway 1.0 says why the job waits; 0.1.x sends an estimate instead. A new position always prints, a new
        # reason at the same position at most every 2 minutes, so a long wait stays a few lines.
        if [ "$p" != "${seen%%|*}" ] || { [ "$why" != "${seen#*|}" ] && [ $((SECONDS - said)) -ge 120 ]; }; then
          if [ -n "$why" ]; then echo "queue: waiting in Slipway, position $p: $why" >&2
          else echo "queue: waiting in Slipway, position $p${eta:+, about $eta s}" >&2; fi
          seen="$p|$why"; said=$SECONDS
        fi
        _td_get tip "$resp" tip
        [ -n "$tip" ] && [ -z "$told" ] && { echo "queue: $tip" >&2; told=1; }
        body="{\"ticket\":${TD_TICKET:-0}}";;
      cancelled)
        TD_TICKET=""
        echo "slipway: request cancelled in the Slipway queue" >&2
        return 3;;
      *)
        # A new version is installed by closing Slipway and starting it again: a waiting run asks again for 60 s and lines
        # up anew. Before, every waiting run went to the file queue and they all ran outside Slipway.
        if [ -n "$TD_TICKET" ]; then
          TD_TICKET=""; back=$SECONDS
          until td_up; do
            [ $((SECONDS - back)) -ge 60 ] && { echo "slipway: lost the broker while waiting; using the file queue" >&2; return 1; }
            team_nap 2
          done
          echo "slipway: it was restarted while this run waited; lining up again at its old place" >&2
          body="${full%\}},\"waited_secs\":$((SECONDS - from))}"
          continue
        fi
        TD_TICKET=""
        return 1;;
    esac
  done
}

# Heartbeat every 5 s (the broker releases a ticket with a dead Windows pid after 12 s without one) in a
# background subshell until this shell is gone or the broker forgets the ticket.
# All output goes to /dev/null so it never holds a caller's pipe open.
_td_hb_start() {
  local t="$TD_TICKET" parent=$$ b code fd
  (
    while kill -0 "$parent" 2>/dev/null; do
      team_nap 5
      # Through bash itself: `sleep` and `curl` for every job, every 5 s, took about 0.1 core per job.
      code=""; b="{\"ticket\":$t}"
      if exec {fd}<>"/dev/tcp/127.0.0.1/${TESTDECK_PORT:-47123}"; then
        printf 'POST /heartbeat HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s' "${#b}" "$b" >&"$fd"
        IFS=' ' read -r -t 3 -u "$fd" _ code _
        exec {fd}>&-
      fi
      [ "$code" = 404 ] && break
    done
  ) >/dev/null 2>&1 </dev/null &
  TD_HB_PID=$!
}

td_started() {
  [ -n "${TD_TICKET:-}" ] || return 1
  local lg=null lp=null pid=null ph=null ln=null
  if [ -n "${1:-}" ]; then
    _td_esc lg "$1"; lg="\"$lg\""
    # A path without a wildcard is this run's exact log: Slipway 1.0 reads log_path, 0.1.x the glob (it matches itself).
    case "$1" in *[*?]*) ;; *) lp=$lg;; esac
  fi
  case "${2:-}" in ''|*[!0-9]*) ;; *) pid=$2;; esac
  # The broker takes a short plain word (letters, digits, dashes) for the phase and the lane.
  [ -n "${3:-}" ] && ph="\"${3//[!A-Za-z0-9-]/}\""
  [ -n "${4:-}" ] && ln="\"${4//[!A-Za-z0-9-]/}\""
  _td_post /started "{\"ticket\":$TD_TICKET,\"pid\":$pid,\"log_glob\":$lg,\"log_path\":$lp,\"phase\":$ph,\"lane\":$ln}" 3 >/dev/null
}

td_release() {
  local code="${1:-0}" more=""
  [ "$code" != requeue ] || more=',"requeue":true'
  case "$code" in ''|*[!0-9-]*) code=null;; esac
  if [ -n "${TD_HB_PID:-}" ]; then kill "$TD_HB_PID" 2>/dev/null; TD_HB_PID=""; fi
  [ -n "${TD_TICKET:-}" ] || return 0
  _td_post /release "{\"ticket\":$TD_TICKET,\"exit_code\":$code$more}" 3 >/dev/null
  TD_TICKET=""
  return 0
}

td_status() {
  local r line
  r=$(curl -s --connect-timeout 1 --max-time 3 "$(_td_url)/status" 2>/dev/null)
  if [ -z "$r" ]; then echo "slipway: not running"; return 1; fi
  _td_get line "$r" line
  printf '%s\n' "$line"
}

# ---- Phase 2 helpers for jt.sh. The broker answers these in plain text (first line = status word); each prints
# the answer and fails (prints nothing) when the broker cannot be reached or is an older build without the route.

# _td_text <path> [json] [max seconds]: GET without json, else POST.
_td_text() {
  if [ -n "${2:-}" ]; then
    curl -sf --connect-timeout 1 --max-time "${3:-3}" -H 'Content-Type: application/json' \
      -X POST --data-binary "$2" "$(_td_url)$1" 2>/dev/null
  else
    curl -sf --connect-timeout 1 --max-time "${3:-3}" "$(_td_url)$1" 2>/dev/null
  fi
}

# _td_esc_nl <var> <text>: like _td_esc, but keeps newlines and tabs as JSON escapes (multi-line summaries).
_td_esc_nl() {
  local _s=$2 _bs='\' _q='"'
  _s=${_s//"$_bs"/"$_bs$_bs"}
  _s=${_s//"$_q"/"$_bs$_q"}
  _s=${_s//$'\r'/}
  _s=${_s//$'\n'/"${_bs}n"}
  _s=${_s//$'\t'/"${_bs}t"}
  _s=${_s//[$'\001'-$'\037']/ }
  printf -v "$1" '%s' "$_s"
}

# td_cache_key <jt.sh args...>: the result-cache key for a jt.sh run in $PWD: its arguments, cwd, HEAD, the
# environment variables that change what a run does (TEST_*, CUSTOM_*, REAL_DB_*, RDB_*, CI, NODE_*, JEST_*;
# sorted), every variable a file of the repo reads as process.env.NAME (a project's own switch changes a run too,
# learn B654; PATH and SystemRoot are left out), and a hash of `git diff HEAD` plus every untracked file of the repo (names and contents), both from the
# top level: suites in tests/ import server/src. What is installed counts too, always: npm's list and the Prisma schema in the
# node_modules of the top level and its folders, so a pass from before `slipway packages --renew` is not a pass after it (each is
# hashed by the sha1sum that runs anyway and adds 12 digits to the key: a process more costs 0.2 s on Windows).
# JT_WORKERS is left out: the worker count changes timing, not results. Two optional machine keys, both
# off until a project names them (owner 2026-12-06, learn G37; a key can only add cache misses, never a stale pass): TEAM_JT_CACHE_ENV, extended-regex alternatives for more variable names (a project's seed
# variables for a randomised or replay run), and TEAM_JT_CACHE_PATHS, space-separated paths below the top level whose files are
# hashed with their names although git ignores them (a compiled folder, a generated client, a linked folder the tests read).
# Fails outside a git work tree or when a git call fails (a failed call must not hash as a clean tree).
td_cache_key() {
  local head top files names envs sum tree xp xh="" f n=40 inst=() kept ok=""
  head=$(git rev-parse HEAD 2>/dev/null) || return 1
  top=$(git rev-parse --show-toplevel 2>/dev/null) || return 1
  files=$(git -C "$top" -c core.quotePath=false ls-files --others --exclude-standard 2>/dev/null) || return 1
  # The content of the tree: every tracked change and every untracked file.
  tree=$(set -o pipefail; {
    git -C "$top" diff HEAD --binary 2>/dev/null || exit 1
    printf '%s\n' "$files"
    if [ -n "$files" ]; then printf '%s\n' "$files" | git -C "$top" hash-object --stdin-paths 2>/dev/null || exit 1; fi
  } | sha1sum) || return 1
  # The names are searched once for this content (HEAD and the tree above): the search and its filters cost 0.7 s.
  kept="${TEAM_TMP_DIR:-${TMPDIR:-/tmp}}/td-env-names"; f="$kept/$head-${tree%% *}"
  { IFS= read -r names; IFS= read -r ok; } 2>/dev/null < "$f"
  if [ "$ok" != ok ]; then
    # git grep exits 1 for no match; any other failure must not drop the names from the key.
    names=$(git -C "$top" grep --untracked -IohE "process\.env(\.|\[[\"'])[A-Za-z_][A-Za-z0-9_]*" 2>/dev/null) || [ $? = 1 ] || return 1
    names=$(printf '%s\n' "$names" | sed -E 's/^process\.env(\.|\[.)//' | grep -vxE 'PATH|SystemRoot' | LC_ALL=C sort -u | paste -sd'|' -)
    { [ -d "$kept" ] || mkdir -p "$kept"; } 2>/dev/null && { printf '%s\n' "$names" ok > "$f"; } 2>/dev/null
    find "$kept" -type f -mtime +2 -delete >/dev/null 2>&1 </dev/null &
  fi
  envs=$(env | grep -E "^(TEST_[A-Za-z0-9_]*|CUSTOM_[A-Za-z0-9_]*|REAL_DB_[A-Za-z0-9_]*|RDB_[A-Za-z0-9_]*|CI|NODE_[A-Za-z0-9_]*|JEST_[A-Za-z0-9_]*${names:+|$names}${TEAM_JT_CACHE_ENV:+|$TEAM_JT_CACHE_ENV})=" | LC_ALL=C sort)
  # A worktree with its own Prisma client has links into the shared install and a copy of npm's list, which stays as it was: no key.
  for f in "$top"{,/*}/node_modules/.own-prisma-client; do [ ! -e "$f" ] || return 1; done
  for f in "$top"/node_modules/.package-lock.json "$top"/*/node_modules/{.package-lock.json,.prisma/client/schema.prisma}; do
    [ -r "$f" ] && inst+=("$f")
  done
  if [ -n "${TEAM_JT_CACHE_PATHS:-}" ]; then
    xh=$(set -f; for xp in $TEAM_JT_CACHE_PATHS; do
      if [ -e "$top/$xp" ]; then
        xl=$(find "$top/$xp" -type f 2>/dev/null | LC_ALL=C sort | head -20000); printf '%s\n' "$xp" "$xl"
        [ -z "$xl" ] || printf '%s\n' "$xl" | git -C "$top" hash-object --stdin-paths 2>/dev/null
      else printf 'missing:%s\n' "$xp"; fi
    done | sha1sum) || return 1
  fi
  sum=$(set -o pipefail; {
    printf '%s\n' "$*" "$PWD" "$head" "$envs"
    [ -z "$xh" ] || printf '%s\n' "extra:$xh"
    printf '%s\n' "${inst[@]}" "tree:${tree%% *}"
  } | sha1sum - "${inst[@]}") || return 1
  while read -r f _; do printf '%s' "${f:0:n}"; n=12; done <<< "$sum"
}

# td_cache_lookup <key>: hit/running/miss/off (see src/cache.rs); a miss makes this shell the key's owner.
td_cache_lookup() {
  local w=""
  { read -r w < "/proc/$$/winpid"; } 2>/dev/null
  _td_text /cache/lookup "{\"key\":\"$1\",\"win_pid\":${w:-null}}"
}

# td_cache_wait <key>: long-polls for the result of the identical run in progress: hit/running/gone.
td_cache_wait() { _td_text /cache/wait "{\"key\":\"$1\"}" 30; }

# td_cache_store <key> [exit code] [summary file]: stores the result (the broker skips results it never caches);
# with only the key it gives up the claim, so joined runs start their own run.
td_cache_store() {
  local s=""
  if [ -n "${2:-}" ] && [ -r "${3:-}" ]; then
    _td_esc_nl s "$(<"$3")"
    _td_text /cache/store "{\"key\":\"$1\",\"exit_code\":$2,\"summary\":\"$s\n\"}" >/dev/null
  else
    _td_text /cache/store "{\"key\":\"$1\"}" >/dev/null
  fi
}

# td_requeue_pending: 0 when the broker stopped this ticket's run for low RAM and wants it rerun (one heartbeat,
# answer {"status":"requeue"}).
td_requeue_pending() {
  [ -n "${TD_TICKET:-}" ] || return 1
  local r
  r=$(_td_post /heartbeat "{\"ticket\":$TD_TICKET}" 3) || return 1
  [[ $r == *'"status":"requeue"'* ]]
}

# td_failed_first:the failing suites of the last jest job of this requester in this cwd (history), one absolute
# path per line. The cwd and requester are those td_acquire sends, so they match the history rows.
td_failed_first() {
  local cwd=$PWD req
  command -v cygpath >/dev/null 2>&1 && cwd=$(cygpath -w "$PWD")
  req=$(_td_requester)
  _td_esc cwd "$cwd"
  _td_esc req "$req"
  _td_text /failed_first "{\"requester\":\"$req\",\"cwd\":\"$cwd\"}"
}

# td_flaky_list: the flaky_suites list, one path fragment per line.
td_flaky_list() { _td_text /flaky; }

# td_in_list <suite> <list>: 0 when a non-empty, non-comment line of the list is a substring of the suite path
# (backslashes compared as slashes).
td_in_list() {
  local e
  while IFS= read -r e; do
    e=${e%$'\r'}
    e=${e//\\//}
    case "$e" in ''|'#'*) continue;; esac
    [[ ${1//\\//} == *"$e"* ]] && return 0
  done <<<"$2"
  return 1
}

# ---- The steps of one command, for the Jobs page and `slipway status` only (POST /plan): a listed step takes no turn,
# holds nobody back and does not change the queue. The app drops the list when this process ends. Every failure is
# ignored: an older app, or none, changes nothing for the command.
#   td_plan_add <name> [<command>] [1]   one step; without a name the app names it by the command; 1 = beside the one before
#   td_plan_send <title>                 the whole list, at the start of the command
#   td_plan_step <index> run|passed|failed
td_plan_add() {
  local n c w=false
  _td_esc n "$1"; _td_esc c "${2:-}"
  [ "${3:-}" = 1 ] && w=true
  TD_PLAN_STEPS="${TD_PLAN_STEPS:+$TD_PLAN_STEPS,}{\"name\":\"$n\",\"command\":\"$c\",\"with\":$w}"
}

td_plan_send() {
  local t tm f
  TD_PLAN_PID=""
  command -v curl >/dev/null 2>&1 || return 0
  # Windows pid with the builtin read, as in td_acquire.
  { read -r TD_PLAN_PID < "/proc/$$/winpid"; } 2>/dev/null
  [ -n "$TD_PLAN_PID" ] || TD_PLAN_PID=$$
  _td_esc t "$1"; _td_esc tm "${TESTDECK_TEAM:-${T3CODE_THREAD_ID:-${CLAUDE_CODE_SESSION_ID:-}}}"; _td_esc f "$(_td_requester)"
  # No answer at all: no app, so the steps are not told either.
  _td_post /plan "{\"win_pid\":$TD_PLAN_PID,\"title\":\"$t\",\"team\":\"$tm\",\"folder\":\"$f\",\"steps\":[${TD_PLAN_STEPS:-}]}" 2 >/dev/null 2>&1 || TD_PLAN_PID=""
  TD_PLAN_STEPS=""
  return 0
}

td_plan_step() {
  [ -n "${TD_PLAN_PID:-}" ] && [ -n "$1" ] || return 0
  _td_post /plan "{\"win_pid\":$TD_PLAN_PID,\"step\":$1,\"state\":\"$2\"}" 2 >/dev/null 2>&1 || true
}
