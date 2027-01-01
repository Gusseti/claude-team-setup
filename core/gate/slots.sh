# slots.sh: machine-wide heavy-work queue (owner rule 2026-11-17). Source it; do not run it.
# 2 slots. jt.sh and heavy.sh take one slot each. gate.sh takes the whole PC: it marks "excl", waits until
# every slot is free, then holds them all until it exits. Lock order is always slot first, rdb-lock second.
# Nested calls inside a holder (GATE_EXCL_HELD=1 or JT_SLOT_HELD=1) take nothing.
# Slipway: when the Slipway broker answers on 127.0.0.1, slot_take and slot_excl ask it first; it mirrors its
# grants into $SLOTDIR (1.0: up to $SLOTDIR/12). When it is down or dies mid-wait, the file queue below runs as before,
# and it counts every live numbered dir, not only 1..SLOTS, so the jobs of a broker that died still count (T7).
# A request cancelled in the Slipway window exits the caller with 3.
SLOTS="${JT_SLOTS:-2}"; SLOTDIR="${TMPDIR:-/tmp}/jt-slots"; mkdir -p "$SLOTDIR"
# The installed copy next to this file, never the Slipway dev checkout. Missing: Slipway is skipped.
TESTDECK_CLIENT="$(dirname "${BASH_SOURCE[0]}")/testdeck-client.sh"
[ -r "$TESTDECK_CLIENT" ] && . "$TESTDECK_CLIENT"
. "$(dirname "${BASH_SOURCE[0]}")/gpu-turn.sh"

[ -n "${TEAM_REPO:-}" ] || . "$(dirname "${BASH_SOURCE[0]}")/config.sh" 2>/dev/null   # the RAM keys below

# Free physical RAM in MB: MemFree of Git Bash's /proc/meminfo, which follows Windows' free physical memory. Empty when
# unknown. TEAM_FAKE_FREE_MB stands in for it (selftest only).
slot_free_mb() {
  [ -n "${TEAM_FAKE_FREE_MB:-}" ] && { echo "$TEAM_FAKE_FREE_MB"; return; }
  awk '/^MemFree:/{print int($2/1024)}' /proc/meminfo 2>/dev/null
}

# The most jest workers the free RAM carries (#3462 E2): (free MB - TEAM_JT_RAM_RESERVE_MB) / TEAM_JT_WORKER_MB, at
# least 1. Defaults 2048 and 700 come from the 2026-11-29 gate measurement (about 270 MB mean and up to 670 MB peak per
# worker). Prints nothing when free RAM is unknown or TEAM_JT_WORKER_MB is 0 (no cap).
slot_ram_workers() {
  local free res="${TEAM_JT_RAM_RESERVE_MB:-2048}" per="${TEAM_JT_WORKER_MB:-700}"
  free="$(slot_free_mb)"
  case "$free$res$per" in ""|*[!0-9]*) return ;; esac
  [ "$per" -gt 0 ] || return
  local n=$(( (free - res) / per )); [ "$n" -lt 1 ] && n=1
  echo "$n"
}

