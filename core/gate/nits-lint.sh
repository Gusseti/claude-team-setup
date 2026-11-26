#!/usr/bin/env bash
# nits-lint.sh: check the open lines of the rolling nits issue before a brief is written from them (learn G3, G11).
#
#   bash ~/.claude/gate/nits-lint.sh            reads issue TEAM_NITS_ISSUE of TEAM_GH_REPO (body and comments) with gh
#   bash ~/.claude/gate/nits-lint.sh --stdin    reads the lines from stdin (a comment before it is posted, or a test)
#
# Run it from inside the project repository, after a fetch. For every unticked checkbox line that is not `moved to #<n>`
# it prints one line per problem:
#   NO-TAG    the line has no [reason: other-batch | risky | big] tag (orchestrate.md, "Fix nits in scope first")
#   NO-FILE   the path it cites is not on the integration branch
#   PAST-END  the line number it cites is past the end of that file
#   RISKY     a [reason: risky] tag that names no stock, auth, tenant or migration reason, or that sits on a docs,
#             changes or Markdown file (a doc line in a touched file is fixed, never tagged; learn R171)
# The ref is origin/<TEAM_INTEGRATION_BRANCH>; NITS_LINT_REF overrides it. Read-only.
# Exit code: 0 when the open lines are clean, 1 when it printed a problem, 2 when the issue could not be read.
# It checks that a tag is there and the cited place exists, not that the tag is right for the item.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
if [ "${1:-}" = "--stdin" ]; then
  text="$(cat)"
else
  team_need TEAM_GH_REPO TEAM_NITS_ISSUE
  text="$(gh issue view "$TEAM_NITS_ISSUE" --repo "$TEAM_GH_REPO" --json body,comments --jq '.body, .comments[].body')" \
    || { echo "nits-lint: could not read issue $TEAM_NITS_ISSUE of $TEAM_GH_REPO" >&2; exit 2; }
fi
ref="${NITS_LINT_REF:-origin/$TEAM_INTEGRATION_BRANCH}"
export MSYS_NO_PATHCONV=1   # Git Bash would rewrite "<ref>:<path>" as a Windows path list
bad=0; open=0
while IFS= read -r line; do
  line="${line%$'\r'}"
  case "$line" in *'- [ ] '*) ;; *) continue ;; esac
  case "$line" in *'moved to #'*) continue ;; esac
  open=$((open+1))
  item="${line#*- \[ \] }"; short="${item:0:110}"
  printf '%s\n' "$item" | grep -qE '\[reason: *(other-batch|risky|big)[^]]*\]' || { echo "NO-TAG    $short"; bad=1; }
  if printf '%s\n' "$item" | grep -qE '\[reason: *risky'; then
    rtag="$(printf '%s\n' "$item" | grep -oE '\[reason: *risky[^]]*\]' | head -1)"
    if ! printf '%s\n' "$rtag" | grep -qiE 'stock|auth|tenant|migration'; then echo "RISKY     $short"; bad=1
    else case "${item#\`}" in docs/*|changes/*|*.md[:\ \`]*) echo "RISKY     $short"; bad=1 ;; esac; fi
  fi
  cite="${item#\`}"; cite="${cite%%[\` ]*}"          # first word, without a leading backtick
  path="${cite%%:*}"; num=""
  case "$cite" in *:[0-9]*) num="${cite#*:}"; num="${num%%[!0-9]*}" ;; esac
  case "$path" in */*.*|*.*) ;; *) continue ;; esac    # not a file path: nothing to look up
  if ! git cat-file -e "$ref:$path" 2>/dev/null; then echo "NO-FILE   $short"; bad=1; continue; fi
  if [ -n "$num" ] && [ "$num" -gt "$(git show "$ref:$path" | wc -l)" ]; then echo "PAST-END  $short"; bad=1; fi
done <<< "$text"
echo "nits-lint: $open open line(s) checked against $ref"
exit "$bad"
