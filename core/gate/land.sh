#!/usr/bin/env bash
# land.sh: the last steps of a PR in one command: take the integration branch in, combined check, merge, wait for the deploy,
# close the issues. An orchestrator starts it once in the background and is woken once, with one summary line, instead of
# spending a turn on each step (owner 2026-12-16, token cost: these turns need no judgement). `slipway land` is this script.
# usage (after the push, the review verdict or waiver and the final PR body; it finds the worktree of the PR branch itself):
#   bash ~/.claude/gate/land.sh <pr> [--close <issue>]... [--note '<text for the closing comment>']
#        [--no-wait] [--dry-run] [--full-check] [-- '<check command>' ['<check command>' ...]]
#   --full-check     run the one full check of the PR, unless a receipt already covers the head. Without it and without check
#                    commands a receipt must already cover the head.
#   The check commands go to check-receipt.sh --all as they are; one call names every red (owner). Without --full-check they
#   always run.
#   --close <issue>  close it after the deploy, with "Merged in #<pr>" and the note. The PR body
#                    must name the issue. Leave out an issue that still needs a live check or that the PR fixes only partly.
#   --no-wait        do not wait for the deploy (issues are closed right after the merge).
#   --dry-run        run the questions that come before the check and stop.
# It never does more than a person may do by the rules:
#   - only an open PR that is not a draft, whose base is TEAM_INTEGRATION_BRANCH; a base named main, master, production, prod or
#     release is refused even when the config names it, so it can never release. One exception, never for the machine's project
#     (config.sh, TEAM_OTHER_PROJECT): another project whose base is its default branch lands there when
#     TEAM_LAND_ON_DEFAULT_BRANCH="<that branch>" stands in .claude/team-setup.env on that branch; its default branch is
#     refused without that line, whatever its name;
#   - only in the repository of the worktree: an origin that fetches from or pushes to another one than TEAM_GH_REPO stops it;
#   - a PR that changes a held path (TEAM_LAND_HOLD_RE: migrations and .env files by default) is refused: those merge by hand;
#   - not during a release freeze;
#   - hooks/merge-guard.js judges the PR before the check (a missing review stops it before the long run) and again before the
#     merge, and the merge names the checked head, so a commit pushed meanwhile stops it.
# The integration branch moved on: before the full check, and when the guard calls the head stale, it merges that branch into
# the PR branch and pushes. The guard carries the review and the receipt over such a merge; the quick checks of
# check-receipt.sh must pass on the head that merges. It stops at a conflict, and never pushes to main, master, production,
# a release branch, the integration branch or a fork, nor a commit of yours that is not pushed yet.
# One landing at a time: the Slipway app gives the turn (POST /landing). The full check and the wait for the deploy are
# outside it. No app, no landing.
# It also tells the app at each step where it is (POST /landing/step), for the Jobs page only: that report gives no turn, and
# an app that does not know it or says nothing changes nothing here. A dry run tells nothing.
# A start after a red full check of the same head takes that branch in only at the end, so what passed on this head is kept.
# After every stop the worktree is as it was, except for such a merge that was already pushed; the last line then says so.
# Deploy wait, machine keys (none set: no wait, the summary says so):
#   TEAM_VERSION_URL     an address that answers with the deployed commit; it must hold the merge or a later commit.
#   TEAM_LAND_RAILWAY    "<project> <environment> <service> [<service> ...]": the newest deployment of each service must be live
#                        on the merge or a later commit (read with `railway deployment list`, nothing is changed).
#   TEAM_LAND_WAIT_MIN   minutes before it gives up (default 30).
# Last line, always one of:
#   LAND: DONE ...                  exit 0
#   LAND: STOPPED at <step>: ...    exit 1, nothing merged (2: wrong use, 5: the Slipway app does not answer)
#   LAND: MERGED, NOT LIVE: ...     exit 3, merged, the deploy failed or did not show in time; no issue closed
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/config.sh"
. "$here/testdeck-client.sh"
# A connection that hangs would keep the turn for ever: git gives up after a minute without data and never asks for a password,
# and every call of gh, railway and the guard has two minutes.
export GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never GIT_HTTP_LOW_SPEED_LIMIT=1 GIT_HTTP_LOW_SPEED_TIME=60
gh() { timeout -k 10 120 gh "$@"; }
taken=""   # said in the last line once the integration branch was merged in and pushed
pr=""; closes=(); note=""; wait_deploy=1; dry=0; full=0; cmds=()
winpid="$(cat "/proc/$$/winpid" 2>/dev/null || echo $$)"; turn=""; title=""; folder=""
team="${TESTDECK_TEAM:-${T3CODE_THREAD_ID:-${CLAUDE_CODE_SESSION_ID:-}}}"
# The app keeps one turn line per repository.
_td_esc repo_json "${TEAM_GH_REPO:-}"
# report <step> [<place> <message>]: tells the app where this landing is. Short time limit, and every failure is ignored.
report() {
  [ "$dry" = 0 ] && [ -n "$pr" ] || return 0
  local t w f p m
  _td_esc t "$title"; _td_esc w "$team"; _td_esc f "$folder"; _td_esc p "${2:-}"; _td_esc m "${3:-}"
  _td_post /landing/step "{\"pr\":$pr,\"win_pid\":$winpid,\"step\":\"$1\",\"title\":\"$t\",\"team\":\"$w\",\"folder\":\"$f\",\"place\":\"$p\",\"message\":\"$m\",\"repo\":\"$repo_json\"}" 2 >/dev/null 2>&1 || true
}
# Wrong use (2) is no landing, so it is not reported.
stop() {
  [ "${3:-1}" = 2 ] || report stopped "$1" "$2${taken:+ ($taken)}"
  echo "LAND: STOPPED at $1: ${2//$'\n'/ }${taken:+ ($taken)}"; exit "${3:-1}"
}
while [ $# -gt 0 ]; do
  case "$1" in
    --close) shift; case "${1:-}" in ""|*[!0-9]*) stop arguments "--close takes an issue number" 2 ;; esac; closes+=("$1") ;;
    --note) shift; note="${1:-}" ;;
    --with-related) stop arguments "--with-related is gone: a full check runs the related tests by itself" 2 ;;
    --full-check) full=1 ;;
    --no-wait) wait_deploy=0 ;;
    --dry-run) dry=1 ;;
    --) shift; cmds=("$@"); break ;;
    [0-9]*) case "$1" in *[!0-9]*) stop arguments "'$1' is not a PR number" 2 ;; esac
      [ -z "$pr" ] || stop arguments "two PR numbers, $pr and $1: give one, and --close once for every issue" 2
      pr="$1" ;;
    *) stop arguments "unknown argument '$1' (check commands go after --)" 2 ;;
  esac
  shift
