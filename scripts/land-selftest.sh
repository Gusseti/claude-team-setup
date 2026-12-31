#!/usr/bin/env bash
# land-selftest.sh: land.sh, slipway-land.sh, railway-read.sh and sentry-read.sh with stand-ins for gh, railway, curl (the Slipway
# app too), the receipt and, in the first part, the merge guard (no network, nothing outside a temp folder). Run it by hand after a change of one of them; prints one FAIL line per red case.
set -u
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export DUMMY=dummy-value-1; bad=0; n=0
# ok <text> <exit code>: the text holds no $(...), because that would set the exit code.
ok() { n=$((n+1)); [ "$2" = 0 ] || { bad=1; echo "FAIL: $1 (steps: $(steps))"; [ -z "${out:-}" ] || printf '%s\n' "$out" | sed 's/^/    /' | head -8; }; }
steps() { grep -oE '^receipt --[a-z]+|^gh api -X|"done":true|"pid|pid":[0-9]+(,"wait":true)?\}|^railway' "$LOG" | sed -E 's/^receipt --//; s/^gh api -X/merge/; s/.*done.*/back/; s/^pid.*wait.*/wait/; s/^pid.*/turn/' | uniq | tr '\n' ' '; } 2>/dev/null
mkdir -p "$T/bin" "$T/gate" "$T/hooks" "$T/repo" "$T/origin"
cp "$R"/core/hooks/{merge-guard.js,role-guard.js} "$T/hooks/"
cp "$R"/core/gate/{land.sh,slipway-land.sh,testdeck-client.sh,config.mjs,config.sh,nap.sh,freeze.sh,railway-read.sh,sentry-read.sh,mask-secrets.sh,findings.mjs} "$T/gate/"
export GIT_CONFIG_GLOBAL="$T/gc" GIT_CONFIG_NOSYSTEM=1; printf '[user]\n name = t\n email = t@t\n' > "$T/gc"
git -C "$T/origin" init -q -b staging; seq 1 30 > "$T/origin/a.txt"; seq 1 30 > "$T/origin/b.txt"; git -C "$T/origin" add .; git -C "$T/origin" commit -q -m base
git -C "$T/origin" commit -q --allow-empty -m before; before="$(git -C "$T/origin" rev-parse HEAD)"
git -C "$T/origin" commit -q --allow-empty -m merge; merge="$(git -C "$T/origin" rev-parse HEAD)"
git -C "$T/origin" commit -q --allow-empty -m later; later="$(git -C "$T/origin" rev-parse HEAD)"
git clone -q "$T/origin" "$T/repo" 2>/dev/null
# The branch of the PR changes line 5 and line 25 of a.txt.
git -C "$T/repo" switch -q -c pr; sed -i 's/^5$/five/; s/^25$/twentyfive/' "$T/repo/a.txt"; git -C "$T/repo" commit -qam own; git -C "$T/repo" push -q origin pr
own="$(git -C "$T/repo" rev-parse HEAD)"
cat > "$T/bin/gh" <<'X'
#!/usr/bin/env bash
echo "gh $*" >> "$LOG"
case "$1 $2" in
  "pr view")
    [ ! -e "$DONE" ] || F_STATE=MERGED
    case "$*" in *"--json baseRefName") F_BASE="${F_LAST_BASE:-staging}" ;; esac   # the last look before the merge
    at="${F_HEAD:-$(git -C "$ORIGIN" rev-parse "${F_BRANCH:-pr}")}"; git -C "$ORIGIN" update-ref refs/pull/5/head "$at"
    printf '{"number":5,"url":"https://github.com/o/r/pull/5","author":{"login":"o"},"reviews":[],"comments":[%s],"state":"%s","isDraft":%s,"baseRefName":"%s","headRefName":"%s","isCrossRepository":%s,"headRefOid":"%s","title":"%s","body":"%s","mergeCommit":{"oid":"%s"}}' \
      "$(paste -sd, "$COMMENTS")" "${F_STATE:-OPEN}" "${F_DRAFT:-false}" "${F_BASE:-staging}" "${F_BRANCH:-pr}" "${F_FORK:-false}" "$at" "${F_TITLE:-Invite a colleague}" "${F_BODY:-Refs #7, #81\nReview path: S}" "$F_MERGE" ;;
  "api --paginate") printf '%s\n' ${F_FILES:-a.ts b.md} ;;
  "api -X") [ -z "${F_ARRIVES:-}" ] || touch "$DONE"; [ -z "${F_HANGS:-}" ] || exec sleep 20
    [ -z "${F_502:-}" ] || { (sleep 1; touch "$DONE") > /dev/null 2>&1 & echo "gh: Bad Gateway (HTTP 502)"; exit 1; }
    [ -z "${F_WARNS:-}" ] || { touch "$DONE"; echo "a new release of gh is there"; }
    [ -z "${F_MERGE_FAILS:-}" ] || { echo "Head branch was modified"; exit 1; }; echo "$F_MERGE" ;;
