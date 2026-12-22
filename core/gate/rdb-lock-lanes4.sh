#!/usr/bin/env bash
# rdb-lock-lanes4.sh - run a command while holding a machine-wide real-DB test lock, four lanes.
# Called by rdb-lock.sh (a forwarder; install.sh puts both in ~/.claude/gate/). Usage: bash ~/.claude/gate/rdb-lock.sh <command> [args...]
# Example: bash ~/.claude/gate/rdb-lock.sh npx jest --selectProjects server-real-db path/to/file.test.ts
#
# Only one real-database jest run may use ONE local test MySQL at a time: parallel runs on the same server make the
# harness reaper drop other runs' databases and fail on CPU load. There are four independent lanes, each with its own
# throwaway MySQL (version RDB_LANE_VERSION) and Redis. Lanes A to D and their <mysql>:<redis> ports are TEAM_RDB_LANES in team-setup.env
# (example: 3308:6380 3309:6381 3310:6382 3311:6383); TEAM_RDB_START_DB / TEAM_RDB_START_REDIS start lane A.
# A run takes the first free lane (A, B, C, D) whose MySQL and Redis answer, else waits. Lane A is the fallback: it is
# eligible without a check, except when its MySQL port is closed while another configured lane answers.
# On lanes B-D the script sets TEST_DATABASE_URL (the caller's URL with the lane A port <lane A MySQL port> replaced, database name and
# query string kept; default mysql://root@127.0.0.1:<port>/$TEAM_RDB_DB_NAME) and TEST_REDIS_URL for the command. Callers keep
# passing the lane A URLs. RDB_LANES=N limits the lanes to the first N (1 = lane A only). RDB_FORCE_LANE=C pins a lane.
# Process ids are always paired with the process start time (/proc/<pid>/stat), so a reused pid does not look like the owner.
# Each lane lock is a directory (mkdir is atomic, Git Bash included) with files pid (this wrapper), child (the workload),
# since, cmd. A lock is stale only when the wrapper AND the workload are both gone (a long run keeps its lane however old
# it is; a workload that outlives its wrapper still holds the lane). A stale lock is taken over under a guard directory so
# two waiters never take over the same dead lock. A lock directory that never got a pid file is stale after 30 s.
# Lanes B-D also need their MySQL to answer with a version starting RDB_LANE_VERSION (default 9.7, the production version, owner 2026-11-27; it was 8.4): port 3309 is also the
# 9.7 experiment server in docs/DATABASE-VERSIONS.md, which must not be taken for lane B. If TEST_DATABASE_URL is set it
# must point at 127.0.0.1:<lane A MySQL port> (the lane A URL) or the run is refused with exit 2 on lanes B-D.
# A forced lane B-D skips the availability check (used by tests) and prints a warning when its servers do not answer.
# Lane A also sets TEST_DATABASE_URL (caller value kept when it is a loopback MySQL URL, else mysql://root@127.0.0.1:<lane A MySQL port>/$TEAM_RDB_DB_NAME)
# and TEST_REDIS_URL (default redis://127.0.0.1:<lane A Redis port>); an unusable value is refused with exit 2.
# For a jest run the output is also copied to <lock>/output; a run that exits 0 but prints no "Tests:" line, or whose
# tests were all skipped (unless RDB_ALLOW_SKIPPED=1), exits 3 with a message. A failing child keeps its own exit code.
# Waiting gives up after RDB_LOCK_WAIT_MIN minutes. The workload runs as a child; INT/TERM/HUP are forwarded to it and its
# exit code is returned.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
team_need TEAM_RDB_LANES
ROOT="${RDB_LOCK_ROOT:-$HOME/.claude/gate}"
WAIT_MIN="${RDB_LOCK_WAIT_MIN:-45}"
LANE_VERSION="${RDB_LANE_VERSION:-9.7}"
LANES="${RDB_LANES:-4}"
FORCE="${RDB_FORCE_LANE:-}"
# On demand (owner 2026-11-27, lanes-idle.sh): with TEAM_RDB_LANE_SCRIPTS set, a run that finds no free lane that answers
# starts the first free lane that is down, and every run records its use so idle lanes are shut down after a while.
ONDEMAND="${TEAM_RDB_LANE_SCRIPTS:+1}"
LANES_IDLE="$(dirname "${BASH_SOURCE[0]}")/lanes-idle.sh"
# Testdeck 1.0 (T6): a run under a Testdeck ticket (TD_TICKET from the caller's slot_take) tells the broker its phase
# ("lane-wait" while it waits for or starts a lane, so the stall guard leaves it alone; "run" once it holds one) and its
# lane, and writes the ticket into the lane lock, so the DB lanes page can name the job. 0.1.x ignores both.
TD_CLIENT="$(dirname "${BASH_SOURCE[0]}")/testdeck-client.sh"
td_phase() {
  [ -n "${TD_TICKET:-}" ] && [ -z "${TESTDECK_DISABLE:-}" ] && [ -r "$TD_CLIENT" ] || return 0
  declare -F td_started >/dev/null || . "$TD_CLIENT"
  td_started "" "" "$1" "${2:-}"
}

