#!/usr/bin/env node
// merge-queue.mjs: the merge queue (owner order 2026-12-18). The work behind `bash ~/.claude/gate/merge-queue.sh`.
//   merge-queue.sh enabled                          exit 0 and "on" when TEAM_MERGE_QUEUE is `on`, else exit 3 and "off"
//   merge-queue.sh ready <pr> [--close <issue>]... [--note <text>] [--tests-from <file>] [--rdb-tests-from <file>]
//                            [--packages '<names>'] [--batch <B-number>]
//        a batch whose PR is reviewed (or waived) and whose body is final marks it ready from the PR's worktree; it posts ONE
//        comment "Queue: ready (head <sha>)" with the check list and ends its turn. Exit 0 queued, 1 refused (the PR lands
//        alone with check-receipt.sh and land.sh), 3 the queue is off.
//   merge-queue.sh run [--dry-run] [--only <pr>,<pr>] [--no-window]
//        one pass of the queue (the runner calls it): collect up to TEAM_QUEUE_MAX ready PRs (oldest first), build ONE group
//        = origin/<integration branch> + each PR head merged in order, kick a PR that conflicts, run ONE combined check over
//        the group (check-receipt.sh --group), on green post a receipt on each PR and merge each PR in order through land.sh,
//        on red bisect (rerun only the failing items on prefixes of the group) to name the PR at fault, kick it back with its
//        failing lines, check the rest again and merge them. --dry-run only prints what it would do: no worktree, no comment,
//        no merge (it fetches the PR heads into refs/queue/ and writes the temporary merge commits as objects: no branch, no tag,
//        no push). --assume-ready (dry run only) treats every open PR that has no queue comment as ready with an empty check list,
//        so a dry run shows the grouping, the conflicts and the refusals of PRs that nobody marked ready.
// The last line of `run` is always `QUEUE: <IDLE|WAITING|BUSY|OFF|DONE|STOPPED> ...`. A message for a batch thread is a block
// `RELAY-BEGIN batch=<B-number> pr=<n>` ... `RELAY-END`; the runner sends it to the thread whose title holds the batch number.
// Never in the queue (they land alone, as before): a migration PR or any PR with a held path (TEAM_LAND_HOLD_RE), a PR whose base
// is not the integration branch (so never main), a release branch, a PR that changes the test runner config or a global setup
// (TEAM_QUEUE_ALONE_RE), a draft. Every merge-guard rule still applies to each PR: land.sh asks the guard before each merge,
// and the group receipt names exactly the head of the PR it is posted on. One rule is replaced by the queue itself: the guard's
// "stale head" refusal (the group check ran with what had arrived on the integration branch); the queue leaves a PR whose files
// overlap a commit that arrived during the check to the next group (land.sh --stale-ok).
// Machine keys (machine file or environment): TEAM_MERGE_QUEUE, TEAM_QUEUE_MAX (5), TEAM_QUEUE_WINDOW_MIN (4), TEAM_QUEUE_WORKTREE
// (wQUEUE), TEAM_QUEUE_TEST_DIR (tests), TEAM_QUEUE_GUARD_CMDS, TEAM_QUEUE_PACKAGES, TEAM_QUEUE_PKG_<NAME>_PATHS / _CMDS,
// TEAM_QUEUE_ALONE_RE. For the self-test: TEAM_QUEUE_RECEIPT, TEAM_QUEUE_LAND, TEAM_QUEUE_GUARD, TEAM_QUEUE_JT.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { team } from './config.mjs';