esac
X
# timeout: the call that F_HANGS names gets 2 seconds instead of its own time.
cat > "$T/bin/timeout" <<'X'
#!/usr/bin/env bash
echo "timeout $GIT_TERMINAL_PROMPT $GCM_INTERACTIVE $GIT_HTTP_LOW_SPEED_LIMIT $GIT_HTTP_LOW_SPEED_TIME: $*" >> "$LOG"
s="$3"; case "$*" in *"${F_HANGS:-no call}"*) s=2 ;; esac
exec "$REAL_TIMEOUT" "$1" "$2" "$s" "${@:4}"
X
cat > "$T/bin/railway" <<'X'
#!/usr/bin/env bash
echo "railway $*" >> "$LOG"
case "$1 ${2:-}" in "deployment list") printf '[{"status":"%s","meta":{"commitHash":"%s"}}]' "${F_DEP:-SUCCESS}" "$F_LIVE" ;; *) echo "line pass""word=$DUMMY"; seq 1 500 ;; esac
X
cat > "$T/bin/curl" <<'X'
#!/usr/bin/env bash
echo "curl $*" >> "$LOG"
case "$*" in
  *'"done":true'*/landing) [ -e "$DOWN" ] || echo '{"status":"ok"}' ;;
  */landing/step)
    # F_STEP: an app from before this route (old), one that says nothing (silent), none at all (gone).
    case "${F_STEP:-}" in old) echo 'Not Found' ;; silent) ;; gone) exit 7 ;; *) [ -e "$DOWN" ] || echo '{"status":"ok"}' ;; esac ;;
  */landing)
    # F_TURN: what else happens at the n-th question for the turn; it may set answer.
    n="$(grep -c 'pid":[0-9]*\(,"wait":true\)\?}' "$LOG")"; answer='{"status":"yours","turn":1}'; eval "${F_TURN:-}"; [ -e "$DOWN" ] || echo "$answer" ;;
  *api/0/*) cat >> "$LOG.stdin"; printf '[{"id":"1","shortId":"A-1","title":"Boom","count":"3","metadata":{"x":1}}]\n%s' "${F_CODE:-200}" ;; *) printf '{"version":"1","commit":"%s"}' "${F_VERSION:0:8}" ;; esac
X
cat > "$T/receipt.sh" <<'X'
echo "receipt $*" >> "$LOG"
if [ "$1" = --quick ]; then [ -z "${F_QUICK_FAILS:-}" ] || { echo "- FAIL: guard"; exit 1; }; exit 0; fi
[ -z "${F_CHECK_FAILS:-}" ] || { echo "- FAIL: a.test.ts"; exit 1; }
eval "${F_DURING:-}"
touch "$RECEIPT"; echo "Check: PASS (head $(git rev-parse HEAD))"; say "Check: PASS (head $(git rev-parse HEAD))"
X
cat > "$T/guard.js" <<'X'
const fs = require("fs");
fs.appendFileSync(process.env.LOG, "guard\n");
if (process.env.F_HANGS === "guard.js") return void setTimeout(() => {}, 20000);
if (process.env.F_NO_REVIEW) { console.log("REFUSE #5: no review verdict names the head"); process.exit(1); }
console.log("PASS #5: approved");
if (!fs.existsSync(process.env.RECEIPT)) { console.log("REFUSE #5 check: no check receipt"); process.exit(1); }
if (process.env.F_CRASH) process.exit(1);
if (process.env.F_STALE) { console.log("REFUSE #5 stale: a file changed on origin/staging"); process.exit(1); }
X
chmod +x "$T"/bin/*
# say <text>: a comment on the PR. moves <line> <text>: a commit on staging that changes this line of a.txt.
say() { printf '{"author":{"login":"o"},"body":"%s"}\n' "$1" >> "$COMMENTS"; }
moves() { (cd "$ORIGIN" && sed -i "s/^$1\$/$2/" a.txt && git commit -qam "staging: $1") >/dev/null; }
export -f say moves; export ORIGIN="$T/origin" COMMENTS="$T/comments" DOWN="$T/down"; : > "$COMMENTS"
export DONE="$T/done" REAL_TIMEOUT="$(command -v timeout)"
export PATH="$T/bin:$PATH" LOG="$T/log" RECEIPT="$T/has-receipt" F_MERGE="$merge" F_LIVE="$merge" F_VERSION="$later"
for v in $(compgen -v TEAM_); do unset "$v"; done
export TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r TEAM_LAND_GUARD="$T/guard.js" TEAM_LAND_RECEIPT="$T/receipt.sh"
export TEAM_VERSION_URL=https://x/version TEAM_LAND_RAILWAY="proj staging api web" TEAM_LAND_POLL_SECS=0.1 TEAM_LAND_WAIT_MIN=0 TEAM_REPORTS_DIR="$T/reports"
L() { : > "$LOG"; rm -f "$RECEIPT" "$DONE"; out="$(cd "$T/repo" && env "${E[@]}" bash "$T/gate/land.sh" "$@" 2>&1)"; rc=$?; last="$(printf '%s\n' "$out" | tail -1)"; }
merged() { grep -q '^gh api -X PUT' "$LOG"; }

E=(A=1); L 5 --close 7 --note "All of it." -- 'run tests'
[ $rc = 0 ] && [[ "$last" == "LAND: DONE PR #5 merged as ${merge:0:9}; live on staging after 0 min; closed: #7" ]]; ok "land: check, merge, deploy, close in one call" $?
grep -q '^receipt --all 5 run tests$' "$LOG" && grep -q "sha=$own" "$LOG" && grep -q 'issue close 7 .*Merged in #5 .*All of it' "$LOG"; ok "land: the check gets the commands, the merge names the head, the issue gets its comment" $?
[ "$(grep -n '^receipt\|^gh api -X\|^railway\|^gh issue close' "$LOG" | cut -d: -f2 | cut -c1-9 | uniq | tr '\n' ,)" = "receipt -,gh api -X,railway d,gh issue ," ]; ok "land: the steps run in order" $?
for b in main master Production release/1.2 other; do E=(F_BASE=$b TEAM_INTEGRATION_BRANCH=$([ $b = other ] && echo staging || echo $b)); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at base:"* ]] && ! merged && ! grep -q ^receipt "$LOG"; ok "land: base $b is refused before the check" $?; done
E=(F_STATE=MERGED); L 5 -- t; [ $rc = 1 ] && ! merged; ok "land: a merged PR is refused" $?
E=(F_DRAFT=true); L 5 -- t; [ $rc = 1 ] && ! merged; ok "land: a draft is refused" $?
for f in server/prisma/migrations/1_x/migration.sql server/.env .env.production; do E=("F_FILES=a.ts $f"); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at held files:"* ]] && ! merged; ok "land: a PR with $f is refused" $?; done
E=(F_NO_REVIEW=1); L 5 -- t; [ $rc = 1 ] && [[ "$last" == *"no review verdict"* ]] && ! merged && ! grep -q ^receipt "$LOG"; ok "land: a missing review stops it before the long check" $?
E=(F_CHECK_FAILS=1); L 5 --close 7 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at check:"* ]] && echo "$out" | grep -q 'FAIL: a.test.ts' && ! merged; ok "land: a red check stops the merge and shows its lines" $?
E=(A=1); L 5; [ $rc = 1 ] && [[ "$last" == *"no check receipt"* ]] && ! merged; ok "land: no commands and no receipt is refused" $?
E=(A=1); L 5 --close 8 -- t; [ $rc = 1 ] && [[ "$last" == *"does not name #8"* ]] && ! merged; ok "land: an issue the PR body does not name (#8 against #81) is refused" $?
E=("F_HANGS=api -X" F_ARRIVES=1); L 5 --close 7 -- t; [ $rc = 0 ] && [[ "$last" == "LAND: DONE PR #5 merged as ${merge:0:9};"*"closed: #7" ]]; ok "land: the merge call hangs but GitHub did merge: it says so and goes on" $?
E=(F_502=1 TEAM_LAND_POLL_SECS=1); L 5 --close 7 -- t; [ $rc = 0 ] && [[ "$last" == "LAND: DONE PR #5 merged as ${merge:0:9};"*"closed: #7" ]]; ok "land: GitHub answers 502 and merges a second later: it looks again and goes on" $?
E=(F_WARNS=1); L 5 --close 7 -- t; [ $rc = 0 ] && [[ "$last" == "LAND: DONE PR #5 merged as ${merge:0:9};"*"closed: #7" ]]; ok "land: a warning beside the merge commit is no failure" $?
E=("F_HANGS=api -X"); L 5 --close 7 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge: GitHub did not answer the merge call"* ]] && ! grep -q '^gh issue close' "$LOG"; ok "land: the merge call hangs and GitHub did not merge: it stops and says so" $?
[ "$(grep -c '^timeout 0 never 1 60: ' "$LOG")" -ge 6 ] && [ "$(grep -c '^gh ' "$LOG")" = "$(grep -c '^timeout .* gh ' "$LOG")" ]; ok "land: every gh call has a time limit, and git waits neither for a password nor for a dead connection" $?
E=(F_HANGS=guard.js); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge guard: it did not answer"* ]] && ! merged; ok "land: a merge guard that hangs stops it" $?
E=(F_MERGE_FAILS=1); L 5 --close 7 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge: Head branch was modified" ]] && ! grep -q '^gh issue close' "$LOG"; ok "land: a moved head stops the merge" $?
E=(F_LIVE="$before"); L 5 --close 7 -- t; [ $rc = 3 ] && [[ "$last" == "LAND: MERGED, NOT LIVE:"*"api shows"* ]] && ! grep -q '^gh issue close' "$LOG"; ok "land: an old deployment is not live and closes nothing" $?
E=(F_DEP=FAILED); L 5 --close 7 -- t; [ $rc = 3 ] && [[ "$last" == *"api is FAILED"* ]] && ! grep -q '^gh issue close' "$LOG"; ok "land: a failed deployment closes nothing" $?
E=(F_VERSION="$before"); L 5 --close 7 -- t; [ $rc = 3 ] && [[ "$last" == *"version address shows"* ]]; ok "land: an old version address is not live" $?
bash "$T/gate/freeze.sh" on 5 test >/dev/null; E=(A=1); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at freeze:"* ]] && ! merged; ok "land: a release freeze stops it" $?; bash "$T/gate/freeze.sh" off >/dev/null
E=(F_STALE=1); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge guard:"*"stale"* ]] && ! merged; ok "land: a stale head is refused" $?
E=(F_CRASH=1); L 5 -- t; [ $rc = 1 ] && ! merged; ok "land: a guard that crashes without a REFUSE line never passes" $?
E=(A=1); L 5 --with-related -- t; [ $rc = 2 ] && [[ "$last" == *"--with-related is gone"* ]] && ! merged; ok "land: the removed option stops with a clear line" $?
E=(A=1); L 5 --dry-run -- t; [ $rc = 0 ] && ! merged && ! grep -q ^receipt "$LOG"; ok "land: --dry-run runs no check and merges nothing" $?

# ---- where the landing is, told to the app for its Jobs page: for show only
# reported: the steps told, in their order
reported() { grep '/landing/step$' "$LOG" | sed 's/.*"step":"\([a-z]*\)".*/\1/' | tr '\n' ' '; }
E=(A=1); L 5 --close 7 -- t; plain="$out"; [ $rc = 0 ] && [ "$(reported)" = "check turn merge live done " ]; ok "report: every step, in order" $?
body="$(grep -m1 '/landing/step$' "$LOG")"; [[ "$body" == *'--max-time 2 '* ]] && [[ "$body" == *'{"pr":5,"win_pid":'[0-9]*',"step":"check","title":"Invite a colleague","team":"'*'","folder":"repo"'*'"repo":"'?*'"'* ]]; ok "report: the PR, its title, the team, the worktree folder and the repository, with a short time limit" $?
E=(A=1); L 5 --no-wait -- t; [ $rc = 0 ] && [ "$(reported)" = "check turn merge done " ]; ok "report: without the wait there is no live step" $?
E=(F_CHECK_FAILS=1); L 5 -- t; [ "$(reported)" = "check stopped " ] && grep -q '"step":"stopped".*"place":"check","message":"the combined check of .* did not pass' "$LOG"; ok "report: a stop, with its place and message" $?
E=(F_DRAFT=true); L 5 -- t; [ "$(reported)" = "stopped " ] && grep -q '"title":"Invite a colleague".*"place":"state","message":"PR #5 is a draft"' "$LOG"; ok "report: a stop before the check" $?
E=(F_DEP=FAILED); L 5 -- t; [ $rc = 3 ] && [ "$(reported)" = "check turn merge live stopped " ] && grep -q '"place":"live","message":"PR #5 merged as ' "$LOG"; ok "report: merged and not live" $?
E=(A=1); L 5 --dry-run -- t; [ $rc = 0 ] && [ -z "$(reported)" ]; ok "report: a dry run tells nothing" $?
E=(F_DRAFT=true); L 5 --dry-run -- t; [ $rc = 1 ] && [ -z "$(reported)" ]; ok "report: a stopped dry run tells nothing" $?
E=(A=1); L 5 --with-related -- t; [ $rc = 2 ] && [ -z "$(reported)" ]; ok "report: wrong use tells nothing" $?
E=('F_TITLE=Say \"hi\"'); L 5 -- t; [ $rc = 0 ] && grep -qF '"title":"Say \"hi\""' "$LOG"; ok "report: quotes in a title stay JSON" $?
for how in old silent gone; do
  E=(F_STEP=$how); L 5 --close 7 -- t; [ $rc = 0 ] && [ "$out" = "$plain" ]; ok "report: with an app that is $how for the steps the landing ends as before" $?
  E=(F_STEP=$how F_CHECK_FAILS=1); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at check: the combined check"* ]]; ok "report: and a stop is the same ($how)" $?
