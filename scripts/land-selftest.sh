#!/usr/bin/env bash
# land-selftest.sh: land.sh, railway-read.sh and sentry-read.sh with stand-ins for gh, railway, curl, the receipt and the merge
# guard (no network, nothing outside a temp folder). Run it by hand after a change of one of them; prints one FAIL line per red case.
set -u
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export DUMMY=dummy-value-1; bad=0; n=0
ok() { n=$((n+1)); [ "$2" = 0 ] || { bad=1; echo "FAIL: $1"; [ -z "${out:-}" ] || printf '%s\n' "$out" | sed 's/^/    /' | head -8; }; }
mkdir -p "$T/bin" "$T/gate" "$T/repo" "$T/origin"
cp "$R"/core/gate/{land.sh,config.sh,nap.sh,freeze.sh,railway-read.sh,sentry-read.sh,mask-secrets.sh} "$T/gate/"
export GIT_CONFIG_GLOBAL="$T/gc" GIT_CONFIG_NOSYSTEM=1; printf '[user]\n name = t\n email = t@t\n' > "$T/gc"
git -C "$T/origin" init -q -b staging; git -C "$T/origin" commit -q --allow-empty -m base
git -C "$T/origin" commit -q --allow-empty -m before; before="$(git -C "$T/origin" rev-parse HEAD)"
git -C "$T/origin" commit -q --allow-empty -m merge; merge="$(git -C "$T/origin" rev-parse HEAD)"
git -C "$T/origin" commit -q --allow-empty -m later; later="$(git -C "$T/origin" rev-parse HEAD)"
git clone -q "$T/origin" "$T/repo" 2>/dev/null
cat > "$T/bin/gh" <<'X'
#!/usr/bin/env bash
echo "gh $*" >> "$LOG"
case "$1 $2" in
  "pr view") printf '{"state":"%s","isDraft":%s,"baseRefName":"%s","headRefOid":"abcdef1234567890abcdef1234567890abcdef12","body":"Refs #7, #81"}' "${F_STATE:-OPEN}" "${F_DRAFT:-false}" "${F_BASE:-staging}" ;;
  "api --paginate") printf '%s\n' ${F_FILES:-a.ts b.md} ;;
  "api -X") [ -z "${F_MERGE_FAILS:-}" ] || { echo "Head branch was modified"; exit 1; }; echo "$F_MERGE" ;;
