#!/usr/bin/env bash
# runner-turn.sh <run folder>: the queue part of runner.mjs: one place in the queue (slots.sh), held while the run goes,
# then the run with the workers it was given. <run folder>/turn.txt: the label, the command, the most workers it can use.
# The place is given back with the run's exit code when this shell ends. Not for direct use.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
{ IFS= read -r label; IFS= read -r cmd; IFS= read -r most; } < "$1/turn.txt"
. "$here/slots.sh"
# Not exported: only the request for this place reads them. "build" is memory by the job, which Slipway measures itself.
TD_KIND=build TD_LABEL="${label:0:80}" TD_COMMAND="$cmd" TD_MAX_WORKERS="$most"
slot_take
node "$here/runner.mjs" --run "$1" "$(slot_workers)"
