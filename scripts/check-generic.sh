#!/usr/bin/env bash
# check-generic.sh: fail (exit 1, one line per hit: file:line: word) when a tracked file other than CHANGELOG.md holds a word
# of scripts/generic-deny.txt (a project name that must not leak into this generic setup). Run it by hand, from selftest.sh
# or as the pre-commit hook (git config core.hooksPath .githooks). The deny file itself is not scanned.
# plugins/ and vendor/ are skipped: they are unmodified third-party copies, and their text is not ours to reword. So is
# apps/testdeck/LICENSE: the licence text of the code that app started from must keep its copyright line as written.
set -u
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 2
DENY=scripts/generic-deny.txt
[ -r "$DENY" ] || { echo "check-generic: $DENY missing"; exit 2; }
words="$(grep -v -E '^[[:space:]]*(#|$)' "$DENY" | tr -d '\r')"
[ -n "$words" ] || { echo "check-generic: OK (no words listed)"; exit 0; }
files="$( (git ls-files -co --exclude-standard 2>/dev/null || find . -type f -not -path './.git/*' | sed 's|^\./||') | grep -v -E '^(CHANGELOG\.md|scripts/generic-deny\.txt|plugins/.*|vendor/.*|apps/testdeck/LICENSE)$')"
hits=0
while IFS= read -r w; do
  [ -n "$w" ] || continue
  out="$(printf '%s\n' "$files" | tr '\n' '\0' | xargs -0 grep -nHIi -e "$w" 2>/dev/null)"
  [ -n "$out" ] || continue
  while IFS= read -r line; do
    f="${line%%:*}"; rest="${line#*:}"; n="${rest%%:*}"
    echo "$f:$n: $w"
    hits=$((hits+1))
  done <<< "$out"
done <<< "$words"
if [ "$hits" -gt 0 ]; then echo "check-generic: FAIL ($hits hit(s)); move project values to the project's .claude/team-setup.env"; exit 1; fi
echo "check-generic: OK"
