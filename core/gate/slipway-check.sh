#!/usr/bin/env bash
# slipway check [<pr>] [--full [--check '<command>']]: the quick checks of a PR before its review; --full: the full check with receipt
#
# From any folder of the PR's worktree. Without a number it takes the open PR of the current branch. It never merges.
#   --full               the full check, for a PR that slipway land cannot take (a migration)
#   --check '<command>'  with --full: a test command on top of the project's checks and the related tests; repeat it for more
# Exit: 0 passed, 1 not good, 2 wrong use or refused. The rules are in check-receipt.sh; this file only turns options into its form.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
stop() { echo "slipway: check: $*" >&2; exit 2; }
pr=""; full=""; cmds=()
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) sed -n '2,/^set /{/^#/s/^# \{0,1\}//p}' "${BASH_SOURCE[0]}"; exit 0 ;;
    --full) full=1 ;;
    --check) [ -n "${2:-}" ] || stop "--check takes a command"; cmds+=("$2"); shift ;;
    ''|*[!0-9]*) stop "unknown argument '$1' (a test command goes behind --check)" ;;
    *) [ -z "$pr" ] || stop "one PR number, not two"; pr="$1" ;;
  esac
  shift
done
[ -n "$full" ] || [ "${#cmds[@]}" = 0 ] || stop "--check needs --full"
if [ -z "$pr" ]; then
  . "$here/config.sh"; team_need TEAM_GH_REPO
  branch="$(git symbolic-ref -q --short HEAD)" || stop "this folder is on no branch: give the PR number"
  pr="$(gh pr list -R "$TEAM_GH_REPO" --head "$branch" --state open --json number --jq '.[].number')" || stop "GitHub did not say which PR belongs to $branch: give its number"
  pr="$(echo ${pr//$'\r'/})"
  case "$pr" in
    '') stop "there is no open PR of the branch $branch" ;;
    *' '*) stop "more than one open PR of the branch $branch ($pr): give the number" ;;
  esac
fi
[ -z "$full" ] && exec bash "$here/check-receipt.sh" --quick "$pr"
exec bash "$here/check-receipt.sh" --all "$pr" "${cmds[@]}"
