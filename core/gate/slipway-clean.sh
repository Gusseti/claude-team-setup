#!/usr/bin/env bash
# slipway clean: which worktrees and leftovers Slipway removes by itself, and which stay and why; it only shows
set -u
. "$(dirname "${BASH_SOURCE[0]}")/slipway.ask.sh"
show clean 60 clean "$@"
