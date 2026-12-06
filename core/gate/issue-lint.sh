#!/usr/bin/env bash
# issue-lint.sh: an issue states a goal and numbered expected results before it is filed or claimed, so the builder, the
# tests and the reviewer check the same list (owner 2026-11-24).
#
#   bash ~/.claude/gate/issue-lint.sh <issue number>...   reads each issue body of TEAM_GH_REPO with gh (before a claim)
#   bash ~/.claude/gate/issue-lint.sh --stdin             reads one body from stdin (before `gh issue create`)
#   bash ~/.claude/gate/issue-lint.sh --template          prints the sections to fill in
#
# The format (any heading level: a GitHub issue form writes `### Goal`):
#   ## Goal               one sentence: what is true for the user when this is done
#   ## Expected results   E1. <input or state> -> <expected outcome>     numbered, one checkable statement each
#   ## Out of scope       optional
# An issue with no code change of its own (an epic, an owner action, a rolling list) carries the line
#   No-results: <reason>
# One line per problem:
#   NO-GOAL     no Goal heading with text under it
#   NO-RESULTS  no Expected results heading with at least one E<n> line under it
#   NO-OUTCOME  an E<n> line has no "->": it does not say what is expected
# A result that says a behaviour stays as it is carries a mark after its number: "E3 (regression guard). <state> -> <outcome>".
#   DUP         an E number is used twice
#   TEMPLATE    a placeholder of --template is still in the body
#   NO-PREMISE  --stdin only: the body cites a parked line, a nit, a weekly review or a learn row, and has no line
#               "Premise: <command on origin/<integration branch>> -> <what it showed>" (learn R240)
#   NO-PATH     a backticked file path of the body (with or without :line) is not in the tree of origin/<integration branch>
#   NO-SYMBOL   a backticked identifier (camelCase, snake_case, Name.member, name()) of 8 or more characters is found
#               nowhere on that branch (git grep -w). Both skip a line that says new, create, add, rename or introduce
#               (the file or name may be what the issue builds) and run only inside a git repository that has the ref
#               (ISSUE_LINT_REF overrides it); at most 12 tokens are checked and 6 problems printed (owner 2026-12-06, learn B554-2)
# Mode: the machine key TEAM_ISSUE_LINT (or the environment): `warn` (the default: problems are printed, exit 0),
# `block` (exit 1 on a problem) or `off`. Every answer is one line (`PASS`, `WAIVED`, `WARN` or `REFUSE`) in
# issue-lint.log in the reports folder; --stdin is not logged.
# Exit code: 0 clean, waived or warn mode; 1 a problem in block mode; 2 an issue could not be read. A caller that
# acts on the exit code (for example before `gh issue create`) sets the mode for that one call:
# `TEAM_ISSUE_LINT=block bash ~/.claude/gate/issue-lint.sh --stdin`.
# It checks the shape, not that a result is the right one: that is the reviewer's question.
set -u
if [ "${1:-}" = "--template" ]; then
  cat <<'EOF'
## Goal
<one sentence: what is true for the user when this is done>

## Expected results
E1. <input or state> -> <expected outcome>
E2. <input or state> -> <expected outcome>

## Out of scope
<what this issue does not change, or "nothing">
EOF
  exit 0
fi
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
mode="${TEAM_ISSUE_LINT:-warn}"
[ "$mode" = off ] && exit 0

# lint_body: reads one body on stdin, prints its problems (or one "WAIVED <reason>" line); returns 1 when it printed a problem.
lint_body() {
  local line sec="" goal=0 cur="" text="" n bad=0 seen=" " waived="" tpl=0
  flush() {   # ends the E line being read
    [ -n "$cur" ] || return 0
    case "$text" in *'->'*|*'→'*|*'=>'*) ;; *) echo "NO-OUTCOME E$cur"; bad=1 ;; esac
    cur=""; text=""
  }
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in *'<input or state>'*|*'<expected outcome>'*|*'<one sentence:'*) tpl=1 ;; esac
    if [[ "$line" =~ ^[[:space:]]*No-results:[[:space:]]*(.+)$ ]]; then waived="${BASH_REMATCH[1]}"; continue; fi
    if [[ "$line" =~ ^#{1,6}[[:space:]]+(.*)$ ]]; then
      flush
      sec="$(printf '%s' "${BASH_REMATCH[1]}" | tr 'A-Z' 'a-z' | sed -E 's/[[:space:]*:]+$//')"
      continue
    fi
    case "$sec" in
      goal) case "$line" in *[![:space:]]*) [ "$line" = "_No response_" ] || goal=1 ;; esac ;;
      "expected results")
        # "E3 (regression guard). ..." is a result that says a behaviour stays as it is (learn R122).
        if [[ "$line" =~ ^[[:space:]]*([-*][[:space:]]+)?(\*\*)?E([0-9]+)([[:space:]]*\([^\)]*\))?[.:\)] ]]; then
          flush
          n="${BASH_REMATCH[3]}"
          case "$seen" in *" $n "*) echo "DUP E$n"; bad=1 ;; esac
          seen="$seen$n "; cur="$n"; text="$line"
        elif [ -n "$cur" ]; then text="$text $line"; fi ;;
    esac
  done
  flush
  if [ -n "$waived" ]; then echo "WAIVED $waived"; return 0; fi
  [ "$goal" = 1 ] || { echo "NO-GOAL"; bad=1; }
  [ "$seen" != " " ] || { echo "NO-RESULTS"; bad=1; }
  [ "$tpl" = 0 ] || { echo "TEMPLATE"; bad=1; }
  return "$bad"
}

