#!/usr/bin/env bash
# lanes-idle.sh: test-lane MySQL servers on demand (owner 2026-11-27: the lane servers held memory while nobody ran
# tests). rdb-lock-lanes4.sh starts a lane that is down when no running lane is free, and after every run it records the
# use and makes sure one watcher runs; the watcher shuts down each lane that nobody used for TEAM_RDB_IDLE_MIN minutes.
# Machine keys (~/.claude/gate/team-setup.env):
#   TEAM_RDB_LANE_SCRIPTS  four MySQL start scripts in lane order A B C D, space separated; on-demand mode is on when set
#   TEAM_RDB_LANE_REDIS_SCRIPTS  optional: four Redis start scripts in the same order; `start` also starts a lane's Redis
#                          when its port does not answer (learn B500: Redis B to D died and their lanes stayed unused)
#   TEAM_RDB_MYSQLADMIN    path to mysqladmin, used for a clean shutdown (`-h127.0.0.1 -P<port> -uroot shutdown`)
#   TEAM_RDB_IDLE_MIN      minutes without a run before a lane is stopped (default 15)
# usage:
#   lanes-idle.sh start <lane 0-3>   start the lane's MySQL detached from this session; exit 0 once it answers as
#                                    RDB_LANE_VERSION (default 9.7), exit 1 after LANES_START_WAIT seconds (default 90).
#                                    A lane that already answers is left as it is (exit 0). It holds the lane lock while
#                                    the server starts (LANES_LOCK_HELD=1: the caller holds it, as rdb-lock-lanes4.sh
#                                    does), so two starters never start two servers on one data folder; a lane locked by
#                                    someone else is waited for until it answers
#   lanes-idle.sh stop <lane 0-3>    stop that lane now under its lock (Testdeck's Stop); exit 1 while a run holds it
#   lanes-idle.sh used <lane 0-3>    record a use of the lane now
#   lanes-idle.sh watch              start the watcher unless one runs: every 60 s a stop-idle pass, until no lane answers
#   lanes-idle.sh stop-idle          one pass: stop each lane that answers, is not locked, has no client and is idle; it holds the lane
#                                    lock while it stops the server, so no run can take the lane meanwhile
# Servers and the watcher start detached (Windows: Win32_Process Create, the way start-lanes-detached.ps1 does), so they
# outlive the agent session or job that started them (learn R178). LANES_DETACH=inline runs them as plain background
# processes instead (tests). Redis is never stopped here (it is small); it is started only by `start`, as above.
# Each stop is logged to <lock root>/.rdb-lanes.log with its UTC time.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
team_need TEAM_RDB_LANES
ROOT="${RDB_LOCK_ROOT:-$HOME/.claude/gate}"
NAMES=(A B C D)
LOCKS=("${RDB_LOCK_DIR:-$ROOT/.rdb-lock}" "$ROOT/.rdb-lock-b" "$ROOT/.rdb-lock-c" "$ROOT/.rdb-lock-d")
MPORTS=("${TEAM_RDB_MPORTS[@]}")
read -r -a SCRIPTS <<< "${TEAM_RDB_LANE_SCRIPTS:-}"
read -r -a RSCRIPTS <<< "${TEAM_RDB_LANE_REDIS_SCRIPTS:-}"
RPORTS=("${TEAM_RDB_RPORTS[@]}")
IDLE_MIN="${TEAM_RDB_IDLE_MIN:-15}"
LANE_VERSION="${RDB_LANE_VERSION:-9.7}"
SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"

