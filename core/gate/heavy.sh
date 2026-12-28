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
# Vitest takes every core but one, and VITEST_MAX_WORKERS beats its config and its command line: hold it to the grant, except
# where one of the two asks for one file at a time or for fewer workers. An npm script hides the command, so no name is looked for.
if [ -n "${TD_WORKERS:-}" ]; then
  asked="$line $(git grep --untracked -hE 'maxWorkers|ileParallelism|no-file-parallelism' -- '*vite*.config.*' '*package.json' 2>/dev/null)"
  few='(maxWorkers|--maxWorkers)[ =:]+([0-9]+)'
  if ! [[ $asked =~ no-file-parallelism || $asked =~ ileParallelism[\ =:]+false ]] && ! { [[ $asked =~ $few ]] && [ "${BASH_REMATCH[2]}" -le "$TD_WORKERS" ]; }; then
    { [ "${VITEST_MAX_WORKERS:-0}" -gt 0 ] && [ "${VITEST_MAX_WORKERS}" -le "$TD_WORKERS" ]; } 2>/dev/null || export "VITEST_MAX_WORKERS=$TD_WORKERS"
  fi
fi
# One quoted argument that contains spaces is a whole command line ("npx next build"): run it through bash -c.
if [ "$#" -eq 1 ] && case "$1" in *" "*) true ;; *) false ;; esac; then bash -c "$1"; else "$@"; fi
rc=$?
[ -z "$cargo" ] || cargo_turn_end
exit "$rc"
