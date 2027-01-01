#!/usr/bin/env bash
# slipway status: what runs, what waits and what holds it, and whether another team fits
set -u
. "$(dirname "${BASH_SOURCE[0]}")/slipway.ask.sh"
( show status 5 summary "$@" ); rc=$?
# Without the app the card's turns are those of the file queue (gpu-turn.sh).
[ $rc != 5 ] || { . "$(dirname "${BASH_SOURCE[0]}")/gpu-turn.sh"; gpu_status; }
exit $rc
