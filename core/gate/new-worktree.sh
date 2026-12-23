#!/usr/bin/env bash
# Create a builder worktree with safe node_modules junctions, BEFORE dispatching the builder.
#
#   new-worktree.sh <name> <branch> [base]     e.g. new-worktree.sh wB1 fix/foo origin/<integration branch>
#
# - Existing remote branch: checked out (local branch reset to origin/<branch>).
# - New branch: created from <base> (default origin/$TEAM_INTEGRATION_BRANCH).
# - Junctions for root/server/client/admin/tests node_modules point at the shared install in $SRC (default TEAM_SHARED_INSTALL_WORKTREE),
#   created with PowerShell New-Item -ItemType Junction, only when the source exists and the target is missing.
# - Refuses when the worktree folder already exists (prints what is there). Never deletes anything.
#   NEVER remove a worktree with `git worktree remove`: it follows the junctions and wipes the shared install. Slipway
#   removes a finished one by itself.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/config.sh"; team_need TEAM_SHARED_INSTALL_WORKTREE
# GATE_REPO: the MAIN checkout (the folder that owns .git); default derived from the current directory's repository
# (run it from inside the project), then from this script's repository.
_common="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || git -C "$HERE" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
[ -n "${GATE_REPO:-}" ] || [ -n "$_common" ] || { echo "Not inside a git repository: cd into the project or set GATE_REPO."; exit 2; }
REPO="${GATE_REPO:-$(dirname "$_common")}"
SRC="${SRC:-$REPO/.claude/worktrees/$TEAM_SHARED_INSTALL_WORKTREE}"
name="${1:-}"; branch="${2:-}"; base="${3:-origin/$TEAM_INTEGRATION_BRANCH}"
[ -n "$name" ] && [ -n "$branch" ] || { echo "usage: new-worktree.sh <name> <branch> [base]"; exit 2; }
WT="$REPO/.claude/worktrees/$name"
if [ -e "$WT" ]; then
  echo "EXISTS: $WT ($(git -C "$WT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'not a worktree')). Pick another name."
  exit 1
fi
git -C "$REPO" fetch -q origin || exit 2
if git -C "$REPO" show-ref --verify --quiet "refs/remotes/origin/$branch"; then
  git -C "$REPO" worktree add -q -B "$branch" "$WT" "origin/$branch" || exit 2
else
  git -C "$REPO" worktree add -q -b "$branch" "$WT" "$base" || exit 2
fi
for pkg in "" server client admin tests landing; do
  s="$SRC${pkg:+/$pkg}/node_modules"; t="$WT${pkg:+/$pkg}/node_modules"
  [ -d "$s" ] || { echo "skip ${pkg:-root}: no shared install at $s"; continue; }
  [ -e "$t" ] && { echo "skip ${pkg:-root}: $t exists"; continue; }
  [ -d "$WT${pkg:+/$pkg}" ] || { echo "skip ${pkg:-root}: package folder missing"; continue; }
  powershell.exe -NoProfile -Command "New-Item -ItemType Junction -Path '$(cygpath -w "$t")' -Target '$(cygpath -w "$s")' | Out-Null" \
    && echo "junction ${pkg:-root} -> $s"
done
n=$(git -C "$REPO" worktree list | wc -l)
[ "$n" -gt 25 ] && echo "WARNING: $n worktrees exist. The Cleanup page of Slipway says why each one stays."
echo "READY: $WT on $branch (base $base)"
