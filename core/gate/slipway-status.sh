#!/usr/bin/env bash
# slipway status: what runs, what waits and what holds it, and whether another team fits
set -u
. "$(dirname "${BASH_SOURCE[0]}")/slipway.ask.sh"
show status 5 summary "$@"
