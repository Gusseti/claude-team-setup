#!/usr/bin/env bash
# Master dispatch backlog: one row per open issue with a suggested route.
# usage: bash backlog.sh [ledger-file]     (run from inside the repo)
# columns: issue, route, severity, epic, labels, title
# route: GO            = may be dispatched
#        SKIP:<reason> = do not dispatch (epic, claimed, blocked, owner-action, assigned)
#        claimed       = agent label, old `status: in-progress` label, or GitHub native status In progress / In review
#        SENT:<date>   = dispatched by the master thread less than 48 h ago and still open
#        SKIP:split    = two batches ended PARTIAL on it (ledger lines "<UTC time> PARTIAL B<n> #<issue> ...") and it has
#                        no sub-issues: split it into sub-issues before any new batch (owner 2026-11-26). The nits and
#                        parked lists (TEAM_NITS_ISSUE, TEAM_PARKED_ISSUE) never get it.
# severity: C = critical (risk: critical/migration, security, priority: critical, owner-decision)
#           N = normal, S = small (docs, chore)
[ -r "$HOME/.claude/gate/config.sh" ] && . "$HOME/.claude/gate/config.sh"
# A wrong claim label would show claimed issues as free: stop when a label is not set (no default).
: "${TEAM_CLAIM_LABEL:?set TEAM_CLAIM_LABEL in the project .claude/team-setup.env}" "${TEAM_CLAIM_LABEL_CLOUD:?set TEAM_CLAIM_LABEL_CLOUD in the project .claude/team-setup.env}"
export TEAM_CLAIM_LABEL TEAM_CLAIM_LABEL_CLOUD # the jq program below reads them as env.*
LEDGER="${1:-${TEAM_REPORTS_DIR:-.claude/reports}/dispatch-ledger.md}"
TB="${TEAM_TMP_DIR:-/tmp}/master-dispatch-$$"; trap 'rm -f "$TB"-backlog.tsv "$TB"-routed.tsv' EXIT
OWNER=$(gh repo view --json owner --jq .owner.login) || exit 1
NAME=$(gh repo view --json name --jq .name) || exit 1

gh api graphql --paginate -F owner="$OWNER" -F name="$NAME" -f query='
query($owner:String!,$name:String!,$endCursor:String){
  repository(owner:$owner,name:$name){
    issues(states:OPEN,first:100,after:$endCursor,orderBy:{field:CREATED_AT,direction:DESC}){
      pageInfo{hasNextPage endCursor}
      nodes{number title status{name} parent{number} subIssues{totalCount} assignees(first:1){totalCount} labels(first:40){nodes{name}}}
    }
  }
}' --jq '
.data.repository.issues.nodes[]
| ([.labels.nodes[].name]) as $l
| ($l | index("risk: critical") != null) as $crit
| (if   ($l|index("type: epic"))                                        then "SKIP:epic"
   elif ($l|index(env.TEAM_CLAIM_LABEL_CLOUD)) then "SKIP:cloud"
   elif ($l|index("agent: claude")) or ($l|index(env.TEAM_CLAIM_LABEL)) or ($l|index("status: in-progress")) or (.status.name == "In progress") or (.status.name == "In review") then "SKIP:claimed"
   elif ($l|index("status: blocked"))                                    then "SKIP:blocked"
   elif ($l|index("status: owner-action"))                               then "SKIP:owner-action"
   elif ($l|index("status: owner-decision"))                             then "GO"
   elif .assignees.totalCount > 0                                        then "SKIP:assigned"
   else "GO" end) as $r
| (if $crit or ($l|index("risk: migration")) or ($l|index("type: security")) or ($l|index("priority: critical")) or ($l|index("status: owner-decision")) then "C"
   elif ($l|index("type: docs")) or ($l|index("type: chore"))            then "S"
   else "N" end) as $sev
| [ "#\(.number)",
    $r,
    $sev,
    (if .parent then "E\(.parent.number)" else "-" end),
    ($l | map(select(test("^(type|priority|risk|status|agent|area)")) | sub("^type: ";"") | sub("^priority: ";"p:") | sub("^risk: ";"r:") | sub("^status: ";"s:") | sub("^area: ";"a:")) | join(",")),
    .title[0:80], (.subIssues.totalCount // 0) ] | @tsv' > $TB-backlog.tsv || exit 1

# Refuse a third batch on an unsplit issue, then mark issues the master thread already sent in the last 48 hours.
# The last input column is the sub-issue count; it is dropped from the output.
CUTOFF=$(date -u -d '48 hours ago' +%Y-%m-%dT%H:%M)
LEDGER="$LEDGER" LISTS="#${TEAM_NITS_ISSUE:-} #${TEAM_PARKED_ISSUE:-}" awk -F'\t' -v OFS='\t' -v cutoff="$CUTOFF" '
BEGIN { ledger = ENVIRON["LEDGER"]; split(ENVIRON["LISTS"], l, " "); for (i in l) list[l[i]] = 1
        while ((getline line < ledger) > 0) { n = split(line, f, /[ \t\r]+/)
          p = 0; for (i = 2; i <= 3 && i < n; i++) if (f[i] == "PARTIAL" && f[i+1] ~ /^B[0-9]+$/) p = i
          if (p) { for (i = p + 2; i <= n && f[i] ~ /^#[0-9]+[,;]?$/; i++) { k = f[i]; sub(/[,;]$/, "", k)
                     if (!seen[k, f[p+1]]++) partial[k]++ }
                   continue }
          if (f[1] < cutoff) continue
          for (i = 3; i <= n; i++) if (f[i] ~ /^#[0-9]+$/) sent[f[i]] = f[1] " " f[2] } }
{ subs = $NF; NF--
  if (partial[$1] >= 2 && subs + 0 == 0 && !($1 in list) && $2 !~ /^SKIP/) $2 = "SKIP:split"
  if (($1 in sent) && $2 !~ /^SKIP/) $2 = "SENT:" sent[$1]; print }' $TB-backlog.tsv | sort -t$'\t' -k2,2 -k3,3 > $TB-routed.tsv
cat $TB-routed.tsv

echo "--"
cut -f2 $TB-routed.tsv | sed 's/\*$//; s/:.*//' | sort | uniq -c | tr '\n' ' '; echo

# Ready issues grouped by area label (or epic when unlabelled): one batch = one group (owner rule 2026-11-16).
echo "-- GO by area/epic (count: issues)"
awk -F'\t' '$2=="GO"{g="";n=split($5,l,",");for(i=1;i<=n;i++)if(l[i]~/^a:/){g=l[i];break}
  if(g=="")g=($4!="-")?"epic "$4:"no-area";grp[g]=grp[g]" "$1;cnt[g]++}
  END{for(g in grp)printf "%3d  %-28s%s\n",cnt[g],g,grp[g]}' $TB-routed.tsv | sort -rn