NAMES=(A B C D)
LOCKS=("${RDB_LOCK_DIR:-$ROOT/.rdb-lock}" "$ROOT/.rdb-lock-b" "$ROOT/.rdb-lock-c" "$ROOT/.rdb-lock-d")
MPORTS=("${TEAM_RDB_MPORTS[@]}")
RPORTS=("${TEAM_RDB_RPORTS[@]}")
if [ "${#MPORTS[@]}" -ne 4 ] || [ "${#RPORTS[@]}" -ne 4 ]; then echo "rdb-lock: TEAM_RDB_LANES must list four <mysql>:<redis> port pairs" >&2; exit 2; fi

if [ "$#" -eq 0 ]; then
  echo "usage: rdb-lock.sh <command> [args...]" >&2
  exit 2
fi

# mysql_greeting_ok <port>: the MySQL handshake greeting carries the server version; accept only RDB_LANE_VERSION.x.
mysql_greeting_ok() {
  local g
  g=$( ( exec 3<>"/dev/tcp/127.0.0.1/$1" || exit 1; timeout 3 head -c 40 <&3 ) 2>/dev/null | tr -c '[:print:]' ' ')
  case "$g" in *" $LANE_VERSION."*) return 0 ;; *) return 1 ;; esac
}

# lane_answers <index 1-3>: both servers of the lane answer, and its MySQL is the lane's RDB_LANE_VERSION server.
lane_answers() { team_redis_ok "${RPORTS[$1]}" && mysql_greeting_ok "${MPORTS[$1]}"; }

# lane_up <index>: lanes B-D need both servers to answer, and the MySQL must be the lane's RDB_LANE_VERSION server. Lane A is the
# fallback and stays eligible when nothing else answers (the original behaviour, and what a forced lane A gets), but a
# run does not take a lane A whose MySQL port is closed while another configured lane answers: it did, and failed with
# ECONNREFUSED until RDB_FORCE_LANE=B was set.
lane_up() {
  local i="$1" j
  [ "$i" -ge "$LANES" ] && return 1
  if [ "$i" -eq 0 ]; then
    [ "$FORCE" = A ] && return 0
    (echo > "/dev/tcp/127.0.0.1/${MPORTS[0]}") 2>/dev/null && return 0
    [ -n "$ONDEMAND" ] && return 1   # on demand, a lane A that is down is started below instead of taken as it is
    for j in 1 2 3; do [ "$j" -lt "$LANES" ] && lane_answers "$j" && return 1; done
    return 0
  fi
  lane_answers "$i"
}

