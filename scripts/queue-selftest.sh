#!/usr/bin/env bash
# queue-selftest.sh: merge-queue.sh (owner order 2026-12-18) with real git repositories and stand-ins for gh, the merge guard,
# the receipt script and jt.sh (no network, nothing outside a temp folder). land.sh runs for real, so the head-SHA merge, the
# --stale-ok and --merged paths are covered too. Run it by hand after a change of merge-queue.mjs; prints one FAIL line per red case.
set -u
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
W() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
TW="$(W "$T")"; bad=0; n=0; out=""; rc=0
ok() { echo . >> "$T/cnt"; [ "$2" = 0 ] || { echo "FAIL: $1"; [ -z "${out:-}" ] || printf '%s\n' "$out" | sed 's/^/    /' | tail -12; }; }
export GIT_CONFIG_GLOBAL="$T/gc" GIT_CONFIG_NOSYSTEM=1
printf '[user]\n name = t\n email = t@t\n[init]\n defaultBranch = staging\n[commit]\n gpgsign = false\n' > "$T/gc"
mkdir -p "$T/bin"

# ---- stand-ins -----------------------------------------------------------------------------------------------------------
cat > "$T/bin/gh" <<'X'
#!/usr/bin/env node
const fs = require('fs'); const { execFileSync } = require('child_process');
const S = process.env.GH_STATE; const O = process.env.GH_ORIGIN; const M = process.env.GH_MERGE;
const a = process.argv.slice(2); const log = (s) => fs.appendFileSync(`${S}/gh.log`, `${s}\n`); log(a.join(' '));
const load = () => JSON.parse(fs.readFileSync(`${S}/prs.json`, 'utf8')); const save = (p) => fs.writeFileSync(`${S}/prs.json`, JSON.stringify(p));
const git = (args) => execFileSync('git', ['--git-dir', O, ...args], { encoding: 'utf8' }).trim();
const head = (n) => git(['rev-parse', `refs/pull/${n}/head`]);
const view = (p) => ({ ...p, headRefOid: head(p.number), baseRefName: p.base, isDraft: !!p.draft });
const opt = (k) => { const i = a.indexOf(k); return i < 0 ? undefined : a[i + 1]; };
const pick = (o, f) => Object.fromEntries(f.split(',').map((k) => [k, o[k]]));
const files = (n) => git(['diff', '--name-only', `refs/heads/staging...refs/pull/${n}/head`]).split('\n').filter(Boolean);
if (a[0] === 'pr' && a[1] === 'list') console.log(JSON.stringify(load().filter((p) => p.state === 'OPEN' && p.base === opt('--base')).map((p) => pick(view(p), opt('--json')))));
else if (a[0] === 'pr' && a[1] === 'view') { const p = load().find((x) => x.number === Number(a[2])); const v = view(p); v.mergeCommit = p.mergeCommit ? { oid: p.mergeCommit } : null; console.log(JSON.stringify(pick(v, opt('--json')))); }
else if (a[0] === 'pr' && a[1] === 'comment') { const prs = load(); const p = prs.find((x) => x.number === Number(a[2])); const body = fs.readFileSync(0, 'utf8'); p.comments.push({ body, createdAt: new Date().toISOString() }); save(prs); log(`COMMENT #${a[2]} ${body.split('\n')[0]}`); }
else if (a[0] === 'api' && a.includes('-X')) {
  const n = Number(/pulls\/(\d+)\/merge/.exec(a.join(' '))[1]); const sha = a.find((x) => x.startsWith('sha=')).slice(4);
  if (head(n) !== sha) { console.log('Head branch was modified'); process.exit(1); }
  const g = (...x) => execFileSync('git', ['-C', M, ...x], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    g('fetch', '-q', 'origin', '+refs/heads/staging:refs/remotes/origin/staging', `+refs/pull/${n}/head:refs/remotes/origin/pr${n}`);
    g('checkout', '-q', '-B', 'staging', 'origin/staging'); g('merge', '-q', '--no-ff', '-m', `Merge #${n}`, `origin/pr${n}`); g('push', '-q', 'origin', 'staging');
  } catch (e) { try { g('merge', '--abort'); } catch { /* none */ } console.log('Pull request is not mergeable'); process.exit(1); }
  const m = g('rev-parse', 'HEAD'); const prs = load(); const p = prs.find((x) => x.number === n); p.state = 'MERGED'; p.mergeCommit = m; save(prs); console.log(m);
} else if (a[0] === 'api' && a.includes('--paginate')) { const n = /pulls\/(\d+)\/files/.exec(a.join(' '))[1]; console.log(files(n).join('\n')); }
else if (a[0] === 'api') { const m = /pulls\/(\d+)\/files\?per_page=\d+&page=(\d+)/.exec(a[1]); console.log(JSON.stringify(m[2] === '1' ? files(m[1]).map((filename) => ({ filename })) : [])); }
else if (a[0] === 'issue') { /* logged above */ }
else { console.error(`gh stand-in: not handled: ${a.join(' ')}`); process.exit(2); }
X
cat > "$T/guard.js" <<'X'
const fs = require('fs'); const { execFileSync } = require('child_process');
const n = Number(process.argv[3]); const p = JSON.parse(fs.readFileSync(`${process.env.GH_STATE}/prs.json`, 'utf8')).find((x) => x.number === n);
const head = execFileSync('git', ['--git-dir', process.env.GH_ORIGIN, 'rev-parse', `refs/pull/${n}/head`], { encoding: 'utf8' }).trim();
if ((process.env.F_NOREVIEW || '').split(',').includes(String(n))) { console.log(`REFUSE #${n}: no review verdict names the head`); process.exit(1); }
console.log(`PASS #${n}: approved`);
let bad = 0;
if (!p.comments.some((c) => c.body.startsWith(`Check: PASS (head ${head})`))) { console.log(`REFUSE #${n} check: no check receipt`); bad = 1; }
if ((process.env.F_STALE || '').split(',').includes(String(n))) { console.log(`REFUSE #${n} stale: a file changed on origin/staging`); bad = 1; }
process.exit(bad);
X
cat > "$T/receipt.sh" <<'X'
#!/usr/bin/env bash
shift; csv="$1"; shift; [ "${1:-}" = --with-related ] && shift
echo "$csv" >> "$GH_STATE/receipt.calls"
if [ -n "${F_FOREIGN:-}" ] && [ ! -e "$GH_STATE/foreign.done" ]; then   # a commit that arrives on staging during the check
  touch "$GH_STATE/foreign.done"; git -C "$GH_MERGE" fetch -q origin; git -C "$GH_MERGE" checkout -q -B staging origin/staging
  printf 'l1\nl2\nforeign\n' > "$GH_MERGE/shared.txt"; git -C "$GH_MERGE" commit -qam foreign; git -C "$GH_MERGE" push -q origin staging
