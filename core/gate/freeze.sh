#!/usr/bin/env bash
# freeze.sh: release freeze for the machine-wide test queue (Master only; learn B267, B268).
#   bash ~/.claude/gate/freeze.sh on [minutes] <reason>   pause jt.sh, heavy.sh and rdb-lock.sh runs outside the gate (default 120, max 480 minutes)
#   bash ~/.claude/gate/freeze.sh off                     end the freeze now
#   bash ~/.claude/gate/freeze.sh status                  say whether a freeze is on
# The gate itself (gate.sh) is never frozen. Runs already started are not stopped. The freeze ends by itself at its end time.
set -u
FREEZE_FILE="${FREEZE_FILE:-$(dirname "${BASH_SOURCE[0]}")/freeze.txt}"
case "${1:-status}" in
  on)
    shift; mins=120
    case "${1:-}" in ''|*[!0-9]*) ;; *) mins="$1"; shift ;; esac
    [ "$mins" -ge 1 ] && [ "$mins" -le 480 ] || { echo "freeze: minutes must be 1 to 480" >&2; exit 2; }
    [ -n "$*" ] || { echo "freeze: give a reason, e.g. freeze.sh on 90 release gate v1.14.0" >&2; exit 2; }
    printf '%s\n%s\n' "$(( $(date +%s) + mins * 60 ))" "$*" > "$FREEZE_FILE.tmp" && mv "$FREEZE_FILE.tmp" "$FREEZE_FILE"
    echo "freeze: ON until $(date -u -d "@$(head -1 "$FREEZE_FILE")" +%H:%M) UTC ($*)"
    ;;
  off) rm -f "$FREEZE_FILE"; echo "freeze: off" ;;
  status)
    until=$(head -1 "$FREEZE_FILE" 2>/dev/null)
    case "$until" in ''|*[!0-9]*) echo "freeze: off"; exit 0 ;; esac
    if [ "$(date +%s)" -lt "$until" ]; then echo "freeze: ON until $(date -u -d "@$until" +%H:%M) UTC ($(sed -n 2p "$FREEZE_FILE"))"
    else echo "freeze: off (ended $(date -u -d "@$until" +%H:%M) UTC)"; fi
    ;;
  *) echo "usage: freeze.sh on [minutes] <reason> | off | status" >&2; exit 2 ;;
esac