done

# ---- the integration branch moves on, and the turn: with the real merge guard and real merges
# The guard runs in node, which on Windows starts gh.exe and not the stand-in, so the preload sends it there.
cat > "$T/gh.js" <<'X'
const cp = require('child_process'); const real = cp.execFileSync;
cp.execFileSync = (c, a, o) => (c === 'git' && a[0] === 'fetch' && process.env.F_NO_FETCH ? real('git', ['no-such-command'], o) : c === 'gh' ? real('bash', [process.env.GH_STAND_IN, ...a], o) : real(c, a, o));
X
win() { cygpath -m "$1" 2>/dev/null || echo "$1"; }
export GH_STAND_IN="$(win "$T/bin/gh")" NODE_OPTIONS="--require $(win "$T/gh.js")"
unset TEAM_LAND_GUARD; start="$(git -C "$ORIGIN" rev-parse staging)"
# new: staging and the PR as at the start, with a self review of the PR
new() {
  rm -f "$DOWN" "$DONE" "$T/repo/.git/land-red-head"; : > "$COMMENTS"; say "No-review (head $own): self (no critical area)"
  (cd "$ORIGIN" && git reset -q --hard "$start" && git branch -qf pr "$own" && git branch -qf main "$own")
  (cd "$T/repo" && git reset -q --hard && git switch -q -f -C pr "$own" && git fetch -q origin)
}
S() { : > "$LOG"; out="$(cd "${at:-$T/repo}" && env "${E[@]}" bash "$T/gate/slipway-land.sh" "$@" 2>&1)"; rc=$?; last="$(printf '%s\n' "$out" | tail -1)"; }
tip() { git -C "$ORIGIN" rev-parse "${1:-pr}"; }
here() { git -C "$T/repo" rev-parse HEAD; }
clean() { [ -z "$(git -C "$T/repo" status --porcelain)" ]; }
# as_found: nothing merged or pushed, and the worktree as before
as_found() { ! merged && clean && [ "$(here)" = "$own" ] && [ "$(tip)" = "$own" ]; }

