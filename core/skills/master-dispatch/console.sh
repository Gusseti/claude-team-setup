#!/usr/bin/env bash
# Master console: follow-up of dispatched issues and everything that is not merged yet.
# usage: bash console.sh [ledger-file]     (run from inside the repo; read-only)
# Sections: DISPATCHED, UNMERGED PRS, BRANCHES WITHOUT A PR, CLAIMED WITHOUT AN OPEN PR,
#           OPEN BUT IN A PR MERGED IN THE LAST 3 DAYS, WAITING ON THE OWNER, TOTALS
[ -r "$HOME/.claude/gate/config.sh" ] && . "$HOME/.claude/gate/config.sh"
LEDGER="${1:-${TEAM_REPORTS_DIR:-.claude/reports}/dispatch-ledger.md}"
BASE="${CONSOLE_BASE:-origin/${TEAM_INTEGRATION_BRANCH:-staging}}"
: "${TEAM_CLAIM_LABEL:?set TEAM_CLAIM_LABEL in the project .claude/team-setup.env}" "${TEAM_CLAIM_LABEL_CLOUD:?set TEAM_CLAIM_LABEL_CLOUD in the project .claude/team-setup.env}"
CLAIMED="agent: claude|$TEAM_CLAIM_LABEL|$TEAM_CLAIM_LABEL_CLOUD"
T="${TEAM_TMP_DIR:-/tmp}/master-console-$$"; mkdir -p "$T"; trap 'rm -rf "$T"' EXIT
WEEK=$(date -u -d '7 days ago' +%Y-%m-%dT%H:%M); RECENT=$(date -u -d '3 days ago' +%Y-%m-%dT%H:%M)

gh issue list --state open --limit 500 --json number,title,labels \
  --jq '.[]|"\(.number)\t\([.labels[].name]|join(","))\t\(.title[0:70])"' > "$T/open.tsv" || exit 1
gh pr list --state all --limit 400 --json number,state,headRefName,title,body,mergedAt \
  --jq '.[]|"\(.number)\t\(.state)\t\(.headRefName)\t\(.title|gsub("[\n\r\t]";" "))  \(.body|gsub("[\n\r\t]";" "))\t\(.mergedAt // "-")"' > "$T/prs.tsv" || exit 1
gh pr list --state open --limit 100 --json number,title,headRefName,baseRefName,isDraft,mergeable,createdAt,files \
  --jq '.[]|"\(.number)\t\(.baseRefName)\t\(if .isDraft then "draft" else "ready" end)\t\(.mergeable)\t\(.createdAt[0:10])\t\(if ([.files[].path|select(test("prisma/migrations/"))]|length)>0 then "MIGRATION" else "-" end)\t\(.headRefName)\t\(.title[0:70])"' > "$T/openprs.tsv" || exit 1
git fetch -q origin 2>/dev/null

# prs_for <issue> <STATE> [since]: PRs in that state whose title/body says Refs/Closes/Fixes #issue, or whose branch
# name holds the number. With [since] (ISO time), only PRs merged at or after it.
prs_for() {
  awk -F'\t' -v n="$1" -v st="$2" -v since="$3" '$2==st && (since=="" || $5>=since) && (match($4, "([Rr]efs|[Cc]loses|[Ff]ixes)[: ]+(#[0-9]+[ ,and]*)*#" n "([^0-9]|$)") || match($3, "(^|[^0-9])" n "([^0-9]|$)")) { printf "#%s ", $1 }' "$T/prs.tsv"
}

# Remote branches that are not in the base branch and have no PR in any state (squash-merged branches have a MERGED PR).
git for-each-ref refs/remotes/origin --no-merged "$BASE" --format='%(refname:lstrip=3)	%(committerdate:short)	%(ahead-behind:'"$BASE"')' |
while IFS=$'\t' read -r b d ab; do
  [ "$b" = HEAD ] && continue
  awk -F'\t' -v b="$b" '$3==b{f=1} END{exit !f}' "$T/prs.tsv" || printf '%s\t%s\t%s commits ahead\n' "$b" "$d" "${ab%% *}"
