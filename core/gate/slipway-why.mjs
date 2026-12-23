#!/usr/bin/env node
// slipway why [ticket | log | run folder]: why a run is red, in a few lines; without an argument, the last red test run here
//
// For a jest red it says the test, what it got and the code line, whether clean <integration branch> fails the same way (it runs
// the failing files there, through jt.sh, in the locked worktree .claude/worktrees/why-staging that only this command moves) and
// whether the test file is known random (why-note.mjs); such a file gets one extra run, never more. Any other output (tsc,
// eslint, a guard, a build) gets its error lines and the project's repair hint (checks.mjs, `faults`).
// Exit: 0 the red is not this branch's (the integration branch fails the same way, or the extra run passed), 1 it is or nobody
// can tell, 2 wrong use. It does not need the Slipway app.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bare, faults, parse, real, told } from './checks.mjs';
import { teamConfig } from './config.mjs';
import { git, randomSeen, readJson, rootsOf, slash, suites } from './why-note.mjs';

const here = slash(path.dirname(fileURLToPath(import.meta.url)));
const STAGING = 'why-staging';
const SHOWN = 3;
const RUNS = 5;

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const out = (...lines) => console.log(lines.join('\n'));
const end = (code, ...lines) => { out(...lines); process.exit(code); };
const exists = (p) => fs.existsSync(p);
const full = (p) => slash(fs.realpathSync.native(p)).toLowerCase();

// --- which run ---

function runFolders() {
  const tmp = process.env.TMPDIR || os.tmpdir();
  return fs.readdirSync(tmp).map((n) => [/^jt-\d+-(\d+)$/.exec(n)?.[1], path.join(tmp, n)])
    .filter(([at]) => at).sort((a, b) => b[0] - a[0]).map(([, dir]) => dir);
}

const isRunFolder = (p) => exists(path.join(p, 'result.json')) || exists(path.join(p, 'jest.log'));

/** { dirs: [run folders] } or { text } for output that is no jest run. */
function find(arg) {
  if (!arg) {
    let top;
    try { top = full(rootsOf(process.cwd()).top); } catch { end(2, 'why: not inside a git repository; name a log or a run folder'); }
    const dir = runFolders().find((d) => { const m = readJson(path.join(d, 'meta.json')); return m && exists(m.top) && full(m.top) === top; });
    if (!dir) end(1, 'why: no red test run of this worktree is on record. For another output: slipway why <file>');
    return { dirs: [dir] };
  }
  if (/^\d+$/.test(arg) && !exists(arg)) {
    const dir = runFolders().find((d) => readJson(path.join(d, 'meta.json'))?.ticket === Number(arg));
    if (!dir) end(1, `why: no red run with ticket ${arg} is on record (a green run keeps none)`);
    return { dirs: [dir] };
  }
  const p = path.resolve(arg);
  if (!exists(p)) end(2, `why: no such file or folder: ${arg}`, 'usage: slipway why [ticket | log | run folder]');
  if (fs.statSync(p).isDirectory()) {
    if (!isRunFolder(p)) end(2, `why: not a run folder of jt.sh: ${arg}`);
    return { dirs: [p] };
  }
  if (/^(jest\.log|result\.json|summary\.txt|meta\.json)$/.test(path.basename(p)) && isRunFolder(path.dirname(p))) return { dirs: [path.dirname(p)] };
  const text = fs.readFileSync(p, 'utf8');
  const dirs = [...new Set([...bare(text).matchAll(/full log (\S*)jest\.log/g)].map((m) => real(m[1])))]
    .filter((d) => isRunFolder(d) && (readJson(path.join(d, 'result.json'))?.success !== true));
  return dirs.length ? { dirs } : { text };
}

// --- what failed ---

function failuresOf(result, top) {
  return (result?.testResults ?? []).filter((t) => t.status === 'failed').flatMap((t) => {
    const suite = slash(path.relative(top, t.name));
    const bad = t.assertionResults.filter((a) => a.status === 'failed');
    return bad.length ? bad.map((a) => ({ suite, name: a.fullName, message: a.failureMessages.join('\n') })) : [{ suite, name: '', message: t.message ?? '' }];
  });
}