esac
X
cat > "$T/bin/railway" <<'X'
#!/usr/bin/env bash
echo "railway $*" >> "$LOG"
case "$1 ${2:-}" in "deployment list") printf '[{"status":"%s","meta":{"commitHash":"%s"}}]' "${F_DEP:-SUCCESS}" "$F_LIVE" ;; *) echo "line pass""word=$DUMMY"; seq 1 500 ;; esac
X
cat > "$T/bin/curl" <<'X'
#!/usr/bin/env bash
echo "curl $*" >> "$LOG"
case "$*" in *api/0/*) cat >> "$LOG.stdin"; printf '[{"id":"1","shortId":"A-1","title":"Boom","count":"3","metadata":{"x":1}}]\n%s' "${F_CODE:-200}" ;; *) printf '{"version":"1","commit":"%s"}' "${F_VERSION:0:8}" ;; esac
X
cat > "$T/receipt.sh" <<'X'
echo "receipt $*" >> "$LOG"; [ -z "${F_CHECK_FAILS:-}" ] || { echo "- FAIL: a.test.ts"; exit 1; }
touch "$RECEIPT"; echo "Check: PASS (head abcdef123)"
X
cat > "$T/guard.js" <<'X'
const fs = require("fs");
fs.appendFileSync(process.env.LOG, "guard\n");
if (process.env.F_NO_REVIEW) { console.log("REFUSE #5: no review verdict names the head"); process.exit(1); }
console.log("PASS #5: approved");
if (!fs.existsSync(process.env.RECEIPT)) { console.log("REFUSE #5 check: no check receipt"); process.exit(1); }
if (process.env.F_CRASH) process.exit(1);
if (process.env.F_STALE) { console.log("REFUSE #5 stale: a file changed on origin/staging"); process.exit(1); }
X
chmod +x "$T"/bin/*
export PATH="$T/bin:$PATH" LOG="$T/log" RECEIPT="$T/has-receipt" F_MERGE="$merge" F_LIVE="$merge" F_VERSION="$later"
for v in $(compgen -v TEAM_); do unset "$v"; done
export TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r TEAM_CLAIM_LABEL=mine TEAM_LAND_GUARD="$T/guard.js" TEAM_LAND_RECEIPT="$T/receipt.sh"
export TEAM_VERSION_URL=https://x/version TEAM_LAND_RAILWAY="proj staging api web" TEAM_LAND_POLL_SECS=1 TEAM_LAND_WAIT_MIN=0 TEAM_REPORTS_DIR="$T/reports"
L() { : > "$LOG"; rm -f "$RECEIPT"; out="$(cd "$T/repo" && env "${E[@]}" bash "$T/gate/land.sh" "$@" 2>&1)"; rc=$?; last="$(printf '%s\n' "$out" | tail -1)"; }
merged() { grep -q '^gh api -X PUT' "$LOG"; }

E=(A=1); L 5 --close 7 --note "All of it." -- 'run tests'
[ $rc = 0 ] && [[ "$last" == "LAND: DONE PR #5 merged as ${merge:0:9}; live on staging after 0 min; closed: #7" ]]; ok "land: check, merge, deploy, close in one call" $?
grep -q '^receipt 5 run tests$' "$LOG" && grep -q 'sha=abcdef1234567890' "$LOG" && grep -q 'issue close 7 .*Merged in #5 .*All of it' "$LOG" && grep -q 'issue edit 7 .*--remove-label mine' "$LOG"; ok "land: the check gets the commands, the merge names the head, the issue gets its comment and loses the claim" $?
[ "$(grep -n '^receipt\|^gh api -X\|^railway\|issue close' "$LOG" | cut -d: -f2 | cut -c1-9 | uniq | tr '\n' ,)" = "receipt 5,gh api -X,railway d,gh issue ," ]; ok "land: the steps run in order" $?
for b in main master Production release/1.2 other; do E=(F_BASE=$b TEAM_INTEGRATION_BRANCH=$([ $b = other ] && echo staging || echo $b)); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at base:"* ]] && ! merged && ! grep -q ^receipt "$LOG"; ok "land: base $b is refused before the check" $?; done
E=(F_STATE=MERGED); L 5 -- t; [ $rc = 1 ] && ! merged; ok "land: a merged PR is refused" $?
E=(F_DRAFT=true); L 5 -- t; [ $rc = 1 ] && ! merged; ok "land: a draft is refused" $?
for f in server/prisma/migrations/1_x/migration.sql server/.env .env.production; do E=("F_FILES=a.ts $f"); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at held files:"* ]] && ! merged; ok "land: a PR with $f is refused" $?; done
E=(F_NO_REVIEW=1); L 5 -- t; [ $rc = 1 ] && [[ "$last" == *"no review verdict"* ]] && ! merged && ! grep -q ^receipt "$LOG"; ok "land: a missing review stops it before the long check" $?
E=(F_CHECK_FAILS=1); L 5 --close 7 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at check:"* ]] && echo "$out" | grep -q 'FAIL: a.test.ts' && ! merged; ok "land: a red check stops the merge and shows its lines" $?
E=(A=1); L 5; [ $rc = 1 ] && [[ "$last" == *"no check receipt"* ]] && ! merged; ok "land: no commands and no receipt is refused" $?
E=(A=1); L 5 --close 8 -- t; [ $rc = 1 ] && [[ "$last" == *"does not name #8"* ]] && ! merged; ok "land: an issue the PR body does not name (#8 against #81) is refused" $?
E=(F_MERGE_FAILS=1); L 5 --close 7 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge: Head branch was modified" ]] && ! grep -q 'issue close' "$LOG"; ok "land: a moved head stops the merge" $?
E=(F_LIVE="$before"); L 5 --close 7 -- t; [ $rc = 3 ] && [[ "$last" == "LAND: MERGED, NOT LIVE:"*"api shows"* ]] && ! grep -q 'issue close' "$LOG"; ok "land: an old deployment is not live and closes nothing" $?
E=(F_DEP=FAILED); L 5 --close 7 -- t; [ $rc = 3 ] && [[ "$last" == *"api is FAILED"* ]] && ! grep -q 'issue close' "$LOG"; ok "land: a failed deployment closes nothing" $?
E=(F_VERSION="$before"); L 5 --close 7 -- t; [ $rc = 3 ] && [[ "$last" == *"version address shows"* ]]; ok "land: an old version address is not live" $?
bash "$T/gate/freeze.sh" on 5 test >/dev/null; E=(A=1); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at freeze:"* ]] && ! merged; ok "land: a release freeze stops it" $?; bash "$T/gate/freeze.sh" off >/dev/null
E=(F_STALE=1); L 5 -- t; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at merge guard:"*"stale"* ]] && ! merged; ok "land: a stale head is refused" $?
E=(F_STALE=1); L 5 --stale-ok --close 7 -- t; [ $rc = 0 ] && [[ "$last" == "LAND: DONE PR #5 merged as"* ]] && merged; ok "land --stale-ok: the queue's own stale-head check replaces the guard's (owner 2026-12-18)" $?
E=(F_CRASH=1 F_STALE=1); L 5 --stale-ok -- t; [ $rc = 1 ] && ! merged; ok "land --stale-ok: a guard that crashes without a REFUSE line never passes" $?
E=(F_NO_REVIEW=1); L 5 --stale-ok -- t; [ $rc = 1 ] && ! merged; ok "land --stale-ok still refuses every other guard question" $?
E=(F_STATE=MERGED); L 5 --merged "$merge" --close 7 --note "Queued."; [ $rc = 0 ] && [[ "$last" == "LAND: DONE PR #5 merged as"* ]] && ! merged && grep -q 'issue close 7 .*Merged in #5 .*Queued' "$LOG" && ! grep -q '^receipt\|^guard' "$LOG"; ok "land --merged: waits for the deploy and closes the issues, merges and checks nothing (owner 2026-12-18)" $?
E=(F_STATE=OPEN); L 5 --merged "$merge" --close 7; [ $rc = 1 ] && [[ "$last" == "LAND: STOPPED at state:"* ]] && ! grep -q 'issue close' "$LOG"; ok "land --merged: a PR that is not merged is refused" $?
E=(A=1); L 5 --dry-run -- t; [ $rc = 0 ] && ! merged && ! grep -q ^receipt "$LOG"; ok "land: --dry-run runs no check and merges nothing" $?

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
