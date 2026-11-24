#!/usr/bin/env bash
# check-no-secrets.sh: fail (exit 1, prints file:line) when a tracked or new file holds personal data, a secret shape or a .bak file.
# Deliberate matches go in scripts/secrets-allow.txt (glob|text on the line|reason; the reason is required).
# A text of the form @<category> (for example @e-mail address, the label this script prints) allows every hit of that one category
# in the files the glob matches: used only for third-party copies under plugins/ and vendor/, whose test fixtures hold example values.
# Run it by hand or as the pre-commit hook (git config core.hooksPath .githooks).
set -u
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 2
ALLOW=scripts/secrets-allow.txt
files="$( (git ls-files -co --exclude-standard 2>/dev/null || find . -type f -not -path './.git/*' | sed 's|^\./||') | grep -v -E '^scripts/(check-no-secrets\.sh|secrets-allow\.txt)$')"

allowed() { # allowed <file> <line text> <category label>
  local g s r
  [ -r "$ALLOW" ] || return 1
  while IFS='|' read -r g s r; do
    case "$g" in ""|"#"*) continue ;; esac
    [ -n "$s" ] && [ -n "$r" ] || continue
    case "$1" in $g) ;; *) continue ;; esac
    case "$s" in "@"*) [ "$s" = "@$3" ] && return 0 ;; *) case "$2" in *"$s"*) return 0 ;; esac ;; esac
  done < "$ALLOW"
  return 1
}

hits=0
scan() { # scan <label> <grep -E flags> <regex>
  local label="$1" flags="$2" re="$3" out f n t
  out="$(printf '%s\n' "$files" | tr '\n' '\0' | xargs -0 grep -nHI $flags -e "$re" 2>/dev/null)"
  [ -n "$out" ] || return 0
  while IFS= read -r line; do
    f="${line%%:*}"; t="${line#*:}"; n="${t%%:*}"; t="${t#*:}"
    allowed "$f" "$t" "$label" && continue
    echo "$f:$n: $label: $(printf '%s' "$t" | cut -c1-110)"
    hits=$((hits+1))
  done <<< "$out"
}

scan "personal name"        -iE  'gstad'
scan "user home path"       -E   '[A-Za-z]:[/\\]+Users[/\\]+[^/\\[:space:]<$]+|/c/Users/[^/[:space:]<$]+|(^|[^A-Za-z0-9_.-])/(Users|home)/[A-Za-z0-9._-]+'
scan "e-mail address"       -E   '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}'
scan "github token"         -E   'ghp_[A-Za-z0-9]{6,}|github_pat_[A-Za-z0-9_]{6,}'
scan "api key (sk-)"        -E   '(^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{12,}'
scan "slack/aws key"        -E   'xox[abprs]-[A-Za-z0-9-]{6,}|AKIA[0-9A-Z]{12,}'
scan "private key block"    -E   '-----BEGIN'
scan "password assignment"  -iE  'password[[:space:]]*[:=]'
scan "token assignment"     -iE  'token[[:space:]]*[:=][[:space:]]*[^[:space:]]{12,}'
scan "url with password"    -E   'mysql://[^:@/[:space:]]+:[^@/[:space:]]+@'

while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in *.bak|*.bak-*|*.bak.*|*.pre-*.bak) echo "$f:0: backup file"; hits=$((hits+1)) ;; esac
done <<< "$files"

if [ "$hits" -gt 0 ]; then echo "check-no-secrets: FAIL ($hits hit(s)); fix them or add a reasoned line to $ALLOW"; exit 1; fi
echo "check-no-secrets: OK"