const fwd = (s) => String(s).replaceAll('\\', '/');
const here = fwd(path.dirname(fileURLToPath(import.meta.url)));
const REPO = team('TEAM_GH_REPO');
const BASE = team('TEAM_INTEGRATION_BRANCH', 'staging');
const ROOT = fwd(team('TEAM_REPO'));
// The same default as config.sh. Never `/tmp` on Windows: node writes it to <drive>:\tmp while Git Bash reads another folder, and the
// missing test list then looks red on staging itself (2026-12-18, the first real run).
const TMP = fwd(team('TEAM_TMP_DIR') || (process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}/Temp` : process.env.TMPDIR || '/tmp'));
const REPORTS = fwd(team('TEAM_REPORTS_DIR') || path.join(ROOT || '.', '.claude', 'reports'));
const ENABLED = team('TEAM_MERGE_QUEUE') === 'on';
const MAX = Math.min(5, Math.max(1, parseInt(team('TEAM_QUEUE_MAX', '5'), 10) || 5));
const WINDOW_MIN = Number(team('TEAM_QUEUE_WINDOW_MIN', '4')) || 0;
const TEST_DIR = team('TEAM_QUEUE_TEST_DIR', 'tests');
const HELD_RE = new RegExp(team('TEAM_LAND_HOLD_RE') || '(^|/)migrations/|(^|/)\\.env(\\.|$)');
const ALONE_RE = new RegExp(team('TEAM_QUEUE_ALONE_RE') || '(^|/)(jest\\.[^/]*|vitest\\.config\\.[^/]*|[^/]*global-?(setup|teardown)[^/]*|package-lock\\.json|yarn\\.lock|pnpm-lock\\.yaml)$');
const NEVER_BRANCH_RE = /^(release|hotfix|prod|production)(\/|$)/i;
const GUARD = fwd(team('TEAM_QUEUE_GUARD') || team('TEAM_LAND_GUARD') || `${here}/../hooks/merge-guard.js`);
const RECEIPT = fwd(team('TEAM_QUEUE_RECEIPT') || `${here}/check-receipt.sh`);
const LAND = fwd(team('TEAM_QUEUE_LAND') || `${here}/land.sh`);
const JT = fwd(team('TEAM_QUEUE_JT') || `${here}/jt.sh`);

const say = (s = '') => process.stdout.write(`${s}\n`);
const die = (m, code = 2) => { say(`merge-queue: ${m}`); process.exit(code); };

// ---- small process helpers (gh, bash scripts and node scripts go through bash, so a stand-in `gh` script works the same) ----
function sh(file, args, o = {}) {
  const r = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, cwd: o.cwd, input: o.input, env: { ...process.env, ...(o.env || {}) } });
  return { rc: r.status ?? 1, out: (r.stdout || '').replace(/\r/g, ''), err: (r.stderr || '').replace(/\r/g, '') };
}
const git = (cwd, args, o) => sh('git', args, { cwd, ...o });
const gh = (args, o) => sh('bash', ['-c', 'exec gh "$@"', 'gh', ...args], o);
const ghJson = (args) => { const r = gh(args); if (r.rc !== 0) die(`gh ${args.slice(0, 2).join(' ')} failed: ${r.err.trim().slice(0, 200)}`); return JSON.parse(r.out); };
const ghJsonSafe = (args) => { const r = gh(args); if (r.rc !== 0) return null; try { return JSON.parse(r.out); } catch { return null; } };
const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

const READY_RE = /^Queue: (ready|red|conflict|refused) \(head ([0-9a-f]{7,40})\)/m;
const short = (sha) => String(sha).slice(0, 9);
// Paged by hand and parsed here: a --jq filter with brackets crashes gh when it is started through bash on Windows.
const prFiles = (n) => {
  const all = [];
  for (let page = 1; page <= 30; page++) {
    const r = gh(['api', `repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`]);
    if (r.rc !== 0) return null;
    let rows; try { rows = JSON.parse(r.out); } catch { return null; }
    all.push(...rows.map((x) => x.filename));
    if (rows.length < 100) break;
  }
  return all;
};
const comment = (n, text) => gh(['pr', 'comment', String(n), '-R', REPO, '--body-file', '-'], { input: text }).rc === 0;
const batchOf = (pr, ready) => {
  const m = /(?:^|\/)b(\d+)(?:[-_/]|$)/i.exec(pr.headRefName || '');
  return m ? `B${m[1]}` : (ready && ready.batch) || 'unknown';
};

/** The check list of a `Queue: ready` comment. */
function parseReady(body) {
  const lines = String(body).split('\n');
  const r = { head: '', close: [], note: '', batch: '', packages: [], tests: [], rdb: [] };
  let list = null;
  for (const l of lines) {
    let m;
    if ((m = READY_RE.exec(l)) && m[1] === 'ready') { r.head = m[2]; list = null; continue; }
    if ((m = /^Close:\s*(.*)$/.exec(l))) { r.close = [...m[1].matchAll(/#(\d+)/g)].map((x) => x[1]); list = null; continue; }
    if ((m = /^Note:\s*(.*)$/.exec(l))) { r.note = m[1].trim(); list = null; continue; }
    if ((m = /^Batch:\s*(\S+)/.exec(l))) { r.batch = m[1]; list = null; continue; }
    if ((m = /^Packages:\s*(.*)$/.exec(l))) { r.packages = m[1].split(/[\s,]+/).filter(Boolean); list = null; continue; }
    if (/^Tests:\s*$/.test(l)) { list = r.tests; continue; }
    if (/^Real-DB tests:\s*$/.test(l)) { list = r.rdb; continue; }
    if (list && (m = /^-\s+(\S.*?)\s*$/.exec(l))) { list.push(m[1]); continue; }
    if (l.trim() !== '') list = null;
  }
  return r;
}
const readList = (f) => (f ? fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : []);

/** Why this PR may not go through the queue (a string), or '' when it may. `files` is its file list. */
function neverReason(pr, files) {
  if (pr.state && pr.state !== 'OPEN') return `PR #${pr.number} is ${pr.state}`;
  if (pr.isDraft) return 'a draft';
  if (pr.baseRefName && pr.baseRefName !== BASE) return `its base is ${pr.baseRefName}, not ${BASE}`;
  if (NEVER_BRANCH_RE.test(pr.headRefName || '')) return `a release or hotfix branch (${pr.headRefName})`;
  if (!files) return 'its file list could not be read';
  const held = files.filter((f) => HELD_RE.test(f)).slice(0, 3);
  if (held.length) return `it changes a held path (${held.join(', ')}): migrations and .env files merge by hand`;
  const alone = files.filter((f) => ALONE_RE.test(f)).slice(0, 3);
  if (alone.length) return `it changes the test runner config or a global setup (${alone.join(', ')}): such a PR runs every test file alone`;
  return '';
}

/** The merge guard's answer for a PR, without the two questions the queue answers itself (the receipt, the stale head).
 * Returns the first other refusal line, or ''. */