fi
lines=""; fail=0
printf '%s\n' "$@" > "$GH_STATE/cmds.$(grep -c . "$GH_STATE/receipt.calls")"
for c in "$@"; do
  o="$(bash -c "$c" 2>&1)"; r=$?
  if [ $r = 0 ]; then lines="$lines- PASS: \`$c\`: $(printf '%s' "$o" | tail -1)"$'\n'
  else lines="$lines- FAIL (exit $r): \`$c\`: $(printf '%s' "$o" | tail -1)"$'\n'; printf '%s\n' "$o" >&2; fail=1; fi
done
h="$(git rev-parse HEAD)"
[ $fail = 0 ] || { printf 'Check: FAIL (head %s), nothing posted\n%s' "$h" "$lines"; exit 1; }
printf 'Check: PASS (head %s)\n\n%s' "$h" "$lines"
X
cat > "$T/jt.sh" <<'X'
#!/usr/bin/env bash
f=""; while [ $# -gt 0 ]; do case "$1" in --files-from) f="$2"; shift ;; esac; shift; done
echo "$(tr '\n' ' ' < "$f")" >> "$GH_STATE/jt.calls"
c="$(grep -c . "$f")"
if [ -n "${F_STRICT:-}" ]; then while read -r t; do [ -z "$t" ] || [ -e "$t" ] || { echo "FAIL $t > no such file: it did not run"; echo "Tests: 1 failed, $c total"; exit 1; }; done < "$f"; fi
if [ -n "${F_FLAKE:-}" ] && [ ! -e "$GH_STATE/flake.done" ]; then touch "$GH_STATE/flake.done"; echo "FAIL $(head -1 "$f") > a flake"; echo "Tests: 1 failed, $c total"; exit 1; fi
if [ -e ../BAD ]; then echo "FAIL $(grep . "$f" | tail -1) > the bad test: it broke"; echo "Tests: 1 failed, $c total"; exit 1; fi
echo "Tests: $c passed, $c total"
X
cat > "$T/prs.js" <<'X'
// prs.js add <n> <branch> | ready <n> <close> <tests,...> [<packages>] | head <n>
const fs = require('fs'); const { execFileSync } = require('child_process');
const f = `${process.env.GH_STATE}/prs.json`; const prs = JSON.parse(fs.readFileSync(f, 'utf8')); const [cmd, n0, ...r] = process.argv.slice(2); const n = Number(n0);
const head = () => execFileSync('git', ['--git-dir', process.env.GH_ORIGIN, 'rev-parse', `refs/pull/${n}/head`], { encoding: 'utf8' }).trim();
if (cmd === 'add') prs.push({ number: n, title: `PR ${n}`, headRefName: r[0], base: r[1] || 'staging', state: 'OPEN', draft: false, body: 'Review path: S\nRefs #5 #6\n', comments: [] });
if (cmd === 'ready') {
  const [close, tests, pkgs] = r; const p = prs.find((x) => x.number === n);
  const body = [`Queue: ready (head ${head()})`, '', `Batch: B${n}`, `Close: ${close.split(',').filter(Boolean).map((x) => `#${x}`).join(' ')}`, 'Note: done', `Packages: ${pkgs || ''}`, 'Tests:', ...tests.split(',').filter(Boolean).map((t) => `- ${t}`), 'Real-DB tests:', ''].join('\n');
  p.comments.push({ body, createdAt: new Date(Date.now() - 600000 + n * 1000).toISOString() });
}
fs.writeFileSync(f, JSON.stringify(prs));
X
chmod +x "$T/bin/gh" "$T/receipt.sh" "$T/jt.sh"

# ---- one scenario = one origin, one clone, one queue worktree, a list of PRs --------------------------------------------------
fresh() {
  D="$T/$1"; DW="$TW/$1"; rm -rf "$D"; mkdir -p "$D/state" "$D/tmp" "$D/reports"
  export GH_STATE="$DW/state" GH_ORIGIN="$DW/origin.git" GH_MERGE="$DW/merge"
  git init -q --bare "$D/origin.git"; git clone -q "$D/origin.git" "$D/seed" 2>/dev/null
  ( cd "$D/seed" && git checkout -q -b staging && mkdir tests && : > tests/.keep && printf 'l1\nl2\nl3\n' > shared.txt && echo base > base.txt && git add -A && git commit -q -m base && git push -q origin staging )
  git --git-dir="$D/origin.git" symbolic-ref HEAD refs/heads/staging
  git clone -q "$D/origin.git" "$D/repo" 2>/dev/null; git clone -q "$D/origin.git" "$D/merge" 2>/dev/null
  git -C "$D/repo" worktree add -q --detach "$D/wts/wQUEUE" origin/staging
  echo '[]' > "$D/state/prs.json"; : > "$D/state/gh.log"
}
# mkpr <n> <file> <content> [<file> <content>]...   a PR branch cut from staging with one commit; refs/pull/<n>/head on the origin
mkpr() {
  local nn="$1"; shift
  ( cd "$D/seed" && git fetch -q origin && git checkout -q -B "pr$nn" origin/staging && while [ $# -gt 1 ]; do mkdir -p "$(dirname "$1")"; printf '%b' "$2" > "$1"; git add "$1"; shift 2; done && git commit -q -m "pr $nn" && git push -q -f origin "pr$nn" && git --git-dir="$D/origin.git" update-ref "refs/pull/$nn/head" "$(git rev-parse HEAD)" )
  node "$T/prs.js" add "$nn" "batch/b$nn-x"
}
ready() { node "$T/prs.js" ready "$@"; }   # ready <n> <close,..> <tests,..> [<packages>]
Q() {
  out="$(cd "$D/repo" && env PATH="$T/bin:$PATH" TEAM_SETUP_ENV="$TW/none.env" TEAM_GH_REPO=o/r TEAM_REPO="$DW/repo" TEAM_WORKTREES_DIR="$DW/wts" TEAM_TMP_DIR="$DW/tmp" TEAM_REPORTS_DIR="$DW/reports" \
    TEAM_QUEUE_RECEIPT="$TW/receipt.sh" TEAM_QUEUE_JT="$TW/jt.sh" TEAM_QUEUE_GUARD="$TW/guard.js" TEAM_LAND_GUARD="$TW/guard.js" TEAM_DIFF_GUARDS=off TEAM_CLAIM_LABEL=mine \
    TEAM_QUEUE_GUARD_CMDS="echo metaguards >> $DW/state/guard.calls" TEAM_QUEUE_PACKAGES="server" TEAM_QUEUE_PKG_SERVER_CMDS="echo tsc >> $DW/state/pkg.calls" \
    ${E[@]+"${E[@]}"} bash "$R/core/gate/merge-queue.sh" "$@" 2>&1)"; rc=$?; lastline="$(printf '%s\n' "$out" | tail -1)"
}
staging_has() { git --git-dir="$D/origin.git" cat-file -e "staging:$1" 2>/dev/null; }
comment_of() { node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).find(x=>x.number===+process.argv[2]);process.stdout.write(p.comments.map(c=>c.body).join("\n=====\n"))' "$D/state/prs.json" "$1"; }
calls() { cat "$D/state/$1" 2>/dev/null; }
merge_order() { grep -o 'pulls/[0-9]*/merge' "$D/state/gh.log" | grep -o '[0-9]*' | tr '\n' ' '; }
E=(TEAM_MERGE_QUEUE=on)

RQ() { out="$(cd "$D/seed" && git checkout -q "pr$1" && shift && env PATH="$T/bin:$PATH" TEAM_SETUP_ENV="$TW/none.env" TEAM_GH_REPO=o/r TEAM_REPO="$DW/repo" TEAM_QUEUE_GUARD="$TW/guard.js" TEAM_DIFF_GUARDS=off ${E[@]+"${E[@]}"} bash "$R/core/gate/merge-queue.sh" ready "$@" 2>&1)"; rc=$?; }
# A. a green group of 3: one combined check, a receipt on each PR, merged in order, issues closed; the stale refusal does not stop it
(
fresh a; mkpr 11 a.txt A shared.txt 'L1\nl2\nl3\n'; mkpr 12 b.txt B server/x.ts X; mkpr 13 c.txt C
ready 11 5 shared.test.ts,one.test.ts; ready 12 6 shared.test.ts; ready 13 "" two.test.ts
E=(TEAM_MERGE_QUEUE=on F_STALE=12); Q run
[ "$rc" = 0 ] && [ "$lastline" = "QUEUE: DONE; merged #11 #12 #13" ]; ok "queue: a green group of 3 merges all three" $?
[ "$(calls receipt.calls)" = "11,12,13" ] && [ "$(calls guard.calls | wc -l | tr -d ' ')" = 1 ] && [ "$(calls pkg.calls | wc -l | tr -d ' ')" = 1 ] && [ "$(calls jt.calls | wc -l | tr -d ' ')" = 1 ] && [ "$(calls jt.calls)" = "shared.test.ts one.test.ts two.test.ts " ]; ok "queue: ONE combined check: the union of the test lists once, the meta guards once, the touched package once" $?
staging_has a.txt && staging_has b.txt && staging_has c.txt && [ "$(merge_order)" = "11 12 13 " ]; ok "queue: the PRs reach staging in the order they were ready" $?
for p in 11 12 13; do h="$(git --git-dir="$D/origin.git" rev-parse refs/pull/$p/head)"; comment_of $p | grep -q "^Check: PASS (head $h)" && comment_of $p | grep -q '^Queue group: base .*PRs #11 #12 #13'; ok "queue: PR #$p got a receipt that names its own head and the group" $?; done
grep -q 'issue close 5 .*Merged in #11' "$D/state/gh.log" && grep -q 'issue close 6 .*Merged in #12 ' "$D/state/gh.log" && ! grep -q 'issue close  ' "$D/state/gh.log"; ok "queue: the issues of the merged PRs are closed with the PR number and the note" $?

) > "$T/res.A" 2>&1 &
# B. a conflict is kicked back to its batch and the rest goes on
(
fresh b; mkpr 11 shared.txt 'A1\nl2\nl3\n'; mkpr 12 b.txt B; mkpr 14 shared.txt 'B1\nl2\nl3\n'
ready 11 "" a.test.ts; ready 12 "" b.test.ts; ready 14 "" c.test.ts
Q run
[ "$rc" = 0 ] && [ "$lastline" = "QUEUE: DONE; merged #11 #12; conflict #14" ] && comment_of 14 | grep -q '^Queue: conflict (head ' && comment_of 14 | grep -q 'shared.txt' && printf '%s\n' "$out" | grep -q '^RELAY-BEGIN batch=B14 pr=14$' && ! staging_has c.txt && [ "$(calls receipt.calls)" = "11,12" ]; ok "queue: a PR that conflicts is kicked back with its files and a relay for its batch; the others merge" $?

) > "$T/res.B" 2>&1 &
# C. a red group bisects to the PR at fault and merges the rest
(
fresh c; mkpr 11 a.txt A; mkpr 15 BAD x; mkpr 13 c.txt C
ready 11 "" a.test.ts; ready 15 "" bad.test.ts; ready 13 "" c.test.ts
Q run
[ "$rc" = 0 ] && [ "$lastline" = "QUEUE: DONE; merged #11 #13; red #15" ] && staging_has a.txt && staging_has c.txt && ! staging_has BAD && comment_of 15 | grep -q '^Queue: red (head ' && printf '%s\n' "$out" | grep -A6 '^RELAY-BEGIN batch=B15 pr=15$' | grep -q 'FAIL'; ok "queue: a red group names the PR at fault from the failing lines and merges the others" $?
[ "$(calls receipt.calls | tr '\n' ' ')" = "11,13,15 11,13 " ] && ! comment_of 11 | grep -q '#15'; ok "queue: the others are checked again without the culprit, and their receipts do not name it" $?
) > "$T/res.C" 2>&1 &
# C2. the PR at fault is the first of the group
(
fresh c2; mkpr 9 BAD x; mkpr 11 a.txt A
ready 9 "" bad.test.ts; ready 11 "" a.test.ts
Q run
[ "$lastline" = "QUEUE: DONE; merged #11; red #9" ] && staging_has a.txt && ! staging_has BAD; ok "queue: the PR at fault is found when it is the first of the group" $?
) > "$T/res.C2" 2>&1 &
# C3. a group of one
(
fresh c3; mkpr 15 BAD x
ready 15 "" bad.test.ts
Q run
[ "$lastline" = "QUEUE: DONE; red #15" ] && ! staging_has BAD; ok "queue: a group of one that is red is kicked back and nothing merges" $?
RQ 15 15; [ "$rc" = 1 ] && [[ "$out" == *"kicked this head back (red)"* ]]; ok "queue ready: a head that was kicked back red cannot be queued again without a new head" $?
Q run --no-window; [ "$lastline" = "QUEUE: IDLE no PR is ready" ]; ok "queue: a kicked head is not queued again by the next run" $?

) > "$T/res.C3" 2>&1 &
# C4. the red test file is one that a PR of the group adds (the real jt.sh counts a listed file that does not exist as red)
(
fresh c4; mkpr 11 tests/a.test.ts A; mkpr 15 tests/bad.test.ts x BAD x; mkpr 13 tests/c.test.ts C
ready 11 "" a.test.ts; ready 15 "" bad.test.ts; ready 13 "" c.test.ts
E=(TEAM_MERGE_QUEUE=on F_STRICT=1); Q run
[ "$lastline" = "QUEUE: DONE; merged #11 #13; red #15" ] && staging_has tests/c.test.ts && ! staging_has BAD; ok "queue: a red test file that a group PR adds still bisects to that PR (not a false red-on-staging stop)" $?
) > "$T/res.C4" 2>&1 &
# S. staging itself is red: the run stops, still relays what it kicked, and the next tick with the same input stops at once
(
fresh s; ( cd "$D/seed" && git fetch -q origin && git checkout -q staging && git reset -q --hard origin/staging && echo x > BAD && git add BAD && git commit -q -m red && git push -q origin staging )
mkpr 11 shared.txt 'A1\nl2\nl3\n'; mkpr 12 b.txt B; mkpr 14 shared.txt 'B1\nl2\nl3\n'
ready 11 "" a.test.ts; ready 12 "" b.test.ts; ready 14 "" c.test.ts
Q run
[ "$rc" = 1 ] && [[ "$lastline" == "QUEUE: STOPPED red on staging"* ]] && printf '%s\n' "$out" | grep -q '^RELAY-BEGIN batch=B14 pr=14$' && [ "$(calls receipt.calls | wc -l | tr -d ' ')" = 1 ] && ! staging_has a.txt; ok "queue: a stopped run still relays the PR it kicked and merges nothing" $?
Q run
[ "$rc" = 0 ] && [[ "$lastline" == "QUEUE: STOPPED unchanged since the last stopped run"* ]] && [ "$(calls receipt.calls | wc -l | tr -d ' ')" = 1 ]; ok "queue: the next tick with the same input stops at once and runs no check" $?
) > "$T/res.S" 2>&1 &
# S2. staging was red at the start of the run and moved during it: no stop, no owner question, the next run judges the new tip
(
fresh s2; ( cd "$D/seed" && git fetch -q origin && git checkout -q staging && git reset -q --hard origin/staging && echo x > BAD && git add BAD && git commit -q -m red && git push -q origin staging )
mkpr 11 a.txt A; ready 11 "" a.test.ts
E=(TEAM_MERGE_QUEUE=on F_FOREIGN=1); Q run
[ "$rc" = 0 ] && [[ "$lastline" == "QUEUE: WAITING staging was red at "*"moved to"* ]] && ! staging_has a.txt && [ ! -e "$D/tmp/merge-queue/stopped.json" ]; ok "queue: staging that was red and moved during the run is no stop" $?
) > "$T/res.S2" 2>&1 &
# S3. a flake: the second check of the same group gets the same command texts, so check-receipt.sh keeps the passes
(
fresh s3; mkpr 11 a.txt A; ready 11 "" a.test.ts
E=(TEAM_MERGE_QUEUE=on F_FLAKE=1); Q run
[ "$lastline" = "QUEUE: DONE; merged #11" ] && [ "$(calls receipt.calls | wc -l | tr -d ' ')" = 2 ] && [ -s "$D/state/cmds.1" ] && cmp -s "$D/state/cmds.1" "$D/state/cmds.2"; ok "queue: after a flake the same group is checked with the same command texts" $?
) > "$T/res.S3" 2>&1 &
# L. one run at a time
(
fresh l; mkpr 11 a.txt A; ready 11 "" a.test.ts
sleep 120 & sp=$!; wp="$(cat /proc/$sp/winpid 2>/dev/null || echo $sp)"; mkdir -p "$D/tmp/merge-queue.lock"; echo "$wp" > "$D/tmp/merge-queue.lock/pid"
Q run --no-window; [[ "$lastline" == "QUEUE: BUSY"* ]] && [ -z "$(calls receipt.calls)" ]; ok "queue: a second run while one holds the lock ends BUSY and does nothing" $?
kill $sp 2>/dev/null
) > "$T/res.L" 2>&1 &
# D. never in the queue: a migration PR, a PR that changes the test runner config
(
fresh d; mkpr 11 a.txt A; mkpr 16 server/prisma/migrations/1_x/migration.sql 'SELECT 1;' ; mkpr 17 tests/jest.config.js 'x'
ready 11 "" a.test.ts; ready 16 "" m.test.ts; ready 17 "" j.test.ts
Q run
[ "$lastline" = "QUEUE: DONE; merged #11; refused #16 #17" ] && comment_of 16 | grep -q 'held path' && comment_of 17 | grep -q 'global setup' && ! staging_has server/prisma/migrations/1_x/migration.sql && [ "$(calls receipt.calls)" = "11" ]; ok "queue: a migration PR and a test-runner-config PR are refused and run alone" $?

) > "$T/res.D" 2>&1 &
# E. dry run: prints the plan, changes nothing
(
fresh e; mkpr 11 a.txt A; mkpr 12 b.txt B; ready 11 "" a.test.ts; ready 12 "" b.test.ts
before="$(git --git-dir="$D/origin.git" rev-parse staging)"; E=(A=1); Q run --dry-run
[ "$rc" = 0 ] && printf '%s\n' "$out" | grep -q '^DRY:   bash check-receipt.sh --group 11,12 ' && [ "$lastline" = "QUEUE: DONE dry run (nothing posted, nothing merged); would merge #11 #12" ] && [ "$(git --git-dir="$D/origin.git" rev-parse staging)" = "$before" ] && ! grep -qE '^COMMENT|PUT' "$D/state/gh.log" && [ -z "$(calls receipt.calls)" ]; ok "queue: --dry-run prints the plan and posts, checks and merges nothing, also with the queue off" $?
mkpr 18 server/prisma/migrations/1_x/migration.sql 'SELECT 1;'; E=(TEAM_MERGE_QUEUE=on); Q run --dry-run --assume-ready --only 18,11
printf '%s\n' "$out" | grep -q 'DRY: would comment on #18 .*held path' && [ "$lastline" = "QUEUE: DONE dry run (nothing posted, nothing merged); would merge #11; refused #18" ]; ok "queue: --dry-run --assume-ready shows refusals of PRs nobody marked ready" $?

) > "$T/res.E" 2>&1 &
# F. off, window, deferral, a commit that arrives during the check
(
fresh f; mkpr 11 a.txt A; ready 11 "" a.test.ts
E=(A=1); Q run; [ "$rc" = 0 ] && [ "$lastline" = "QUEUE: OFF (TEAM_MERGE_QUEUE is not on)" ] && [ ! -s "$D/state/gh.log" ]; ok "queue: with the key unset a run does nothing and touches nothing" $?
Q enabled; [ "$rc" = 3 ] && [ "$out" = off ]; ok "queue: enabled exits 3 when off" $?
E=(TEAM_MERGE_QUEUE=on); Q enabled; [ "$rc" = 0 ] && [ "$out" = on ]; ok "queue: enabled exits 0 when on" $?
fresh w; mkpr 11 a.txt A; node -e 'const f=process.argv[1],p=JSON.parse(require("fs").readFileSync(f));p[0].comments.push({body:"Queue: ready (head "+process.argv[2]+")\n\nTests:\n- a.test.ts\n",createdAt:new Date().toISOString()});require("fs").writeFileSync(f,JSON.stringify(p))' "$D/state/prs.json" "$(git --git-dir="$D/origin.git" rev-parse refs/pull/11/head)"
E=(TEAM_MERGE_QUEUE=on TEAM_QUEUE_WINDOW_MIN=4); Q run; [ "$rc" = 0 ] && [[ "$lastline" == "QUEUE: WAITING 1 ready"* ]] && [ -z "$(calls receipt.calls)" ]; ok "queue: one fresh ready PR waits for the collection window" $?
Q run --no-window; [ "$lastline" = "QUEUE: DONE; merged #11" ]; ok "queue: --no-window ends the wait" $?
) > "$T/res.F" 2>&1 &
# F2. a head that moved
(
fresh h; mkpr 11 a.txt A; mkpr 12 b.txt B; mkpr 13 c.txt C; ready 11 "" a.test.ts; ready 12 "" b.test.ts; ready 13 "" c.test.ts
( cd "$D/seed" && git checkout -q pr12 && echo more > more.txt && git add more.txt && git commit -q -m more && git push -q -f origin pr12 && git --git-dir="$D/origin.git" update-ref refs/pull/12/head "$(git rev-parse HEAD)" )
E=(TEAM_MERGE_QUEUE=on); Q run --no-window
[ "$lastline" = "QUEUE: DONE; merged #11 #13" ] && ! staging_has b.txt && [ "$(comment_of 12 | grep -c .)" -gt 0 ] && ! comment_of 12 | grep -q "^Check: PASS"; ok "queue: a PR pushed after it was marked ready is not in the group (its ready comment names the old head)" $?
) > "$T/res.F2" 2>&1 &
# F3. a commit that arrives during the check
(
fresh g; mkpr 11 shared.txt 'A1\nl2\nl3\n'; mkpr 12 b.txt B; ready 11 "" a.test.ts; ready 12 "" b.test.ts
E=(TEAM_MERGE_QUEUE=on F_FOREIGN=1); Q run --no-window
[ "$lastline" = "QUEUE: DONE; merged #12; deferred #11" ] && staging_has b.txt; ok "queue: a PR whose files overlap a commit that arrived during the check is left for the next group" $?

) > "$T/res.F3" 2>&1 &
# G. the ready command (from the worktree of the PR)
(
fresh r; mkpr 11 a.txt A server/y.ts Y; mkpr 16 server/prisma/migrations/1_x/migration.sql 'SELECT 1;'
printf 'a.test.ts\n# note\n\nb.test.ts\n' > "$D/t.txt"; E=(TEAM_MERGE_QUEUE=on)
RQ 11 11 --close 5 --note 'All done.' --tests-from "$DW/t.txt" --packages server
[ "$rc" = 0 ] && [[ "$out" == "READY: queued #11"* ]] && comment_of 11 | grep -q '^Queue: ready (head ' && comment_of 11 | grep -qx 'Close: #5' && comment_of 11 | grep -qx 'Packages: server' && [ "$(comment_of 11 | grep -c '^- ')" = 2 ] && comment_of 11 | grep -qx 'Batch: B11'; ok "queue ready: posts one comment with the check list" $?
RQ 11 11 --tests-from "$DW/t.txt"; [ "$rc" = 0 ] && [[ "$out" == *"already ready"* ]] && [ "$(comment_of 11 | grep -c '^Queue: ready')" = 1 ]; ok "queue ready: a second call for the same head posts nothing" $?
RQ 16 16; [ "$rc" = 1 ] && [[ "$out" == "READY: REFUSED #16"*"held path"* ]]; ok "queue ready: a migration PR is refused (it lands alone)" $?
E=(TEAM_MERGE_QUEUE=on F_NOREVIEW=11); fresh r2; mkpr 11 a.txt A; RQ 11 11; [ "$rc" = 1 ] && [[ "$out" == *"merge guard says"*"no review verdict"* ]]; ok "queue ready: a PR without its review verdict is refused" $?
E=(A=1); RQ 11 11; [ "$rc" = 3 ] && [[ "$out" == "READY: OFF"* ]]; ok "queue ready: with the queue off it says so and exits 3" $?
fresh r3; mkpr 11 a.txt A; E=(TEAM_MERGE_QUEUE=on); ( cd "$D/seed" && git checkout -q pr11 && echo late > late.txt && git add late.txt && git commit -q -m late ); RQ 11 11; [ "$rc" = 1 ] && [[ "$out" == *"not the pushed head"* ]]; ok "queue ready: a local HEAD that is not the pushed head is refused" $?

) > "$T/res.G" 2>&1 &
# T. without TEAM_TMP_DIR the test list goes to the folder config.sh uses, never to /tmp (node and Git Bash read two folders there)
(
fresh t; mkpr 11 a.txt A; ready 11 "" a.test.ts; mkdir -p "$D/lad/Temp"
E=(TEAM_MERGE_QUEUE=on TEAM_TMP_DIR= LOCALAPPDATA="$DW/lad"); Q run --no-window
[ "$lastline" = "QUEUE: DONE; merged #11" ] && ls "$D"/lad/Temp/merge-queue/*/tests.txt >/dev/null 2>&1; ok "queue: without TEAM_TMP_DIR the test list lands in the machine temp folder of config.sh" $?
) > "$T/res.T" 2>&1 &
# U. the package commands come from the machine FILE (config.mjs reads only upper-case keys), and a package without commands stops
(
fresh u; mkpr 11 server/a.ts A; ready 11 "" a.test.ts
printf 'TEAM_MERGE_QUEUE="on"\nTEAM_QUEUE_PACKAGES="server"\nTEAM_QUEUE_PKG_server_CMDS="echo lower >> %s/state/pkg.calls"\n' "$DW" > "$D/m.env"
E=(TEAM_SETUP_ENV="$DW/m.env" TEAM_QUEUE_PKG_SERVER_CMDS=); Q run --no-window
[ "$rc" = 1 ] && [[ "$lastline" == "QUEUE: STOPPED the package server of TEAM_QUEUE_PACKAGES has no commands"* ]] && ! staging_has server/a.ts; ok "queue: a listed package without commands stops the run and merges nothing" $?
sed -i 's/PKG_server_/PKG_SERVER_/; s/echo lower/echo fromfile/' "$D/m.env"; Q run --no-window
[ "$lastline" = "QUEUE: DONE; merged #11" ] && [ "$(calls pkg.calls)" = fromfile ]; ok "queue: the commands of a touched package are read from the machine file" $?
) > "$T/res.U" 2>&1 &
wait
cat "$T"/res.* 2>/dev/null; n=$(grep -c . "$T/cnt"); bad=0; grep -q "^FAIL" "$T"/res.* 2>/dev/null && bad=1
[ $bad = 0 ] && echo "queue-selftest: $n checks passed" || exit 1
