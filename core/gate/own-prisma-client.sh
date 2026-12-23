#!/usr/bin/env bash
# own-prisma-client.sh: give a batch worktree whose branch changes the Prisma schema its own generated client
# (owner decision 2026-11-27, learn R189).
#   bash ~/.claude/gate/own-prisma-client.sh           from inside the batch worktree: split once, then generate
#   bash ~/.claude/gate/own-prisma-client.sh --check   read-only: does this worktree have its own client, and does it
#                                                      match the worktree's schema?
# Why: server/node_modules of every worktree is a junction to the shared install (new-worktree.sh), so a plain
# `prisma generate` there rewrites the client that every other worktree and test run reads. The Master still
# regenerates the shared clients after the merge (regen-prisma-clients.sh); this script never writes them.
# Once per worktree (Windows):
#   1. Refuses in the main checkout, the shared-install worktree and the gate worktree, and when server/node_modules
#      is neither a junction nor a folder this script made.
#   2. Builds server/node_modules.own-building: one junction per entry of the shared server/node_modules, except
#      `.prisma` (left to prisma generate, about 25 MB) and `@prisma` (a real folder holding one junction per entry,
#      except `client`, which is copied, about 75 MB); plain files are copied. Node and jest resolve a junction to its
#      real path, so a junctioned @prisma/client would still load the shared .prisma folder: it must be a copy.
#      A failed build unlinks its own junctions first, then deletes the rest of that folder.
#   3. Unlinks the server/node_modules junction (a non-recursive delete of the link only: it fails on a real folder
#      and never touches the shared install), renames the built folder into its place and writes the marker file
#      `.own-prisma-client` (shared target and date) in it.
# Every run then: prisma generate in server/ with a dummy DATABASE_URL (no database call), and a check that the new
# client sits in this worktree, matches this worktree's schema, and that the shared client file did not change.
# Rerun it after every commit that changes the schema.
# Real-DB tests: run `bash ~/.claude/gate/jt.sh --rdb <tests>` from this worktree's tests/ as usual. Server code and
# tests resolve @prisma/client from <worktree>/server/node_modules, now the own copy, and the real-DB harness builds
# its template schema from this worktree's own migrations.
# Clean up: Slipway unlinks the inner junctions (marker file) before it deletes the worktree; never delete
# the folder by hand. Disk: about 100 MB per worktree.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
mode=run; [ "${1:-}" = "--check" ] && mode=check
command -v cygpath >/dev/null 2>&1 || { echo "own-prisma-client: Windows only (Git Bash)" >&2; exit 2; }
top="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "own-prisma-client: refused: not inside a git worktree" >&2; exit 2; }
main="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
name="$(basename "$top")"
if [ "$(cd "$top" && pwd -P)" = "$(cd "$main" && pwd -P)" ]; then echo "own-prisma-client: refused: this is the main checkout; run it from the batch worktree" >&2; exit 2; fi
for p in "${TEAM_SHARED_INSTALL_WORKTREE:-}" "${TEAM_GATE_WORKTREE:-}"; do
  [ -n "$p" ] && [ "$name" = "$p" ] && { echo "own-prisma-client: refused: $name is the shared-install or gate worktree" >&2; exit 2; }
done
srv="$top/server"; nm="$srv/node_modules"; marker="$nm/.own-prisma-client"
[ -r "$srv/prisma/schema.prisma" ] || { echo "own-prisma-client: refused: no server/prisma/schema.prisma in $top" >&2; exit 2; }
w() { cygpath -w "$1"; }
# same <file a> <file b>: equal schemas, spaces, tabs and CRs ignored (prisma generate reformats its copy; learn R183).
same() { [ -r "$1" ] && [ -r "$2" ] && cmp -s <(tr -d ' \t\r' < "$1") <(tr -d ' \t\r' < "$2"); }

if [ "$mode" = check ]; then
  [ -e "$marker" ] || { echo "SHARED: $nm is not an own client (no marker); run slipway worktree --own-client"; exit 1; }
  if same "$nm/.prisma/client/schema.prisma" "$srv/prisma/schema.prisma"; then echo "current: own client of $name matches its schema"; exit 0; fi
  echo "STALE: own client of $name does not match server/prisma/schema.prisma; run slipway worktree --own-client"; exit 1
fi