new; E=(A=1); S 5 --close 7 --check 'more tests'
[ $rc = 0 ] && [[ "$last" == "LAND: DONE PR #5 "*"closed: #7" ]] && grep -q '^receipt --all 5 more tests$' "$LOG" && [ "$(steps)" = "back all turn merge back railway " ]; ok "slipway land: full check, turn, merge, turn given back before the deploy wait" $?
new; moves 15 x; S 5
[ $rc = 0 ] && [ "$(tip)" != "$own" ] && [ "$(here)" = "$(tip)" ] && clean && grep -q "sha=$(tip)" "$LOG" && [ "$(steps)" = "back all turn merge back railway " ] && git -C "$ORIGIN" merge-base --is-ancestor staging pr; ok "slipway land: staging is taken in before the full check, so one check is enough" $?
new; E=("F_DURING=moves 15 x"); S 5
[ $rc = 0 ] && grep -q "sha=$(tip)" "$LOG" && [ "$(here)" = "$(tip)" ] && [ "$(steps)" = "back all quick turn merge back railway " ]; ok "slipway land: staging moved during the check: taken in, quick check, no second full check" $?
new; E=('F_TURN=[ $n != 1 ] || moves 15 x'); S 5
[ $rc = 0 ] && grep -q "sha=$(tip)" "$LOG" && [ "$(steps)" = "back all turn quick turn merge back railway " ]; ok "slipway land: staging moved before the turn came: taken in inside the turn" $?
new; E=("F_DURING=(cd \"\$ORIGIN\" && echo x >> b.txt && git commit -qam b)"); S 5
[ $rc = 0 ] && [ "$(tip)" = "$own" ] && grep -q "sha=$own" "$LOG"; ok "slipway land: a staging change in other files asks for no merge" $?
new; E=("F_DURING=moves 15 x" F_NO_FETCH=1 "TEAM_SETUP_ENV=$T/owner.env"); echo 'TEAM_ROLE="owner"' > "$T/owner.env"; S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge guard:"*"stale head not checked"* ]] && ! merged; ok "slipway land: a guard that cannot fetch never counts as fresh" $?
# Two landings at the same moment: a git whose fetch meets the lock of another one (LOCKED), and during whose first merge of
# staging another landing merges and fetches (ONCE).
mkdir -p "$T/gitbin"; cat > "$T/gitbin/git" <<'X'
#!/usr/bin/env bash
[ "$1" != fetch ] || ! rm "$LOCKED" 2>/dev/null || { echo "error: cannot lock ref 'refs/remotes/origin/staging'" >&2; exit 1; }
"$REAL_GIT" "$@"; rc=$?
if [ "$1" = merge-tree ] && [ -n "$ONCE" ] && [ ! -e "$ONCE" ]; then
  touch "$ONCE"; (cd "$ORIGIN" && echo landed >> b.txt && "$REAL_GIT" commit -qam b); "$REAL_GIT" fetch -q origin 2>/dev/null