# pid_id <pid>: start time of a process (field 22 of /proc/<pid>/stat), empty when the process does not exist.
# A pid is only trusted together with its start time, so a reused pid (Windows recycles them fast) is not taken for the owner.
pid_id() {
  local st=""
  { read -r st < "/proc/$1/stat"; } 2>/dev/null
  [ -n "$st" ] || return 0
  st=${st##*) }
  set -- $st
  echo "${20:-}"
}

# alive <pid> <recorded-id>: 0 when that very process still runs (same pid and, when an id was recorded, same start time).
alive() {
  local cur
  [ -n "$1" ] || return 1
  kill -0 "$1" 2>/dev/null || return 1
  [ -n "${2:-}" ] || return 0
  cur=$(pid_id "$1")
  [ -z "$cur" ] || [ "$cur" = "$2" ]
}

# held <dir>: 0 when a process with the pid of the lock's wrapper or workload runs. Shell builtins only: the full look (is_stale, the
# ports of every lane) starts about 60 programs, half a core for a waiting run that does it every 5 s. A reused pid passes here,
# so the loop takes the full look in its first round and once a minute.
held() {
  local f p
  for f in pid child; do
    p=""; { read -r p < "$1/$f"; } 2>/dev/null
    [ -n "$p" ] && kill -0 "$p" 2>/dev/null && return 0
  done
  return 1
}

# is_stale <dir>: 0 when the lock is abandoned: wrapper and workload both dead, or never got a pid file (30 s).
is_stale() {
  local lock="$1" owner child age
  owner=$(cat "$lock/pid" 2>/dev/null || echo "")
  child=$(cat "$lock/child" 2>/dev/null || echo "")
  if [ -n "$owner" ]; then
    alive "$owner" "$(cat "$lock/pidid" 2>/dev/null)" && return 1
    if [ -n "$child" ] && alive "$child" "$(cat "$lock/childid" 2>/dev/null)"; then return 1; fi
    return 0
  fi
  if [ -d "$lock" ]; then
    age=$(( $(date +%s) - $(stat -c %Y "$lock" 2>/dev/null || date +%s) ))
    [ "$age" -gt 30 ] && return 0
  fi
  return 1
}

# try_lock <dir>: returns 0 when the lock was taken.
try_lock() {
  local lock="$1" guard="$ROOT/.rdb-takeover" owner
  if mkdir "$lock" 2>/dev/null; then return 0; fi
  is_stale "$lock" || return 1
  if ! mkdir "$guard" 2>/dev/null; then
    # The guard names its owner (pid + start time). It is removed only when that owner is dead, or when it never
    # got an owner file and is older than 60 s; otherwise someone else is taking over: try again later.
    local gpid gage
    gpid=$(cat "$guard/pid" 2>/dev/null || echo "")
    if [ -n "$gpid" ]; then
      alive "$gpid" "$(cat "$guard/pidid" 2>/dev/null)" || rm -rf "$guard"
    else
      gage=$(( $(date +%s) - $(stat -c %Y "$guard" 2>/dev/null || date +%s) ))
      [ "$gage" -gt 60 ] && rm -rf "$guard"
    fi
    return 1
  fi
  echo "$$" > "$guard/pid"; pid_id "$$" > "$guard/pidid"
  if is_stale "$lock"; then
    owner=$(cat "$lock/pid" 2>/dev/null || echo "")
    echo "rdb-lock: taking over stale lock $lock (owner pid '${owner:-none}')" >&2
    rm -rf "$lock"
    if mkdir "$lock" 2>/dev/null; then rm -rf "$guard"; return 0; fi
  fi
  rm -rf "$guard"
  return 1
}

# mysql_port_open <port>: something accepts connections there.
mysql_port_open() { (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# A forced lane B-D skips the "servers must answer" check (tests pin a lane without servers), but never runs on a
# server that answers with the wrong version (3309 is also the 9.7 experiment server).
if [ -n "$FORCE" ]; then
  for i in 1 2 3; do
    if [ "${NAMES[$i]}" = "$FORCE" ] && mysql_port_open "${MPORTS[$i]}" && ! mysql_greeting_ok "${MPORTS[$i]}"; then
      echo "rdb-lock: refusing: forced lane $FORCE port ${MPORTS[$i]} answers, but not as MySQL $LANE_VERSION" >&2
      exit 2
    fi
  done
fi

start=$(date +%s)
announced=0
forced_warned=0
LOCK=""
LANE=""
LANE_I=0
round=0
while :; do
  for i in 0 1 2 3; do
    if [ -n "$FORCE" ] && [ "${NAMES[$i]}" != "$FORCE" ]; then continue; fi
    [ $((round % 12)) -ne 0 ] && held "${LOCKS[$i]}" && continue
    if lane_up "$i" || { [ -n "$FORCE" ] && [ "$i" -gt 0 ]; }; then
      if [ -n "$FORCE" ] && [ "$i" -gt 0 ] && ! lane_up "$i" && [ "$forced_warned" -eq 0 ]; then
        echo "rdb-lock: warning: forced lane $FORCE servers do not answer (or RDB_LANES excludes it); running anyway" >&2
        forced_warned=1
      fi
      if try_lock "${LOCKS[$i]}"; then LOCK="${LOCKS[$i]}"; LANE="${NAMES[$i]}"; LANE_I=$i; break 2; fi
    fi
  done
  if [ -n "$ONDEMAND" ] && [ -z "$FORCE" ]; then
    for i in 0 1 2 3; do
      [ "$i" -lt "$LANES" ] || continue
      [ $((round % 12)) -ne 0 ] && held "${LOCKS[$i]}" && continue
      # A lane whose MySQL answers is skipped, unless its Redis does not answer and can be started (learn B480).
      mysql_port_open "${MPORTS[$i]}" && { [ -z "${TEAM_RDB_LANE_REDIS_SCRIPTS:-}" ] || team_redis_ok "${RPORTS[$i]}"; } && continue
      try_lock "${LOCKS[$i]}" || continue
      echo "$$" > "${LOCKS[$i]}/pid"; pid_id "$$" > "${LOCKS[$i]}/pidid"   # owned while the server starts (no 30 s stale rule)
      if mysql_port_open "${MPORTS[$i]}"; then echo "rdb-lock: the Redis of lane ${NAMES[$i]} (:${RPORTS[$i]}) does not answer; starting it for this run" >&2
      else echo "rdb-lock: lane ${NAMES[$i]} (MySQL :${MPORTS[$i]}) is stopped; starting it for this run" >&2; fi
      td_phase lane-wait "${NAMES[$i]}"
      if LANES_LOCK_HELD=1 bash "$LANES_IDLE" start "$i"; then LOCK="${LOCKS[$i]}"; LANE="${NAMES[$i]}"; LANE_I=$i; break 2; fi
      rm -rf "${LOCKS[$i]}"
    done
  fi
  if [ "$announced" -eq 0 ]; then
    td_phase lane-wait
    echo "rdb-lock: waiting for a free lane (A pid $(cat "${LOCKS[0]}/pid" 2>/dev/null): $(cat "${LOCKS[0]}/cmd" 2>/dev/null))" >&2
    # learn G48: a configured lane whose servers do not answer is skipped without a word otherwise (after a reboot only
    # lane A ran for 34 hours and every run shared it). One line per waiting run names those lanes.
    down=""
    if [ -z "$FORCE" ]; then
      for i in 1 2 3; do
        [ "$i" -lt "$LANES" ] && ! lane_up "$i" && down="$down${down:+, }lane ${NAMES[$i]} (MySQL :${MPORTS[$i]}, Redis :${RPORTS[$i]})"
      done
    fi
    [ -n "$down" ] && echo "rdb-lock: not in use, its MySQL $LANE_VERSION or its Redis does not answer: $down. Start it and waiting runs take it." >&2
    announced=1
  fi
  printf -v now '%(%s)T' -1
  if [ $(( now - start )) -gt $(( WAIT_MIN * 60 )) ]; then
    echo "rdb-lock: gave up after ${WAIT_MIN} min; lane A held by pid $(cat "${LOCKS[0]}/pid" 2>/dev/null) ($(cat "${LOCKS[0]}/cmd" 2>/dev/null))" >&2
    exit 75
  fi
  round=$((round + 1))
  team_nap 5
done
team_nap_end

# learn R194: a forced lane (the gate pins lane A) that the idle stop shut down is started on demand, under its lock;
# the gate failed with "local test MySQL is not running" instead.
if [ -n "$ONDEMAND" ] && [ -n "$FORCE" ] && ! mysql_port_open "${MPORTS[$LANE_I]}"; then
  echo "$$" > "$LOCK/pid"; pid_id "$$" > "$LOCK/pidid"
  echo "rdb-lock: forced lane $LANE (MySQL :${MPORTS[$LANE_I]}) is stopped; starting it for this run" >&2
  td_phase lane-wait "$LANE"
  LANES_LOCK_HELD=1 bash "$LANES_IDLE" start "$LANE_I" || { echo "rdb-lock: could not start forced lane $LANE" >&2; rm -rf "$LOCK"; exit 2; }
fi
# learn B480, B486: a lane whose MySQL answers while its Redis does not gave false reds (30 in one run). The run starts that
# Redis when TEAM_RDB_LANE_REDIS_SCRIPTS names a script, and otherwise says so in one line before the run.
if ! team_redis_ok "${RPORTS[$LANE_I]}"; then
  [ -n "${TEAM_RDB_LANE_REDIS_SCRIPTS:-}" ] && LANES_LOCK_HELD=1 bash "$LANES_IDLE" start "$LANE_I" >/dev/null 2>&1
  team_redis_ok "${RPORTS[$LANE_I]}" || echo "rdb-lock: warning: the Redis of lane $LANE (:${RPORTS[$LANE_I]}) does not answer PING; suites that use Redis will fail" >&2
fi
# learn R178: lane A is the fallback when no lane answers; say so in one line instead of a run of connection errors.
if [ "${LANE_I:-}" = 0 ] && [ -z "${FORCE:-}" ] && ! (echo > "/dev/tcp/127.0.0.1/${MPORTS[0]}") 2>/dev/null; then
  echo "rdb-lock: no test lane answers (lane A MySQL :${MPORTS[0]} is down too); the run goes on, its database tests will fail to connect. Start the lanes outside the agent session (config/test-lanes/README.md of the setup repository, Start the lanes)." >&2
fi
echo "$$" > "$LOCK/pid"
pid_id "$$" > "$LOCK/pidid"
date +%s > "$LOCK/since"
printf '%s ' "$PWD:" "$@" > "$LOCK/cmd"
case "${TD_TICKET:-}" in ''|*[!0-9]*) ;; *) echo "$TD_TICKET" > "$LOCK/ticket" ;; esac
td_phase run "$LANE"

child=""

# tree_pids <pid>: the pid and all its descendants (children first), via ps -e (PID and PPID columns; pgrep is not in Git Bash).
tree_pids() {
  local c
  for c in $(ps -e 2>/dev/null | awk -v pp="$1" '$2==pp {print $1}'); do tree_pids "$c"; done
  echo "$1"
}
# kill_tree <signal>: signal the workload and every descendant (a signal to the top process alone leaves them running).
kill_tree() {
  local p
  [ -n "$child" ] || return 0
  local pids; pids=$(tree_pids "$child")
  TREE="${TREE:-} $pids"   # remembered: once the top process is gone its descendants cannot be found again
  for p in $pids; do kill "-$1" "$p" 2>/dev/null; done
}
cleanup() {
  # remove the lock only while it is still ours (a successor may have taken over after we were declared stale)
  if [ "$(cat "$LOCK/pid" 2>/dev/null)" = "$$" ] && [ "$(cat "$LOCK/pidid" 2>/dev/null)" = "$(pid_id "$$")" ]; then rm -rf "$LOCK"; fi
  if [ -n "$ONDEMAND" ] && [ -n "$LOCK" ]; then bash "$LANES_IDLE" used "$LANE_I"; bash "$LANES_IDLE" watch; fi
}
forward() { SIGNALLED="${SIGNALLED:-} $1"; kill_tree TERM; }
trap cleanup EXIT
trap 'forward INT' INT
trap 'forward TERM' TERM
trap 'forward HUP' HUP

# Every lane sets both URLs for the workload (a lane A run that left them unset made real-DB suites skip silently).
# The caller's database name and query string are kept. Lanes B-D move the caller's lane A URL to the lane's ports;
# lane A keeps a caller URL that points at a loopback MySQL (the 9.7 server on 3309 is used that way) and defaults to :<lane A MySQL port>.
MP="${MPORTS[$LANE_I]}"
DBURL="${TEST_DATABASE_URL:-mysql://root@127.0.0.1:${MPORTS[0]}/${TEAM_RDB_DB_NAME}}"
if [ "$LANE_I" -gt 0 ]; then
  # Validate the authority (user info + host:port) and replace only its port; a <lane A MySQL port> in the path or query is left alone.
  # Accepted: mysql://[userinfo@]127.0.0.1:<lane A MySQL port>[/path][?query]. localhost and other hosts are refused.
  DBRE='^(mysql://([^/@?]*@)?127\.0\.0\.1):'"${MPORTS[0]}"'([/?].*)?$'
  if [[ "$DBURL" =~ $DBRE ]]; then
    DBURL="${BASH_REMATCH[1]}:$MP${BASH_REMATCH[3]}"
  else
    echo "rdb-lock: refusing: TEST_DATABASE_URL authority is not 127.0.0.1:${MPORTS[0]} (the lane A URL), so it cannot be moved to lane $LANE" >&2
    exit 2
  fi
  REDISURL="redis://127.0.0.1:${RPORTS[$LANE_I]}"
else
  DBRE='^mysql://([^/@?]*@)?127\.0\.0\.1:[0-9]+([/?].*)?$'
  if [[ ! "$DBURL" =~ $DBRE ]]; then
    echo "rdb-lock: refusing: TEST_DATABASE_URL must be mysql://[user@]127.0.0.1:<port>[/db][?query] (loopback only), got an unusable value" >&2
    exit 2
  fi
  REDISURL="${TEST_REDIS_URL:-redis://127.0.0.1:${RPORTS[0]}}"
  # the whole URL is matched: no user info, loopback host, numeric port, optional /<db number> (so ...:<lane A Redis port>@evil is refused)
  REDISRE='^redis://127\.0\.0\.1:[0-9]+(/[0-9]*)?$'
  if [[ ! "$REDISURL" =~ $REDISRE ]]; then
    echo "rdb-lock: refusing: TEST_REDIS_URL must be redis://127.0.0.1:<port>[/<db>] (loopback only), got an unusable value" >&2
    exit 2
  fi
fi
export TEST_DATABASE_URL="$DBURL" TEST_REDIS_URL="$REDISURL"
if [ "$LANE_I" -gt 0 ]; then
  echo "rdb-lock: lane $LANE (MySQL :$MP, Redis :${RPORTS[$LANE_I]})" >&2
else
  [ "$announced" -eq 1 ] && echo "rdb-lock: lane A" >&2
fi

# A jest run (any argv element named jest, jest.js, jest.cmd, also behind npx) has its output copied to a file so the
# summary can be checked afterwards; the output still reaches the caller live.
IS_JEST=0
JESTRE='(^|[^A-Za-z0-9_.-])jest([^A-Za-z0-9_.-]|$)'
for a in "$@"; do
  case "${a##*/}" in jest|jest.js|jest.cmd|jest.exe) IS_JEST=1 ;; esac
  # an argument with spaces (bash -c "cd tests && npx jest ...") counts when it contains the word jest
  case "$a" in *" "*) [[ "$a" =~ $JESTRE ]] && IS_JEST=1 ;; esac
