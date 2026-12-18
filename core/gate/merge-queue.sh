#!/usr/bin/env bash
# merge-queue.sh: the merge queue (owner order 2026-12-18; machine key TEAM_MERGE_QUEUE, off unless it is `on`).
#   bash ~/.claude/gate/merge-queue.sh enabled
#   bash ~/.claude/gate/merge-queue.sh ready <pr> [--close <issue>]... [--note <text>] [--tests-from <file>] [--rdb-tests-from <file>] [--packages '<names>']
#   bash ~/.claude/gate/merge-queue.sh run [--dry-run [--assume-ready]] [--only <pr>,<pr>] [--no-window]
# The work is in merge-queue.mjs (read its head for the flow, the exit codes and the keys); this file only starts node.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v cygpath >/dev/null 2>&1 && here="$(cygpath -m "$here")"
exec node "$here/merge-queue.mjs" "$@"
