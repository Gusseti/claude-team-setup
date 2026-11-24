#!/usr/bin/env bash
# Issue ledger: open issues that merged PRs reference, plus claimed issues with no live PR.
# usage: bash issue-ledger.sh [since-ISO]   (default 2026-11-06T00:00:00Z)
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"; team_need TEAM_GH_REPO TEAM_CLAIM_LABEL
LABEL="$TEAM_CLAIM_LABEL"
R="$TEAM_GH_REPO"; SINCE="${1:-2026-11-06T00:00:00Z}"
gh pr list --repo $R --state merged --limit 400 --json number,title,body,mergedAt --jq ".[]|select(.mergedAt>\"$SINCE\")|\"\(.number)\t\(.title)\t\(.body|gsub(\"\n\";\" \"))\"" > /tmp/ledger-merged.tsv
gh issue list --repo $R --state open --limit 600 --json number,title,labels --jq '.[]|"\(.number)\t\(.title[0:70])\t\([.labels[].name]|join(","))"' > /tmp/ledger-open.tsv
echo "== OPEN issues referenced by a merged PR (candidates to close or note):"
while IFS=$'\t' read -r n title labels; do
  prs=$(awk -F'\t' -v n="$n" '{ if (match($0, "[Rr]efs?[^\t]*#" n "([^0-9]|$)") || match($0, "[Cc]loses?[^\t]*#" n "([^0-9]|$)")) printf "#%s ", $1 }' /tmp/ledger-merged.tsv)
  [ -n "$prs" ] && echo "#$n [$labels] $title <- $prs"
done < /tmp/ledger-open.tsv
echo "== OPEN issues with the agent label or native status In progress / In review and no open PR mentioning them:"
gh pr list --repo $R --state open --limit 100 --json number,title,body --jq '.[]|"\(.number)\t\(.title)\t\(.body|gsub("\n";" "))"' > /tmp/ledger-openprs.tsv
{ for L in "agent: claude" "$LABEL"; do gh issue list --repo $R --state open --label "$L" --limit 300 --json number,title --jq '.[]|"\(.number)\t\(.title[0:70])"'; done
  gh api "repos/$R/issues?state=open&per_page=100" --paginate --jq '.[]|select(.pull_request|not)|select(.status.name=="In progress" or .status.name=="In review")|"\(.number)\t\(.title[0:70])"'; } | sort -u | while IFS=$'\t' read -r n title; do
  grep -qE "#$n([^0-9]|$)" /tmp/ledger-openprs.tsv || echo "#$n $title (claimed, no open PR: finish, hand back or release the label and set status todo)"
done
