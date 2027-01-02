#!/usr/bin/env bash
# heavy.sh: run one heavy command (next build, full tsc, lint of a whole package) in a machine-wide test slot.
# usage: bash ~/.claude/gate/heavy.sh <command...>  or  bash ~/.claude/gate/heavy.sh "<command line>"  e.g. npx next build
# --gpu first: the command uses the graphics card (gpu-turn.sh), e.g. bash ~/.claude/gate/heavy.sh --gpu cargo run
set -u
. "$(dirname "${BASH_SOURCE[0]}")/slots.sh"
[ "${1:-}" != --gpu ] || { export TD_GPU=1; shift; }
line="$*"; [ "${1:-}" != bash ] || line="${!#}"
builds='(^|[^[:alnum:]_./-])cargo( +([+][^ ]+|(--color|--config)[ =][^ ]+|-Z *[^ ]+|--?[[:alnum:]_-]+(=[^ ]+)?))* +(test|t|nextest|build|b|check|c|clippy|bench|doc|d|tauri +build)($|[^[:alnum:]_.-])'
cargo=""; [[ $line =~ $builds ]] && cargo=1
gpu_mark "$line"
GPU_LABEL="${PWD##*/}: $line"
# why: a number of jobs that is set already stays (below), so Slipway is asked for no more than its usual 8 and counts
# no extra thread that cargo would not start. A `-j` in the command it reads itself.
[ -z "$cargo" ] || [ -z "${CARGO_BUILD_JOBS:-}" ] || TD_MAX_WORKERS="${TD_MAX_WORKERS:-8}"
# A cargo build waits for its target folder without holding a place in the queue (cargo-turn.sh).
if [ -n "$cargo" ]; then . "$(dirname "${BASH_SOURCE[0]}")/cargo-turn.sh"; cargo_slot_take "$(cargo_target_of "$line")"; else slot_take; fi
export JT_WORKERS="${JT_WORKERS:-$( [ -n "${GATE_EXCL_HELD:-}" ] && echo 4 || slot_workers )}"
# cargo takes every core by itself: hold it to what Slipway granted (without a grant it stays as it is).
if [ -n "$cargo" ] && [ -n "${TD_WORKERS:-}" ]; then
  # A smaller number that is already set stays.
  for v in CARGO_BUILD_JOBS RUST_TEST_THREADS; do
    { [ "${!v:-0}" -gt 0 ] && [ "${!v}" -le "$TD_WORKERS" ]; } 2>/dev/null || export "$v=$TD_WORKERS"
  done
fi
# why: an exported function reaches `bash -c` too: a typed `cargo test` runs its test programs side by side, and a typed
# `cargo nextest` is held to the grant (it does not read RUST_TEST_THREADS).
if [ -n "$cargo" ] && command -v cargo-nextest >/dev/null 2>&1; then
  TD_CARGO_TEST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })/cargo-test.mjs"; export TD_CARGO_TEST
  cargo() { case " $* " in *" test "*|*" t "*|*" nextest "*) node "$TD_CARGO_TEST" "$@" ;; *) command cargo "$@" ;; esac; }; export -f cargo
fi
# Vitest takes every core but one, and these variables beat its config and its command line: hold it to the grant. Where
# one file at a time, or fewer workers, are asked for anywhere in the repository, the run gets that number: an npm script
# hides which of them it is, so the smallest counts. Vitest 2 reads the older names.
if [ -n "${TD_WORKERS:-}" ]; then
  asked="$line $(git grep --untracked -hE 'max(Workers|Forks|Threads)|ileParallelism|no-file-parallelism' -- '*vite*.config.*' '*package.json' 2>/dev/null)"
  most=$TD_WORKERS
  [[ $asked =~ no-file-parallelism || $asked =~ ileParallelism[\ =:]+false ]] && most=1
  few='max(Workers|Forks|Threads)[ =:]+([0-9]+)'
  while [[ $asked =~ $few ]]; do
    n=${BASH_REMATCH[2]}
    [ "$n" -gt 0 ] && [ "$n" -lt "$most" ] && most=$n
    asked=${asked#*"${BASH_REMATCH[0]}"}
  done
  for v in VITEST_MAX_WORKERS VITEST_MAX_FORKS VITEST_MAX_THREADS; do
    { [ "${!v:-0}" -gt 0 ] && [ "${!v}" -le "$most" ]; } 2>/dev/null || export "$v=$most"
  done
  export VITEST_MIN_FORKS=1 VITEST_MIN_THREADS=1
fi
# One quoted argument that contains spaces is a whole command line ("npx next build"): run it through bash -c.
if [ "$#" -eq 1 ] && case "$1" in *" "*) true ;; *) false ;; esac; then bash -c "$1"; else "$@"; fi
rc=$?
[ -z "$cargo" ] || cargo_turn_end
exit "$rc"
