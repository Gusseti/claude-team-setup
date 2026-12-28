#!/usr/bin/env bash
# heavy.sh: run one heavy command (next build, full tsc, lint of a whole package) in a machine-wide test slot.
# usage: bash ~/.claude/gate/heavy.sh <command...>  or  bash ~/.claude/gate/heavy.sh "<command line>"  e.g. npx next build
set -u
. "$(dirname "${BASH_SOURCE[0]}")/slots.sh"
# A cargo build waits for its target folder before it takes a place in the queue (cargo-turn.sh).
line="$*"; [ "${1:-}" != bash ] || line="${!#}"
builds='(^|[^[:alnum:]_./-])cargo( +([+][^ ]+|(--color|--config)[ =][^ ]+|-Z *[^ ]+|--?[[:alnum:]_-]+(=[^ ]+)?))* +(test|t|nextest|build|b|check|c|clippy|bench|doc|d|tauri +build)($|[^[:alnum:]_.-])'
cargo=""; [[ $line =~ $builds ]] && cargo=1
if [ -n "$cargo" ]; then . "$(dirname "${BASH_SOURCE[0]}")/cargo-turn.sh"; cargo_turn "$(cargo_target_of "$line")"; fi
slot_take
export JT_WORKERS="${JT_WORKERS:-$( [ -n "${GATE_EXCL_HELD:-}" ] && echo 4 || slot_workers )}"
# cargo takes every core by itself: hold it to what Slipway granted (without a grant it stays as it is).
if [ -n "$cargo" ] && [ -n "${TD_WORKERS:-}" ]; then
  # A smaller number that is already set stays.
  for v in CARGO_BUILD_JOBS RUST_TEST_THREADS; do
    { [ "${!v:-0}" -gt 0 ] && [ "${!v}" -le "$TD_WORKERS" ]; } 2>/dev/null || export "$v=$TD_WORKERS"
  done
fi
# One quoted argument that contains spaces is a whole command line ("npx next build"): run it through bash -c.
if [ "$#" -eq 1 ] && case "$1" in *" "*) true ;; *) false ;; esac; then bash -c "$1"; else "$@"; fi
rc=$?
[ -z "$cargo" ] || cargo_turn_end
exit "$rc"
