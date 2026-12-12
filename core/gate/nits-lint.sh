#!/usr/bin/env bash
# nits-lint.sh: check the open lines of the rolling nits issue before a brief is written from them (learn G3, G11).
#
#   bash ~/.claude/gate/nits-lint.sh            reads issue TEAM_NITS_ISSUE of TEAM_GH_REPO (body and comments) with gh
#   bash ~/.claude/gate/nits-lint.sh --stdin    reads the lines from stdin (a comment before it is posted, or a test)
#   ... --pr <number> | --base <ref>            also fails every line whose path the PR changes (learn R192): the batch
#                                               fixes it in that PR, it is not parked. --pr reads the changed files with
#                                               gh pr diff --name-only; --base uses git diff --name-only <ref>...HEAD.
#
# Run it from inside the project repository, after a fetch. For every unticked checkbox line that is not `moved to #<n>`
# it prints one line per problem:
#   NO-TAG    the line has no [reason: other-batch | risky | big | open] tag (orchestrate.md, "Fix nits in scope first")
#   BIG-SIZE  --stdin only: a [reason: big] tag states no fix size, or at most 30 lines. Write
#             [reason: big: <n> lines] (over 30) or [reason: big: <n> files] (2 or more); a smaller fix is made in the
#             PR (learn R248). With --pr or --base, a big line on a file the PR changes needs the line count: <n> files
#             alone is refused, since files that import one are not files the fix edits (learn R255)
#   NO-FILE   the path it cites is not on the integration branch
#   PAST-END  the line number it cites is past the end of that file
#   RISKY     a [reason: risky] tag that names no stock, auth, tenant or migration reason, or that sits on a docs,
#             changes or Markdown file (a doc line in a touched file is fixed, never tagged; learn R171)
#   IN-DIFF   (with --pr or --base) the cited file is one the PR changes: "in-diff: fix it in this PR", for every line,
#             low included (learn B748-2). Only a line whose [reason: risky ...] or [reason: big ...] tag names a
#             lock-order or migration change prints IN-DIFF-TAGGED instead and does not fail (learn R193), unless it
#             is medium or high: IN-DIFF-SEV, fixed in this PR as well (owner 2026-11-30, learn B486)
# The ref is origin/<TEAM_INTEGRATION_BRANCH>; NITS_LINT_REF overrides it. Read-only.
# Exit code: 0 when the open lines are clean, 1 when it printed a problem, 2 when the issue or the PR's changed files
# could not be read, or on a usage error.
# It checks that a tag is there and the cited place exists, not that the tag is right for the item.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
usage() { echo "usage: nits-lint.sh [--stdin] [--pr <number> | --base <ref>]" >&2; exit 2; }
src=issue; pr=""; base=""
while [ $# -gt 0 ]; do
  case "$1" in
    --stdin) src=stdin; shift ;;
    --pr) [ $# -ge 2 ] || usage; pr="$2"; shift 2; case "$pr" in ''|*[!0-9]*) usage ;; esac ;;
    --base) [ $# -ge 2 ] || usage; base="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$pr" ] && [ -n "$base" ] && usage
if [ "$src" = stdin ]; then
  text="$(cat)"
else
  team_need TEAM_GH_REPO TEAM_NITS_ISSUE
  text="$(gh issue view "$TEAM_NITS_ISSUE" --repo "$TEAM_GH_REPO" --json body,comments --jq '.body, .comments[].body')" \
    || { echo "nits-lint: could not read issue $TEAM_NITS_ISSUE of $TEAM_GH_REPO" >&2; exit 2; }
fi
ref="${NITS_LINT_REF:-origin/$TEAM_INTEGRATION_BRANCH}"
export MSYS_NO_PATHCONV=1   # Git Bash would rewrite "<ref>:<path>" as a Windows path list
# The files the PR changes (renamed files count under their new name).
changed=""; where=""
if [ -n "$pr" ]; then
  team_need TEAM_GH_REPO
  changed="$(gh pr diff "$pr" --repo "$TEAM_GH_REPO" --name-only)" || { echo "nits-lint: could not read the changed files of PR #$pr" >&2; exit 2; }
  where="PR #$pr"
elif [ -n "$base" ]; then
  changed="$(git diff --name-only "$base...HEAD")" || { echo "nits-lint: could not diff $base...HEAD" >&2; exit 2; }
  where="diff $base...HEAD"
fi
changed="$(printf '%s\n' "$changed" | tr -d '\r')"
bad=0; open=0
while IFS= read -r line; do
  line="${line%$'\r'}"
  case "$line" in *'- [ ] '*) ;; *) continue ;; esac
  case "$line" in *'moved to #'*) continue ;; esac
  open=$((open+1))
  item="${line#*- \[ \] }"; short="${item:0:110}"
  printf '%s\n' "$item" | grep -qE '\[reason: *(other-batch|risky|big|open)[^]]*\]' || { echo "NO-TAG    $short"; bad=1; }
  if printf '%s\n' "$item" | grep -qE '\[reason: *risky'; then
    rtag="$(printf '%s\n' "$item" | grep -oE '\[reason: *risky[^]]*\]' | head -1)"
    if ! printf '%s\n' "$rtag" | grep -qiE 'stock|auth|tenant|migration'; then echo "RISKY     $short"; bad=1
    else case "${item#\`}" in docs/*|changes/*|*.md[:\ \`]*) echo "RISKY     $short"; bad=1 ;; esac; fi
  fi
  # learn R248: "big" is over about 30 lines or many files, so a new comment says which (old lines on the list stay).
  if [ "$src" = stdin ] && printf '%s\n' "$item" | grep -qE '\[reason: *big'; then
    btag="$(printf '%s\n' "$item" | grep -oE '\[reason: *big[^]]*\]' | head -1)"
    bn="$(printf '%s\n' "$btag" | grep -oE '[0-9]+ *lines?' | head -1)"; bn="${bn%%[!0-9]*}"
    if ! printf '%s\n' "$btag" | grep -qE '([2-9]|[1-9][0-9]+) *files' && { [ -z "$bn" ] || [ "$bn" -le 30 ]; }; then
      echo "BIG-SIZE  $short - state the size, [reason: big: <n> lines] over 30 or <n> files; a smaller fix is made in the PR"; bad=1
    fi
  fi
  cite="${item#\`}"; cite="${cite%%[\` ]*}"          # first word, without a leading backtick
  path="${cite%%:*}"; num=""
  case "$cite" in *:[0-9]*) num="${cite#*:}"; num="${num%%[!0-9]*}" ;; esac
  case "$path" in */*.*|*.*) ;; *) continue ;; esac    # not a file path: nothing to look up
  if [ -n "$where" ] && printf '%s\n' "$changed" | grep -qxF -- "$path"; then
    # A risky or big item may still be handed over from a file the PR touches (orchestrate.md, "Fix nits in scope first"):
    # it passes, listed with its tag so the reviewer sees it. Every other in-diff line is fixed in the PR.
    itag="$(printf '%s\n' "$item" | grep -oE '\[reason: *(risky|big)[^]]*\]' | head -1)"
    # learn R255: a tag that passed the size check above on "<n> files" alone may be counting importers.
    if [ "$src" = stdin ] && printf '%s\n' "$itag" | grep -qE 'big[^]]*([2-9]|[1-9][0-9]+) *files' && { [ -z "$bn" ] || [ "$bn" -le 30 ]; }; then
      echo "BIG-SIZE  $short - the PR changes this file: state the lines of the fix, over 30, or fix it; files that import it do not count"; bad=1
    fi
    # learn B748-2 (and nine more batches): a low line tagged risky or big on a file of the PR was parked and came back
    # as its own batch. Only a tag whose reason names a lock-order or migration change may still be handed over.
    if [ -n "$itag" ] && printf '%s\n' "$item" | grep -qiE ' - (medium|high)( -|$| \[)'; then echo "IN-DIFF-SEV $itag $short - medium or high: fix it in this PR ($where)"; bad=1
    elif [ -n "$itag" ] && printf '%s\n' "$itag" | grep -qiE 'lock[ -]?order|migration'; then echo "IN-DIFF-TAGGED $itag $short ($where)"
    else echo "IN-DIFF   $short - in-diff: fix it in this PR ($where)"; bad=1; fi
  fi
  if ! git cat-file -e "$ref:$path" 2>/dev/null; then echo "NO-FILE   $short"; bad=1; continue; fi
  if [ -n "$num" ] && [ "$num" -gt "$(git show "$ref:$path" | wc -l)" ]; then echo "PAST-END  $short"; bad=1; fi
done <<< "$text"
echo "nits-lint: $open open line(s) checked against $ref${where:+, in-diff check against $where}"
exit "$bad"