# #3462 E3, only without the broker (owner 2026-11-30: Slipway admits by free RAM itself): while another heavy job
# holds a slot (a file-queue slot or a Slipway grant, which the broker mirrors into $SLOTDIR), a new one waits until TEAM_HEAVY_MIN_FREE_GB (default 4; 0 = off) GB of RAM are free. The first job never
# waits: a worker cap cannot shrink a 4 GB type check or build, so the second job is what has to wait.
# shortcut: two jobs that start in the same second both see no other slot; ask the broker for its job count instead
# once Slipway stops the mirrors.
_slot_others_busy() {
  local d
  for d in "$SLOTDIR"/[0-9]*; do [ -d "$d" ] || continue; _slot_reap "$d"; [ -d "$d" ] && return 0; done
  return 1
}
# The live numbered slot dirs, other than this shell's own (dead ones are reaped first).
_slot_busy_count() {
  local d n=0
  for d in "$SLOTDIR"/[0-9]*; do
    [ -d "$d" ] && [ "$d" != "${MYSLOT:-}" ] || continue; _slot_reap "$d"; [ -d "$d" ] && n=$((n + 1))
  done
  echo "$n"
}
_slot_ram_wait() {
  local min="${TEAM_HEAVY_MIN_FREE_GB:-4}" free said=""
  case "$min" in ""|*[!0-9]*|0) return 0 ;; esac
  while _slot_others_busy; do
    free="$(slot_free_mb)"
    case "$free" in ""|*[!0-9]*) return 0 ;; esac
    [ "$free" -ge $(( min * 1024 )) ] && return 0
    [ -z "$said" ] && { echo "queue: waiting for RAM ($free MB free; a second heavy job starts at $min GB free, TEAM_HEAVY_MIN_FREE_GB)" >&2; said=1; }
    sleep 5
    _slot_td && return 1
  done
  return 0   # not the status of the last _slot_td
}

_slot_live() { local p=""; { read -r p < "$1/pid"; } 2>/dev/null; [ -n "$p" ] && kill -0 "$p" 2>/dev/null; }
_slot_reap() { [ -d "$1" ] && ! _slot_live "$1" && [ -n "$(find "$1" -maxdepth 0 -mmin +0.1 2>/dev/null)" ] && rm -rf "$1"; }

# Ask Slipway: 0 granted (the EXIT trap releases), 1 not available (use the file queue); cancelled exits 3.
# td_acquire reaps dead slot dirs with _slot_reap before every poll.
_slot_td() {
  declare -F td_acquire >/dev/null || return 1
  local rc
  td_acquire "$@"; rc=$?
  [ $rc -eq 3 ] && exit 3
  [ $rc -eq 0 ] || return 1
  # A card job leaves its mark (gpu-turn.sh), unless it holds one from the file queue already.
  if [ "${TD_GPU:-}" = 1 ] && [ -z "$GPU_TURN" ] && mkdir -p "$GPU_TURNS" 2>/dev/null; then
    rm -rf "$GPU_TURNS/t$$"; gpu_hold "t$$" "${GPU_LABEL:-${PWD##*/}: ${0##*/}}"
  fi
  trap 'rc=$?; gpu_turn_end; td_release $rc' EXIT
}

# Release freeze (freeze.sh; learn B267, B268): while the freeze file holds an end time in the future, jt.sh, heavy.sh and
# rdb-lock.sh refuse new runs outside the gate (exit 4). Line 1 = end time in epoch seconds, line 2 = reason. An expired
# or unreadable file is no freeze, so a forgotten file cannot block work for ever. FREEZE_OK=1 overrides (Master only).
FREEZE_FILE="${FREEZE_FILE:-$(dirname "${BASH_SOURCE[0]}")/freeze.txt}"
_slot_frozen() {
  [ -z "${FREEZE_OK:-}" ] && [ -r "$FREEZE_FILE" ] || return 1
  FREEZE_UNTIL=""; FREEZE_WHY=""
  { read -r FREEZE_UNTIL; read -r FREEZE_WHY; } < "$FREEZE_FILE"
  case "$FREEZE_UNTIL" in ""|*[!0-9]*) return 1 ;; esac
  [ "$(date +%s)" -lt "$FREEZE_UNTIL" ]
}