fi
exit $rc
X
chmod +x "$T/gitbin/git"
G=("PATH=$T/gitbin:$PATH" "REAL_GIT=$(command -v git)" "LOCKED=$T/locked" ONCE=)
new; E=("${G[@]}" 'F_DURING=moves 15 x; touch "$LOCKED"'); S 5
[ $rc = 0 ] && [ ! -e "$T/locked" ] && grep -q "sha=$(tip)" "$LOG" && [ "$(tip)" != "$own" ]; ok "slipway land: a fetch that meets another one is tried again" $?
new; moves 15 x; E=("${G[@]}" "ONCE=$T/once"); S 5
[ $rc = 0 ] && [ -e "$T/once" ] && [ "$(git -C "$ORIGIN" show "$(git -C "$ORIGIN" merge-tree --write-tree staging pr):b.txt" | tail -1)" = landed ]; ok "slipway land: a landing in the middle of the merge of staging is not undone" $?

new; E=(F_LAST_BASE=main); S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at base: PR #5 does not go to staging any more" ]] && ! merged; ok "slipway land: a base that somebody changed meanwhile stops it" $?
# A conflict in a .md file only: the guard asks for no merge there, and GitHub would refuse the merge.
new; (cd "$T/repo" && echo mine > n.md && git add n.md && git commit -qm n && git push -q origin pr); say "No-review (head $(here)): self"
E=('F_DURING=(cd "$ORIGIN" && echo theirs > n.md && git add n.md && git commit -qm n)'); S 5; first="$last"; one=$rc; merged; two=$?; E=(A=1); S 5
[ $one$two$rc = 111 ] && [[ "$first" == "LAND: STOPPED at conflict: origin/staging conflicts in n.md "* ]] && [ "$last" = "$first" ] && ! merged; ok "slipway land: a conflict in a .md file after the check is named, also at the second start" $?
new; E=(F_CHECK_FAILS=1); S 5; (cd "$ORIGIN" && echo x >> b.txt && git commit -qam "staging: another file"); E=(A=1); S 5; [ $rc = 0 ] && [ "$(steps)" = "back all quick turn merge back railway " ] && git -C "$ORIGIN" merge-base --is-ancestor staging pr && grep -q "sha=$(tip)" "$LOG"; ok "slipway land: after a red, staging is taken in at the end also when it changed no file of the PR" $?
new; E=(F_CHECK_FAILS=1); S 5; moves 15 x; E=(A=1); S 5; [ $rc = 0 ] && [ "$(steps)" = "back all quick turn merge back railway " ] && grep -q 'taken in at the end' <<< "$out" && grep -q "sha=$(tip)" "$LOG"; ok "slipway land: after a red it takes staging in at the end, so the passes of the head are kept" $?

