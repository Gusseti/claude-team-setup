#!/usr/bin/env bash
# Set GitHub's native issue status (the Status field on the issue, new in 2026).
# Usage: bash ~/.claude/gate/issue-status.sh <backlog|todo|progress|review> <issue number>...
# Closing an issue sets Done / Not planned / Duplicate by itself; do not set those here.
# Run from inside the repo. Labels (`status: in-progress` and the claim label, TEAM_CLAIM_LABEL) stay: backlog.sh and issue-ledger.sh read them.
set -euo pipefail
want="${1:?status: backlog|todo|progress|review}"; shift
case "$want" in
  backlog) name="Backlog" ;; todo) name="Todo" ;; progress) name="In progress" ;; review) name="In review" ;;
  *) echo "unknown status '$want' (backlog|todo|progress|review)" >&2; exit 2 ;;
esac
repo="$(gh repo view --json owner,name --jq '.owner.login + " " + .name')"
owner="${repo% *}"; rname="${repo#* }"
sid="$(gh api graphql -f query='query($o:String!,$n:String!){repository(owner:$o,name:$n){planningStatuses(first:30){nodes{id name}}}}' -f o="$owner" -f n="$rname" \
  --jq ".data.repository.planningStatuses.nodes[] | select(.name==\"$name\") | .id")"
[ -n "$sid" ] || { echo "status '$name' not found in $owner/$rname" >&2; exit 3; }
for n in "$@"; do
  # A status set on a closed issue reopens it (seen on #3040, 2026-11-24): a closed issue keeps the status its close gave it.
  read -r iid state < <(gh api "repos/$owner/$rname/issues/$n" --jq '.node_id + " " + .state')
  if [ "$state" != "open" ]; then echo "#$n is $state: status not changed"; continue; fi
  gh api graphql -f query='mutation($i:ID!,$s:ID!){setIssueStatus(input:{issueId:$i,statusId:$s}){issue{number status{name}}}}' -f i="$iid" -f s="$sid" \
    --jq '"#\(.data.setIssueStatus.issue.number) -> \(.data.setIssueStatus.issue.status.name)"'
done