slot_take() {
  if [ -n "${GATE_EXCL_HELD:-}${JT_SLOT_HELD:-}" ]; then
    # A nested jt.sh (the --rdb path) points the broker at its own jest log.
    if [ -n "${TD_TICKET:-}" ] && [ -z "${GATE_EXCL_HELD:-}" ] && [ "${0##*/}" = jt.sh ]; then
      td_started "$(_td_log_glob $$)"
    fi
    return 0
  fi
  if _slot_frozen; then
    echo "freeze: test and build runs are paused until $(date -u -d "@$FREEZE_UNTIL" +%H:%M) UTC (${FREEZE_WHY:-no reason given}). Do not retry or bypass it: keep coding, push, and mark the PR as tests not run yet." >&2
    exit 4
  fi
  if _slot_td; then export JT_SLOT_HELD=1; return 0; fi
  # The card before a place, so a run that waits for it holds none (gpu-turn.sh).
  gpu_turn "${GPU_LABEL:-${PWD##*/}: ${0##*/}}" || { export JT_SLOT_HELD=1; return 0; }
  trap gpu_turn_end EXIT
  # Not 0: Slipway answered during that wait and granted the run.
  _slot_ram_wait || { export JT_SLOT_HELD=1; return 0; }
  local said="" i d
  MYSLOT=""
  while :; do
    _slot_reap "$SLOTDIR/excl"
    if [ ! -d "$SLOTDIR/excl" ] && [ "$(_slot_busy_count)" -lt "$SLOTS" ]; then
      for i in $(seq 1 "$SLOTS"); do
        d="$SLOTDIR/$i"
        if mkdir "$d" 2>/dev/null; then echo $$ > "$d/pid"; MYSLOT="$d"; break 2; fi
        _slot_reap "$d"
      done
    fi
    [ -z "$said" ] && { echo "queue: waiting for a free test slot ($SLOTDIR)" >&2; said=1; }
    sleep 5
    # Slipway was only away for a moment (a new version): line up there again, not here two at a time.
    if _slot_td; then export JT_SLOT_HELD=1; return 0; fi
  done
  export JT_SLOT_HELD=1 MYSLOT
  trap 'rm -rf "$MYSLOT"; gpu_turn_end' EXIT
}

# Gives back what slot_take took, for a run that has to wait on (cargo-turn.sh). With Slipway it then lines up again
# at its old place (TD_REQUEUE_OF).
slot_give_back() {
  gpu_turn_end
  if [ -n "${TD_TICKET:-}" ]; then
    TD_REQUEUE_OF=$TD_TICKET; td_release requeue
    unset TD_WORKERS JT_WORKERS
  else
    rm -rf "${MYSLOT:-}"
  fi
  trap - EXIT
  MYSLOT=""; unset JT_SLOT_HELD
}

slot_excl() {
  [ -n "${GATE_EXCL_HELD:-}" ] && return 0
  if _slot_td gate; then export GATE_EXCL_HELD=1; return 0; fi
  local said="" i busy
  until mkdir "$SLOTDIR/excl" 2>/dev/null; do _slot_reap "$SLOTDIR/excl"; sleep 5; done
  echo $$ > "$SLOTDIR/excl/pid"
  trap 'rm -rf "$SLOTDIR/excl"' EXIT
  while :; do
    busy="$(_slot_busy_count)"
    [ "$busy" -eq 0 ] && break
    [ -z "$said" ] && { echo "queue: gate waits for running test slots to finish" >&2; said=1; }
    sleep 5
  done
  export GATE_EXCL_HELD=1
}

# Slipway grant: its worker count. Else 4 jest workers only when the PC is otherwise quiet: no other slot busy,
# CPU under 40 %, at least 8 GB free RAM.
slot_workers() {
  [ -n "${TD_WORKERS:-}" ] && { echo "$TD_WORKERS"; return; }
  local cpu free
  [ "$(_slot_busy_count)" -gt 0 ] && { echo 2; return; }
  free=$(awk '/^MemFree:/{print int($2/1048576)}' /proc/meminfo 2>/dev/null); [ "${free:-0}" -ge 8 ] || { echo 2; return; }
  cpu=$(timeout 8 powershell.exe -NoProfile -Command "[int](Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average" 2>/dev/null | tr -dc 0-9)
  [ -n "$cpu" ] && [ "$cpu" -lt 40 ] && echo 4 || echo 2
}
