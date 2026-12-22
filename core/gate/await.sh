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
rc=0
for f in "$@"; do
  fd=""; part=""; found=""
  while :; do
    [ -z "$fd" ] && [ -r "$f" ] && exec {fd}<"$f"
    if [ -n "$fd" ]; then
      # Each line is read once; the last one can still grow.
      while IFS= read -r -u "$fd" line; do case "$part$line" in *"$text"*) found=1 ;; esac; part=""; done
      part+=$line
      case "$part" in *"$text"*) found=1 ;; esac
    fi
    [ -n "$found" ] && break
    [ $SECONDS -ge "$secs" ] && { rc=124; break; }
    team_nap 2
  done
  [ -n "$fd" ] && exec {fd}<&-
  [ -n "$quiet" ] || [ ! -r "$f" ] || tail -n 30 "$f"
  [ $rc = 0 ] || break
done
[ $rc = 0 ] || [ -n "$quiet" ] || echo "await: not ended after $secs s; run the same command again."
exit $rc