function guardRefusal(n) {
  const r = sh('node', [GUARD, '--check', String(n), REPO], { cwd: ROOT });
  if (r.rc === 0) return '';
  const all = `${r.out}\n${r.err}`.split('\n').filter((l) => /^(REFUSE|merge-guard:)/.test(l));
  if (!all.length) return `the merge guard failed without an answer (exit ${r.rc})`;   // a crash is never a pass
  return all.filter((l) => !/^REFUSE #\d+ (check|stale): /.test(l))[0] || '';
}

// ---- enabled ----------------------------------------------------------------------------------------------------------------
const sub = process.argv[2] && !process.argv[2].startsWith('-') ? process.argv[2] : 'run';
const args = process.argv.slice(process.argv[2] && !process.argv[2].startsWith('-') ? 3 : 2);
if (sub === 'enabled') { say(ENABLED ? 'on' : 'off'); process.exit(ENABLED ? 0 : 3); }
if (!['ready', 'run'].includes(sub)) die('usage: merge-queue.sh enabled | ready <pr> ... | run [--dry-run] [--only <pr>,<pr>] [--no-window]');
if (!REPO) die('TEAM_GH_REPO is not set');

// ---- ready ------------------------------------------------------------------------------------------------------------------
if (sub === 'ready') {
  const o = { close: [], note: '', tests: '', rdb: '', packages: '', batch: '' };
  let pr = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i]; const v = () => { if (args[i + 1] === undefined) die(`${a} takes a value`); return args[++i]; };
    if (a === '--close') { const n = v(); if (!/^\d+$/.test(n)) die('--close takes an issue number'); o.close.push(n); }
    else if (a === '--note') o.note = v().replace(/\s+/g, ' ').trim();
    else if (a === '--tests-from') o.tests = v();
    else if (a === '--rdb-tests-from') o.rdb = v();
    else if (a === '--packages') o.packages = v();
    else if (a === '--batch') o.batch = v();
    else if (/^\d+$/.test(a) && !pr) pr = a;
    else die(`unknown argument '${a}'`);
  }
  if (!pr) die('usage: merge-queue.sh ready <pr> [--close <issue>]... [--note <text>] [--tests-from <file>] [--rdb-tests-from <file>] [--packages <names>] [--batch <B-number>]');
  if (!ENABLED) { say('READY: OFF (TEAM_MERGE_QUEUE is not on): land the PR with check-receipt.sh and land.sh as before'); process.exit(3); }
  const refuse = (why) => { say(`READY: REFUSED #${pr}: ${why}. Land it alone: check-receipt.sh, then land.sh.`); process.exit(1); };
  const info = ghJson(['pr', 'view', pr, '-R', REPO, '--json', 'number,state,isDraft,baseRefName,headRefOid,headRefName,comments,body']);
  const files = prFiles(pr);
  const never = neverReason(info, files);
  if (never) refuse(never);
  for (const n of o.close) if (!new RegExp(`#${n}(?!\\d)`).test(info.body || '')) refuse(`the PR body does not name #${n}, so the queue could not close it`);
  const local = git(process.cwd(), ['rev-parse', 'HEAD']);
  if (local.rc !== 0 || local.out.trim() !== info.headRefOid) refuse(`HEAD of this worktree (${short(local.out.trim())}) is not the pushed head of the PR (${short(info.headRefOid)}): push or pull first`);
  const dirty = git(process.cwd(), ['status', '--porcelain', '--untracked-files=no']);
  if (dirty.out.trim()) refuse('tracked files are modified: commit and push first');
  const g = guardRefusal(pr);
  if (g) refuse(`the merge guard says: ${g}`);
  if (team('TEAM_DIFF_GUARDS', 'block') !== 'off') {
    const dg = sh('node', [`${here}/diff-guard.mjs`, '--pr', pr], { cwd: process.cwd() });
    if (dg.rc !== 0) refuse(`the diff guard failed: ${strip(`${dg.out}${dg.err}`).split('\n').filter(Boolean).pop() || 'see node diff-guard.mjs --pr ' + pr}`);
  }
  // The newest queue comment for this head decides: ready already (nothing to do) or kicked back (the batch must push a fix first).
  let last = null;
  for (const c of info.comments || []) { const m = READY_RE.exec(c.body || ''); if (m && info.headRefOid.startsWith(m[2].toLowerCase())) last = m[1]; }
  if (last === 'ready') { say(`READY: queued #${pr} (already ready for head ${short(info.headRefOid)})`); process.exit(0); }
  if (last && last !== 'refused') refuse(`the queue kicked this head back (${last}); push a fix first, a new head can be queued`);
  const tests = readList(o.tests); const rdb = readList(o.rdb);
  const batch = o.batch || batchOf(info, null);
  const body = [`Queue: ready (head ${info.headRefOid})`, '',
    `Batch: ${batch}`, `Close: ${o.close.map((n) => `#${n}`).join(' ')}`, `Note: ${o.note}`, `Packages: ${o.packages}`,
    'Tests:', ...tests.map((t) => `- ${t}`), 'Real-DB tests:', ...rdb.map((t) => `- ${t}`), ''].join('\n');
  if (!comment(pr, body)) refuse('the comment could not be posted');
  say(`READY: queued #${pr} (head ${short(info.headRefOid)}, ${tests.length} tests, ${rdb.length} real-DB tests). End your turn: the queue wakes you only for a red or a conflict.`);
  process.exit(0);
}