done > "$T/nopr.tsv"
branch_for() { awk -F'\t' -v n="$1" 'match($1, "(^|[^0-9])" n "([^0-9]|$)") { printf "%s ", $1 }' "$T/nopr.tsv"; }

echo "== DISPATCHED (ledger, newest first): issue, thread, sent, state"
if [ -f "$LEDGER" ]; then
  tac "$LEDGER" | awk '{ for (i = 3; i <= NF; i++) if ($i ~ /^#[0-9]+$/ && !seen[$i]++) print substr($i, 2) "\t" $2 "\t" $1 }' |
  while IFS=$'\t' read -r n th when; do
    row=$(awk -F'\t' -v n="$n" '$1==n' "$T/open.tsv")
    if [ -z "$row" ]; then echo "#$n	$th	$when	CLOSED"; continue; fi
    title=$(printf '%s' "$row" | cut -f3); labels=$(printf '%s' "$row" | cut -f2)
    o=$(prs_for "$n" OPEN); m=$(prs_for "$n" MERGED "$when"); b=$(branch_for "$n")
    if   [ -n "$o" ]; then s="OPEN, in PR $o"
    elif [ -n "$m" ]; then s="OPEN, but merged in $m(close or note what is left)"
    elif [ -n "$b" ]; then s="OPEN, branch pushed without a PR: $b"
    elif printf '%s' "$labels" | grep -qE "$CLAIMED"; then s="OPEN, claimed, nothing pushed"
    else s="OPEN, not started"; fi
    echo "#$n	$th	$when	$s	$title"
  done
else echo "(no ledger yet: nothing dispatched from this thread)"; fi

echo "== UNMERGED PRS: pr, base, draft, mergeable, opened, migration, branch, title"
[ -s "$T/openprs.tsv" ] && sed 's/^/#/' "$T/openprs.tsv" || echo "(none)"

echo "== BRANCHES WITHOUT A PR (pushed, not in $BASE)"
[ -s "$T/nopr.tsv" ] && cat "$T/nopr.tsv" || echo "(none)"

echo "== CLAIMED WITHOUT AN OPEN PR (agent label): issue, hint, title"
grep -E "$CLAIMED" "$T/open.tsv" | while IFS=$'\t' read -r n labels title; do
  [ -n "$(prs_for "$n" OPEN)" ] && continue
  m=$(prs_for "$n" MERGED "$WEEK"); b=$(branch_for "$n")
  if [ -n "$m" ]; then h="merged in $m: close or note"; elif [ -n "$b" ]; then h="branch $b"; else h="nothing pushed"; fi
  echo "#$n	$h	$title"
done

echo "== OPEN BUT IN A PR MERGED IN THE LAST 3 DAYS (not claimed): issue, PRs, title"
grep -vE "$CLAIMED" "$T/open.tsv" | grep -v "type: epic" | while IFS=$'\t' read -r n labels title; do
  m=$(prs_for "$n" MERGED "$RECENT"); [ -n "$m" ] && echo "#$n	$m	$title"
done

echo "== WAITING ON THE OWNER: issue, kind, title"
awk -F'\t' '$2 ~ /status: owner-(action|decision)/ { k = ($2 ~ /owner-decision/) ? "decision" : "action"; print "#" $1 "\t" k "\t" $3 }' "$T/open.tsv"

echo "== TOTALS"
echo "open issues: $(wc -l < "$T/open.tsv" | tr -d ' ')   claimed: $(grep -cE "$CLAIMED" "$T/open.tsv")   open PRs: $(wc -l < "$T/openprs.tsv" | tr -d ' ')   branches without a PR: $(wc -l < "$T/nopr.tsv" | tr -d ' ')"
