#!/usr/bin/env bash
# Remove MERGED builder worktrees safely (junction-safe). Dry run unless --apply.
#   clean-worktrees.sh [--apply] [name ...]     no names = every merged worktree except the shared-install and gate worktrees
#   clean-worktrees.sh [--apply] --unmerged <name>...   the named worktrees even when unmerged or dirty (owner decision 223);
#                                                       save their changes first. Every removal deletes the local branch too.
# Only worktrees in the folder new-worktree.sh uses (TEAM_WORKTREES_DIR, else <repo>/.claude/worktrees) are seen; a
# name that is not there is listed as not-found (learn R247).
# Run it right after each PR is merged (names = that batch's worktrees) and at the end of every /orchestrate run.
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/config.sh"   # exports the TEAM_* keys that clean-worktrees.ps1 reads
apply=""; names=()
pushed=""; unmerged=""
for a in "$@"; do case "$a" in --apply) apply="-Apply";; --include-pushed) pushed="-IncludePushed";; --unmerged) unmerged="-Unmerged";; *) names+=("$a");; esac; done
args=(-NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$HERE/clean-worktrees.ps1")")
[ -n "$unmerged" ] && args+=("$unmerged")
[ -n "$apply" ] && args+=("$apply")
[ -n "$pushed" ] && args+=("$pushed")
[ ${#names[@]} -gt 0 ] && args+=(-Names "$(IFS=,; echo "${names[*]}")")
powershell.exe "${args[@]}"; rc=$?
# Leftovers in the temp folder (old jest caches, browser profiles in scratchpads): never changes the exit code.
node "$(cygpath -w "$HERE/clean-temp.mjs")" ${apply:+--apply} || true
exit "$rc"
