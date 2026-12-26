#!/usr/bin/env bash
# Verification gate for the project in TEAM_REPO (Git Bash, Windows).
#
#   gate.sh prepare <branch> [<branch> ...]   reset the persistent gate worktree to origin/$TEAM_INTEGRATION_BRANCH and merge the branches
#   gate.sh jest                              lane A: jest on tests touched by the merged diff (warm cache)
#   gate.sh build                             lane B: lint + tsc + next build for the packages the diff touches
#   gate.sh full-jest <n>/<total>             optional: one shard of the full suite (same as CI: --shard)
#   gate.sh auto                              DEFAULT for a branch: classify the change and run only what it needs (see tiers below)
#   gate.sh status                            live progress of a running gate (lanes, suites done, failures so far)
#   gate.sh classify                          print the tier and why, run nothing
#   gate.sh browser                           every browser spec, when the project has scripts/browser-check.mjs (--all)
#   gate.sh wide                              the project's wide suites once per release, when TEAM_GATE_WIDE_CMD is set (learn B650-1)
#   gate.sh all                               DEFAULT for a batch: build lane in parallel with full-jest 1/2 then 2/2,
#                                             then `browser`, then `wide`; one combined summary, exit 0 only when everything passed.
#                                             Run it with run_in_background from the orchestrator (no agent needed).
#
# Lanes A and B can run at the same time (8 cores). Each prints a compact result: PASS or FAIL + failing items.
# Nothing here touches a database, runs migrations, or pushes anything.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/config.sh"
# core.fsmonitor off for the jest lanes, as in jt.sh: a test's fresh temp repository would start the user's watcher daemon.
_g_gc="${GIT_CONFIG_COUNT:-0}"; export "GIT_CONFIG_KEY_$_g_gc=core.fsmonitor" "GIT_CONFIG_VALUE_$_g_gc=false" GIT_CONFIG_COUNT=$((_g_gc + 1))
team_need TEAM_REPO TEAM_GATE_WORKTREE TEAM_RDB_LANES
REPO="$TEAM_REPO"
WT="$TEAM_WORKTREES_DIR/$TEAM_GATE_WORKTREE"
CACHE="$TEAM_TMP_DIR/jest-cache-gate"
OUT="$TEAM_TMP_DIR/gate-out"
mkdir -p "$OUT" "$CACHE"

# learn G32: a jest log with "Cannot log after tests are done" fails its lane (late-log.sh prints the place).
LATE_LOG="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/late-log.sh"
late_log() { bash "$LATE_LOG" "$1"; }

need_wt() {
  [ -d "$WT/tests" ] || { echo "GATE-SETUP: worktree missing. Create it once (see ~/.claude/gate/README.md)."; exit 3; }
}

# Template warm-up (learn proposal, built 2026-11-24). The main jest config builds no template in its global setup: the
# first worker does it while the others wait on a 120 s lock, so a template that is stale after a migration merge
# (hundreds of migrations to deploy) can fail many suites at once. The harness config builds it in ITS global setup, so
# one small harness test here makes the template ready before the workers start, and a failing migrate deploy is one clear
# FAIL line. Call it from tests/ with TEST_DATABASE_URL set. GATE_NO_WARM=1 skips it.
warm_template() {
  [ -z "${GATE_NO_WARM:-}" ] && [ -f jest.harness.config.js ] || return 0
  local t0; t0=$(date +%s)
  if ! node node_modules/jest/bin/jest.js -c jest.harness.config.js --ci --runInBand harness.smoke >"$OUT/warm.log" 2>&1; then
    echo "FAIL: real-DB template warm-up (see $OUT/warm.log)"; grep -a -E "^(Tests|FAIL)|●|rror" "$OUT/warm.log" | head -10
    return 1
  fi
  echo "$(grep -a -o 'template [^ ]* ready ([^)]*)' "$OUT/warm.log" | head -1) in $(( $(date +%s) - t0 ))s"
}

changed_files() { git -C "$WT" diff --name-only origin/$TEAM_INTEGRATION_BRANCH...HEAD; }

# The packages the build lane builds for these changed files: every package in release mode (no changed file); tests/
# also when server/ changed, since server type changes can break the tests types (B186, #2801).
build_pkgs() {
  local files pkg; files="$(changed_files)"
  [ -z "$files" ] && { echo server client admin landing tests; return; }
  for pkg in server client admin landing tests; do
    { echo "$files" | grep -q "^$pkg/" || { [ "$pkg" = tests ] && echo "$files" | grep -q "^server/"; }; } && echo "$pkg"
  done
}