done
[ -n "$pr" ] || stop arguments "no PR number" 2
unset TEAM_LAND_DEFAULT_OK   # only this script says it, below, to the merge guard
! lacks="$(team_project_lacks)" || stop config "$lacks"
[ -n "$TEAM_GH_REPO" ] || stop config "TEAM_GH_REPO is not set"
# same_repo: origin of the folder here, which the merge of the base is fetched from and pushed to, is that repository.
same_repo() { team_same_repo . origin || stop repository "$PWD belongs to$team_remotes, not to $TEAM_GH_REPO: write that project's own TEAM_GH_REPO and TEAM_INTEGRATION_BRANCH into its .claude/team-setup.env"; }
same_repo
guard="${TEAM_LAND_GUARD:-$here/../hooks/merge-guard.js}"
[ -r "$guard" ] || stop config "hooks/merge-guard.js is missing"

# ---- the turn --------------------------------------------------------------------------------------------------------------
# landing <more JSON>: what the app answers
landing() { _td_post /landing "{\"pr\":$pr,\"repo\":\"$repo_json\",\"win_pid\":$winpid$1}" 30; }
give_back() { [ -z "$turn" ] || landing ',"done":true' >/dev/null; turn=""; }
no_app="the Slipway app does not answer, or is older than this command, so nothing lands. Start it from the Start menu, then start this again"
# take_turn: waits until this landing has the turn. Asked again it is the same turn, with the same number.
take_turn() {
  local r now wait="" silent=0 said=""
  while :; do
    r="$(landing "$wait")"; _td_get now "$r" status
    case "$now" in
      yours) _td_get turn "$r" turn; return ;;
      waiting)
        silent=0; wait=',"wait":true'; _td_get now "$r" holder
        [ "$said" = "$now" ] || echo "waiting for the turn: #$now is landing"; said="$now" ;;
      *) silent=$((silent + 1)); [ $silent -lt 4 ] || stop slipway "$no_app" 5; sleep "${TEAM_LAND_POLL_SECS:-20}" ;;
    esac
  done
}
case "$(landing ',"done":true')" in *'"status":"ok"'*) ;; *) stop slipway "$no_app" 5 ;; esac

