#!/usr/bin/env bash
# slipway packages [--renew]: is the shared install up to date with the integration branch; --renew builds a new one beside it, checks it and swaps it in
# Without an option it only reads: 0 up to date, 1 old or half renewed. --renew is for the lead, on its own (never inside heavy.sh)
# and in the background with `timeout: 7200000`, so that nothing ends it in the middle:
#   1. build: in a normal turn of the queue, npm ci and prisma generate in <shared install>.next, then the checks;
#   2. swap: when no job runs and none can start, the old folders go to <shared install>.old, the new ones take their place and are
#      checked through the link of a real worktree. A red puts every old folder back. When a program
#      keeps a folder open, it says so and goes on trying, and the queue stays held: no job may start on half an install;
#   3. the old ones are deleted. packages.mjs does the work and says what each stop leaves behind.
# TEAM_PACKAGES_CHECK_CMD (machine file): one small test run as the last check. TEAM_PACKAGES_WAIT_SECS: how long the swap waits for
# the queue (1800). Exit codes as in slipway.sh.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ $# -le 1 ] && case "${1:-}" in ""|--renew) true ;; *) false ;; esac || { echo "usage: slipway packages [--renew]   (--renew: in the background with timeout: 7200000)" >&2; exit 2; }
. "$here/config.sh"; team_need TEAM_REPO TEAM_SHARED_INSTALL_WORKTREE
export TEAM_PACKAGES_CHECK_CMD="${TEAM_PACKAGES_CHECK_CMD:-}"
tool() { node "$(cygpath -m "$here/packages.mjs")" "$@"; }
[ "${1:-}" = --renew ] || { tool state; exit $?; }

[ -z "${GATE_EXCL_HELD:-}${JT_SLOT_HELD:-}" ] || { echo "slipway packages --renew takes its own turns: start it on its own, not inside heavy.sh, jt.sh or the gate" >&2; exit 2; }
. "$here/slots.sh"
td_up || { echo "slipway: the Slipway app does not answer on port ${TESTDECK_PORT:-47123}, so nobody can say that no job runs. Nothing was changed." >&2; exit 5; }
if _slot_frozen; then echo "packages: NOT renewed: a release freeze is on (${FREEZE_WHY:-no reason given}). The old install is in use."; exit 1; fi
read -r PACKAGES_OWNER < "/proc/$$/winpid"; export PACKAGES_OWNER
wait_secs="${TEAM_PACKAGES_WAIT_SECS:-1800}"; left="the old install is in use"

# Says what the turn waits for, each time that changes, and ends the wait after wait_secs.
watch_hold() {
  local t0=$SECONDS s said="" now
  while kill -0 $$ 2>/dev/null; do
    team_nap 2
    [ $((SECONDS - t0)) -lt "$wait_secs" ] || { kill -USR1 $$; return; }
    s="$(curl -s --noproxy '*' --connect-timeout 1 --max-time 3 "$(_td_url)/status")"; now=""
    if [[ $s =~ \"gate_asking\":[0-9]+ ]]; then now="waits for Allow in the Slipway window"
    elif [[ $s =~ \"line\":\"[^\"]*[^0-9]([0-9]+)\ running ]] && [ "${BASH_REMATCH[1]}" != 0 ]; then now="waits until ${BASH_REMATCH[1]} running job(s) end; new ones wait behind it"; fi
    [ -z "$now" ] || [ "$now" = "$said" ] || { echo "packages: $now"; said="$now"; }
  done
}
let_go() {
  [ -z "${watcher:-}" ] || kill "$watcher" 2>/dev/null
  [ -n "${held:-}" ] || [ -z "${TD_TICKET:-}" ] || _td_post /cancel "{\"ticket\":$TD_TICKET}" 3 >/dev/null
  td_release "${1:-1}"; held=""; watcher=""; unset GATE_EXCL_HELD; trap - INT TERM HUP
}
gave_up() {
  [ -z "${held:-}" ] || return 0
  let_go; tool drop
  echo "packages: NOT renewed: other jobs ran for $((wait_secs / 60)) minutes and the swap got no turn. Its place in the queue is given back; $left."
  exit 1
}
# The whole PC, like the release gate: running jobs end first and new ones wait.
hold() {
  local rc
  watch_hold & watcher=$!
  trap gave_up USR1; trap let_go EXIT
  TD_LABEL="swap the shared packages" td_acquire gate 2> >(grep -v '^queue: ' >&2); rc=$?
  # From here to let_go a signal waits for the step that runs: ending now would give the queue back in the middle of it.
  [ $rc -ne 0 ] || { trap : INT TERM HUP; held=1; }
  kill "$watcher" 2>/dev/null; watcher=""
  [ $rc -eq 0 ] && { export GATE_EXCL_HELD=1; held_at=$SECONDS; return 0; }
  tool drop
  echo "packages: NOT renewed: $([ $rc -eq 3 ] && echo "somebody took the swap out of the queue" || echo "Slipway stopped answering"); $left."
  [ $rc -eq 3 ] && exit 1 || exit 5
}

tool begin; rc=$?
if [ $rc -eq 3 ]; then   # a swap stopped half-way: its new folders go out while nothing runs
  left="the half renewal is still there: start this again"
  hold; tool undo; rc=$?; let_go $rc; left="the old install is in use"
  [ $rc -eq 0 ] || exit 1
  tool begin; rc=$?
fi
case $rc in 0) ;; 4) exit 0 ;; *) tool drop; exit 1 ;; esac
TD_LABEL="build the shared packages" bash "$here/heavy.sh" node "$(cygpath -m "$here/packages.mjs")" build; rc=$?
if [ $rc -ne 0 ]; then
  tool drop
  [ $rc -eq 1 ] || echo "packages: NOT renewed: the build did not run to its end (exit $rc). The old install is in use."
  exit 1
fi
hold; tool swap; rc=$?
[ $rc -eq 0 ] || tool undo ended   # nothing to do, unless somebody ended the swap itself
secs=$((SECONDS - held_at)); let_go $rc
if [ $rc -ne 0 ]; then tool drop; exit 1; fi
tool finish "$secs"
