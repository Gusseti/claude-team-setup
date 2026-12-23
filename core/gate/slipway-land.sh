#!/usr/bin/env bash
# slipway land <pr> [--close <issue>] [--note '<text>'] [--check '<command>'] [--no-wait] [--dry-run]: full check, merge, deploy, close; exit 3 = merged, not live
#
# Lands a PR to the end, from any folder of the project. Start it in the background, after the push, the review and the final PR body.
#   --close <issue>      close it when the merge is live; repeat it for more issues
#   --note '<text>'      goes into the closing comment
#   --check '<command>'  a test command on top of the project's checks and the related tests; repeat it for more
#   --no-wait            do not wait for the deploy
#   --dry-run            only the questions that come before the check
# It takes the integration branch in by itself, and stops at a conflict, a red check, a missing review or a missing PR line.
# The last line says what happened. Exit: 0 landed, 1 stopped and nothing merged, 2 wrong use, 3 merged but not live, so no
# issue is closed, 5 the Slipway app does not answer. The rules are in land.sh; this file only turns options into its form.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
args=(); cmds=()
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) sed -n '2,/^set /{/^#/s/^# \{0,1\}//p}' "${BASH_SOURCE[0]}"; exit 0 ;;
    --check) [ -n "${2:-}" ] || { echo "slipway land: --check takes a command" >&2; exit 2; }; cmds+=("$2"); shift ;;
    --close|--note) args+=("$1" "${2:-}"); [ $# = 1 ] || shift ;;
    --) echo "slipway land: a check command goes behind --check" >&2; exit 2 ;;
    *) args+=("$1") ;;
  esac
  shift
done
exec bash "$here/land.sh" "${args[@]}" --full-check -- "${cmds[@]}"
