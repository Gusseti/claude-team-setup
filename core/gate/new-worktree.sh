#!/usr/bin/env bash
# Create a builder worktree with safe node_modules junctions, BEFORE dispatching the builder.
#
#   new-worktree.sh <name> <branch> [base]     e.g. new-worktree.sh wB1 fix/foo origin/<integration branch>
#
# - A branch that is on origin is checked out at the commit of origin; a new one starts from <base> (default
#   origin/$TEAM_INTEGRATION_BRANCH). A base that names a branch and is behind origin, or not on this computer, is taken from origin.
# - The links for root/server/client/admin/tests/landing node_modules point at the shared install in $SRC (default
#   TEAM_SHARED_INSTALL_WORKTREE). They are junctions, made with PowerShell.
# - "NOT MADE" or "REFUSED": nothing was made or moved, so a commit that is not on origin stays where it is. "INCOMPLETE": the folder
#   is there and the lines say what it lacks. Never deletes anything.
#   NEVER remove a worktree with `git worktree remove`: it follows the junctions and wipes the shared install. Slipway
#   removes a finished one by itself.
# Exit: 0 ready (the last line says path, branch and base), 1 not made or incomplete, 2 wrong use.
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
[ $# -le 3 ] && [ -n "$name" ] && [ -n "$branch" ] || { echo "usage: new-worktree.sh <name> <branch> [base]"; exit 2; }
case "$name" in [!A-Za-z0-9_]*|*[!A-Za-z0-9._-]*|*..*|*.) echo "REFUSED: '$name' is not a folder name: letters, digits, '.', '_' and '-' only."; exit 2 ;; esac
case "$branch" in -*|origin/*|refs/*) false ;; *) git check-ref-format "refs/heads/$branch" ;; esac \
  || { echo "REFUSED: '$branch' is not a branch name (write it without origin/)."; exit 2; }
case "$base" in HEAD|HEAD[~^@]*|@*) echo "REFUSED: name a branch or a commit as the base: HEAD would be the one of the main checkout."; exit 2 ;; esac
WT="$REPO/.claude/worktrees/$name"
# Making the folder is the claim on the name, so of two calls at the same moment only one goes on. Left empty, it goes again.
mkdir -p "${WT%/*}"
if ! mkdir "$WT" 2>/dev/null; then
  [ -e "$WT" ] || { echo "NOT MADE: cannot make the folder $WT."; exit 1; }
  echo "EXISTS: $WT ($([ -e "$WT/.git" ] && git -C "$WT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'no worktree yet')). Another call made it or is making it: do not use it from this one, pick another name."
  exit 1
fi
trap 'rmdir "$WT" 2>/dev/null' EXIT
no() { echo "NOT MADE: $1"; exit 1; }
g() { git -C "$REPO" "$@"; }
[ ! -e "$SRC.old" ] || no "a renewal of the shared install runs now or stopped half-way; 'slipway packages' says which."
# All worktrees share the refs, and two fetches at the same moment fail with "cannot lock ref".
for i in 1 2 3 4 5; do
  err="$(g fetch -q origin 2>&1)" && break
  [ $i -lt 5 ] || no "git fetch failed: $(printf '%s' "$err" | tr '\n' ' ')"
  sleep "0.$((RANDOM % 7 + 2))"
done

# Without case: on Windows Fix/a and fix/a are one file, so making the one moves the other.
at="$(g worktree list --porcelain | awk -v b="branch refs/heads/$branch" '/^worktree /{ w = substr($0, 10) } tolower($0) == tolower(b) { print substr($0, 19) " is checked out in " w }')"
[ -z "$at" ] || no "$at. Pick another branch name."
twin="$(g for-each-ref --format='%(refname:lstrip=2)' refs/heads | awk -v b="$branch" '$0 != b && tolower($0) == tolower(b)')"
[ -z "$twin" ] || no "this computer has the branch as $twin. Write it that way, or pick another branch name."
# The branch counts as one of origin only while origin has it: the ref here outlives a branch that was deleted there.
rc=2
if g show-ref --verify --quiet "refs/remotes/origin/$branch"; then g ls-remote --exit-code --heads origin "refs/heads/$branch" > /dev/null; rc=$?; fi
case $rc in
  0) [ $# -lt 3 ] || echo "note: $branch is on origin, so it starts there and not at $base"
     base="origin/$branch" ;;
  2) if g show-ref --verify --quiet "refs/remotes/origin/$base"; then
       if g show-ref --verify --quiet "refs/heads/$base"; then g merge-base --is-ancestor "refs/heads/$base" "refs/remotes/origin/$base"
       else ! g rev-parse -q --verify "$base^{commit}" > /dev/null; fi && base="origin/$base"
     fi
     g rev-parse -q --verify "$base^{commit}" > /dev/null || no "there is no base $base." ;;
  *) no "origin does not say whether it has $branch." ;;
esac
# -B moves a local branch to the base. Compared with the base itself: a ref of origin may be of a branch that is gone there.
if g show-ref --verify --quiet "refs/heads/$branch"; then
  n="$(g rev-list --count "refs/heads/$branch" --not "$base")" || no "git cannot read the branch $branch."
  [ "$n" = 0 ] || no "the branch $branch on this computer has $n commit(s) that $base does not hold, and this would move it away from them. Push it, or pick another branch name."
fi
[ -d "$SRC" ] || [ -z "$(g ls-tree --name-only "$base" -- {,server/,client/,admin/,tests/,landing/}package-lock.json)" ] \
  || no "there is no shared install at $SRC."

g worktree add -q -B "$branch" "$WT" "$base" || { rmdir "$WT" 2>/dev/null; [ ! -e "$WT" ] || { echo "INCOMPLETE: git stopped after it made $WT (see above): it has no node_modules link, and files may be missing."; exit 1; }; no "git worktree add failed (see above)."; }
missing=()
for pkg in "" server client admin tests landing; do
  s="$SRC${pkg:+/$pkg}/node_modules"; t="$WT${pkg:+/$pkg}/node_modules"
  [ -d "$WT${pkg:+/$pkg}" ] || { echo "skip ${pkg:-root}: package folder missing"; continue; }
  [ -e "$t" ] && { echo "skip ${pkg:-root}: $t exists"; continue; }
  if [ ! -d "$s" ]; then
    if [ -e "${t%node_modules}package-lock.json" ]; then missing+=("${pkg:+$pkg/}node_modules: the shared install has none at $s"); else echo "skip ${pkg:-root}: no shared install at $s"; fi
    continue
  fi
  link="New-Item -ItemType Junction -Path '$(cygpath -w "$t")' -Target '$(cygpath -w "$s")'"
  powershell.exe -NoProfile -Command "$link | Out-Null"
  # Looked at, not believed: PowerShell can end with 0 after a failed New-Item.
  if [ -d "$t" ]; then echo "junction ${pkg:-root} -> $s"; else missing+=("${pkg:+$pkg/}node_modules: $link"); fi
done
n=$(g worktree list | wc -l)
[ "$n" -gt 25 ] && echo "WARNING: $n worktrees exist. The Cleanup page of Slipway says why each one stays."
if [ ${#missing[@]} -gt 0 ]; then
  echo "INCOMPLETE: $WT on $branch (base $base) is there, without these links. A line with New-Item is the PowerShell command that makes the link:"
  printf '  %s\n' "${missing[@]}"
  exit 1
fi
echo "READY: $WT on $branch (base $base)"
