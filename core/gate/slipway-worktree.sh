#!/usr/bin/env bash
# slipway worktree <name> <branch> [<base>] | --own-client [--check]: a worktree with the links to the shared install; its own Prisma client
#
#   <name> <branch> [<base>]  makes .claude/worktrees/<name>, from any folder of the project (rules: new-worktree.sh). A branch that
#                             is on origin is checked out, a new one starts from <base>, else from the integration branch. A branch
#                             that changes server/prisma/schema.prisma gets its own Prisma client at once.
#   --own-client [--check]    inside a worktree, after a commit that changes the schema: makes or renews that client; --check only
#                             looks (rules: own-prisma-client.sh)
# The last line says READY with path, branch and base, or what is wrong. Exit: 0 good, 1 not made or incomplete, 2 wrong use.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
for a in "$@"; do case "$a" in remove|--remove) echo "slipway worktree: no command removes one: Slipway removes finished worktrees by itself, and git worktree lock <path> keeps one." >&2; exit 2 ;; esac; done
case "$*" in
  -h|--help) sed -n '2,/^set /{/^#/s/^# \{0,1\}//p}' "${BASH_SOURCE[0]}"; exit 0 ;;
  --own-client) exec bash "$here/own-prisma-client.sh" ;;
  "--own-client --check") exec bash "$here/own-prisma-client.sh" --check ;;
  ""|-*) echo "usage: slipway worktree <name> <branch> [<base>] | --own-client [--check]" >&2; exit 2 ;;
esac
out="$(bash "$here/new-worktree.sh" "$@")"; rc=$?
last="${out##*$'\n'}"
[ $rc = 0 ] || { printf '%s\n' "$out"; exit $rc; }
[ "$out" = "$last" ] || printf '%s\n' "${out%$'\n'*}"
. "$here/config.sh"
made="${last#READY: }"; wt="${made% on *}"
git -C "$wt" diff --quiet "origin/$TEAM_INTEGRATION_BRANCH...HEAD" -- server/prisma/schema.prisma
if [ $? = 1 ] && ! ( cd "$wt" && bash "$here/own-prisma-client.sh" ); then
  echo "INCOMPLETE: $made changes the Prisma schema and has no client of its own (see above). In it, run: slipway worktree --own-client"
  exit 1
fi
echo "$last"