function got(message) {
  // The bracket that opens a list or an object says nothing.
  const lines = told(message).filter((l) => !/Test suite failed to run|^(Array \[|Object \{)$/.test(l));
  // A matcher that puts the value on the line under "Expected ...:" takes that line along.
  const values = lines.flatMap((l, i) => (/^(Expected|Received)\b.*:/.test(l) ? [l.endsWith(':') ? `${l} ${lines[i + 1] ?? ''}` : l] : []));
  return (values.length ? [lines[0], ...values] : lines).slice(0, 3).join(' | ');
}

/** The first stack line in the repository itself, with the source line it names. */
function codeLine(message, top, ran) {
  for (const line of bare(message).split('\n')) {
    const m = /^\s*at (?:.*\()?(.+?):(\d+):\d+\)?\s*$/.exec(line);
    if (!m) continue;
    const rel = slash(path.relative(top, m[1]));
    if (!path.isAbsolute(m[1]) || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes('node_modules') || !exists(m[1])) continue;
    const source = fs.readFileSync(m[1], 'utf8').split('\n')[Number(m[2]) - 1]?.trim() ?? '';
    // A file saved after the run can have another line there now.
    const later = ran && fs.statSync(m[1]).mtimeMs > ran ? ' (file changed since the run)' : '';
    return `at ${rel}:${m[2]}${later}  ${cut(source, 100)}`;
  }
  return '';
}

// --- the runs: always through jt.sh, so through the queue ---

function jt(cwd, meta, files) {
  const args = [`${here}/jt.sh`, ...(meta.rdb ? ['--rdb'] : []), ...meta.cfg, '--runTestsByPath', ...files];
  const run = spawnSync('bash', args, { cwd, env: { ...process.env, TESTDECK_NO_CACHE: '1' }, encoding: 'utf8', maxBuffer: 1 << 28 });
  const text = `${run.stdout}${run.stderr}`;
  const log = [...bare(text).matchAll(/full log (\S*)jest\.log/g)].pop()?.[1];
  const result = log ? readJson(path.join(real(log), 'result.json')) : null;
  return { code: run.status, result, log: log ? `${log}jest.log` : '' };
}

/** One `why` at a time in the staging folder. False when another one has it. */
function take(lock) {
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); return true; } catch { /* held, or left behind */ }
    try { process.kill(Number(fs.readFileSync(lock, 'utf8')), 0); return false; } catch { fs.rmSync(lock, { force: true }); }
  }
  return false;
}

/** True only for our own worktree: a linked one of this repository, detached or on the branch it was just made with. */
function ours(wt, repo) {
  try {
    if (!fs.statSync(path.join(wt, '.git')).isFile()) return false;
    const at = rootsOf(wt);
    if (full(at.top) !== full(wt) || full(at.repo) !== full(repo)) return false;
    const branch = git(wt, 'rev-parse', '--abbrev-ref', 'HEAD');
    return branch === 'HEAD' || branch.startsWith(`slipway/${STAGING}`);
  } catch { return false; }
}

/** The staging worktree at `ref`: made when it is missing, moved the way gate.sh moves its own. Returns why not, else ''. */
function stagingAt(wt, repo, ref, shared) {
  // A separate clone has no shared install: a worktree made there could not run a test.
  if (!shared || !exists(`${repo}/.claude/worktrees/${shared}`)) return 'this checkout has no shared install to run staging with';
  if (!exists(wt)) {
    const branch = `slipway/${STAGING}-${process.pid}-${Date.now()}`;
    const made = spawnSync('bash', [`${here}/new-worktree.sh`, STAGING, branch, ref], { cwd: repo, env: { ...process.env, GATE_REPO: repo }, encoding: 'utf8' });
    if (!ours(wt, repo)) return `the staging folder could not be made: ${cut(`${made.stdout}${made.stderr}`.trim().split('\n').pop() ?? '', 150)}`;
    git(wt, 'checkout', '-q', '--detach', ref);
    try { git(repo, 'branch', '-q', '-D', branch); } catch { /* it stays, harmless */ }
  }
  if (!ours(wt, repo)) return `${wt} is not the staging worktree of this command; nothing in it was changed`;
  // Locked: clean-worktrees and the app leave a locked worktree alone.
  try { git(repo, 'worktree', 'lock', '--reason', 'slipway why runs clean staging here', wt); } catch { /* locked already */ }
  git(wt, 'checkout', '-q', '--detach', ref);
  git(wt, 'reset', '-q', '--hard', ref);
  return '';
}