# ---- questions before the check ---------------------------------------------------------------------------------------
info="$(gh pr view "$pr" -R "$TEAM_GH_REPO" --json state,isDraft,baseRefName,headRefOid,headRefName,isCrossRepository,title,body 2>/dev/null)" || stop read "could not read PR #$pr of $TEAM_GH_REPO"
{ read -r state; read -r draft; read -r base; read -r head; read -r branch; read -r fork; read -r title; body="$(cat)"; } < <(printf '%s' "$info" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));
  for (const k of ["state","isDraft","baseRefName","headRefOid","headRefName","isCrossRepository","title","body"]) console.log(String(j[k]??""))')
[ "$state" = OPEN ] || stop state "PR #$pr is $state"
[ "$draft" = false ] || stop state "PR #$pr is a draft"
# Another project: its default branch only with its own word, read on GitHub from that branch, so no PR grants it to itself.
if [ -n "$TEAM_OTHER_PROJECT" ]; then
  default="$(gh api "repos/$TEAM_GH_REPO" --jq .default_branch 2>/dev/null)" && [ -n "$default" ] || stop read "could not read the default branch of $TEAM_GH_REPO"
  if [ "$base" = "$default" ] && [ "$base" = "$TEAM_INTEGRATION_BRANCH" ]; then
    allowed="$(gh api "repos/$TEAM_GH_REPO/contents/.claude/team-setup.env?ref=$base" --jq .content 2>/dev/null | tr -d '\r\n' | base64 -d 2>/dev/null |
      sed -n "s/^[[:space:]]*TEAM_LAND_ON_DEFAULT_BRANCH=[\"']\{0,1\}\([^\"'#[:space:]]*\).*/\1/p" | tail -1)"
    [ "$allowed" = "$base" ] || stop base "PR #$pr goes to $base, the default branch of $TEAM_GH_REPO: landing there is refused until TEAM_LAND_ON_DEFAULT_BRANCH=\"$base\" stands in .claude/team-setup.env on $base (merge that line by hand)"
    export TEAM_LAND_DEFAULT_OK="$base"
  fi
fi
case "$(printf '%s' "$base" | tr 'A-Z' 'a-z')" in main|master|prod|production|release|release/*) [ "$base" = "${TEAM_LAND_DEFAULT_OK:-}" ] || stop base "PR #$pr goes to $base; a release is never landed by this script" ;; esac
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
# The worktree of the PR branch: the check and the merge of $base happen there, wherever this was started.
wt="$(git -C "${TEAM_REPO:-.}" worktree list --porcelain 2>/dev/null | awk -v b="branch refs/heads/$branch" '/^worktree /{w=substr($0,10)} $0==b{print w}')"
[ -n "$wt" ] && cd "$wt" || stop worktree "no worktree has the branch $branch of PR #$pr"
folder="${wt##*/}"; report check
same_repo
# clean_worktree: it holds the head of the PR and nothing else, so nobody's open work is merged or pushed.
clean_worktree() {
  local at; at="$(git rev-parse HEAD)"
  [ -z "$(git status --porcelain --untracked-files=no)" ] || stop worktree "$wt has changes that are not committed"
  ! git rev-parse -q --verify MERGE_HEAD >/dev/null || stop worktree "$wt has a merge that is not finished"
  [ "$at" != "$head" ] || return 0
  if git merge-base --is-ancestor "$head" HEAD 2>/dev/null; then stop worktree "$wt has commits that are not pushed: push them first"; fi
  stop worktree "$wt is at ${at:0:9}, PR #$pr at ${head:0:9}: pull first"
}
clean_worktree
# ask_guard: sets verdict; only a missing receipt and a stale head may be open after it.
guard_says() { printf '%s\n' "$verdict" | grep -E -- "$1" | head -1; }
ask_guard() {
  local other rc
  verdict="$(timeout -k 10 120 node "$guard" --check "$pr" "$TEAM_GH_REPO" 2>&1)" && return
  rc=$?; [ $rc != 124 ] && [ $rc != 137 ] || stop "merge guard" "it did not answer in two minutes: start this again"
  other="$(printf '%s\n' "$verdict" | grep -E '^(REFUSE|merge-guard:)' | grep -vE '^REFUSE #[0-9]+ (check|stale): ')"
  [ -n "$other" ] || [ -n "$(guard_says '^REFUSE')" ] || other="it ended without an answer: $(printf '%s\n' "$verdict" | tail -1)"
  [ -z "$other" ] || stop "merge guard" "$other"
}
no_receipt() { guard_says '^REFUSE #[0-9]+ check: '; }
ask_guard
covered="$(guard_says '^PASS #[0-9]+ check: ' | grep -v '(off)$')"
if [ $full = 1 ] && [ -n "$covered" ]; then
  echo "no full check: $covered${cmds[*]:+; the given check commands do not run}"; full=0; cmds=()