// ---- run --------------------------------------------------------------------------------------------------------------------
const o = { dry: false, only: null, window: true, assume: false };
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dry-run') o.dry = true;
  else if (args[i] === '--no-window') o.window = false;
  else if (args[i] === '--assume-ready') o.assume = true;
  else if (args[i] === '--only' && args[i + 1]) o.only = args[++i].split(',').filter(Boolean);
  else die(`unknown argument '${args[i]}'`);
}
const relays = []; const sum = { merged: [], 'would merge': [], red: [], conflict: [], refused: [], deferred: [] };
// A STOPPED run remembers its input (the integration branch tip and the heads of the group), so the next tick with the same input
// stops at once instead of running the same full check again (nobody can fix it by waiting).
const STOPFILE = `${TMP}/merge-queue/stopped.json`; let stopKey = '';
const flush = () => { for (const r of relays.splice(0)) say(`RELAY-BEGIN batch=${r.batch} pr=${r.n}\n${r.text}\nRELAY-END`); };
const last = (code, text) => {
  flush();
  if (text.startsWith('STOPPED') && stopKey && !o.dry && !text.includes('unchanged')) { try { fs.mkdirSync(path.dirname(STOPFILE), { recursive: true }); fs.writeFileSync(STOPFILE, JSON.stringify({ key: stopKey, text })); } catch { /* best effort */ } }
  say(`QUEUE: ${text}`); process.exit(code);
};
if (o.assume && !o.dry) die('--assume-ready is for --dry-run only');
if (!ENABLED && !o.dry) last(0, 'OFF (TEAM_MERGE_QUEUE is not on)');
if (!ROOT) die('TEAM_REPO is not set');
if (sh('bash', [`${here}/freeze.sh`, 'status']).out.includes('freeze: ON')) last(0, 'STOPPED a release freeze is on');

// One run at a time (a lock folder with the process id; a dead holder's lock is reaped).
const LOCK = `${TMP}/merge-queue.lock`;
if (!o.dry) {
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try { fs.mkdirSync(LOCK); } catch {
    const pid = Number(fs.readFileSync(`${LOCK}/pid`, 'utf8').trim() || 0);
    if (pid && alive(pid)) last(0, `BUSY another run holds the queue (process ${pid})`);
    fs.rmSync(LOCK, { recursive: true, force: true });
    try { fs.mkdirSync(LOCK); } catch { last(0, 'BUSY another run holds the queue'); }
  }
  fs.writeFileSync(`${LOCK}/pid`, String(process.pid));
  const unlock = () => { try { fs.rmSync(LOCK, { recursive: true, force: true }); } catch { /* gone */ } };
  process.on('exit', unlock); process.on('SIGINT', () => process.exit(130)); process.on('SIGTERM', () => process.exit(130));
}

const plan = (s) => say(`${o.dry ? 'DRY: ' : ''}${s}`);
const relay = (pr, ready, text) => relays.push({ batch: batchOf(pr, ready), n: pr.number, text });
/** Kick a PR back: one comment naming its head (the batch is woken by the relay), or only a line in a dry run. */
function kick(pr, ready, kind, why, extra = '') {
  sum[kind].push(`#${pr.number}`);
  const fix = kind === 'conflict'
    ? `Merge origin/${BASE} into your branch, resolve the files, push, run the cheap checks, and run merge-queue.sh ready again for the new head.`
    : kind === 'red' ? 'Fix it, push, get the delta review of the fix (orchestrate.md, step 6) and run merge-queue.sh ready again for the new head.'
      : 'Fix the point above (a missing review verdict or waiver is posted on this head) and run merge-queue.sh ready again, or land this PR alone with check-receipt.sh and land.sh.';
  const text = `Queue: ${kind} (head ${pr.headRefOid})\n\n${why}${extra ? `\n\n${extra}` : ''}\n\n${fix}\n`;
  if (o.dry) plan(`would comment on #${pr.number} and relay to ${batchOf(pr, ready)}: Queue: ${kind}: ${why}`);
  else { comment(pr.number, text); relay(pr, ready, `Queue: ${kind} for PR #${pr.number} (head ${short(pr.headRefOid)}).\n${why}${extra ? `\n${extra}` : ''}\n${fix}`); }
}

// 1. The ready PRs.
const f = git(ROOT, ['fetch', '-q', 'origin', `+refs/heads/${BASE}:refs/remotes/origin/${BASE}`]);
if (f.rc !== 0) last(1, `STOPPED could not fetch origin ${BASE}: ${f.err.trim().slice(0, 150)}`);
const list = ghJson(['pr', 'list', '-R', REPO, '--base', BASE, '--state', 'open', '--limit', '100', '--json', 'number,title,headRefOid,headRefName,isDraft,baseRefName,comments']);
let cands = [];
for (const pr of list) {
  if (o.only && !o.only.includes(String(pr.number))) continue;
  let hit = null;
  for (const c of pr.comments || []) { const m = READY_RE.exec(c.body || ''); if (m && pr.headRefOid.startsWith(m[2].toLowerCase())) hit = { kind: m[1], at: c.createdAt, body: c.body }; }
  if (hit && hit.kind === 'ready') cands.push({ pr, at: hit.at, ready: parseReady(hit.body) });
  else if (o.assume && !pr.isDraft && !hit) cands.push({ pr, at: new Date().toISOString(), ready: { head: pr.headRefOid, close: [], note: '', batch: '', packages: [], tests: [], rdb: [] } });
}
cands.sort((a, b) => String(a.at).localeCompare(String(b.at)) || a.pr.number - b.pr.number);
if (!cands.length) last(0, 'IDLE no PR is ready');
if (o.assume) cands = cands.slice(0, 40);
const ageMin = (Date.now() - Date.parse(cands[0].at)) / 60000;
if (o.window && cands.length < MAX && ageMin < WINDOW_MIN) {
  if (!o.dry) last(0, `WAITING ${cands.length} ready, the oldest for ${ageMin.toFixed(1)} of ${WINDOW_MIN} minutes`);
  plan(`the oldest ready PR is ${ageMin.toFixed(1)} min old (window ${WINDOW_MIN} min, ${cands.length} of ${MAX} ready): a real run would wait; the plan below is what it would do after the window`);
}