new; E=(A=1); moves 5 other; S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at conflict: origin/staging conflicts in a.txt "* ]] && as_found && ! grep -q ^receipt "$LOG"; ok "slipway land: a conflict stops it with the file, before the check" $?
new; E=("F_DURING=moves 15 x" F_QUICK_FAILS=1); S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at check: the quick check"*"was merged into pr and pushed"* ]] && ! merged && clean && [ "$(here)" = "$(tip)" ]; ok "slipway land: a red quick check after the merge stops it and says what was pushed" $?
S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at check: the quick check"* ]] && ! merged && ! grep -q '^receipt --all' "$LOG"; ok "slipway land: started again, it does not merge over the red quick check" $?
E=(A=1); S 5; [ $rc = 0 ] && [ "$(steps)" = "back quick turn merge back railway " ]; ok "slipway land: with the repair it lands without a second full check" $?
new; E=('F_TURN=[ $n != 1 ] || moves 15 x' F_QUICK_FAILS=1); S 5; [ $rc = 1 ] && ! merged && [ "$(steps)" = "back all turn quick back " ]; ok "slipway land: a red inside the turn gives the turn back" $?
new; E=(A=1); moves 5 five; S 5; [ $rc = 0 ] && grep -q "sha=$(tip)" "$LOG" && [ "$(tip)" != "$own" ]; ok "slipway land: staging made one of the PR's changes itself: a clean merge, so the review stays good" $?

new; E=(F_FORK=true); moves 15 x; git -C "$ORIGIN" config receive.denyCurrentBranch ignore
S 5; [ $rc = 1 ] && [[ "$last" == *"never pushes to the branch pr of a fork"* ]] && as_found; ok "slipway land: nothing is pushed for a fork" $?
for b in main Production release/1 staging; do
  new; moves 15 x; now="$(tip staging)"; git -C "$ORIGIN" branch -qf mine "$own"; git -C "$T/repo" branch -qm pr "$b" 2>/dev/null || git -C "$T/repo" switch -q -C "$b" "$own"
  E=("F_BRANCH=$b" "F_HEAD=$own"); S 5; [ $rc = 1 ] && [[ "$last" == *"never pushes to the branch $b:"* ]] && ! merged && [ "$(here)" = "$own" ] && [ "$(tip staging)" = "$now" ] && [ "$(tip main)" = "$own" ]; ok "slipway land: nothing is pushed to the branch $b" $?
