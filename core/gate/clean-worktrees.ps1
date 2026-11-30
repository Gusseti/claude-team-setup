# Safe removal of merged builder worktrees under <repo>\.claude\worktrees (junction-safe).
#   clean-worktrees.ps1 [-Apply] [-IncludePushed] [-Names wFX1,wB2] [-Keep wX]
# Default is a dry run over every worktree except the shared-install and gate worktrees (TEAM_SHARED_INSTALL_WORKTREE, TEAM_GATE_WORKTREE) and -Keep. -Names limits it to those.
# A worktree is removed only when: no tracked changes, its branch is merged (PR merged or contained in origin/$ib),
# and no unpushed local commits. Order: copy agent-memory/reports to the main repo, unlink node_modules junctions
# (non-recursive), refuse if any reparse point is left, check the shared install, delete folder, prune, delete local branch.
# NEVER use `git worktree remove`: it follows the junctions and wipes the shared install.
# Skipped, never half-removed (#2914): a worktree git reports as locked ("SKIPPED (locked)") and one whose folder a live
# process holds, e.g. a session with its cwd there ("SKIPPED (held: a live session cwd or an open handle; for a finished thread, archive it in the app and retry)"). The held check is a rename probe done
# BEFORE anything is changed (dry run included); with -Apply the folder is first renamed to <name>.deleting, which is the
# all-or-nothing step: no junction is unlinked and no file deleted unless that rename worked.
# Tracked edits to CLAUDE.md and .claude/settings.json (the owner keeps local edits there) do not count as dirty; they
# are listed as "ignoring tracked edits" so nothing is hidden.
# -Unmerged (owner decision 223) removes the NAMED worktrees whether or not they are merged or clean: it needs -Names,
# refuses the shared-install and gate worktrees, and keeps the locked, held, rename-first and junction-unlink steps.
# Save what matters first. Every removal also deletes the worktree's local branch and prints its last commit.
param([switch]$Apply, [switch]$IncludePushed, [switch]$Unmerged, [string[]]$Names = @(), [string[]]$Keep = @())
$ErrorActionPreference = 'Stop'
# Config: the TEAM_* keys come from the environment (clean-worktrees.sh exports them) or, when run directly, from team-setup.env (plain values only).
$envFile = if ($env:TEAM_SETUP_ENV) { $env:TEAM_SETUP_ENV } else { Join-Path $PSScriptRoot 'team-setup.env' }
if (Test-Path $envFile) { foreach ($cl in Get-Content $envFile) { if ($cl -match '^\s*(TEAM_[A-Z_]+)="?([^"$#]*)"?\s*(#.*)?$' -and -not [Environment]::GetEnvironmentVariable($Matches[1])) { [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim()) } } }
$ib = if ($env:TEAM_INTEGRATION_BRANCH) { $env:TEAM_INTEGRATION_BRANCH } else { 'staging' }
$sharedWt = $env:TEAM_SHARED_INSTALL_WORKTREE; if (-not $sharedWt) { throw 'TEAM_SHARED_INSTALL_WORKTREE is not set in team-setup.env' }
$Names = @($Names | ForEach-Object { $_ -split ',' } | Where-Object { $_ }); $Keep = @($Keep | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
# Repo: GATE_REPO, else the repository of the current directory (run from inside the project), else this script's repository.
$common = $null
if (-not $env:GATE_REPO) { $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $common = git rev-parse --path-format=absolute --git-common-dir 2>$null; if (-not $common) { $common = git -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir 2>$null }; $ErrorActionPreference = $eap }
if (-not $env:GATE_REPO -and -not $common) { throw 'Not inside a git repository: cd into the project or set GATE_REPO.' }
$repo = if ($env:GATE_REPO) { $env:GATE_REPO } else { Split-Path $common }
Set-Location $repo
$ghRepo = (git remote get-url origin) -replace '.*github.com[:/]', '' -replace '\.git$', ''
$wtRoot = if ($env:TEAM_WORKTREES_DIR) { $env:TEAM_WORKTREES_DIR.Replace('/', '\') } else { Join-Path $repo '.claude\worktrees' }
$protected = @($sharedWt, $env:TEAM_GATE_WORKTREE | Where-Object { $_ }) + $Keep
if ($Unmerged) {
  if ($Names.Count -eq 0) { throw 'refused: -Unmerged removes only named worktrees; pass -Names' }
  $bad = @($Names | Where-Object { $protected -contains $_ })
  if ($bad.Count -gt 0) { throw "refused: -Unmerged never removes the shared-install or gate worktree: $($bad -join ', ')" }
}
$shared = Join-Path $wtRoot "$sharedWt\tests\node_modules\typescript"
if (-not (Test-Path $shared)) { throw "shared install check failed before start: $shared" }
git fetch -q origin

$entries = @(); $cur = @{}
foreach ($l in ((git worktree list --porcelain | Out-String) -split "`n")) {
  $l = $l.Trim()
  if ($l -like 'worktree *') { if ($cur.path) { $entries += [pscustomobject]$cur }; $cur = @{ path = $l.Substring(9).Replace('/', '\') } }
  elseif ($l -like 'HEAD *') { $cur.head = $l.Substring(5) }
  elseif ($l -like 'branch *') { $cur.branch = $l.Substring(7) }
  elseif ($l -eq 'detached') { $cur.branch = '' }
  elseif ($l -eq 'locked' -or $l -like 'locked *') { $cur.locked = $true }
}
if ($cur.path) { $entries += [pscustomobject]$cur }

# Move a folder; $false when something holds it (a process cwd, an open handle without delete sharing).
function Move-Folder([string]$From, [string]$To) { try { [IO.Directory]::Move($From, $To); return $true } catch { return $false } }
# learn R188: $true when every commit of <commit> that origin/<ib> lacks is a two-parent merge whose parents are both in
# origin/<ib> and whose tree is git's own automatic merge (no hand resolution): such a branch holds nothing unique
# (B409: a "sync with staging" merge read as unmerged, then as local-ahead-of-remote).
function Test-OnlyCleanMerges([string]$Commit) {
  if (@(git rev-list --no-merges "origin/$ib..$Commit" 2>$null).Count -ne 0) { return $false }
  $mrg = @(git rev-list --merges "origin/$ib..$Commit" 2>$null)
  if ($mrg.Count -eq 0) { return $false }
  foreach ($m in $mrg) {
    $par = @(((git rev-list --parents -n 1 $m) -split ' ') | Select-Object -Skip 1)
    if ($par.Count -ne 2) { return $false }
    foreach ($p in $par) { git merge-base --is-ancestor $p origin/$ib 2>$null; if ($LASTEXITCODE -ne 0) { return $false } }
    $auto = @(git merge-tree --write-tree @par 2>$null)[0]
    if ($LASTEXITCODE -ne 0 -or $auto -ne (git rev-parse "$m^{tree}")) { return $false }
  }
  return $true
}
$ignoredTracked = @('CLAUDE.md', '.claude/settings.json')
$removed = 0; $skipped = @()
foreach ($e in $entries) {
  $name = Split-Path $e.path -Leaf
  if ((Split-Path $e.path -Parent) -ne $wtRoot) { continue }
  if ($protected -contains $name) { continue }
  if ($Names.Count -gt 0 -and $Names -notcontains $name) { continue }
  if (-not (Test-Path $e.path)) { git worktree prune; continue }
  if ($e.locked) { $skipped += "$name SKIPPED (locked)"; continue }
  $branch = if ($e.branch) { $e.branch -replace '^refs/heads/', '' } else { '' }
  if ($Unmerged) {
    # Named on purpose (owner decision 223): no merged or clean check; what is thrown away is printed.
    $nt = @(git -C $e.path status --porcelain 2>$null | Where-Object { $_ -notmatch '^\?\?' }).Count
    $ign = " [unmerged mode: $nt tracked change(s) discarded, head $(git rev-parse --short $e.head)]"
  } else {
  $tracked = @(git -C $e.path status --porcelain 2>$null | Where-Object { $_ -notmatch '^\?\?' })
  $real = @($tracked | Where-Object { $ignoredTracked -notcontains $_.Substring(3).Trim().Trim('"') })
  if ($real.Count -gt 0) { $skipped += "$name tracked-changes"; continue }
  $ign = if ($tracked.Count -gt 0) { ' [ignoring tracked edits: ' + (($tracked | ForEach-Object { $_.Substring(3).Trim().Trim('"') }) -join ', ') + ']' } else { '' }
  $merged = $false
  if ($branch) {
    $cnt = gh pr list --repo $ghRepo --head $branch --state merged --json number --jq 'length' 2>$null
    if ($cnt -and [int]$cnt -ge 1) { $merged = $true }
  }
  if (-not $merged) { git merge-base --is-ancestor $e.head origin/$ib 2>$null; if ($LASTEXITCODE -eq 0) { $merged = $true } }
  if (-not $merged -and $e.head -and (Test-OnlyCleanMerges $e.head)) { $merged = $true }
  if (-not $merged -and $IncludePushed -and $branch) {
    # no PR needed: the work is safe on origin when the local branch equals origin/<branch>
    $r = & cmd /c "git rev-parse --verify -q origin/$branch 2>nul"
    if ($LASTEXITCODE -eq 0 -and $r -eq (git rev-parse $branch)) { $merged = $true }
  }
  if (-not $merged) { $skipped += "$name unmerged ($branch)"; continue }
  if ($branch) {
    $remote = & cmd /c "git rev-parse --verify -q origin/$branch 2>nul"; if ($LASTEXITCODE -ne 0) { $remote = '' }
    $local = git rev-parse $branch
    if ($remote -and $remote -ne $local) {
      git merge-base --is-ancestor $local origin/$ib 2>$null
      if ($LASTEXITCODE -ne 0 -and -not (Test-OnlyCleanMerges $local)) { $skipped += "$name local-ahead-of-remote ($branch)"; continue }
    }
  }
  }
  # shortcut: a rename probe sees what makes Windows refuse to delete the folder (a process cwd, a handle without delete
  # sharing) but not a handle opened with FILE_SHARE_DELETE, which does not block a delete either; no process listing is
  # needed, upgrade to a handle scan only if a false "free" is ever seen.
  $probe = "$($e.path).probe"
  if (-not $Apply) {
    if (-not (Move-Folder $e.path $probe)) { $skipped += "$name SKIPPED (held: a live session cwd or an open handle; for a finished thread, archive it in the app and retry)"; continue }
    if (-not (Move-Folder $probe $e.path)) { throw "PROBE RENAME-BACK FAILED: $probe must be renamed to $($e.path) by hand. STOP" }
    "WOULD REMOVE $name ($branch)$ign"; $removed++; continue
  }
  # All-or-nothing: move the whole folder aside first. When that fails nothing was touched; afterwards no process holds it.
  $work = "$($e.path).deleting"
  if (Test-Path -LiteralPath $work) { $skipped += "$name still-exists ($work)"; continue }
  if (-not (Move-Folder $e.path $work)) { $skipped += "$name SKIPPED (held: a live session cwd or an open handle; for a finished thread, archive it in the app and retry)"; continue }
  foreach ($sub in @('.claude\agent-memory', '.claude\reports')) {
    $src = Join-Path $work $sub
    if (Test-Path $src) {
      $dst = Join-Path $repo $sub
      Get-ChildItem -Path $src -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $target = Join-Path $dst $_.FullName.Substring($src.Length).TrimStart('\')
        if (-not (Test-Path $target)) { New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null; Copy-Item -LiteralPath $_.FullName -Destination $target }
      }
    }
  }
  foreach ($d in @('', 'server', 'client', 'admin', 'tests', 'landing')) {
    $p = Join-Path (Join-Path $work $d) 'node_modules'
    if (Test-Path -LiteralPath $p) {
      $it = Get-Item -LiteralPath $p -Force
      if ($it.Attributes -band [IO.FileAttributes]::ReparsePoint) { [IO.Directory]::Delete($p, $false) }
      elseif (Test-Path -LiteralPath (Join-Path $p '.own-prisma-client')) {
        # An own Prisma client (own-prisma-client.sh, learn R189): a real node_modules whose entries, and the entries of
        # its real scope folders, are junctions into the shared install. Unlink those links only (non-recursive).
        $levels = @($p) + @(Get-ChildItem -LiteralPath $p -Directory -Force -Filter '@*' | Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } | ForEach-Object { $_.FullName })
        foreach ($lv in $levels) {
          Get-ChildItem -LiteralPath $lv -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { [IO.Directory]::Delete($_.FullName, $false) }
        }
      }
    }
  }
  # self-links (a symlink inside this worktree pointing at a folder inside the same worktree) are safe to unlink
  Get-ChildItem -Path $work -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue | ForEach-Object {
    $t = @($_.Target)[0]
    if ($t -and ($t.Replace('/', '\') -like ($e.path + '\*')) -and ($_.FullName -notmatch 'node_modules')) { [IO.Directory]::Delete($_.FullName, $false) }
  }
  $left = Get-ChildItem -Path $work -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($left) { if (-not (Move-Folder $work $e.path)) { throw "RENAME-BACK FAILED: $work must be renamed to $($e.path) by hand. STOP" }; $skipped += "$name reparse-point-left ($($left.FullName))"; continue }
  if (-not (Test-Path $shared)) { throw "SHARED INSTALL MISSING after unlinking ${name}: STOP" }
  try { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction Stop } catch { $skipped += "$name PARTLY DELETED, finish by hand: $work"; continue }
  if (Test-Path -LiteralPath $work) { $skipped += "$name still-exists ($work)"; continue }
  git worktree prune
  # The local branch goes too (owner decision 223: 168 local branches had piled up); its last commit stays in the line.
  $bnote = ''
  if ($branch) {
    $bsha = git rev-parse --short $branch 2>$null
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; git branch -D $branch 2>$null | Out-Null; $brc = $LASTEXITCODE; $ErrorActionPreference = $eap
    $bnote = if ($brc -eq 0) { " (local branch $branch deleted, was $bsha)" } else { " (local branch $branch NOT deleted)" }
  }
  if (-not (Test-Path $shared)) { throw "SHARED INSTALL MISSING after deleting ${name}: STOP" }
  "REMOVED $name$bnote$ign"
  $removed++
}
$seen = @($entries | Where-Object { (Split-Path $_.path -Parent) -eq $wtRoot } | ForEach-Object { Split-Path $_.path -Leaf })
foreach ($n in $Names) { if ($seen -notcontains $n) { $skipped += "$n not-found (no worktree of that name under $wtRoot; only that folder is cleaned, so make worktrees with new-worktree.sh)" } }
"removed/would-remove: $removed"; "skipped: $($skipped.Count)"; $skipped | ForEach-Object { "  $_" }
"shared install intact: $(Test-Path $shared)"
