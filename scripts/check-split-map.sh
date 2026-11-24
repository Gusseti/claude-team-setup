#!/usr/bin/env bash
# check-split-map.sh: fail (exit 1) when an old rule line has no row in docs/split-map.md.
# The old lines are the non-empty lines of the rule files as they were at commit 1f28faf (the last version before the
# split into core/ and a project overlay), read with `git show`; a clone needs the full history for that.
# Optional argument: the first project's CLAUDE.md as it was before the split (not in this repository); its rows are then
# checked too (file label "project CLAUDE.md").
set -u
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 2
OLD=1f28faf; MAP=docs/split-map.md
[ -r "$MAP" ] || { echo "check-split-map: $MAP missing"; exit 2; }
git cat-file -e "$OLD^{commit}" 2>/dev/null || { echo "check-split-map: commit $OLD not found (fetch the full history)"; exit 2; }
files="commands/orchestrate.md skills/master-dispatch/SKILL.md skills/master-dispatch/learn.md claude/CLAUDE.md"
for r in backend check documenter explorer frontend migration quick reviewer tester; do files="$files agents/$r.md"; done
declare -A have
while IFS= read -r k; do have["$k"]=1; done < <(tr -d '\r' < "$MAP" | awk -F' [|] ' '/^\| /{ sub(/^\| /, "", $1); print $1 "|" $2 }')
total=0; miss=0
check() { # check <label>   (lines "<n>:<text>" of the old file on stdin)
  local label="$1" n
  while IFS=: read -r n _; do
    [ -n "$n" ] || continue
    total=$((total+1))
    [ -n "${have["$label|$n"]:-}" ] || { echo "no row: $label line $n"; miss=$((miss+1)); }
  done
}
for f in $files; do check "$f" < <(git show "$OLD:$f" | tr -d '\r' | grep -n -v '^[[:space:]]*$'); done
if [ -n "${1:-}" ]; then
  [ -r "$1" ] || { echo "check-split-map: cannot read $1"; exit 2; }
  check "project CLAUDE.md" < <(tr -d '\r' < "$1" | grep -n -v '^[[:space:]]*$')
fi
none="$(grep -c -F '| NONE |' "$MAP")"
if [ "$miss" -gt 0 ] || [ "$none" -gt 0 ]; then echo "check-split-map: FAIL ($miss old line(s) without a row, $none row(s) with no place)"; exit 1; fi
echo "check-split-map: OK ($total old lines, every one has a row)"