done
[ "${RDB_JEST_GUARD:-}" = "1" ] && IS_JEST=1   # force the check for a wrapper script whose name does not say jest
OUT=""
TEEO=""; TEEE=""
if [ "$IS_JEST" -eq 1 ]; then
  # learn R262: one file per stream. Appended into one file, the line jest prints on stderr could sit behind an
  # unfinished stdout line, and a green run was refused as if no test had run.
  OUT="$LOCK/output"; : > "$OUT"; : > "$OUT.err"
  # Two named pipes feed two tee processes started here (not by the workload), so they can be awaited after the run.
  mkfifo "$LOCK/o.fifo" "$LOCK/e.fifo" || { echo "rdb-lock: cannot create output pipes in $LOCK" >&2; exit 2; }
  tee -a "$OUT" < "$LOCK/o.fifo" &
  TEEO=$!
  tee -a "$OUT.err" >&2 < "$LOCK/e.fifo" &
  TEEE=$!
fi

# The subshell records its own pid and start time in the lock BEFORE it execs the workload, so the lock names the
# workload from the first instant it can run (a wrapper killed right after the spawn still leaves a verifiable owner).
( echo "$BASHPID" > "$LOCK/child"; pid_id "$BASHPID" > "$LOCK/childid"; if [ -n "$OUT" ]; then exec "$@" > "$LOCK/o.fifo" 2> "$LOCK/e.fifo"; else exec "$@"; fi ) <&0 &
child=$!
rc=0
while :; do
  wait "$child"; rc=$?
  kill -0 "$child" 2>/dev/null || break   # wait was interrupted by a forwarded signal: wait again for the real status