port_open() { (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
greeting_ok() {
  local g
  g=$( ( exec 3<>"/dev/tcp/127.0.0.1/$1" || exit 1; timeout 3 head -c 40 <&3 ) 2>/dev/null | tr -c '[:print:]' ' ')
  case "$g" in *" $LANE_VERSION."*) return 0 ;; *) return 1 ;; esac
}
# pid_id <pid>: start time of a process (field 22 of /proc/<pid>/stat), so a reused pid is not taken for the owner.
pid_id() { local st; st=$(cat "/proc/$1/stat" 2>/dev/null) || return 0; st=${st##*) }; set -- $st; echo "${20:-}"; }
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >> "$ROOT/.rdb-lanes.log"; }

# detach <script file> [clean]: runs the file with bash outside this process tree. A process made by Win32_Process
# Create starts without the Git Bash PATH ("exec: sh: not found"), so every generated file sets PATH itself; inline
# mode runs a "clean" file with an empty environment, so the selftest sees a file that relies on the caller's.
detach() {
  if [ "${LANES_DETACH:-}" = inline ] || ! command -v powershell.exe >/dev/null 2>&1; then
    if [ "${LANES_DETACH:-}" = inline ] && [ "${2:-}" = clean ]; then nohup env -i "$(command -v bash)" "$1" >/dev/null 2>&1 &
    elif command -v setsid >/dev/null 2>&1 && [ "${LANES_DETACH:-}" != inline ]; then setsid nohup bash "$1" >/dev/null 2>&1 &
    else nohup bash "$1" >/dev/null 2>&1 & fi
    return 0
  fi
  # A hidden startup object (ShowWindow 0): without it every detached bash got a new visible console that Windows
  # Terminal opened and focused (owner bug 2026-11-29). Its console children (sh, mysqld) run inside that hidden console.
  # Not CREATE_NO_WINDOW (WMI answers ReturnValue 21) and not DETACHED_PROCESS (each console child opens its own window).
  local b f
  b="$(cygpath -w "$(command -v bash)")"; f="$(cygpath -w "$1")"
  powershell.exe -NoProfile -NonInteractive -Command \
    "\$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }; \$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '\"$b\" \"$f\"'; ProcessStartupInformation = \$si }; exit [int](\$r.ReturnValue -ne 0)" >/dev/null
}

lane_ok() { case "${1:-}" in 0|1|2|3) [ -n "${MPORTS[$1]:-}" ] ;; *) return 1 ;; esac; }

# stop_lane <lane> <why>: shuts the lane's MySQL down while holding its lock (the caller took it with mkdir), logs the
# result and frees the lock. Exit 1 when the server still answers after 30 s.
stop_lane() {
  local i="$1" rc=0
  echo "$$" > "${LOCKS[$i]}/pid"; pid_id "$$" > "${LOCKS[$i]}/pidid"; echo "lanes-idle stop" > "${LOCKS[$i]}/cmd"
  "$TEAM_RDB_MYSQLADMIN" -h127.0.0.1 -P"${MPORTS[$i]}" -uroot shutdown >/dev/null 2>&1
  for _ in $(seq 1 30); do port_open "${MPORTS[$i]}" || break; sleep 1; done
  if port_open "${MPORTS[$i]}"; then log "lane ${NAMES[$i]}: shutdown asked, MySQL :${MPORTS[$i]} still answers"; rc=1
  else log "stopped lane ${NAMES[$i]} (MySQL :${MPORTS[$i]}) $2"; fi
  rm -rf "${LOCKS[$i]}"
  return $rc
}