function stagingRun({ repo, top, cwd, meta }, ref, files) {
  const wt = `${repo}/.claude/worktrees/${STAGING}`;
  const lock = path.join(os.tmpdir(), `slipway-why-${crypto.createHash('sha1').update(repo.toLowerCase()).digest('hex').slice(0, 10)}.lock`);
  if (!take(lock)) return { skip: 'another `why` is using the staging folder; ask again' };
  try {
    const no = stagingAt(wt, repo, ref, teamConfig(top)('TEAM_SHARED_INSTALL_WORKTREE'));
    if (no) return { skip: no };
    const dir = path.join(wt, path.relative(top, cwd));
    if (!exists(dir)) return { skip: `no folder ${slash(path.relative(top, cwd))} there` };
    const run = jt(dir, meta, files.map((f) => slash(path.relative(dir, path.join(wt, f)))));
    return run.result ? { ...run, wt, sha: git(wt, 'rev-parse', '--short', 'HEAD') } : { skip: `the run there gave no result (exit ${run.code}${run.log ? `, ${run.log}` : ''})` };
  } catch (e) {
    return { skip: cut(String(e.message).split('\n')[0], 150) };
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Sets f.staging for every failure and returns the line about the integration branch. */
function staging(run, failures) {
  const { top } = run;
  const branch = teamConfig(top)('TEAM_INTEGRATION_BRANCH', 'staging');
  const ref = `origin/${branch}`;
  try { git(top, 'fetch', '-q', 'origin', branch); } catch { /* offline: what is here */ }
  let base;
  try { base = git(top, 'merge-base', 'HEAD', ref); } catch { return `${branch}: not compared (no ${ref} here)`; }
  const has = (f) => { try { git(top, 'cat-file', '-e', `${ref}:${f}`); return true; } catch { return false; } };
  const mine = (f) => git(top, 'diff', '--name-only', base, '--', f) !== '' || git(top, 'ls-files', '--others', '--exclude-standard', '--', f) !== '';
  const why = new Map();
  for (const s of new Set(failures.map((f) => f.suite))) why.set(s, mine(s) ? 'your branch changed or added its file' : has(s) ? '' : `its file is not on ${branch}`);
  const comparable = [...why].filter(([, reason]) => !reason).map(([s]) => s);
  const skipped = [...new Set([...why.values()].filter(Boolean))];
  if (comparable.length > RUNS) skipped.push(`only ${RUNS} of ${comparable.length} files are run`);
  const note = skipped.length ? `; not compared: ${skipped.join(', ')}` : '';
  if (!comparable.length) return `${branch}: ${note.slice(2)}`;
  const there = stagingRun(run, ref, comparable.slice(0, RUNS));
  if (there.skip) return `${branch}: not compared (${there.skip})`;
  const theirs = failuresOf(there.result, there.wt);
  const passed = new Set((there.result.testResults ?? []).flatMap((t) => t.assertionResults.filter((a) => a.status === 'passed').map((a) => `${slash(path.relative(there.wt, t.name))}\0${a.fullName}`)));
  const plain = (message, root) => got(slash(message).split(slash(root)).join('.'));
  for (const f of failures.filter((x) => comparable.slice(0, RUNS).includes(x.suite))) {
    const t = theirs.find((x) => x.suite === f.suite && x.name === f.name);
    if (t) f.staging = plain(t.message, there.wt) === plain(f.message, top) ? 'same' : 'other';
    else if (passed.has(`${f.suite}\0${f.name}`) || suites(there.result, there.wt, 'passed').includes(f.suite)) f.staging = 'passes';
    else f.staging = 'other';
  }
  const count = (k) => failures.filter((f) => f.staging === k).length;
  const parts = [['same', 'fail there the same way'], ['passes', 'pass there'], ['other', 'fail there differently']].filter(([k]) => count(k)).map(([k, t]) => `${count(k)} ${t}`);
  return `${branch} (${there.sha}): ${parts.join(', ')}${note}`;
}

// --- the answers ---

function explainRun({ dirs }) {
  const dir = dirs.find((d) => (readJson(path.join(d, 'result.json'))?.testResults ?? []).some((t) => t.status === 'failed')) ?? dirs[0];
  const result = readJson(path.join(dir, 'result.json'));
  const meta = readJson(path.join(dir, 'meta.json'));
  const first = result?.testResults?.[0]?.name;
  let roots;
  try { roots = rootsOf(meta?.top ?? (first && exists(path.dirname(first)) ? path.dirname(first) : process.cwd())); } catch { end(1, `why: the worktree of this run is gone; log: ${slash(dir)}/jest.log`); }
  const failures = failuresOf(result, roots.top);
  if (!failures.length) {
    let lines = [];
    try { lines = fs.readFileSync(path.join(dir, 'summary.txt'), 'utf8').split('\n').filter((l) => l && !/^(Tests:|Test Suites:|jt: (exit|pass))/.test(l)); } catch { /* no summary: the log */ }
    if (!lines.length) lines = faults(fs.readFileSync(path.join(dir, 'jest.log'), 'utf8'), null).slice(-8);
    end(1, ...lines.slice(0, 9).map((l) => cut(l, 220)), `RESULT: red without a failed test; log: ${slash(dir)}/jest.log`);
  }
  // The folder jest ran in: from meta, else the nearest folder of the test file that has a jest config.
  let cwd = meta?.cwd;
  if (!cwd) {
    cwd = path.dirname(path.join(roots.top, failures[0].suite));
    while (cwd.length > roots.top.length && !(exists(cwd) && fs.readdirSync(cwd).some((n) => n.startsWith('jest.config.')))) cwd = path.dirname(cwd);
  }
  const run = { repo: roots.repo, top: roots.top, cwd, meta: meta ?? { cfg: [], rdb: false } };

  const lines = [];
  for (const f of failures.slice(0, SHOWN)) {
    lines.push(cut(f.name ? `${f.suite} > ${f.name}` : f.suite, 200), `  got: ${cut(got(f.message), 220)}`);
    const at = codeLine(f.message, roots.top, result.startTime);
    if (at) lines.push(`  ${at}`);
  }
  const files = new Set(failures.map((f) => f.suite)).size;
  if (failures.length > SHOWN) lines.push(`and ${failures.length - SHOWN} more (${failures.length} red in ${files} file${files === 1 ? '' : 's'})`);
  out(...lines);

  out(staging(run, failures));

  const seen = randomSeen(roots.repo);
  const random = [...new Set(failures.map((f) => f.suite))].filter((s) => seen.has(s) && exists(path.join(roots.top, s))).slice(0, RUNS);
  if (random.length && exists(cwd)) {
    const extra = jt(cwd, run.meta, random.map((s) => slash(path.relative(cwd, path.join(roots.top, s)))));
    const ok = new Set(suites(extra.result, roots.top, 'passed'));
    for (const f of failures) if (ok.has(f.suite)) f.random = true;
    const times = random.reduce((n, s) => n + seen.get(s), 0);
    out(`known random (${times} time(s) in 14 days): first run red, one extra run ${random.every((s) => ok.has(s)) ? 'passed' : `red again (${extra.log || `exit ${extra.code}`})`}`);
  }

  const open = failures.filter((f) => f.staging !== 'same' && !f.random);
  if (!open.length) end(0, `RESULT: not your branch (${failures.some((f) => f.random) ? 'known random or ' : ''}red without it too)`);
  const yours = open.filter((f) => f.staging === 'passes').length;
  end(1, yours === open.length ? `RESULT: your branch causes ${yours} of ${failures.length} red` : `RESULT: treat ${open.length} of ${failures.length} red as yours`);
}

function explainText({ text }) {
  let list = null;
  try { list = parse(fs.readFileSync(path.join(rootsOf(process.cwd()).top, '.claude/team/checks.json'), 'utf8')); } catch { /* no list, no hint */ }
  const all = faults(text, list);
  const repair = all.filter((l) => l.startsWith('repair: ')).slice(0, 2);
  const lines = all.filter((l) => !l.startsWith('repair: '));
  if (!lines.length) end(1, 'why: nothing in this output to show');
  end(1, ...lines.slice(0, 9).map((l) => cut(l, 220)), ...(lines.length > 9 ? [`and ${lines.length - 9} more`] : []), ...repair.map((l) => cut(l, 220)), 'RESULT: not a jest run, so nothing is compared');
}

const args = process.argv.slice(2);
if (args.length > 1 || args[0]?.startsWith('-')) end(2, 'usage: slipway why [ticket | log | run folder]');
const what = find(args[0]);
if (what.dirs) explainRun(what);
else explainText(what);