done

new; E=(A=1); : > "$COMMENTS"; moves 15 x; S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge guard:"*"No-review (head"* ]] && as_found && ! grep -q ^receipt "$LOG"; ok "slipway land: a missing review stops it before anything is merged or checked" $?
new; E=("F_BODY=Refs #7"); moves 15 x; S 5; [ $rc = 1 ] && [[ "$last" == *"Review path:"* ]] && as_found && ! grep -q ^receipt "$LOG"; ok "slipway land: a missing PR line stops it before anything is merged or checked" $?
new; E=("F_BODY=Refs #7"); : > "$COMMENTS"; S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge guard: REFUSE"*"no review verdict"*"Review path:"* ]] && ! merged; ok "slipway land: a missing review and a missing PR line together are one last line" $?
new; E=(A=1); (cd "$T/repo" && echo more >> b.txt && git commit -qam more && git push -q origin pr); S 5; [ $rc = 1 ] && [[ "$last" == *"the No-review of ${own:0:9} does not count"*"No-review (head $(here | cut -c1-9))"* ]] && ! merged; ok "slipway land: a waiver that no longer fits: one line says so and what to write" $?

new; E=(A=1); touch "$DOWN"; S 5; [ $rc = 5 ] && [[ "$last" == "LAND: STOPPED at slipway: the Slipway app does not answer"* ]] && as_found && ! grep -q '^gh\|^receipt' "$LOG"; ok "slipway land: no app, no landing (exit 5)" $?
new; E=('F_TURN=answer="{\"status\":\"waiting\",\"position\":1,\"holder\":9}"; [ $n -lt 3 ] || touch "$DOWN"'); S 5; [ $rc = 5 ] && as_found; ok "slipway land: the app is closed while it waits: nothing lands" $?
new; E=('F_TURN=[ $n -lt 2 ] || touch "$DOWN"'); S 5; [ $rc = 5 ] && as_found; ok "slipway land: the app is closed just before the merge: nothing lands" $?
new; E=('F_TURN=[ $n -gt 2 ] || answer="{\"status\":\"waiting\",\"position\":1,\"holder\":9}"'); S 5; [ $rc = 0 ] && [ "$(grep -c '#9 is landing' <<< "$out")" = 1 ] && [ "$(steps)" = "back all turn wait turn merge back railway " ]; ok "slipway land: it waits for its turn, and says once for whom" $?
new; E=('F_TURN=[ $n -lt 2 ] || answer="{\"status\":\"yours\",\"turn\":2}"; [ $n != 2 ] || moves 15 x'); S 5; [ $rc = 0 ] && grep -q "sha=$(tip)" "$LOG" && [ "$(tip)" != "$own" ]; ok "slipway land: another turn after a restart of the app: the guard is asked again" $?

new; E=(A=1); git -C "$T/repo" worktree add -q "$T/other" staging 2>/dev/null; at="$T/other"; S 5; at=""; [ $rc = 0 ]; ok "slipway land: it finds the worktree of the PR from another folder" $?
new; git -C "$T/repo" switch -q --detach; S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at worktree: no worktree has the branch pr "* ]] && ! merged; ok "slipway land: no worktree with the branch" $?
new; echo x >> "$T/repo/b.txt"; S 5; [ $rc = 1 ] && [[ "$last" == *"changes that are not committed" ]] && ! merged && [ "$(tail -1 "$T/repo/b.txt")" = x ]; ok "slipway land: a modified file stops it and stays" $?
new; moves 5 other; (cd "$T/repo" && git fetch -q && git merge -q origin/staging) >/dev/null 2>&1; S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at worktree: "* ]] && ! merged && git -C "$T/repo" rev-parse -q --verify MERGE_HEAD >/dev/null; ok "slipway land: an open merge stops it and stays open" $?
new; (cd "$T/repo" && echo x >> b.txt && git commit -qam local); S 5; [ $rc = 1 ] && [[ "$last" == *"commits that are not pushed"* ]] && [ "$(tip)" = "$own" ]; ok "slipway land: a commit that is not pushed stops it and is not pushed" $?
new; E=("F_DURING=say \"Check: PASS (head $own)\"; echo x >> b.txt; git commit -qam local; moves 15 x"); S 5; [ $rc = 1 ] && [[ "$last" == *"commits that are not pushed"* ]] && ! merged && [ "$(tip)" = "$own" ]; ok "slipway land: a commit made during the check is not pushed either" $?
new; E=(A=1); (cd "$T/repo" && git reset -q --hard HEAD~1); S 5; [ $rc = 1 ] && [[ "$last" == *": pull first" ]] && ! merged; ok "slipway land: a worktree behind the PR stops it" $?
new; moves 15 x; printf '#!/bin/sh\nexit 1\n' > "$ORIGIN/.git/hooks/pre-receive"; chmod +x "$ORIGIN/.git/hooks/pre-receive"; S 5; rm "$ORIGIN/.git/hooks/pre-receive"; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at push:"* ]] && as_found; ok "slipway land: a refused push leaves the worktree as it was" $?
new; moves 15 x; E=("F_HEAD=$own"); S 5; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at read: GitHub does not show"*"and pushed as"* ]] && ! merged; ok "slipway land: GitHub still shows the old head" $?
new; E=("F_FILES=a.txt web/package-lock.json"); S 5; [ $rc = 0 ] && [ "$(tail -2 <<< "$out" | head -1)" = "packages changed: run slipway packages --renew" ]; ok "slipway land: changed packages are named at the end" $?
new; E=(A=1); say "Check: PASS (head $own)"; S 5 --check t; [ $rc = 0 ] && ! grep -q '^receipt --all' "$LOG" && grep -q '^no full check: .*the given check commands do not run' <<< "$out"; ok "slipway land: a receipt of this head is enough, and it says so" $?
new; E=(TEAM_MERGE_GUARD_CHECK=warn); S 5; [ $rc = 0 ] && grep -q '^receipt --all' "$LOG"; ok "slipway land: the full check runs also where a missing receipt only warns" $?
E=(F_VERSION="$before"); new; S 5 --close 7; [ $rc = 3 ] && ! grep -q '^gh issue close' "$LOG"; ok "slipway land: merged and not live is exit 3" $?
E=(A=1); for a in "" "5 --nothing" "5 --check" "5 --close x" "5 -- t" "99 --close 7 5"; do S $a; [ $rc = 2 ] && ! merged && ! grep -q '^gh' "$LOG"; ok "slipway land: wrong use: '$a'" $?; done
S --help; [ $rc = 0 ] && grep -q '3 merged but not live' <<< "$out"; ok "slipway land: --help" $?
unset NODE_OPTIONS

rr() { : > "$LOG"; out="$(cd "$T/repo" && bash "$T/gate/railway-read.sh" "$@" 2>&1)"; rc=$?; }
rr logs -e staging -s api; [ "$(echo "$out" | wc -l)" = 400 ] && ! echo "$out" | grep -q "$DUMMY" && grep -q -- '^railway logs -e staging -s api -n 200$' "$LOG"; ok "railway-read: logs are bounded, masked and read once" $?
for a in "logs -e production -s api" "logs -e Prod -s api" "logs --environment=production" "logs -eproduction -s a" "logs -s api" "variables -e staging" "redeploy -e staging" "down -e staging" "metrics -e staging --watch"; do rr $a; [ $rc = 2 ] && [ ! -s "$LOG" ]; ok "railway-read refuses: $a" $?; done
rr --owner-ok 'owner 2026-12-16: read the api log once' logs -e production -s api; grep -q -- '-e production' "$LOG" && grep -q 'read the api log once' "$T/reports/railway-read.log"; ok "railway-read: production runs only with the owner's yes, and is logged" $?
sr() { : > "$LOG"; rm -f "$LOG.stdin"; out="$(cd "$T/repo" && bash "$T/gate/sentry-read.sh" "$@" 2>&1)"; rc=$?; }
sr 'organizations/{org}/issues/'; [ $rc = 2 ]; ok "sentry-read: no organisation, no call" $?
export TEAM_SENTRY_ORG=acme; sr 'organizations/{org}/issues/'; [ $rc = 2 ] && echo "$out" | grep -q 'no token yet' && [ ! -s "$LOG" ]; ok "sentry-read: no token, no call" $?
echo $DUMMY > "$T/tok"; export TEAM_SENTRY_TOKEN_FILE="$T/tok"; sr 'organizations/{org}/issues/' 'query=is:unresolved x'
[ $rc = 0 ] && echo "$out" | grep -q 'Boom' && ! echo "$out" | grep -q metadata && grep -q 'organizations/acme/issues/' "$LOG" && ! grep -q "$DUMMY" "$LOG" && grep -q "Bearer $DUMMY" "$LOG.stdin"; ok "sentry-read: short issue list, the token is in no argument" $?
for a in 'https://evil/x' '../x' '/x' 'x?y=1'; do sr "$a"; [ $rc = 2 ] && [ ! -s "$LOG" ]; ok "sentry-read refuses the path $a" $?; done
sr 'organizations/{org}/issues/' -XDELETE; [ $rc = 2 ] && [ ! -s "$LOG" ]; ok "sentry-read refuses a curl option" $?
export F_CODE=403; sr 'organizations/{org}/issues/'; [ $rc = 1 ] && echo "$out" | grep -q 'HTTP 403'; ok "sentry-read reports an HTTP error" $?
[ $bad = 0 ] && echo "land-selftest: PASS ($n checks)"
exit $bad
