#!/usr/bin/env bash
# Remove MERGED builder worktrees safely (junction-safe). Dry run unless --apply.
#   clean-worktrees.sh [--apply] [name ...]     no names = every merged worktree except the shared-install and gate worktrees
# Run it right after each PR is merged (names = that batch's worktrees) and at the end of every /orchestrate run.
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/config.sh"   # exports the TEAM_* keys that clean-worktrees.ps1 reads
apply=""; names=()
pushed=""
for a in "$@"; do case "$a" in --apply) apply="-Apply";; --include-pushed) pushed="-IncludePushed";; *) names+=("$a");; esac; done
args=(-NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$HERE/clean-worktrees.ps1")")
[ -n "$apply" ] && args+=("$apply")
[ -n "$pushed" ] && args+=("$pushed")
[ ${#names[@]} -gt 0 ] && args+=(-Names "$(IFS=,; echo "${names[*]}")")
exec powershell.exe "${args[@]}"