// 2. Refuse what never goes through the queue; take the first MAX.
let members = [];
for (const c of cands) {
  if (members.length >= MAX) break;
  const files = prFiles(c.pr.number);
  const never = neverReason(c.pr, files);
  if (never) { kick(c.pr, c.ready, 'refused', `This PR cannot go through the queue: ${never}.`); continue; }
  const g = guardRefusal(c.pr.number);
  if (g) { kick(c.pr, c.ready, 'refused', `The merge guard refuses this PR for a reason other than its check receipt: ${g}`); continue; }
  members.push({ ...c.pr, number: c.pr.number, ready: c.ready, files });
}
if (!members.length) finish();

// 3. The persistent worktree of the queue.
const WT_NAME = team('TEAM_QUEUE_WORKTREE', 'wQUEUE');
const WT = fwd(`${team('TEAM_WORKTREES_DIR') || `${ROOT}/.claude/worktrees`}/${WT_NAME}`);
function ensureWorktree() {
  if (fs.existsSync(WT)) return true;
  const r = sh('bash', [`${here}/new-worktree.sh`, WT_NAME, `queue/${WT_NAME}`], { cwd: ROOT });
  if (r.rc !== 0 || !fs.existsSync(WT)) { say(r.out + r.err); return false; }
  return true;
}
const qbase = git(ROOT, ['rev-parse', `origin/${BASE}`]).out.trim();
const qdate = git(ROOT, ['show', '-s', '--format=%cI', qbase]).out.trim();
const gitEnv = { GIT_AUTHOR_NAME: 'merge-queue', GIT_AUTHOR_EMAIL: 'merge-queue@localhost', GIT_COMMITTER_NAME: 'merge-queue', GIT_COMMITTER_EMAIL: 'merge-queue@localhost', GIT_AUTHOR_DATE: qdate, GIT_COMMITTER_DATE: qdate };

/** The merge commits of the group, built in the object store of the main checkout (no branch, no worktree). */
function build(list) {
  let cur = qbase; const commits = [qbase]; const ok = []; const bad = [];
  for (const m of list) {
    const r = git(ROOT, ['merge-tree', '--write-tree', '--name-only', '--no-messages', cur, m.head]);
    if (r.rc === 0) {
      const tree = r.out.trim().split('\n')[0];
      cur = git(ROOT, ['commit-tree', tree, '-p', cur, '-p', m.head, '-m', `Queue: merge #${m.number}`], { env: gitEnv }).out.trim();
      commits.push(cur); ok.push(m);
    } else if (r.rc === 1) {
      const rows = r.out.split('\n'); const files = [];
      for (const l of rows.slice(1)) { if (!l) break; files.push(l); }
      bad.push({ m, files });
    } else die(`git merge-tree failed for #${m.number}: ${r.err.trim().slice(0, 200)}`);
  }
  return { ok, bad, commits };
}

// 4. Fetch the heads; a PR whose head moved since its ready comment is left for the next group.
const fetched = [];
for (const m of members) {
  const r = git(ROOT, ['fetch', '-q', 'origin', `+refs/pull/${m.number}/head:refs/queue/pr-${m.number}`]);
  const sha = r.rc === 0 ? git(ROOT, ['rev-parse', `refs/queue/pr-${m.number}`]).out.trim() : '';
  if (!sha || sha !== m.headRefOid) { sum.deferred.push(`#${m.number}`); plan(`#${m.number}: head moved or could not be fetched (${short(sha)} against ${short(m.headRefOid)}): left for the next group`); continue; }
  m.head = sha; fetched.push(m);
}
members = fetched;
if (!members.length) finish();

