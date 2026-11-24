#!/usr/bin/env bash
# heavy.sh: run one heavy command (next build, full tsc, lint of a whole package) in a machine-wide test slot.
# usage: bash ~/.claude/gate/heavy.sh <command...>  or  bash ~/.claude/gate/heavy.sh "<command line>"  e.g. npx next build
set -u
. "$(dirname "${BASH_SOURCE[0]}")/slots.sh"
slot_take
export JT_WORKERS="${JT_WORKERS:-$( [ -n "${GATE_EXCL_HELD:-}" ] && echo 4 || slot_workers )}"
# One quoted argument that contains spaces is a whole command line ("npx next build"): run it through bash -c.
if [ "$#" -eq 1 ] && case "$1" in *" "*) true ;; *) false ;; esac; then bash -c "$1"; else "$@"; fi
