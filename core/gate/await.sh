#!/usr/bin/env bash
# await.sh: waits until a background command has ended, without starting a program while it waits (owner 2026-12-22). The loop
# agents used, `until grep ...; do sleep 5; done`, started three programs every 5 seconds, and on Windows that costs more than the look.
# usage: bash ~/.claude/gate/await.sh [-s <seconds, 270>] [-t <text>] [-q] <output file> [<output file> ...]
#   Waits until every file holds the text (default "[exited with code", which the harness writes when a command ends), then prints
#   the last 30 lines of each; -q prints nothing. Exit 0: all ended. Exit 124: not yet; run the same command again.
set -u
. "${BASH_SOURCE[0]%/*}/nap.sh"
secs=270; text='[exited with code'; quiet=""
while getopts s:t:q o; do case $o in s) secs=$OPTARG ;; t) text=$OPTARG ;; q) quiet=1 ;; *) exit 2 ;; esac; done
shift $((OPTIND - 1))
[ $# -gt 0 ] && [[ $secs =~ ^[0-9]+$ ]] || { echo "usage: await.sh [-s seconds] [-t text] [-q] <output file> ..." >&2; exit 2; }
# One look: is the text there. The file is read through $fd, so afterwards only what is written later is new to _grew.
_look() { [ -n "$fd" ] && exec {fd}<&-; fd=""; [ -r "$f" ] && exec {fd}<"$f" && grep -qF -- "$text" <&"$fd"; }
_grew() { local LC_ALL=C new="" some=""; while [ $SECONDS -lt "$secs" ] && IFS= read -r -N 65536 -u "$fd" new; do some=1; done; [ -n "$some$new" ]; }
rc=0
for f in "$@"; do
  fd=""; n=0
  until _look; do
    # Looks again when the file grew, and every 20 seconds: a file that was cut or replaced does not grow.
    while :; do
      [ $SECONDS -ge "$secs" ] && { rc=124; break 2; }
      team_nap 2; n=$((n + 1))
      if [ -n "$fd" ]; then _grew && break; elif [ -r "$f" ]; then break; fi
      [ $((n % 10)) = 0 ] && break
    done
  done
  [ -n "$fd" ] && exec {fd}<&-
  [ -n "$quiet" ] || [ ! -r "$f" ] || tail -n 30 "$f"
  [ $rc = 0 ] || break
done
[ $rc = 0 ] || [ -n "$quiet" ] || echo "await: not ended after $secs s; run the same command again."
exit $rc