# ref_problems: one body on stdin; prints NO-PATH or NO-SYMBOL lines (learn B554-2). Read-only, never an error.
ref_problems() {
  local ref="${ISSUE_LINT_REF:-origin/$TEAM_INTEGRATION_BRANCH}" tree="" tok p part sym checked=0 shown=0 line
  local pathre='^[][A-Za-z0-9_.@()-]+(/[][A-Za-z0-9_.@()-]+)+\.[A-Za-z0-9]{1,6}(:[0-9]+(-[0-9]+)?)?$'
  local symre='^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?(\(\))?$'
  git rev-parse -q --verify "$ref^{commit}" >/dev/null 2>&1 || return 0
  while IFS= read -r line; do
    line="${line%$'\r'}"
    printf '%s\n' "$line" | grep -qiE '\b(new|creates?|created|adds?|added|renames?|renamed|introduc(e|es|ed))\b' && continue
    while IFS= read -r tok; do
      if [ "$checked" -ge 12 ] || [ "$shown" -ge 6 ]; then return 0; fi
      tok="${tok#\`}"; tok="${tok%\`}"
      if [[ "$tok" =~ $pathre ]]; then
        p="${tok%%:*}"; checked=$((checked + 1))
        [ -n "$tree" ] || tree="$(git ls-tree -r --name-only "$ref" 2>/dev/null)"
        printf '%s\n' "$tree" | grep -qxF -- "$p" || { echo "NO-PATH $p"; shown=$((shown + 1)); }
      elif [[ "$tok" =~ $symre ]]; then
        sym="${tok%()}"; [ "${#sym}" -ge 8 ] || continue
        [[ "$sym" =~ [a-z][A-Z] || "$sym" =~ [A-Za-z]_[A-Za-z] ]] || continue
        checked=$((checked + 1))
        for part in ${sym//./ }; do
          [ "${#part}" -ge 4 ] || continue
          git grep -qwF -e "$part" "$ref" -- . >/dev/null 2>&1 || { echo "NO-SYMBOL $sym"; shown=$((shown + 1)); break; }
        done
      fi
    done < <(printf '%s\n' "$line" | grep -oE '`[^`]+`')
  done
  return 0
}
# add_ref_problems: appends the ref_problems of $body to $out and sets rc=1 (not for a waived issue)
add_ref_problems() {
  case "$out" in WAIVED*) return 0 ;; esac
  local extra; extra="$(printf '%s\n' "$body" | ref_problems)"
  [ -n "$extra" ] || return 0
  out="${out:+$out
}$extra"; rc=1
}

if [ "${1:-}" = "--stdin" ]; then
  body="$(cat)"
  out="$(printf '%s\n' "$body" | lint_body)"; rc=$?
  # learn R240: an issue filed from an older line says what the integration branch shows today.
  case "$out" in WAIVED*) ;; *)
    if printf '%s\n' "$body" | grep -qiE 'parked|nits? #[0-9]|weekly( learning)? review|learn [BRS][0-9]' \
      && ! printf '%s\n' "$body" | grep -qE '^[[:space:]]*([-*][[:space:]]+)?(\*\*)?Premise:(\*\*)?[[:space:]]*[^[:space:]*]'; then
      out="${out:+$out
}NO-PREMISE"; rc=1
    fi ;;
  esac
  add_ref_problems
  [ -n "$out" ] && printf '%s\n' "$out"
  [ "$rc" = 0 ] && exit 0
  echo "issue-lint: fix the lines above before the issue is filed (the sections: issue-lint.sh --template)" >&2
  [ "$mode" = block ] && exit 1
  exit 0
fi

[ $# -gt 0 ] || { echo "usage: issue-lint.sh <issue number>... | --stdin | --template" >&2; exit 2; }
team_need TEAM_GH_REPO
log=""; [ -n "${TEAM_REPORTS_DIR:-}" ] && [ -d "$TEAM_REPORTS_DIR" ] && log="$TEAM_REPORTS_DIR/issue-lint.log"
note() { echo "$1"; [ -n "$log" ] && echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $1" >> "$log"; return 0; }
worst=0
for n in "$@"; do
  n="${n#\#}"
  case "$n" in ''|*[!0-9]*) echo "issue-lint: not an issue number: $n" >&2; exit 2 ;; esac
  body="$(gh issue view "$n" --repo "$TEAM_GH_REPO" --json body --jq .body)" \
    || { echo "issue-lint: could not read issue $n of $TEAM_GH_REPO" >&2; exit 2; }
  out="$(printf '%s\n' "$body" | lint_body)"; rc=$?
  add_ref_problems
  one="$(printf '%s' "$out" | tr '\n' ',' | sed 's/,$//; s/,/, /g')"
  if [ "$rc" = 0 ]; then
    case "$out" in WAIVED*) note "WAIVED #$n: ${out#WAIVED }" ;; *) note "PASS #$n" ;; esac
  elif [ "$mode" = block ]; then note "REFUSE #$n: $one"; worst=1
  else note "WARN #$n: $one"
  fi
done
exit "$worst"