# classify: decide how much to run from the files the merged branches changed.
#   docs    only docs/, changes/, *.md, tools/ notes (no code, no tests)
#   landing only landing/ (+ docs/changes/tests/leads)
#   client  only client/ (+ tests/scan-pipeline, tests/meta, docs/changes)
#   admin   only admin/ (+ docs/changes)
#   server  server/ code without any risky area, other areas touch tests by --changedSince
#   full    anything risky or mixed: prisma schema/migrations, package.json/lockfiles, auth/tenant code, jest config and
#           test support, the gate itself, .github, more than one app package, or unknown paths
classify() {
  files="$(changed_files)"
  TIER=""; TIER_WHY=""; PKGS=""
  if [ -z "$files" ]; then TIER=docs; TIER_WHY="no changed files"; return; fi
  risky=$(echo "$files" | grep -E "^(server/prisma/|server/package(-lock)?\.json|client/package(-lock)?\.json|admin/package(-lock)?\.json|landing/package(-lock)?\.json|tests/package(-lock)?\.json|tests/jest[^/]*\.js|tests/support/|tests/helpers/|tools/gate/|\.github/|server/src/(middleware|api/middlewares|lib)/|server/src/.*(auth|tenant|csrf|session|permission|stock|ledger|list-completion|import|migrat|webhook|outbox|lock).*.(ts|js)$|scripts/)" | head -3 | tr "
" " ")
  if [ -n "$risky" ]; then TIER=full; TIER_WHY="risky area: $risky"; return; fi
  has_srv=0; has_cli=0; has_adm=0; has_lan=0; other=""
  while IFS= read -r f; do
    case "$f" in
      docs/*|changes/*|*.md|CHANGELOG.md|VERSION|.claude/*) ;;
      server/*) has_srv=1 ;;
      client/*) has_cli=1 ;;
      admin/*) has_adm=1 ;;
      landing/*) has_lan=1 ;;
      tests/leads/*) has_lan=1 ;;
      tests/scan-pipeline/*|tests/meta/*) has_cli=1 ;;
      tests/admin-companies/*) has_adm=1 ;;
      tests/*) has_srv=1 ;;
      *) other="$other $f" ;;
    esac
  done <<<"$files"
  if [ -n "$other" ]; then TIER=full; TIER_WHY="unknown paths:$other"; return; fi
  n=$((has_srv + has_cli + has_adm + has_lan))
  PKGS=""; [ $has_srv = 1 ] && PKGS="$PKGS server"; [ $has_cli = 1 ] && PKGS="$PKGS client"; [ $has_adm = 1 ] && PKGS="$PKGS admin"; [ $has_lan = 1 ] && PKGS="$PKGS landing"
  if [ $n -eq 0 ]; then TIER=docs; TIER_WHY="docs/changes only"; return; fi
  if [ $n -gt 1 ]; then TIER=full; TIER_WHY="more than one package:$PKGS"; return; fi
  if [ $has_lan = 1 ]; then TIER=landing; elif [ $has_cli = 1 ]; then TIER=client; elif [ $has_adm = 1 ]; then TIER=admin; else TIER=server; fi
  TIER_WHY="only$PKGS changed, no risky area"
}

# The steps of `all`, told to the Jobs page and `slipway status` (td_plan_* in testdeck-client.sh). For show only: it
# takes no turn and changes nothing that runs. GP_BROWSER and GP_WIDE are the numbers of the two steps a project may not have.
gate_plan() {
  local n=2
  GP_BROWSER=""; GP_WIDE=""
  td_plan_add "Build"; td_plan_add "Tests" "" 1
  if [ -f "$WT/scripts/browser-check.mjs" ]; then td_plan_add "Browser checks"; GP_BROWSER=$n; n=$((n + 1)); fi
  if [ -n "${TEAM_GATE_WIDE_CMD:-}" ]; then td_plan_add "Wide tests"; GP_WIDE=$n; fi
  td_plan_send "Release gate"
}
# gate_done <step> <exit code>: that step has ended; an empty <step> is one the list does not have.
gate_done() { if [ "$2" = 0 ]; then td_plan_step "$1" passed; else td_plan_step "$1" failed; fi; }

# Machine-wide queue (owner rule 2026-11-17, slots.sh): every running mode takes the whole PC. It waits until the
# jt.sh/heavy.sh slots drain, blocks new ones until it exits, and does so before the rdb lane lock (same lock order).
case "${1:-}" in jest|full-jest|build|scoped-jest|auto|browser|wide|all) . "$(dirname "${BASH_SOURCE[0]}")/slots.sh"
  # Before the wait for the turn, so the page shows what the gate is going to do.
  if [ "$1" = all ]; then gate_plan; fi
  slot_excl ;; esac
# Jest workers of a gate run: its budget, but never more than the free RAM carries when jest starts (#3462 E2).
gate_workers() {
  local w="$1" r; r="$(slot_ram_workers)"
  if [ -n "$r" ] && [ "$w" -gt "$r" ] 2>/dev/null; then echo "gate: $(slot_free_mb) MB free RAM carries $r jest worker(s), not $w" >&2; w=$r; fi
  echo "$w"
}
case "${1:-}" in
  prepare)
    shift; need_wt
    git -C "$REPO" fetch -q origin || exit 2
    git -C "$WT" checkout -q --detach origin/$TEAM_INTEGRATION_BRANCH || exit 2
    git -C "$WT" reset -q --hard origin/$TEAM_INTEGRATION_BRANCH
    for b in "$@"; do
      if ! git -C "$WT" merge -q --no-edit "origin/$b" >/dev/null 2>&1; then
        echo "MERGE-CONFLICT: $b does not merge cleanly into the gate (staging + earlier branches). Files:"
        git -C "$WT" diff --name-only --diff-filter=U
        git -C "$WT" merge --abort
        exit 1
      fi
      echo "merged $b"
    done
    echo "READY: $(changed_files | wc -l) files changed vs origin/$TEAM_INTEGRATION_BRANCH"
    ;;
  jest)
    need_wt
    cd "$WT/tests" || exit 2
    # --changedSince follows the module graph into server/src and client/src, so a change in a shared
    # file (e.g. auth.middleware.js) correctly selects most projects; a UI-only change selects few.
    npx jest --ci --no-coverage --maxWorkers=$(gate_workers "${GATE_WORKERS:-${TD_WORKERS:-4}}") --changedSince=origin/$TEAM_INTEGRATION_BRANCH \
      --cacheDirectory="$CACHE" --json --outputFile="$OUT/jest.json" >"$OUT/jest.log" 2>&1
    node -e '
      const r=require(process.argv[1]);
      const bad=r.testResults.filter(t=>t.status==="failed");
      process.exitCode=bad.length?1:0;console.log((bad.length?"FAIL":"PASS")+": "+r.numPassedTestSuites+"/"+r.numTotalTestSuites+" suites, "+r.numPassedTests+"/"+r.numTotalTests+" tests");
      for(const t of bad){const m=(t.assertionResults.find(a=>a.status==="failed")||{}).failureMessages;
        console.log(" - "+t.name.split(/tests[\\/]/).pop()+": "+String((m&&m[0])||t.message||"").split("\n")[0].slice(0,200));}
    ' "$OUT/jest.json" || { echo "FAIL: jest produced no result; see $OUT/jest.log"; tail -20 "$OUT/jest.log"; exit 1; }
    late_log "$OUT/jest.log" || exit 1
    ;;
  full-jest)
    # Hold lane A of the machine-wide real-DB lock for the whole run (owner fix 2026-11-13: the gate used to share
    # the lane A ports with builder runs and hung). RDB_FORCE_LANE=A waits until lane A is free.
    if [ -z "${GATE_LANE_HELD:-}" ]; then GATE_LANE_HELD=1 RDB_FORCE_LANE=A exec bash "$(dirname "${BASH_SOURCE[0]}")/rdb-lock.sh" bash "${BASH_SOURCE[0]}" "$@"; fi
    need_wt; cd "$WT/tests" || exit 2
    # learn R194: an older run's log must never be read as this run's ("failing tests" printed a stale failure when the
    # database check failed and jest never ran).
    rm -f "$OUT/full-${2////of}.log"
    # Full suite shard (same split as CI). Use for big diffs: --changedSince misses tests that read source files as text.
    # Real-database tests (tests/support/real-db) need the local throwaway MySQL (lane A of TEAM_RDB_LANES) and Redis; start them with
    # TEAM_RDB_START_DB and TEAM_RDB_START_REDIS. REAL_DB_REQUIRED=1 makes a closed
    # gate FAIL instead of silently skipping those suites.
    if ! (echo > /dev/tcp/127.0.0.1/$TEAM_RDB_A_MYSQL) 2>/dev/null; then echo "FAIL: local test MySQL is not running on 127.0.0.1:$TEAM_RDB_A_MYSQL ($TEAM_RDB_START_DB)"; exit 1; fi
    if ! team_redis_ok "$TEAM_RDB_A_REDIS"; then echo "FAIL: local test Redis does not answer PING on 127.0.0.1:$TEAM_RDB_A_REDIS ($TEAM_RDB_START_REDIS)"; exit 1; fi
    export TEST_DATABASE_URL="mysql://root@127.0.0.1:$TEAM_RDB_A_MYSQL/rdbtest_main?allowPublicKeyRetrieval=true" TEST_REDIS_URL="redis://127.0.0.1:$TEAM_RDB_A_REDIS" REAL_DB_REQUIRED=1 APP_ENV=staging
    warm_template || exit 1
    # Owner fix 2026-11-13: jest-worker 30.5.2 loses a test file when a worker runs out of memory and then waits forever.
    # Bigger heap plus a lower idle limit keep workers alive; the timeout turns any leftover hang into a red gate.
    NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${GATE_HEAP_MB:-6144}" timeout --kill-after=60 "${GATE_JEST_TIMEOUT:-2700}" \
      npx jest --ci --no-coverage --maxWorkers=$(gate_workers "${GATE_WORKERS:-${TD_WORKERS:-4}}") --workerIdleMemoryLimit=512MB --shard="${2:-1/1}" --cacheDirectory="$CACHE" >"$OUT/full-${2////of}.log" 2>&1; rc=$?
    [ "$rc" -eq 124 ] && echo "FAIL: jest timed out after ${GATE_JEST_TIMEOUT:-2700}s (hang)"
    if grep -a -q "ran out of memory" "$OUT/full-${2////of}.log"; then rc=1; echo "FAIL: a jest worker ran out of memory:"; grep -a "ran out of memory" "$OUT/full-${2////of}.log" | head -5; fi
    late_log "$OUT/full-${2////of}.log" || rc=1
    # The real-database harness has its own tests and config (template lock, reaper, smoke); run them after the main
    # suite so the lock test is not starved by full parallel load. They run after a red main suite too (learn G38): a
    # harness red hidden behind any other red sat unseen on the integration branch for hours. Both results are printed.
    if [ -f jest.harness.config.js ]; then
      if node node_modules/jest/bin/jest.js -c jest.harness.config.js --ci --runInBand >"$OUT/harness.log" 2>&1; then echo "PASS: real-db harness tests"
      else rc=1; echo "FAIL: real-db harness tests (see $OUT/harness.log)"; grep -E "^(Tests|FAIL)|●" "$OUT/harness.log" | head -10; fi
    fi
    grep -E "^(Tests|Test Suites):|^FAIL " "$OUT/full-${2////of}.log" | sort -u | head -40
    # A red shard names its log and prints the first failure, so the reader can grep it (2026-11-30: a gate FAIL named
    # only the test, and the failure could not be read).
    [ $rc -eq 0 ] && echo "PASS: shard ${2:-1/1}" || { echo "FAIL: shard ${2:-1/1} (log: $OUT/full-${2////of}.log)"; grep -a -m1 -A 25 '^  ● ' "$OUT/full-${2////of}.log"; exit 1; }
    ;;
  build)
    need_wt
    fail=0
    files="$(changed_files)"
    # Release mode (no branch merged on top of staging): build every package, not none (owner fix 2026-11-13).
    [ -z "$files" ] && files="$(printf 'server/x
client/x
admin/x
landing/x
tests/x
')" && echo "no changed files: release mode, building every package"
    need=" $(build_pkgs | tr '\n' ' ') "
    for pkg in server client admin landing tests; do
      case "$need" in *" $pkg "*) ;; *) echo "skip $pkg (no changes)"; continue ;; esac
      cd "$WT/$pkg" || exit 2
      if [ "$pkg" = "tests" ]; then
        # tests/: type-error ratchet (tsconfig.tests.json, baseline tests/ts-error-baseline.json) and eslint with 0 warnings.
        if ! npm run -s typecheck:ratchet >"$OUT/tests-tsc-ratchet.log" 2>&1; then echo "FAIL: tests tsc ratchet"; tail -25 "$OUT/tests-tsc-ratchet.log"; fail=1; fi
        if ! npm run -s lint:tests >"$OUT/tests-lint.log" 2>&1; then echo "FAIL: tests lint"; grep -E "error|warning|✖" "$OUT/tests-lint.log" | head -15; fail=1; fi
        continue
      fi
      if [ "$pkg" = "landing" ]; then
        # landing/ has no shared node_modules junction: install from its own lockfile (fast), build needs an API url.
        npm ci --no-audit --no-fund >"$OUT/landing-ci.log" 2>&1 || { echo "FAIL: landing npm ci"; fail=1; continue; }
        export NEXT_PUBLIC_API_URL="${NEXT_PUBLIC_API_URL:-https://api.example.test}"
      fi
      if ! npm run lint >"$OUT/$pkg-lint.log" 2>&1; then echo "FAIL: $pkg lint"; grep -E "error|✖" "$OUT/$pkg-lint.log" | head -15; fail=1; fi
      if [ "$pkg" = "server" ] && grep -q '"typecheck"' package.json; then
        if ! npm run -s typecheck >"$OUT/$pkg-typecheck.log" 2>&1; then echo "FAIL: $pkg typecheck"; grep "error TS" "$OUT/$pkg-typecheck.log" | head -15; fail=1; fi
      fi
      if [ "$pkg" != "server" ]; then
        # learn R260: type files an older build left behind name pages that are gone since. The build writes them again.
        [ -L .next ] || rm -rf .next/types .next/dev/types
        if ! npx tsc --noEmit >"$OUT/$pkg-tsc.log" 2>&1; then echo "FAIL: $pkg tsc"; grep "error TS" "$OUT/$pkg-tsc.log" | head -15; fail=1; fi
        if ! npx next build --webpack >"$OUT/$pkg-build.log" 2>&1; then echo "FAIL: $pkg next build"; tail -25 "$OUT/$pkg-build.log"; fail=1; fi
      fi
    done
    [ $fail -eq 0 ] && echo "PASS: lint/tsc/build for touched packages" || exit 1
    ;;
  browser)
    # learn R256: the release gate runs every browser spec; a PR check may select only some. `all` calls this after the
    # build lane, never beside it: both write the same build folder.
    need_wt; cd "$WT" || exit 2
    [ -f scripts/browser-check.mjs ] || { echo "skip browser specs (no scripts/browser-check.mjs)"; exit 0; }
    # The script refuses modified tracked files and a build can rewrite some; every prepare resets this worktree anyway.
    dirty="$(git -C "$WT" status --porcelain --untracked-files=no)"
    if [ -n "$dirty" ]; then echo "restoring tracked files changed in the gate worktree:"; echo "$dirty" | head -10; git -C "$WT" checkout -q -- .; fi
    if timeout --kill-after=60 "${GATE_BROWSER_TIMEOUT:-1800}" node scripts/browser-check.mjs --all >"$OUT/browser.log" 2>&1; then echo "PASS: browser specs"
    else echo "FAIL: browser specs (log: $OUT/browser.log)"; tail -n 25 "$OUT/browser.log"; exit 1; fi
    ;;
  classify)
    need_wt; classify; echo "TIER: $TIER"; echo "REASON: $TIER_WHY"; echo "PKGS: $PKGS"
    ;;
  wide)
    # Wide suites once per release (owner 2026-12-06, learn B650-1): the machine key TEAM_GATE_WIDE_CMD is a command the
    # project runs from the gate worktree's tests folder with lane A's database and Redis in the environment
    # (TEST_DATABASE_URL, TEST_REDIS_URL, REAL_DB_REQUIRED=1), for example `STOCK_RACE_WIDE=1 npx jest --ci wide-`. `all`
    # runs it last, after the build lane and the browser specs; no key, no phase. GATE_WIDE_TIMEOUT (default 2700 s).
    [ -n "${TEAM_GATE_WIDE_CMD:-}" ] || { echo "skip wide suites (TEAM_GATE_WIDE_CMD is not set)"; exit 0; }
    if [ -z "${GATE_LANE_HELD:-}" ]; then GATE_LANE_HELD=1 RDB_FORCE_LANE=A exec bash "$(dirname "${BASH_SOURCE[0]}")/rdb-lock.sh" bash "${BASH_SOURCE[0]}" "$@"; fi
    need_wt; cd "$WT/tests" || exit 2
    if ! (echo > /dev/tcp/127.0.0.1/$TEAM_RDB_A_MYSQL) 2>/dev/null; then echo "FAIL: local test MySQL is not running on 127.0.0.1:$TEAM_RDB_A_MYSQL ($TEAM_RDB_START_DB)"; exit 1; fi
    if ! team_redis_ok "$TEAM_RDB_A_REDIS"; then echo "FAIL: local test Redis does not answer PING on 127.0.0.1:$TEAM_RDB_A_REDIS ($TEAM_RDB_START_REDIS)"; exit 1; fi
    export TEST_DATABASE_URL="mysql://root@127.0.0.1:$TEAM_RDB_A_MYSQL/rdbtest_main?allowPublicKeyRetrieval=true" TEST_REDIS_URL="redis://127.0.0.1:$TEAM_RDB_A_REDIS" REAL_DB_REQUIRED=1 APP_ENV=staging
    warm_template || exit 1
    if timeout --kill-after=60 "${GATE_WIDE_TIMEOUT:-2700}" bash -c "$TEAM_GATE_WIDE_CMD" >"$OUT/wide.log" 2>&1; then echo "PASS: wide suites"
    else echo "FAIL: wide suites (log: $OUT/wide.log)"; tail -n 25 "$OUT/wide.log"; exit 1; fi
    ;;
  warm)
    # Only the template warm-up, on lane A with the gate's database (after a migration merge: run prepare first so the gate
    # worktree holds the new migrations). One normal test slot through rdb-lock.sh, not the whole PC.
    if [ -z "${GATE_LANE_HELD:-}" ]; then GATE_LANE_HELD=1 RDB_FORCE_LANE=A exec bash "$(dirname "${BASH_SOURCE[0]}")/rdb-lock.sh" bash "${BASH_SOURCE[0]}" "$@"; fi
    need_wt; cd "$WT/tests" || exit 2
    export TEST_DATABASE_URL="mysql://root@127.0.0.1:$TEAM_RDB_A_MYSQL/rdbtest_main?allowPublicKeyRetrieval=true" TEST_REDIS_URL="redis://127.0.0.1:$TEAM_RDB_A_REDIS" REAL_DB_REQUIRED=1 APP_ENV=staging
    warm_template || exit 1
    ;;
  scoped-jest)
    # Like jest, but with the real-db/redis environment of full-jest so real-database suites RUN (not skip) and a failed suite is
    # rerun once alone (most reds are load flakes) before it counts as a failure.
    # Hold lane A of the machine-wide real-DB lock for the whole run (owner fix 2026-11-13: the gate used to share
    # the lane A ports with builder runs and hung). RDB_FORCE_LANE=A waits until lane A is free.
    if [ -z "${GATE_LANE_HELD:-}" ]; then GATE_LANE_HELD=1 RDB_FORCE_LANE=A exec bash "$(dirname "${BASH_SOURCE[0]}")/rdb-lock.sh" bash "${BASH_SOURCE[0]}" "$@"; fi
    need_wt; cd "$WT/tests" || exit 2
    if ! (echo > /dev/tcp/127.0.0.1/$TEAM_RDB_A_MYSQL) 2>/dev/null; then echo "FAIL: local test MySQL is not running on 127.0.0.1:$TEAM_RDB_A_MYSQL ($TEAM_RDB_START_DB)"; exit 1; fi
    if ! team_redis_ok "$TEAM_RDB_A_REDIS"; then echo "FAIL: local test Redis does not answer PING on 127.0.0.1:$TEAM_RDB_A_REDIS ($TEAM_RDB_START_REDIS)"; exit 1; fi
    export TEST_DATABASE_URL="mysql://root@127.0.0.1:$TEAM_RDB_A_MYSQL/rdbtest_main?allowPublicKeyRetrieval=true" TEST_REDIS_URL="redis://127.0.0.1:$TEAM_RDB_A_REDIS" REAL_DB_REQUIRED=1
    warm_template || exit 1
    shift; extra=("$@")
    npx jest --ci --no-coverage --maxWorkers=$(gate_workers "${GATE_WORKERS:-${TD_WORKERS:-4}}") --changedSince=origin/$TEAM_INTEGRATION_BRANCH --passWithNoTests "${extra[@]}" --cacheDirectory="$CACHE" >"$OUT/scoped.log" 2>&1; rc=$?
    if [ $rc -ne 0 ]; then
      failed=$(grep -a -E "^FAIL " "$OUT/scoped.log" | sed -E "s/^FAIL +([^ ]+ +)?//" | sort -u | tr "
" " ")
      echo "first run failed: $failed -> rerunning those alone once"
      if [ -n "$failed" ]; then
        # shellcheck disable=SC2086
        npx jest --ci --no-coverage --maxWorkers=2 --cacheDirectory="$CACHE" $failed >"$OUT/scoped-rerun.log" 2>&1 && { echo "PASS after rerun (flaky under load): $failed"; rc=0; } || rc=1
      fi
    fi
    grep -a -E "^(Tests|Test Suites):" "$OUT/scoped.log" | head -3
    late_log "$OUT/scoped.log" || rc=1
    [ $rc -eq 0 ] && echo "PASS: scoped jest" || { echo "FAIL: scoped jest"; grep -a -E "^FAIL |●.*›" "$OUT/scoped-rerun.log" "$OUT/scoped.log" 2>/dev/null | sort -u | head -30; exit 1; }
    ;;
  auto)
    need_wt; classify
    echo "TIER: $TIER ($TIER_WHY)"
    start=$(date +%s)
    case "$TIER" in
      docs) echo "GATE PASS (docs/changes only, nothing to run)"; exit 0 ;;
      full) echo "tier full: running the whole gate"; exec bash "$0" all ;;
    esac
    ( bash "$0" build >"$OUT/lane-build.txt" 2>&1; echo $? >"$OUT/lane-build.rc" ) &
    bpid=$!
    j=0
    case "$TIER" in
      landing) bash "$0" scoped-jest leads >"$OUT/lane-jest1.txt" 2>&1 || j=1 ;;
      client)  bash "$0" scoped-jest scan-pipeline meta >"$OUT/lane-jest1.txt" 2>&1 || j=1 ;;
      admin)   bash "$0" scoped-jest admin-companies meta >"$OUT/lane-jest1.txt" 2>&1 || j=1 ;;
      *)       bash "$0" scoped-jest >"$OUT/lane-jest1.txt" 2>&1 || j=1 ;;
    esac
    wait "$bpid"; brc=$(cat "$OUT/lane-build.rc" 2>/dev/null || echo 1)
    echo "== build"; tail -n 25 "$OUT/lane-build.txt"
    echo "== jest ($TIER)"; tail -n 25 "$OUT/lane-jest1.txt"
    secs=$(( $(date +%s) - start ))
    if [ $j -eq 0 ] && [ "$brc" = "0" ]; then echo "GATE PASS ($TIER, ${secs}s). A scoped pass is NOT a release gate: run gate.sh all on the exact commit before main."; else echo "GATE FAIL ($TIER, ${secs}s)"; exit 1; fi
    ;;
  status-line)
    # One line, for a Monitor: bar, counts, failures, elapsed lane state.
    L="$OUT/full-1of1.log"; [ -f "$L" ] || L="$OUT/scoped.log"
    total=$(find "$WT/tests" -name "*.test.*" -not -path "*/node_modules/*" 2>/dev/null | wc -l)
    done_=$(grep -a -cE "^(PASS|FAIL) " "$L" 2>/dev/null); bad=$(grep -a -cE "^FAIL " "$L" 2>/dev/null)
    pct=$(( total>0 ? done_*100/total : 0 )); [ $pct -gt 100 ] && pct=100; fill=$(( pct/5 ))
    bar=$(printf "%${fill}s" "" | tr " " "#")$(printf "%$((20-fill))s" "" | tr " " "-")
    bl=$( [ -f "$OUT/lane-build.rc" ] && ( [ "$(cat "$OUT/lane-build.rc")" = 0 ] && echo build:PASS || echo build:FAIL ) || echo build:running )
    echo "$(date +%T) [$bar] ${pct}% $done_/$total suites, $bad failed, $bl"
    ;;
  status)
    # Live progress of a running (or the last) gate: lanes, suites done, failures so far, slowest suites. Safe to run any time.
    L="$OUT/full-1of1.log"; [ -f "$L" ] || L="$OUT/scoped.log"
    echo "now: $(date +%T)   log last written: $(date -r "$L" +%T 2>/dev/null)"
    if [ -f "$OUT/lane-build.rc" ] && [ "$OUT/lane-build.rc" -nt "$L" -o ! -s "$L" ]; then :; fi
    echo "build lane: $( [ -f "$OUT/lane-build.rc" ] && ( [ "$(cat "$OUT/lane-build.rc")" = 0 ] && echo PASS || echo FAIL ) || echo running)  -> $(tail -n 1 "$OUT/lane-build.txt" 2>/dev/null | cut -c1-100)"
    if [ -f "$L" ]; then
      total=$(find "$WT/tests" -name "*.test.*" -not -path "*/node_modules/*" 2>/dev/null | wc -l)
      done_=$(grep -a -cE "^(PASS|FAIL) " "$L"); bad=$(grep -a -cE "^FAIL " "$L")
      pct=$(( total>0 ? done_*100/total : 0 )); [ $pct -gt 100 ] && pct=100
      fill=$(( pct/5 )); bar=$(printf "%${fill}s" "" | tr " " "#")$(printf "%$((20-fill))s" "" | tr " " "-")
      echo "jest [$bar] ${pct}%  $done_/$total suites, $bad failed so far"
      grep -a -E "^FAIL " "$L" | sed -E "s/ \(.*//" | sort -u | head -15
      echo "slowest so far:"; grep -a -E "^(PASS|FAIL) .*\([0-9.]+ s\)" "$L" | sed -E "s/^(PASS|FAIL) +[^ ]+ +//" | sort -t"(" -k2 -rn | head -3
    fi
    grep -a -E "GATE (PASS|FAIL)" "${GATE_LOG:-/dev/null}" 2>/dev/null | tail -1
    ;;
  all)
    need_wt
    start=$(date +%s)
    td_plan_step 0 run; td_plan_step 1 run
    ( bash "$0" build >"$OUT/lane-build.txt" 2>&1; rc=$?; echo $rc >"$OUT/lane-build.rc"; gate_done 0 $rc ) &
    bpid=$!
    j1=0; j2=0
    rm -f "$OUT/full-1of1.log"   # learn R194: also when the lane lock fails before full-jest runs
    # One jest process over the whole suite on (almost) all cores: two sequential shards of 4 workers left half the
    # PC idle (measured 2026-11-02: 7 workers, one process = 11 min vs ~17 min for the two shards). With Slipway the
    # gate gets the whole worker budget (TD_WORKERS); two of them are left to the build lane running beside it, but only
    # when that lane builds a package (#3462: a lane that skips every package left 2 workers idle). full-jest caps the
    # count by free RAM when jest starts (gate_workers).
    gw=${TD_WORKERS:-9}; [ -n "$(build_pkgs)" ] && gw=$(( gw - 2 )); [ "$gw" -lt 1 ] && gw=1
    GATE_WORKERS="${GATE_WORKERS:-$gw}" bash "$0" full-jest 1/1 >"$OUT/lane-jest1.txt" 2>&1 || j1=1
    gate_done 1 $j1
    : >"$OUT/lane-jest2.txt"
    wait "$bpid"
    brc=$(cat "$OUT/lane-build.rc" 2>/dev/null || echo 1)
    td_plan_step "$GP_BROWSER" run
    bw=0; bash "$0" browser >"$OUT/lane-browser.txt" 2>&1 || bw=1   # learn R256: after the build lane has ended
    gate_done "$GP_BROWSER" $bw
    td_plan_step "$GP_WIDE" run
    ww=0; bash "$0" wide >"$OUT/lane-wide.txt" 2>&1 || ww=1   # learn B650-1: the project's wide suites, once per release
    gate_done "$GP_WIDE" $ww
    echo "== build";    tail -n 25 "$OUT/lane-build.txt"
    echo "== browser";  tail -n 30 "$OUT/lane-browser.txt"
    echo "== wide";     tail -n 30 "$OUT/lane-wide.txt"
    echo "== jest (full)"; grep -a -E "^(PASS|FAIL)|^(Tests|Test Suites):|^FAIL " "$OUT/lane-jest1.txt" | sort -u | head -20
    echo "== jest 2/2"; grep -a -E "^(PASS|FAIL)|^(Tests|Test Suites):|^FAIL " "$OUT/lane-jest2.txt" | sort -u | head -20
    if [ $j1 -ne 0 ] || [ $j2 -ne 0 ]; then
      echo "== failing tests (first 30)"
      if [ -s "$OUT/full-1of1.log" ]; then grep -a -E "●.*›" "$OUT/full-1of1.log" | sort -u | head -30
      else echo "(jest did not run: see == jest (full) above)"; fi
      echo "Known flake: rate-limit/api-v1-edge-and-parser-select under load: rerun it alone before blaming a branch."
    fi
    secs=$(( $(date +%s) - start ))
    if [ $j1 -eq 0 ] && [ $j2 -eq 0 ] && [ "$brc" = "0" ] && [ $bw -eq 0 ] && [ $ww -eq 0 ]; then echo "GATE PASS (${secs}s)"; else echo "GATE FAIL (${secs}s)"; exit 1; fi
    ;;
  *) echo "usage: gate.sh prepare <branch>... | all | jest | build | full-jest <n>/<total> | warm | browser | wide"; exit 2 ;;
esac
