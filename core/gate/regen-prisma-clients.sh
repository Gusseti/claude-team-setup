#!/usr/bin/env bash
# regen-prisma-clients.sh: regenerate BOTH shared Prisma clients from origin/$TEAM_INTEGRATION_BRANCH (Master only, after a migration merge).
#   bash ~/.claude/gate/regen-prisma-clients.sh --check [<token>...]   read-only: say whether each client matches origin/$TEAM_INTEGRATION_BRANCH
#   bash ~/.claude/gate/regen-prisma-clients.sh [<token>...]           regenerate when stale, then check
# The two clients: the main checkout (server/node_modules) and the shared install .claude/worktrees/<TEAM_SHARED_INSTALL_WORKTREE> (every worktree
# junctions to one of them). A client is current when the schema.prisma copy Prisma writes next to it equals
# origin/$TEAM_INTEGRATION_BRANCH:server/prisma/schema.prisma, spaces and tabs ignored (prisma generate reformats its copy, so an
# unformatted schema never matched byte for byte and --check said STALE right after a good regenerate; learn R183). Each <token> (a new model or field name) must also be in the client types.
# The real run takes the whole test queue (slot_excl, like the gate): it waits until running test slots drain and holds
# new ones for the minute it needs, so no test run reads a half-written client. No database call: prisma generate only,
# with a dummy DATABASE_URL so a local .env value is never used. Never run it from an unmerged branch (learn B148).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
team_need TEAM_SHARED_INSTALL_WORKTREE
REPO="${GATE_REPO:-$TEAM_REPO}"
[ -n "$REPO" ] || { echo "config: set TEAM_REPO in $TEAM_SETUP_ENV or GATE_REPO" >&2; exit 2; }
TARGETS=("$REPO/server" "$REPO/.claude/worktrees/$TEAM_SHARED_INSTALL_WORKTREE/server")
TMP_NAME="zz-master-staging.tmp.prisma"
MODE=run
[ "${1:-}" = "--check" ] && { MODE=check; shift; }

git -C "$REPO" fetch -q origin "$TEAM_INTEGRATION_BRANCH" || { echo "regen: git fetch failed" >&2; exit 2; }
SHA="$(git -C "$REPO" rev-parse --short=9 origin/$TEAM_INTEGRATION_BRANCH)"
WANT="$(mktemp)"
cleanup() { rm -f "$WANT"; local d; for d in "${TARGETS[@]}"; do rm -f "$d/prisma/$TMP_NAME"; done; }
trap cleanup EXIT
git -C "$REPO" show origin/$TEAM_INTEGRATION_BRANCH:server/prisma/schema.prisma | tr -d ' \t\r' > "$WANT"
[ -s "$WANT" ] || { echo "regen: could not read origin/$TEAM_INTEGRATION_BRANCH:server/prisma/schema.prisma" >&2; exit 2; }

# check [<token>...]: one line per client; returns 1 when a client is stale or lacks a token.
check() {
  local bad=0 d c t
  for d in "${TARGETS[@]}"; do
    c="$d/node_modules/.prisma/client"
    if [ -r "$c/schema.prisma" ] && tr -d ' \t\r' < "$c/schema.prisma" | cmp -s - "$WANT"; then echo "current: $d"
    else echo "STALE:   $d"; bad=1; fi
    for t in "$@"; do
      grep -q -- "$t" "$c/index.d.ts" 2>/dev/null || { echo "MISSING: '$t' in the client types of $d"; bad=1; }
    done
  done
  return $bad
}

if [ "$MODE" = check ]; then
  check "$@"; rc=$?
  [ $rc -eq 0 ] && echo "OK: both shared Prisma clients match origin/$TEAM_INTEGRATION_BRANCH $SHA" || echo "STALE: run regen-prisma-clients.sh (origin/$TEAM_INTEGRATION_BRANCH $SHA)"
  exit $rc
fi

if check "$@" >/dev/null; then
  echo "OK: both shared Prisma clients already match origin/$TEAM_INTEGRATION_BRANCH $SHA; nothing to do"
  exit 0
fi

# Whole queue, same lock order as the gate. slot_excl sets its own EXIT trap, so the cleanup is chained after it.
. "$(dirname "${BASH_SOURCE[0]}")/slots.sh"
slot_excl
QUEUE_TRAP="$(trap -p EXIT | sed -E "s/^trap -- '(.*)' EXIT\$/\\1/")"
trap "${QUEUE_TRAP:-:}; cleanup" EXIT

fail=0
for d in "${TARGETS[@]}"; do
  [ -d "$d/prisma" ] || { echo "FAIL: $d/prisma is missing"; fail=1; continue; }
  # The schema must sit under this server/ folder, so the client lands in ITS node_modules.
  git -C "$REPO" show origin/$TEAM_INTEGRATION_BRANCH:server/prisma/schema.prisma > "$d/prisma/$TMP_NAME"
  if ( cd "$d" && DATABASE_URL="mysql://x:x@127.0.0.1:1/x" npx prisma generate --schema "prisma/$TMP_NAME" ) > "${TMPDIR:-/tmp}/regen-prisma-$$.log" 2>&1; then
    echo "generated: $d"
  else
    echo "FAIL: prisma generate in $d (last lines):"; tail -n 8 "${TMPDIR:-/tmp}/regen-prisma-$$.log"; fail=1
  fi
  rm -f "$d/prisma/$TMP_NAME"
done

check "$@"; rc=$?
if [ $fail -eq 0 ] && [ $rc -eq 0 ]; then
  echo "OK: both shared Prisma clients regenerated from origin/$TEAM_INTEGRATION_BRANCH $SHA. Note it in master-status.md."
  exit 0
fi
echo "FAIL: a shared Prisma client is still stale (origin/$TEAM_INTEGRATION_BRANCH $SHA). Do not let batches run real-DB tests until this is fixed."
exit 1