fi
[ $full = 1 ] || [ "${#cmds[@]}" -gt 0 ] || [ -z "$(no_receipt)" ] || stop "merge guard" "$(no_receipt)"
# Said before the integration branch is taken in and pushed; check-receipt.sh asks the same.
if [ -n "$TEAM_OTHER_PROJECT" ] && [ $full = 1 ] && [ "${#cmds[@]}" = 0 ] && [ -z "${TEAM_TEST_CMD:-}" ] && [ ! -f .claude/team/checks.json ]; then
  stop config "this project has no check: write TEAM_TEST_CMD=\"<command that runs its tests>\" into $TEAM_PROJECT_ENV, or list its checks in $wt/.claude/team/checks.json"
fi
if [ "$dry" = 1 ]; then echo "LAND: DONE dry run: PR #$pr at ${head:0:9} may go to the check"; exit 0; fi

# ---- the integration branch, and the check -------------------------------------------------------------------------------
# behind: fetches, and sets up to the commit of origin/$base. Everything after it uses up: another landing may fetch at any moment.
# All worktrees share the ref, and two fetches at the same moment fail with "cannot lock ref", so it tries again.
behind() {
  local i err
  for i in 1 2 3 4 5; do
    err="$(git fetch -q origin "+refs/heads/$base:refs/remotes/origin/$base" 2>&1)" && break
    [ $i -lt 5 ] || stop fetch "could not fetch origin/$base: $err"
    sleep "0.$((RANDOM % 7 + 2))"
  done
  up="$(git rev-parse -q --verify "origin/$base")" || stop fetch "there is no origin/$base"
  ! git merge-base --is-ancestor "$up" "$head"
}
# combine: sets tree to the merge of up and the head, made beside the worktree; stops at a conflict.
combine() {
  local rc
  tree="$(git merge-tree --write-tree --name-only --no-messages "$head" "$up")"; rc=$?
  [ $rc -le 1 ] || stop "$base" "git could not merge origin/$base"
  [ $rc = 0 ] || stop conflict "origin/$base conflicts in $(printf '%s\n' "$tree" | tail -n +2 | tr '\n' ' ')- merge it by hand, push, and start this again"
}
may_push() {
  [ "$fork" = false ] || return 1
  case "$(printf '%s' "$branch" | tr 'A-Z' 'a-z')" in ""|main|master|prod|production|release|release/*) return 1 ;; esac
  [ "$branch" != "$TEAM_INTEGRATION_BRANCH" ]
}
# take_in: merges up into the PR branch and pushes. The worktree moves only after the push.
take_in() {
  local new i=0
  may_push || stop "$base" "the head is stale, and this script never pushes to the branch $branch$([ "$fork" = false ] || echo " of a fork"): merge origin/$base by hand"
  clean_worktree
  combine
  new="$(git commit-tree "$tree" -p "$head" -p "$up" -m "Merge remote-tracking branch 'origin/$base' into $branch")" || stop "$base" "could not write the merge of origin/$base"
  git push -q origin "$new:refs/heads/$branch" || stop push "could not push the merge of origin/$base to $branch"
  taken="origin/$base was merged into $branch and pushed as ${new:0:9}"; head="$new"; echo "$taken"
  git merge -q --ff-only "$new" || stop worktree "$wt could not take the pushed merge: pull there"
  until gh pr view "$pr" -R "$TEAM_GH_REPO" --json headRefOid 2>/dev/null | grep -q "$new"; do
    i=$((i + 1)); [ $i -lt 20 ] || stop read "GitHub does not show ${new:0:9} as the head of PR #$pr yet: start this again"
    sleep "${TEAM_LAND_POLL_SECS:-3}"
  done
}
out="$(mktemp)"; trap 'give_back; rm -f "$out"' EXIT
redone="$(git rev-parse --absolute-git-dir)/land-red-head"   # the head whose full check was red here; check-receipt.sh keeps its passes
checked=""   # the head on which the full or the quick checks passed in this call
# check <word> <arguments of check-receipt.sh>
check() {
  local what="$1" rc; shift
  bash "${TEAM_LAND_RECEIPT:-$here/check-receipt.sh}" "$@" > "$out" 2>&1 || { rc=$?; [ "$what$rc" != combined1 ] || echo "$head" > "$redone"; tail -n 40 "$out"; stop check "the $what check of ${head:0:9} did not pass (its last lines are above)"; }
  checked="$head"
}
# settle: goes on only when the guard accepts the head and the quick checks passed on it. The passes of a full check on
# this head are kept, so they cost nothing then; after a merge of $base, also one of an earlier call, they run.
settle() {
  local round=0
  while :; do
    if behind; then combine; fi   # a conflict also stops it where the guard asks for no merge (.md files)
    ask_guard
    [ -z "$(guard_says 'stale head not checked')" ] || stop "merge guard" "$(guard_says 'stale head not checked')"
    [ -z "$(no_receipt)" ] || stop "merge guard" "$(no_receipt)"
    if [ -n "$(guard_says '^REFUSE')" ]; then
      behind && [ $round -lt 3 ] || stop "merge guard" "$(guard_says '^REFUSE')"
      round=$((round + 1)); take_in
    elif [ "$checked" = "$head" ]; then return
    else check quick --quick "$pr"; fi
  done
}
late=""
if [ $full = 1 ] || [ "${#cmds[@]}" -gt 0 ]; then
  if behind && may_push; then
    if [ "$(cat "$redone" 2>/dev/null)" = "$head" ]; then late=1; echo "origin/$base moved on and is taken in at the end, so what passed on ${head:0:9} is kept. When the red comes from $base and is repaired there, merge origin/$base by hand first"
    else take_in; ask_guard; fi
  fi
  check combined --all "$pr" "${cmds[@]}"
  grep -E '^(Check: |- )' "$out" | head -20
  if [ -n "$late" ] && behind; then take_in; fi
fi
settle   # before the turn too, so the turn is short
while :; do
  report turn
  take_turn; mine="$turn"
  report merge
  settle
  if frozen; then stop freeze "a release freeze is on"; fi
  # The merge names the head, not the base, so somebody could have pointed the PR at another branch meanwhile.
  now="$(gh pr view "$pr" -R "$TEAM_GH_REPO" --json baseRefName 2>/dev/null)" || stop read "could not read PR #$pr again"
  case "$now" in *"\"baseRefName\":\"$base\""*) ;; *) stop base "PR #$pr does not go to $base any more" ;; esac
  take_turn; [ "$turn" != "$mine" ] || break   # another number: the app was started anew, and another PR may have landed
done

# ---- merge ----------------------------------------------------------------------------------------------------------------
# merged_as: the merge commit when GitHub says that this head is merged
merged_as() { gh pr view "$pr" -R "$TEAM_GH_REPO" --json state,headRefOid,mergeCommit 2>/dev/null | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8")); if (j.state==="MERGED" && j.headRefOid===process.argv[1]) process.stdout.write(j.mergeCommit.oid)' "$head" 2>/dev/null; }
rc=0; merge="$(gh api -X PUT "repos/$TEAM_GH_REPO/pulls/$pr/merge" -f merge_method=merge -f sha="$head" --jq .sha 2>&1)" || rc=$?
# A PR of a GitHub stack merges only through the background call. That call takes the open PRs below along; there are none, for
# the base was read above and is the integration branch.
if [ $rc != 0 ] && [[ "$merge" == *"stacked PR"* ]]; then
  rc=0; asked="$(gh api -X PUT "repos/$TEAM_GH_REPO/pulls/$pr/merge-async" -f merge_method=merge -f merge_action=direct_merge -f sha="$head" --jq '.details.uuid // ""' 2>&1)" || rc=$?
  merge="$asked"
  if [ $rc = 0 ]; then
    for i in 1 2 3 4 5 6 7 8 9 10 11 12; do merge="$(merged_as)"; [ -z "$merge" ] || break; sleep "${TEAM_LAND_POLL_SECS:-5}"; done
    [ -n "$merge" ] || merge="$(gh api "repos/$TEAM_GH_REPO/pulls/$pr/merge-async/$asked" --jq '.status + ": " + .details.message' 2>&1)"
  fi
fi
if [ $rc != 0 ] || [[ ! "$merge" =~ ^[0-9a-f]+$ ]]; then
  # Only a 4xx is a clear no. After anything else GitHub may have merged, or still be at it: ask the PR itself.
  said="$merge"; merge="$(merged_as)"
  for i in 1 2 3; do
    [ -z "$merge" ] && [[ "$said" != *"HTTP 4"* ]] || break
    sleep "${TEAM_LAND_POLL_SECS:-20}"; merge="$(merged_as)"
  done
  case $rc in 0) said="GitHub gave no merge commit: $said" ;; 124|137) said="GitHub did not answer the merge call and does not show PR #$pr as merged: look at the PR, then start this again" ;; esac
  [ -n "$merge" ] || stop merge "$said"
fi
give_back
echo "merged #$pr as ${merge:0:9}"
# ends <last line>
ends() { if printf '%s\n' "$files" | grep -qE '(^|/)package-lock\.json$'; then echo "packages changed: run slipway packages --renew"; fi; echo "$1"; }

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
    line="$(timeout -k 10 120 railway deployment list -p "$p" -e "$e" -s "$s" --limit 1 --json 2>/dev/null | node -e 'try{const d=JSON.parse(require("fs").readFileSync(0,"utf8"))[0];process.stdout.write(d.status+" "+((d.meta||{}).commitHash||""))}catch{}')"
    st="${line%% *}"; c="${line#* }"
    if ! holds "$c"; then pending="$s shows ${c:0:9}"; return 1; fi
    case "$st" in
      SUCCESS|SLEEPING|SKIPPED) ;;
      FAILED|CRASHED) bad="the deployment of $s is $st"; return 1 ;;
      *) pending="$s is ${st:-unknown}"; return 1 ;;
    esac
  done
}
# not_live <why>: merged, but the deploy failed or did not show in time; no issue is closed
not_live() {
  local said="PR #$pr merged as ${merge:0:9}; $1. No issue closed."
  report stopped live "$said"; ends "LAND: MERGED, NOT LIVE: $said"; exit 3
}
live="not waited for the deploy"; t0=$SECONDS; pending=""; bad=""
if [ "$wait_deploy" = 1 ] && [ -n "${TEAM_VERSION_URL:-}${TEAM_LAND_RAILWAY:-}" ]; then
  report live
  until services_live && version_live; do
    [ -z "$bad" ] || not_live "$bad"
    [ $((SECONDS - t0)) -lt $(( ${TEAM_LAND_WAIT_MIN:-30} * 60 )) ] || not_live "after ${TEAM_LAND_WAIT_MIN:-30} minutes $pending"
    sleep "${TEAM_LAND_POLL_SECS:-20}"
  done
  live="live on $base after $(( (SECONDS - t0) / 60 )) min"
fi

# ---- close the issues ----------------------------------------------------------------------------------------------------
done_=""; left=""
for n in "${closes[@]}"; do
  if gh issue close "$n" -R "$TEAM_GH_REPO" --comment "Merged in #$pr (${merge:0:9}), ${live}.${note:+ $note}" >/dev/null 2>&1; then
    done_="$done_ #$n"
  else left="$left #$n"; fi
done
report done
ends "LAND: DONE PR #$pr merged as ${merge:0:9}; $live; closed:${done_:- none}${left:+; could not close:$left}"