if [ ! -e "$marker" ]; then
  # The shared target of the junction; refuses a real folder this script did not make.
  shared="$(powershell.exe -NoProfile -Command "\$i = Get-Item -LiteralPath '$(w "$nm")' -Force -ErrorAction SilentlyContinue; if (\$i -and (\$i.Attributes -band [IO.FileAttributes]::ReparsePoint)) { [string]@(\$i.Target)[0] }" | tr -d '\r')"
  [ -n "$shared" ] || { echo "own-prisma-client: refused: $nm is not a junction to the shared install (and has no marker file)" >&2; exit 2; }
  shared="$(cygpath -u "$shared")"
  [ -d "$shared/@prisma/client" ] || { echo "own-prisma-client: refused: no @prisma/client in the shared target $shared" >&2; exit 2; }
  build="$srv/node_modules.own-building"
  [ -e "$build" ] && { echo "own-prisma-client: refused: $build exists from an earlier run; ask the Master (it holds junctions: never delete it by hand)" >&2; exit 2; }
  ps="$(mktemp --suffix=.ps1)"
  cat > "$ps" <<'PS'
param([string]$Src, [string]$Dst)
$ErrorActionPreference = 'Stop'
$links = New-Object System.Collections.Generic.List[string]
function Add-Link([string]$Path, [string]$Target) { New-Item -ItemType Junction -Path $Path -Target $Target | Out-Null; $links.Add($Path) }
try {
  New-Item -ItemType Directory -Path $Dst | Out-Null
  foreach ($e in Get-ChildItem -LiteralPath $Src -Force) {
    $d = Join-Path $Dst $e.Name
    if ($e.Name -eq '.prisma') { continue }
    if ($e.Name -eq '@prisma') {
      New-Item -ItemType Directory -Path $d | Out-Null
      foreach ($p in Get-ChildItem -LiteralPath $e.FullName -Force) {
        $pd = Join-Path $d $p.Name
        if ($p.Name -eq 'client') { Copy-Item -LiteralPath $p.FullName -Destination $pd -Recurse }
        elseif ($p.PSIsContainer) { Add-Link $pd $p.FullName }
        else { Copy-Item -LiteralPath $p.FullName -Destination $pd }
      }
    } elseif ($e.PSIsContainer) { Add-Link $d $e.FullName }
    else { Copy-Item -LiteralPath $e.FullName -Destination $d }
  }
  "built: $($links.Count) junctions"
} catch {
  # Unlink every junction this run made (link only), then delete what is left: only copies made here.
  foreach ($l in $links) { [IO.Directory]::Delete($l, $false) }
  if (Test-Path -LiteralPath $Dst) { [IO.Directory]::Delete($Dst, $true) }
  Write-Error "build failed and was undone: $_"
  exit 1
}
PS
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(w "$ps")" -Src "$(w "$shared")" -Dst "$(w "$build")" | tr -d '\r'; rc=${PIPESTATUS[0]}
  rm -f "$ps"
  [ "$rc" = 0 ] || { echo "FAIL: could not build the own node_modules (undone; server/node_modules is still the shared junction)" >&2; exit 1; }
  # Swap: unlink the junction (link only; Delete(path, false) fails on a real folder), then rename the built folder in.
  powershell.exe -NoProfile -Command "\$ErrorActionPreference='Stop'; \$n='$(w "$nm")'; if (-not ((Get-Item -LiteralPath \$n -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'not a junction' }; [IO.Directory]::Delete(\$n, \$false); Rename-Item -LiteralPath '$(w "$build")' -NewName 'node_modules'" \
    || { echo "FAIL: the swap did not finish; check $nm and $build by hand (both hold junctions: never delete them recursively)" >&2; exit 1; }
  printf 'shared=%s\ncreated=%s\n' "$shared" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$marker"
  echo "split: $nm is now a real folder with its own @prisma/client (shared entries are junctions to $shared)"
fi

shared="$(sed -n 's/^shared=//p' "$marker")"
before="$(stat -c %Y "$shared/.prisma/client/index.d.ts" 2>/dev/null || echo none)"
log="$(mktemp)"
if ( cd "$srv" && DATABASE_URL="mysql://x:x@127.0.0.1:1/x" npx --no-install prisma generate ) > "$log" 2>&1; then :; else
  echo "FAIL: prisma generate in $srv (last lines):"; tail -n 8 "$log"; rm -f "$log"; exit 1
fi
rm -f "$log"
after="$(stat -c %Y "$shared/.prisma/client/index.d.ts" 2>/dev/null || echo none)"
[ "$before" = "$after" ] || { echo "FAIL: the shared client in $shared changed during generate; tell the Master (run regen-prisma-clients.sh)"; exit 1; }
same "$nm/.prisma/client/schema.prisma" "$srv/prisma/schema.prisma" || { echo "FAIL: the own client does not match server/prisma/schema.prisma"; exit 1; }
echo "OK: own Prisma client of $name generated from its schema at $(git -C "$top" rev-parse --short=9 HEAD); run real-DB tests with jt.sh --rdb from its tests/"
