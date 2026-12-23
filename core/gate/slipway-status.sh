#!/usr/bin/env bash
# slipway status: what runs, what waits and what holds it, and whether another team fits
set -u
port="${TESTDECK_PORT:-47123}"
[ $# = 0 ] || { echo "slipway status takes no options" >&2; exit 2; }
curl -sf --noproxy '*' --connect-timeout 1 --max-time 5 "http://127.0.0.1:$port/summary" && exit 0
if curl -sf --noproxy '*' --connect-timeout 1 --max-time 3 "http://127.0.0.1:$port/health" >/dev/null; then
  echo "slipway: the running app is older than this command. The setup repository installs a new one: scripts/testdeck-swap.sh" >&2; exit 5
fi
echo "slipway: the Slipway app does not answer on port $port. Tests still run, two at a time. Start it from the Start menu." >&2
exit 5