// 5. The check commands of a group: the union of the lists, the guards once, each touched package once.
// The folder of the lists is named by the tip of the group, not by the run: check-receipt.sh keeps a pass only for the same head and the same command text,
// so after a flake only the commands that were red run again (2026-12-18: a run id in the path made every list run twice).
function commandsFor(group, commits, suffix = '') {
  const dir = `${TMP}/merge-queue/h-${commits[commits.length - 1].slice(0, 16)}${suffix}`; fs.mkdirSync(dir, { recursive: true });
  const uniq = (xs) => [...new Set(xs)];
  const tests = uniq(group.flatMap((m) => m.ready.tests)); const rdb = uniq(group.flatMap((m) => m.ready.rdb));
  const cmds = []; const jtOf = {};
  if (tests.length) { fs.writeFileSync(`${dir}/tests.txt`, `${tests.join('\n')}\n`); const c = `cd ${TEST_DIR} && bash ${JT} --files-from ${dir}/tests.txt`; cmds.push(c); jtOf[c] = { files: tests, rdb: false }; }
  if (rdb.length) { fs.writeFileSync(`${dir}/rdb.txt`, `${rdb.join('\n')}\n`); const c = `cd ${TEST_DIR} && bash ${JT} --rdb --files-from ${dir}/rdb.txt`; cmds.push(c); jtOf[c] = { files: rdb, rdb: true }; }
  const changed = git(ROOT, ['diff', '--name-only', qbase, commits[commits.length - 1]]).out.split('\n').filter(Boolean);
  cmds.push(...team('TEAM_QUEUE_GUARD_CMDS').split(' ;; ').map((s) => s.trim()).filter(Boolean));
  const named = new Set(group.flatMap((m) => m.ready.packages));
  for (const name of team('TEAM_QUEUE_PACKAGES').split(/\s+/).filter(Boolean)) {
    if (!/^[A-Za-z0-9_]+$/.test(name)) continue;
    // config.mjs reads only upper-case keys, so a key with the package name in lower case was dropped without a word (2026-12-18).
    const key = `TEAM_QUEUE_PKG_${name.toUpperCase()}`;
    const own = team(`${key}_CMDS`).split(' ;; ').map((s) => s.trim()).filter(Boolean);
    if (!own.length) stopKey = ''; // a settings fault is not remembered: the next run sees the fix
    if (!own.length) last(1, `STOPPED the package ${name} of TEAM_QUEUE_PACKAGES has no commands: set ${key}_CMDS (upper case); nothing merged`);
    const re = new RegExp(team(`${key}_PATHS`) || `^${name}/`);
    if (named.has(name) || changed.some((p) => re.test(p))) cmds.push(...own);
  }
  return { cmds, jtOf, dir, changed };
}