done
# After a signal, keep the lane until the whole workload tree is gone (give up waiting after 60 s, then kill it).
if [ -n "${SIGNALLED:-}" ]; then
  rest="${TREE:-}"
  for n in $(seq 1 60); do
    left=0
    for p in $rest; do kill -0 "$p" 2>/dev/null && left=1; done
    [ "$left" -eq 0 ] && break
    sleep 1
  done
  for p in $rest; do kill -KILL "$p" 2>/dev/null; done
fi
# Wait for the two tee copies to drain (they end when the workload closes its pipes); 30 s cap as a fallback.
for n in $(seq 1 60); do
  [ -z "$TEEO$TEEE" ] && break
  kill -0 "${TEEO:-0}" 2>/dev/null || kill -0 "${TEEE:-0}" 2>/dev/null || break
  sleep 0.5
done
# Jest guard: a run that exits 0 must have printed a "Tests:" line, and not with every test skipped.
if [ -n "$OUT" ] && [ "$rc" -eq 0 ] && [ -z "${SIGNALLED:-}" ]; then
  tests_line() { for f in "$OUT" "$OUT.err"; do tr -d '\r' < "$f" 2>/dev/null; echo; done | sed -E $'s/\033\[[0-9;?]*[ -/]*[@-~]//g; s/\033\][^\a\033]*(\a|\033\\\\)//g' | grep -a -E '^[[:space:]]*Tests:' | tail -n 1; }
  tl=$(tests_line)
  for n in 1 2 3 4 5 6 7 8 9 10; do [ -n "$tl" ] && break; sleep 0.5; tl=$(tests_line); done   # fallback only; the tee copies were awaited above
  if [ -z "$tl" ]; then
    keep="${TMPDIR:-/tmp}/rdb-lock-no-tests-$$.log"   # the capture goes with the lock folder: keep a copy to read
    { cat "$OUT"; echo; echo "--- stderr"; cat "$OUT.err"; } > "$keep" 2>/dev/null
    echo "rdb-lock: no Tests: line, suites may have been skipped or the command never ran (what it read: $keep)" >&2
    rc=3
  elif [[ "$tl" == *" skipped"* && "$tl" != *" passed"* && "$tl" != *" failed"* ]] && [ "${RDB_ALLOW_SKIPPED:-0}" != "1" ]; then
    echo "rdb-lock: all tests were skipped ($(echo $tl)); real-DB suites skip when TEST_DATABASE_URL is unusable. Set RDB_ALLOW_SKIPPED=1 to allow." >&2
    rc=3
  fi
fi
exit "$rc"
