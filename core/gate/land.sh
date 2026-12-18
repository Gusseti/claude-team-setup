#!/usr/bin/env bash
# land.sh: the last steps of a PR in one command: combined check, merge into the integration branch, wait for the deploy,
# close the issues. An orchestrator starts it once in the background and is woken once, with one summary line, instead of
# spending a turn on each step (owner 2026-12-16, token cost: these turns need no judgement).
# usage (from the worktree of the PR branch, after the push, the review verdict or waiver and the final PR body):
#   bash ~/.claude/gate/land.sh <pr> [--close <issue>]... [--note '<text for the closing comment>'] [--with-related]
#        [--no-wait] [--dry-run] [-- '<check command>' ['<check command>' ...]]
#   The check commands go to check-receipt.sh as they are. Without them a receipt must already cover the head.
#   --close <issue>  close it after the deploy, with "Merged in #<pr>" and the note, and take the claim label off. The PR body
#                    must name the issue. Leave out an issue that still needs a live check or that the PR fixes only partly.
#   --no-wait        do not wait for the deploy (issues are closed right after the merge).
#   --dry-run        run the questions that come before the check and stop.
#   --stale-ok       (the merge queue only, owner 2026-12-18) do not count the merge guard's "stale head" refusal: the queue checked this
#                    PR together with what arrived on the integration branch and left a PR whose files overlap a later commit to the next group.
#   --merged <sha>   (the merge queue only) the PR is already merged as <sha>: skip the check and the merge, wait for the deploy and
#                    close the issues, exactly as after a merge of this script.
# It never does more than a person may do by the rules:
#   - only an open PR that is not a draft, whose base is TEAM_INTEGRATION_BRANCH; a base named main, master, production, prod or
#     release is refused even when the config names it, so it can never release;
#   - a PR that changes a held path (TEAM_LAND_HOLD_RE: migrations and .env files by default) is refused: those merge by hand;
#   - not during a release freeze;
#   - hooks/merge-guard.js judges the PR before the check (a missing review stops it before the long run) and again before the
#     merge, and the merge names the checked head, so a commit pushed meanwhile stops it.
# Deploy wait, machine keys (none set: no wait, the summary says so):
#   TEAM_VERSION_URL     an address that answers with the deployed commit; it must hold the merge or a later commit.
#   TEAM_LAND_RAILWAY    "<project> <environment> <service> [<service> ...]": the newest deployment of each service must be live
#                        on the merge or a later commit (read with `railway deployment list`, nothing is changed).
#   TEAM_LAND_WAIT_MIN   minutes before it gives up (default 30).
# Last line, always one of:
#   LAND: DONE ...                  exit 0
#   LAND: STOPPED at <step>: ...    exit 1, nothing merged
#   LAND: MERGED, NOT LIVE: ...     exit 3, merged, the deploy failed or did not show in time; no issue closed
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/config.sh"
stop() { echo "LAND: STOPPED at $1: $2"; exit 1; }
pr=""; closes=(); note=""; wait_deploy=1; dry=0; related=(); cmds=(); stale_ok=0; merged_sha=""
while [ $# -gt 0 ]; do
  case "$1" in
    --close) shift; case "${1:-}" in ""|*[!0-9]*) stop arguments "--close takes an issue number" ;; esac; closes+=("$1") ;;
    --note) shift; note="${1:-}" ;;
    --with-related) related=(--with-related) ;;
    --no-wait) wait_deploy=0 ;;
    --dry-run) dry=1 ;;
    --stale-ok) stale_ok=1 ;;
    --merged) shift; merged_sha="${1:-}"; case "$merged_sha" in ""|*[!0-9a-f]*) stop arguments "--merged takes a commit sha" ;; esac ;;
    --) shift; cmds=("$@"); break ;;
    [0-9]*) case "$1" in *[!0-9]*) stop arguments "'$1' is not a PR number" ;; esac; pr="$1" ;;
    *) stop arguments "unknown argument '$1' (check commands go after --)" ;;
  esac
  shift
done
[ -n "$pr" ] || stop arguments "no PR number"
[ -n "$TEAM_GH_REPO" ] || stop config "TEAM_GH_REPO is not set"
guard="${TEAM_LAND_GUARD:-$here/../hooks/merge-guard.js}"
[ -r "$guard" ] || stop config "hooks/merge-guard.js is missing"