// 6. A dry run stops after printing the plan.
let runId = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
if (o.dry) {
  const b = build(members);
  plan(`group base origin/${BASE} at ${short(qbase)}; ${members.length} ready PR(s) in order: ${members.map((m) => `#${m.number} (${batchOf(m, m.ready)}, head ${short(m.head)})`).join(', ')}`);
  for (const x of b.bad) kick(x.m, x.m.ready, 'conflict', `This PR does not merge into ${BASE} plus the PRs before it in the group. Files: ${x.files.join(', ')}.`);
  if (b.ok.length) {
    const c = commandsFor(b.ok, b.commits, '-dry');
    plan(`would build ${b.ok.length} merge commit(s) in the worktree ${WT_NAME} (${fs.existsSync(WT) ? 'exists' : 'would be created'}), then run ONE group check:`);
    plan(`  bash check-receipt.sh --group ${b.ok.map((m) => m.number).join(',')}${team('TEAM_RELATED_TESTS_CMD') ? ' --with-related' : ''} with ${c.cmds.length} command(s):`);
    for (const x of c.cmds) plan(`    ${x}`);
    plan(`  the group changes ${c.changed.length} file(s); the lists hold ${new Set(b.ok.flatMap((m) => m.ready.tests)).size} test file(s) and ${new Set(b.ok.flatMap((m) => m.ready.rdb)).size} real-DB test file(s)`);
    plan(`on green: post a receipt on ${b.ok.map((m) => `#${m.number}`).join(', ')} and merge them in this order with land.sh --stale-ok; on red: bisect the failing items, kick the PR at fault, check the rest again`);
    sum['would merge'].push(...b.ok.map((m) => `#${m.number}`));
  }
  finish();
}

/** Why this member of the group cannot be merged now (a string), or ''. `seen` holds the merge commits of this run; the others that arrived on
 * the integration branch since the group was built and touch a file of the PR leave it to the next group. */
function question(m, seen, group) {
  git(ROOT, ['fetch', '-q', 'origin', `+refs/heads/${BASE}:refs/remotes/origin/${BASE}`]);
  const now = ghJsonSafe(['pr', 'view', String(m.number), '-R', REPO, '--json', 'state,headRefOid']);
  if (!now) return 'gh could not read the PR';
  if (now.state !== 'OPEN') return `it is ${now.state.toLowerCase()}`;
  if (now.headRefOid !== m.head) return 'its head moved';
  const revs = git(ROOT, ['rev-list', `${qbase}..origin/${BASE}`, ...group.map((x) => `^${x.head}`)]).out.split('\n').filter((x) => x && !seen.has(x));
  const foreign = new Set();
  for (const c of revs) for (const p of git(ROOT, ['diff-tree', '-m', '--first-parent', '--no-commit-id', '--name-only', '-r', c]).out.split('\n').filter(Boolean)) foreign.add(p);
  const hit = (m.files || []).filter((p) => foreign.has(p)).slice(0, 3);
  return hit.length ? `${hit.join(', ')} changed on ${BASE} during the check` : '';
}

// 7. The loop: build, per-PR diff guard, one combined check, on red find the PR at fault.
if (!ensureWorktree()) last(1, 'STOPPED the worktree of the queue could not be created');
const checkout = (sha) => { git(WT, ['reset', '-q', '--hard']); const a = git(WT, ['checkout', '-q', '--detach', sha]); const b = git(WT, ['reset', '-q', '--hard', sha]); return a.rc === 0 && b.rc === 0; };
fs.mkdirSync(REPORTS, { recursive: true });
let group = members; let final = null;
for (let round = 0; round <= members.length + 1 && group.length; round++) {
  runId = `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-r${round}`;
  const b = build(group);
  for (const x of b.bad) kick(x.m, x.m.ready, 'conflict', `This PR does not merge into ${BASE} plus the PRs before it in the group. Files: ${x.files.join(', ')}.`);
  group = b.ok;
  if (!group.length) break;
  stopKey = `${qbase} ${group.map((m) => m.head).join(',')}`;
  if (round === 0 && !o.dry) { try { const prev = JSON.parse(fs.readFileSync(STOPFILE, 'utf8')); if (prev.key === stopKey && Date.now() - fs.statSync(STOPFILE).mtimeMs < 3600000) last(0, `STOPPED unchanged since the last stopped run (${prev.text.replace(/^STOPPED /, '')})`); } catch { /* no state */ } }
  // The diff guard per PR, on the diff of its own merge commit.
  let dropped = false;
  if (team('TEAM_DIFF_GUARDS', 'block') !== 'off') {
    for (let i = 0; i < group.length; i++) {
      if (!checkout(b.commits[i + 1])) last(1, 'STOPPED could not check out the group in the worktree of the queue');
      const dg = sh('node', [`${here}/diff-guard.mjs`, '--base', b.commits[i], '--pr', String(group[i].number)], { cwd: WT });
      if (dg.rc !== 0) { kick(group[i], group[i].ready, 'red', `The diff guard failed for this PR: ${strip(`${dg.out}${dg.err}`).split('\n').filter((l) => /^(TEST-|SHORTCUT )|diff-guard:/.test(l)).slice(0, 10).join('\n')}`); group = group.filter((_, j) => j !== i); dropped = true; break; }
    }
  }
  if (dropped) continue;
  if (!checkout(b.commits[b.commits.length - 1])) last(1, 'STOPPED could not check out the group in the worktree of the queue');
  const c = commandsFor(group, b.commits);
  const outF = `${REPORTS}/queue-${runId}-receipt.txt`; const errF = `${REPORTS}/queue-${runId}-check.log`;
  plan(`round ${round}: group check of ${group.map((m) => `#${m.number}`).join(' ')} at ${short(b.commits[b.commits.length - 1])}: ${c.cmds.length} command(s); log ${errF}`);
  const argsC = [RECEIPT, '--group', group.map((m) => m.number).join(','), ...(team('TEAM_RELATED_TESTS_CMD') ? ['--with-related'] : []), ...c.cmds];
  const r = sh('bash', ['-c', 'exec "$@" >"$OUT" 2>"$ERR"', '_', 'bash', ...argsC], { cwd: WT, env: { OUT: outF, ERR: errF } });
  const receipt = strip(fs.readFileSync(outF, 'utf8'));
  const errText = strip(fs.readFileSync(errF, 'utf8'));
  if (r.rc === 0 && /^Check: PASS \(head /m.test(receipt)) {
    // Green. Before any receipt is posted every member is asked again: a member that cannot merge now changes the tree, so the rest is checked again.
    const drop = group.map((m) => [m, question(m, new Set(), group)]).filter((x) => x[1]);
    if (!drop.length) { final = { group, b, receipt, c }; break; }
    for (const [m, why] of drop) { sum.deferred.push(`#${m.number}`); plan(`#${m.number}: ${why}: left for the next group`); }
    group = group.filter((m) => !drop.some((d) => d[0] === m));
    continue;
  }
  // Red. The failing items: every command that failed (not those the fail-fast stopped), with its failing test files.
  const failLines = receipt.split('\n').filter((l) => /^- FAIL/.test(l));
  const failFiles = [...new Set(`${receipt}\n${errText}`.split('\n').map((l) => /^(?:SUITE )?FAIL (\S+?)(?: > |: |$)/.exec(l.trim())).filter(Boolean).map((m) => m[1]))];
  const items = [];
  for (const l of failLines) {
    const m = /^- FAIL[^`]*`([^`]+)`/.exec(l); if (!m) continue;
    const meta = c.jtOf[m[1]];
    const files = meta ? meta.files.filter((p) => failFiles.some((ff) => ff.endsWith(p) || p.endsWith(ff))) : [];
    items.push({ cmd: m[1], meta, files, line: l });
  }
  if (!items.length) { say(`${receipt}\n${errText.slice(-1500)}`); last(1, `STOPPED the group check failed without a failing command (see ${errF})`); }
  const runItems = (k) => {
    if (!checkout(b.commits[k])) return null;
    // A test file that a PR of the group adds does not exist on the prefixes before it: it is left out there (a missing listed file is a red run in jt.sh).
    // A file that is missing from the whole group too is kept: it cannot be attributed to a PR.
    const at = (sha, p) => git(ROOT, ['cat-file', '-e', `${sha}:${TEST_DIR}/${p}`]).rc === 0;
    const existsAt = (p) => /^([A-Za-z]:|\/)/.test(p) || at(b.commits[k], p) || !at(b.commits[b.commits.length - 1], p);
    for (const it of items) {
      let cmd = it.cmd;
      if (it.meta) {
        const have = (it.files.length ? it.files : it.meta.files).filter(existsAt);
        if (!have.length) continue;
        fs.writeFileSync(`${c.dir}/redo-${items.indexOf(it)}.txt`, `${have.join('\n')}\n`); cmd = `cd ${TEST_DIR} && bash ${JT}${it.meta.rdb ? ' --rdb' : ''} --files-from ${c.dir}/redo-${items.indexOf(it)}.txt`;
      }
      const x = sh('bash', ['-c', cmd], { cwd: WT, env: { TESTDECK_NO_CACHE: '1' } });
      if (x.rc !== 0) return false;
    }
    return true;
  };
  const failText = [...failLines.map((l) => l.slice(0, 220)), ...errText.split('\n').filter((l) => /^(SUITE )?FAIL /.test(l)).slice(0, 25).map((l) => l.slice(0, 260))].join('\n');
  const n = group.length;
  const full = runItems(n);
  if (full === true) { plan('the failing items passed on a rerun of the whole group (a flake): the group is checked again'); continue; }
  if (full === null) last(1, 'STOPPED could not check out a commit of the group');
  const baseRed = runItems(0);
  if (baseRed === null) last(1, 'STOPPED could not check out a commit of the group');
  if (baseRed === false) {
    // The tip was read when the run started. When the branch moved since then, the red may be fixed already: the next tick judges the new tip.
    git(ROOT, ['fetch', '-q', 'origin', `+refs/heads/${BASE}:refs/remotes/origin/${BASE}`]);
    const tip = git(ROOT, ['rev-parse', `origin/${BASE}`]).out.trim();
    if (tip && tip !== qbase) last(0, `WAITING ${BASE} was red at ${short(qbase)} but moved to ${short(tip)} during the run: the next run checks the new tip`);
    say(`the failing items are red on ${BASE} itself (${short(qbase)}):\n${failText}`); last(1, `STOPPED red on ${BASE} without any PR of the group: nothing merged; the owner decides`);
  }
  let lo = 0; let hi = n;
  while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); const green = runItems(mid); if (green === null) last(1, 'STOPPED could not check out a commit of the group'); if (green) lo = mid; else hi = mid; }
  const culprit = group[hi - 1];
  kick(culprit, culprit.ready, 'red', `The group check of ${group.map((m) => `#${m.number}`).join(' ')} failed and the bisect names this PR (the failing items pass without it and fail with it).`, `Failing lines:\n${failText}`);
  group = group.filter((m) => m !== culprit);
}
if (!final) { if (group.length) last(1, 'STOPPED the group did not turn green within the rounds allowed'); finish(); }

// 8. Green: a receipt on each PR, then the merges in order.
const body = (m) => `Check: PASS (head ${m.head})\n\nQueue group: base ${qbase}, PRs ${final.group.map((x) => `#${x.number}`).join(' ')}, tested tree ${final.b.commits[final.b.commits.length - 1]}\n${final.receipt.split('\n').slice(1).join('\n').replace(/^\n+/, '')}`;
for (const m of final.group) if (!comment(m.number, body(m))) last(1, `STOPPED could not post the receipt on #${m.number}`);
const merged = []; const seen = new Set();
for (let i = 0; i < final.group.length; i++) {
  const m = final.group[i];
  // Whatever stops one member (it changed, something arrived, land.sh refused) stops the rest too: they were checked together with it.
  const why = question(m, seen, final.group);
  let stop = why;
  if (!stop) {
    const res = sh('bash', [LAND, String(m.number), '--stale-ok', '--no-wait'], { cwd: ROOT });
    const lastLine = res.out.trim().split('\n').pop() || res.err.trim().split('\n').pop();
    plan(lastLine);
    const mc = /^LAND: DONE PR #\d+ merged as ([0-9a-f]+)/.exec(lastLine);
    if (mc) {
      const full = ghJsonSafe(['pr', 'view', String(m.number), '-R', REPO, '--json', 'mergeCommit'])?.mergeCommit?.oid || mc[1];
      seen.add(full); merged.push({ m, sha: full }); sum.merged.push(`#${m.number}`);
      continue;
    }
    kick(m, m.ready, 'refused', `The queue could not merge this PR: ${lastLine}`);
    stop = 'land.sh refused it';
  } else { sum.deferred.push(`#${m.number}`); plan(`#${m.number}: ${why}: left for the next group`); }
  for (const x of final.group.slice(i + 1)) { sum.deferred.push(`#${x.number}`); plan(`#${x.number}: not merged because #${m.number} stopped (${stop}); it was checked together with it, so it waits for the next group`); }
  break;
}
if (merged.length) { try { fs.rmSync(STOPFILE, { force: true }); } catch { /* none */ } }
// The issues are closed after the deploy: the first call waits, the rest find it live.
for (const { m, sha } of merged) {
  if (!m.ready.close.length) continue;
  const r = sh('bash', [LAND, String(m.number), '--merged', sha, ...m.ready.close.flatMap((n) => ['--close', n]), ...(m.ready.note ? ['--note', m.ready.note] : [])], { cwd: ROOT });
  plan(r.out.trim().split('\n').pop() || r.err.trim().split('\n').pop());
}
finish();

function finish() {
  flush();
  const parts = Object.entries(sum).filter(([, v]) => v.length).map(([k, v]) => `${k} ${v.join(' ')}`);
  const stopped = relays.length === 0 && !sum.merged.length && sum.deferred.length === 0 && !parts.length;
  say(`QUEUE: ${o.dry ? 'DONE dry run (nothing posted, nothing merged)' : 'DONE'}${parts.length ? `; ${parts.join('; ')}` : stopped ? '; nothing to do' : ''}`);
  process.exit(0);
}