case "${1:-}" in
  start)
    i="${2:-}"; lane_ok "$i" || { echo "lanes-idle: usage: start <lane 0-3>" >&2; exit 2; }
    s="${SCRIPTS[$i]:-}"
    [ -n "$s" ] && [ -f "$s" ] || { echo "lanes-idle: no start script for lane ${NAMES[$i]} (TEAM_RDB_LANE_SCRIPTS)" >&2; exit 1; }
    r="${RSCRIPTS[$i]:-}"
    if [ -n "$r" ] && [ -f "$r" ] && ! port_open "${RPORTS[$i]}"; then
      g="$ROOT/.rdb-start-redis-${NAMES[$i]}.sh"
      printf '#!/bin/sh\nexport PATH=%q\nexec sh %q > %q 2>&1\n' "$PATH" "$r" "$(dirname "$r")/redis-lane-${NAMES[$i]}.log" > "$g"
      detach "$g" clean && for _ in $(seq 1 20); do port_open "${RPORTS[$i]}" && break; sleep 1; done
      if port_open "${RPORTS[$i]}"; then log "started Redis of lane ${NAMES[$i]} (:${RPORTS[$i]}) on demand"
      else echo "lanes-idle: Redis of lane ${NAMES[$i]} (:${RPORTS[$i]}) did not answer within 20 s; see $(dirname "$r")/redis-lane-${NAMES[$i]}.log" >&2; fi
    fi
    greeting_ok "${MPORTS[$i]}" && { bash "$SELF" used "$i"; exit 0; }
    if [ -z "${LANES_LOCK_HELD:-}" ]; then
      # A run holds the lane, or another start or stop does: wait for the lane to answer instead of starting a second
      # server, and take the lock as soon as it is free (a holder that ended may have started no server).
      got=""
      for _ in $(seq 1 "${LANES_START_WAIT:-90}"); do
        mkdir "${LOCKS[$i]}" 2>/dev/null && { got=1; break; }
        greeting_ok "${MPORTS[$i]}" && exit 0
        sleep 1
      done
      if [ -z "$got" ]; then
        echo "lanes-idle: lane ${NAMES[$i]} is locked by pid $(cat "${LOCKS[$i]}/pid" 2>/dev/null) ($(cat "${LOCKS[$i]}/cmd" 2>/dev/null)) and did not answer within ${LANES_START_WAIT:-90} s" >&2
        exit 1
      fi
      echo "$$" > "${LOCKS[$i]}/pid"; pid_id "$$" > "${LOCKS[$i]}/pidid"; echo "lanes-idle start" > "${LOCKS[$i]}/cmd"
      trap 'rm -rf "${LOCKS[$i]}"' EXIT
      greeting_ok "${MPORTS[$i]}" && { bash "$SELF" used "$i"; exit 0; }   # the holder started it
    fi
    f="$ROOT/.rdb-start-${NAMES[$i]}.sh"
    printf '#!/bin/sh\nexport PATH=%q\nexec sh %q > %q 2>&1\n' "$PATH" "$s" "$(dirname "$s")/mysqld-lane.log" > "$f"
    detach "$f" clean || { echo "lanes-idle: could not start lane ${NAMES[$i]} detached" >&2; exit 1; }
    for _ in $(seq 1 "${LANES_START_WAIT:-90}"); do
      greeting_ok "${MPORTS[$i]}" && { bash "$SELF" used "$i"; log "started lane ${NAMES[$i]} on demand"; exit 0; }
      sleep 1
    done
    echo "lanes-idle: lane ${NAMES[$i]} (MySQL :${MPORTS[$i]}) did not answer as MySQL $LANE_VERSION within ${LANES_START_WAIT:-90} s; see $(dirname "$s")/mysqld-lane.log" >&2
    exit 1 ;;
  used)
    i="${2:-}"; lane_ok "$i" || exit 2
    date +%s > "$ROOT/.rdb-used-${NAMES[$i]}" ;;
  stop-idle)
    [ -n "${TEAM_RDB_MYSQLADMIN:-}" ] || { echo "lanes-idle: set TEAM_RDB_MYSQLADMIN in the machine file" >&2; exit 2; }
    now=$(date +%s)
    for i in 0 1 2 3; do
      lane_ok "$i" && port_open "${MPORTS[$i]}" || continue
      u="$ROOT/.rdb-used-${NAMES[$i]}"
      # A lane that answers but has no record yet (started by hand) gets one now, so its idle time starts here.
      [ -f "$u" ] || { date +%s > "$u"; continue; }
      last=$(cat "$u" 2>/dev/null); case "$last" in ''|*[!0-9]*) last=$now ;; esac
      [ $(( now - last )) -ge $(( IDLE_MIN * 60 )) ] || continue
      # A live check's server uses the lane without its lock (owner 2026-12-18: a local check lost its database). Two
      # threads are the event scheduler and this question; more means somebody is connected, which counts as a use.
      thr=$(timeout 5 "$TEAM_RDB_MYSQLADMIN" -h127.0.0.1 -P"${MPORTS[$i]}" -uroot status 2>/dev/null | sed -n 's/.*Threads: \([0-9]*\).*/\1/p')
      [ "${thr:-0}" -gt 2 ] && { echo "$now" > "$u"; continue; }
      mkdir "${LOCKS[$i]}" 2>/dev/null || continue   # a run holds the lane (or another stop does)
      stop_lane "$i" "after $(( (now - last) / 60 )) min without a run"
    done ;;
  stop)
    i="${2:-}"; lane_ok "$i" || { echo "lanes-idle: usage: stop <lane 0-3>" >&2; exit 2; }
    [ -n "${TEAM_RDB_MYSQLADMIN:-}" ] || { echo "lanes-idle: set TEAM_RDB_MYSQLADMIN in the machine file" >&2; exit 2; }
    port_open "${MPORTS[$i]}" || { echo "lanes-idle: lane ${NAMES[$i]} (MySQL :${MPORTS[$i]}) is not running"; exit 0; }
    if ! mkdir "${LOCKS[$i]}" 2>/dev/null; then
      echo "lanes-idle: lane ${NAMES[$i]} is in use by pid $(cat "${LOCKS[$i]}/pid" 2>/dev/null) ($(cat "${LOCKS[$i]}/cmd" 2>/dev/null)); not stopped" >&2
      exit 1
    fi
    stop_lane "$i" "on request" ;;
  watch)
    p="$ROOT/.rdb-idle-watch"
    w=$(sed -n 1p "$p" 2>/dev/null); wid=$(sed -n 2p "$p" 2>/dev/null)
    if [ -n "$w" ] && kill -0 "$w" 2>/dev/null && [ "$(pid_id "$w")" = "$wid" ]; then exit 0; fi
    f="$ROOT/.rdb-idle-watch.sh"
    # The loop lives in this generated file and calls the script once per pass, so no long-lived process keeps the
    # script open: Windows refuses to replace an open file, and an install failed on it (2026-11-30).
    printf '#!/bin/sh\nexport PATH=%q\nbash %q watch-mark "$$"\nwhile :; do\n  sleep "${LANES_WATCH_SEC:-60}"\n  bash %q stop-idle\n  bash %q any-up || break\ndone\nbash %q watch-end "$$"\n' "$PATH" "$SELF" "$SELF" "$SELF" "$SELF" > "$f"
    detach "$f" ;;
  watch-mark) printf '%s\n%s\n' "${2:-}" "$(pid_id "${2:-}")" > "$ROOT/.rdb-idle-watch" ;;
  any-up) for i in 0 1 2 3; do lane_ok "$i" && port_open "${MPORTS[$i]}" && exit 0; done; exit 1 ;;
  watch-end) p="$ROOT/.rdb-idle-watch"; [ "$(sed -n 1p "$p" 2>/dev/null)" = "${2:-}" ] && rm -f "$p"; exit 0 ;;
  watch-loop) # the loop of watcher files written before 2026-11-30; `watch` no longer starts it
    p="$ROOT/.rdb-idle-watch"
    printf '%s\n%s\n' "$$" "$(pid_id "$$")" > "$p"
    while :; do
      sleep "${LANES_WATCH_SEC:-60}"
      bash "$SELF" stop-idle
      up=""; for i in 0 1 2 3; do lane_ok "$i" && port_open "${MPORTS[$i]}" && up=1; done
      [ -n "$up" ] || break
    done
    [ "$(sed -n 1p "$p" 2>/dev/null)" = "$$" ] && rm -f "$p" ;;
  *) echo "usage: lanes-idle.sh start <lane> | stop <lane> | used <lane> | watch | stop-idle" >&2; exit 2 ;;
esac