# ---- questions before the check ---------------------------------------------------------------------------------------
if [ -n "$merged_sha" ]; then
  info="$(gh pr view "$pr" -R "$TEAM_GH_REPO" --json state,baseRefName,body 2>/dev/null)" || stop read "could not read PR #$pr of $TEAM_GH_REPO"
  field() { printf '%s' "$info" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(String(j[process.argv[1]]??""))' "$1"; }
  [ "$(field state)" = MERGED ] || stop state "PR #$pr is not merged"
  base="$(field baseRefName)"; body="$(field body)"; merge="$merged_sha"
  if [ "$dry" = 1 ]; then echo "LAND: DONE dry run: PR #$pr is merged as ${merged_sha:0:9}; the issues would be closed"; exit 0; fi
  [ "$base" = "$TEAM_INTEGRATION_BRANCH" ] || stop base "PR #$pr went to $base, not to $TEAM_INTEGRATION_BRANCH"
  for n in "${closes[@]}"; do
    printf '%s' "$body" | grep -qE "#$n([^0-9]|$)" || stop issues "the body of PR #$pr does not name #$n"
  done
else
info="$(gh pr view "$pr" -R "$TEAM_GH_REPO" --json state,isDraft,baseRefName,headRefOid,body 2>/dev/null)" || stop read "could not read PR #$pr of $TEAM_GH_REPO"
field() { printf '%s' "$info" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(String(j[process.argv[1]]??""))' "$1"; }
state="$(field state)"; base="$(field baseRefName)"; head="$(field headRefOid)"; body="$(field body)"
[ "$state" = OPEN ] || stop state "PR #$pr is $state"
[ "$(field isDraft)" = false ] || stop state "PR #$pr is a draft"
case "$(printf '%s' "$base" | tr 'A-Z' 'a-z')" in main|master|prod|production|release|release/*) stop base "PR #$pr goes to $base; a release is never landed by this script" ;; esac
[ "$base" = "$TEAM_INTEGRATION_BRANCH" ] || stop base "PR #$pr goes to $base, not to $TEAM_INTEGRATION_BRANCH"
[ -n "$head" ] || stop read "PR #$pr has no head commit"
files="$(gh api --paginate "repos/$TEAM_GH_REPO/pulls/$pr/files" --jq '.[].filename' 2>/dev/null)" && [ -n "$files" ] || stop read "could not list the files of PR #$pr"
held="$(printf '%s\n' "$files" | grep -E -- "${TEAM_LAND_HOLD_RE:-(^|/)migrations/|(^|/)\.env(\.|$)}" | head -3 | tr '\n' ' ')"
[ -z "$held" ] || stop "held files" "PR #$pr changes ${held% }: merge it by hand, by the migration rules"
for n in "${closes[@]}"; do
  printf '%s' "$body" | grep -qE "#$n([^0-9]|$)" || stop issues "the body of PR #$pr does not name #$n"
done
frozen() { bash "$here/freeze.sh" status 2>/dev/null | grep -q '^freeze: ON'; }
if frozen; then stop freeze "a release freeze is on"; fi
# Before the long check only the missing receipt may be open: a missing verdict, body line or a stale head stops here.
judge() {
  local o r; o="$(node "$guard" --check "$pr" "$TEAM_GH_REPO" 2>&1)"; r=$?
  # Only when the guard refused with at least one stale-head line and nothing else: a guard that crashed prints no REFUSE line and never passes.
  if [ $r -eq 1 ] && [ "$stale_ok" = 1 ]; then
    local ref; ref="$(printf '%s\n' "$o" | grep -E '^(REFUSE|merge-guard:)')"
    if [ -n "$ref" ] && ! printf '%s\n' "$ref" | grep -qvE '^REFUSE #[0-9]+ stale: '; then r=0; fi
  fi
  printf '%s\n' "$o"; return $r
}
verdict="$(judge)"; jrc=$?
if [ $jrc -ne 0 ]; then
  other="$(printf '%s\n' "$verdict" | grep -E '^(REFUSE|merge-guard:)' | grep -vE '^REFUSE #[0-9]+ check: ' | head -2)"
  [ -z "$other" ] || stop "merge guard" "$other"
  [ "${#cmds[@]}" -gt 0 ] || stop "merge guard" "$(printf '%s\n' "$verdict" | grep '^REFUSE' | head -1)"
fi
if [ "$dry" = 1 ]; then echo "LAND: DONE dry run: PR #$pr at ${head:0:9} may go to the check"; exit 0; fi

# ---- the check ----------------------------------------------------------------------------------------------------------
if [ "${#cmds[@]}" -gt 0 ]; then
  out="$(mktemp)"; trap 'rm -f "$out"' EXIT
  if ! bash "${TEAM_LAND_RECEIPT:-$here/check-receipt.sh}" "${related[@]}" "$pr" "${cmds[@]}" > "$out" 2>&1; then
    tail -n 40 "$out"; stop check "the combined check of ${head:0:9} did not pass (its last lines are above)"
  fi
  grep -E '^(Check: |- )' "$out" | head -20
fi
verdict="$(judge)" || stop "merge guard" "$(printf '%s\n' "$verdict" | grep -E '^(REFUSE|merge-guard:)' | head -2)"
if frozen; then stop freeze "a release freeze is on"; fi

# ---- merge ----------------------------------------------------------------------------------------------------------------
merge="$(gh api -X PUT "repos/$TEAM_GH_REPO/pulls/$pr/merge" -f merge_method=merge -f sha="$head" --jq .sha 2>&1)" || stop merge "$merge"
case "$merge" in ""|*[!0-9a-f]*) stop merge "GitHub gave no merge commit: $merge" ;; esac
echo "merged #$pr as ${merge:0:9}"
fi

# ---- wait for the deploy -------------------------------------------------------------------------------------------------
# holds <commit>: the commit is the merge or comes after it
holds() {
  [ -n "$1" ] || return 1
  case "$merge" in "$1"*) return 0 ;; esac
  git fetch -q origin "$base" 2>/dev/null
  git merge-base --is-ancestor "$merge" "$1" 2>/dev/null
}
version_live() {
  [ -n "${TEAM_VERSION_URL:-}" ] || return 0
  local c; c="$(curl -fsS --max-time 15 "$TEAM_VERSION_URL" 2>/dev/null | grep -oiE '"?(commit|sha)"?[: ]+"?[0-9a-f]{7,40}' | grep -oiE '[0-9a-f]{7,40}$' | head -1)"
  holds "$c" || { pending="the version address shows ${c:-nothing}"; return 1; }
}
services_live() {
  [ -n "${TEAM_LAND_RAILWAY:-}" ] || return 0
  local p e s st c line; read -r p e s <<< "$TEAM_LAND_RAILWAY"
  for s in $s; do
    line="$(railway deployment list -p "$p" -e "$e" -s "$s" --limit 1 --json 2>/dev/null | node -e 'try{const d=JSON.parse(require("fs").readFileSync(0,"utf8"))[0];process.stdout.write(d.status+" "+((d.meta||{}).commitHash||""))}catch{}')"
    st="${line%% *}"; c="${line#* }"
    if ! holds "$c"; then pending="$s shows ${c:0:9}"; return 1; fi
    case "$st" in
      SUCCESS|SLEEPING|SKIPPED) ;;
      FAILED|CRASHED) bad="the deployment of $s is $st"; return 1 ;;
      *) pending="$s is ${st:-unknown}"; return 1 ;;
    esac
  done
}
live="not waited for the deploy"; t0=$SECONDS; pending=""; bad=""
if [ "$wait_deploy" = 1 ] && [ -n "${TEAM_VERSION_URL:-}${TEAM_LAND_RAILWAY:-}" ]; then
  until services_live && version_live; do
    [ -z "$bad" ] || { echo "LAND: MERGED, NOT LIVE: PR #$pr merged as ${merge:0:9}; $bad. No issue closed."; exit 3; }
    [ $((SECONDS - t0)) -lt $(( ${TEAM_LAND_WAIT_MIN:-30} * 60 )) ] || { echo "LAND: MERGED, NOT LIVE: PR #$pr merged as ${merge:0:9}; after ${TEAM_LAND_WAIT_MIN:-30} minutes $pending. No issue closed."; exit 3; }
    sleep "${TEAM_LAND_POLL_SECS:-20}"
  done
  live="live on $base after $(( (SECONDS - t0) / 60 )) min"
fi

# ---- close the issues ----------------------------------------------------------------------------------------------------
done_=""; left=""
for n in "${closes[@]}"; do
  if gh issue close "$n" -R "$TEAM_GH_REPO" --comment "Merged in #$pr (${merge:0:9}), ${live}.${note:+ $note}" >/dev/null 2>&1; then
    done_="$done_ #$n"
    [ -z "$TEAM_CLAIM_LABEL" ] || gh issue edit "$n" -R "$TEAM_GH_REPO" --remove-label "$TEAM_CLAIM_LABEL" >/dev/null 2>&1 || true
  else left="$left #$n"; fi
done
echo "LAND: DONE PR #$pr merged as ${merge:0:9}; $live; closed:${done_:- none}${left:+; could not close:$left}"
