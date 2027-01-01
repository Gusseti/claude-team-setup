#!/usr/bin/env bash
# runner-turn.sh <run folder>: the queue part of runner.mjs: one place in the queue (slots.sh), held while the run goes,
# then the run with the workers it was given. <run folder>/turn.txt: the label, the command, the most workers it can use,
# the MB one worker needs, then the cargo target folders of the run (cargo-turn.sh), one a line.
# The place is given back with the run's exit code when this shell ends. Not for direct use.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
folders=()
{ IFS= read -r label; IFS= read -r cmd; IFS= read -r most; IFS= read -r mb; while IFS= read -r line; do folders+=("$line"); done; } < "$1/turn.txt"
. "$here/slots.sh"
. "$here/cargo-turn.sh"
cargo_turn "${folders[@]}"
# Not exported: only the request for this place reads them. "build" is memory by the job, which Slipway measures itself.
TD_KIND=build TD_LABEL="${label:0:80}" TD_COMMAND="$cmd" TD_MAX_WORKERS="$most"
gpu_mark "$cmd"
GPU_LABEL="${PWD##*/}: $cmd"
slot_take
workers="$(slot_workers)"
# Without a grant of Slipway: no more workers than the free RAM carries.
if [ -z "${TD_WORKERS:-}" ] && [ -n "$mb" ]; then
  fit="$(TEAM_JT_WORKER_MB="$mb" slot_ram_workers)"
  [ -z "$fit" ] || [ "$fit" -ge "$workers" ] || workers="$fit"
fi
node "$here/runner.mjs" --run "$1" "$workers"
rc=$?
cargo_turn_end
exit "$rc"
