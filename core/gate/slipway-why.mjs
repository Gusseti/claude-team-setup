#!/usr/bin/env node
// slipway why [ticket | log | run folder]: what a red run shows and whether clean staging fails too; no argument: the last one here
//
// It says what it saw and never whose fault it is. For a jest red: the test, what it got, the code line, and how many of the
// failed tests also fail on clean <integration branch>: it runs the failing files there, through jt.sh, in the locked worktree .claude/worktrees/why-staging that only this command moves.
// A test known as random (why-note.mjs) gets one extra run. Both runs are kept in the red run's meta.json and not run again.
// Any other output (tsc, eslint, a guard, a build) gets its error lines and the project's repair hint (checks.mjs, `faults`).
// "The same way" is the whole error and every stack frame of the repository; a timeout never is.
// Exit 1 when anything in the input is red or a run in it never started or has no result, else 0; 2 wrong use. It does not need the Slipway app.
// Not seen: a jest run that was killed while it waited, with a later green run in the same saved output or in a command that
// still ends with 0.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bare, faults, parse, real, told } from './checks.mjs';
import { teamConfig } from './config.mjs';
import { branchChanged, failuresOf, git, norm, passedIn, randomSeen, readJson, rootsOf, slash, testKey } from './why-note.mjs';

const here = slash(path.dirname(fileURLToPath(import.meta.url)));
const STAGING = 'why-staging';
const SHOWN = 3;
const RUNS = 5;
const LINES = 12;
const TIMEOUT = /exceeded timeout|timed out|timeout of \d+ ?ms|ETIMEDOUT/i;
// The lines of a jt.sh summary that only repeat the result; any other line there is a reason of its own.
const SUMMARY = /^(FAIL |SUITE FAIL |\.\.\. \d+ more|Test Suites: |Tests: |jt: (exit \d|pass|flaky))/;

// What jt.sh and rdb-lock say about every run; their other lines say that something is wrong.
const KNOWN = /^(?:jt: (?:--maxWorkers|workers from|exit \d|pass, |full log |flaky|projects: |warning: (?:this run is in the main checkout|node \S+ runs this, )|\d+ MB free RAM carries |\(|an identical run is in progress)|rdb-lock: (?:lane [A-Z]\b|forced lane [A-Z] .*is stopped; starting it|the Redis of lane [A-Z] .*starting it|waiting for a free lane|not in use, its |taking over stale lock ))/;
// A line of a run that ended (jt.sh, runner.mjs).
const ENDS = /^(?:jt: (?:exit \d|pass,|full log|flaky|CONTROL|\()|slipway: (?:pass|exit \d+), full log )/;
// What a run that does start says with `slipway:`. Any other such line refuses or cancels one.
const RUNNING = /^slipway: (?:no file named, so this runs |this runs every test, because |every test(?: in .+)?, because |TEAM_TEST_CMD |the generated Prisma client |the project does not say whether |two runs: |low RAM, this run was stopped |lost the broker while waiting|it was restarted while this run waited|run jt-\d+-\d+ starts$|[\w-]+, \d+ worker\(s\)$|(?:pass|exit \d+), full log )/;
// Behind the last result: a run that waits, or has only said what it will run.
const BEGINS = /^(?:queue: |slipway: (?!two runs: |(?:pass|exit \d+), full log ))/;

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const out = (...lines) => console.log(lines.join('\n'));
class Done { constructor(code) { this.code = code; } }
const end = (code, ...lines) => { out(...lines); throw new Done(code); };
const exists = (p) => fs.existsSync(p);
const full = (p) => slash(fs.realpathSync.native(p)).toLowerCase();

// --- which run ---

function runFolders() {
  const tmp = process.env.TMPDIR || os.tmpdir();
  return fs.readdirSync(tmp).map((n) => [/^jt-\d+-(\d+)$/.exec(n)?.[1], path.join(tmp, n)])
    .filter(([at]) => at).sort((a, b) => b[0] - a[0]).map(([, dir]) => dir);
}

const isRunFolder = (p) => ['result.json', 'jest.log', 'run.json'].some((f) => exists(path.join(p, f)));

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
    // The commands inside one heavy.sh or gate job share its ticket: all of their red runs.
    const dirs = runFolders().filter((d) => readJson(path.join(d, 'meta.json'))?.ticket === Number(arg)).reverse();
    if (!dirs.length) end(1, `why: no red run with ticket ${arg} is on record (a green run keeps none)`);
    return { dirs };
  }
  const p = path.resolve(arg);
  if (!exists(p)) end(2, `why: no such file or folder: ${arg}`, 'usage: slipway why [ticket | log | run folder]');
  if (fs.statSync(p).isDirectory()) {
    if (!isRunFolder(p)) end(2, `why: not a run folder of jt.sh: ${arg}`);
    return { dirs: [p] };
  }
  if (/^(jest\.log|result\.json|summary\.txt|meta\.json|run\.log|run\.json)$/.test(path.basename(p)) && isRunFolder(path.dirname(p))) return { dirs: [path.dirname(p)] };
  const text = bare(fs.readFileSync(p, 'utf8'));
  const dirs = [...new Set([...text.matchAll(/full log (.*?)(?:jest|run)\.log/g)].map((m) => real(m[1])))];
  return dirs.length ? { dirs, text } : { text };
}

// --- what failed ---

export function got(message) {
  // The bracket that opens a list or an object says nothing.
  const lines = told(message).filter((l) => !/Test suite failed to run|^(Array \[|Object \{)$/.test(l));
  // A matcher that puts the value on the line under "Expected ...:" takes that line along.
  const values = lines.flatMap((l, i) => (/^(Expected|Received)\b.*:/.test(l) ? [l.endsWith(':') ? `${l} ${lines[i + 1] ?? ''}` : l] : []));
  if (values.length) return [lines[0], ...values].slice(0, 3).join(' | ');
  // Of a diff with both sides, the first line of each.
  const side = (sign) => bare(message).split('\n').map((l) => l.trim()).find((l) => l.startsWith(`${sign} `) && /\w/.test(l) && !/^[-+] (Expected|Received)\b/.test(l))?.slice(2).trim();
  if (side('-') && side('+')) return `expected ${side('-')} | received ${side('+')}`;
  // The output of a program that failed inside the test: its own error says more than the lines before it.
  const inner = lines.slice(1).find((l) => /^\w*Error: /.test(l));
  return (inner ? [lines[0], inner] : lines).slice(0, 3).join(' | ');
}

/** The stack lines in the repository itself, each with the source line it names. */
function frames(message, top) {
  return bare(message).split('\n').flatMap((line) => {
    const m = /^\s*at (?:.*\()?(.+?):(\d+):\d+\)?\s*$/.exec(line);
    if (!m) return [];
    const rel = slash(path.relative(top, m[1]));
    if (!path.isAbsolute(m[1]) || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes('node_modules') || !exists(m[1])) return [];
    const text = fs.readFileSync(m[1], 'utf8').replace(/\r/g, '');
    return [{ file: m[1], rel, line: Number(m[2]), source: text.split('\n')[Number(m[2]) - 1]?.trim() ?? '', hash: crypto.createHash('sha1').update(text).digest('hex') }];
  });
}

function codeLine(message, top, ran) {
  const [at] = frames(message, top);
  if (!at) return '';
  // A file saved after the run can have another line there now.
  const later = ran && fs.statSync(at.file).mtimeMs > ran ? ' (file changed since the run)' : '';
  return `at ${at.rel}:${at.line}${later}  ${cut(at.source, 100)}`;
}

/** What "fails the same way" compares: the whole error and every frame in the repository. */
const sameAs = (f, root) => ({ what: `${f.suite}\0${f.name}\0${norm(f.message, root)}`, at: frames(f.message, root).map((a) => [a.rel, a.line, a.source, a.hash]) });
// Line numbers count where the file is the same on both sides; elsewhere the text of the line does.
const alike = (a, b) => a.what === b.what && a.at.length === b.at.length
  && a.at.every(([rel, line, source, hash], i) => rel === b.at[i][0] && source === b.at[i][2] && (hash !== b.at[i][3] || line === b.at[i][1]));

// --- the runs: always through jt.sh, so through the queue ---

function jt(cwd, meta, cfg, files, pidFile) {
  const args = [`${here}/jt.sh`, ...(meta.rdb ? ['--rdb'] : []), ...cfg, '--runTestsByPath', ...files];
  // The outer bash lives as long as jt.sh does, also when this process is killed: its id says whether the folder is in use.
  const first = pidFile ? 'cat /proc/$$/winpid > "$0" 2>/dev/null || echo $$ > "$0"; ' : '';
  const run = spawnSync('bash', ['-c', `${first}bash "$@"; exit $?`, slash(pidFile ?? 'why'), ...args], { cwd, env: { ...process.env, TESTDECK_NO_CACHE: '1', SLIPWAY_WHY_RUN: '1' }, encoding: 'utf8', maxBuffer: 1 << 28 });
  const text = `${run.stdout}${run.stderr}`;
  const log = [...bare(text).matchAll(/full log (.*?)jest\.log/g)].pop()?.[1];
  const result = log ? readJson(path.join(real(log), 'result.json')) : null;
  return { code: run.status, result, log: log ? `${log}jest.log` : '' };
}

const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
const read = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; } };

/** One `why` at a time in the staging folder. False when another one has it. A dead one's lock is taken by renaming it first. */
function take(lock) {
  for (let i = 0; i < 3; i++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); return true; } catch { /* held, or left behind */ }
    const holder = read(lock);
    if (holder === null) continue;
    if (holder === '' || alive(holder)) return false;
    const dead = `${lock}.${process.pid}`;
    try { fs.renameSync(lock, dead); } catch { continue; }
    // Somebody else took the dead lock in between: what we renamed is theirs.
    const theirs = read(dead) !== holder;
    if (theirs) try { fs.linkSync(dead, lock); } catch { /* a newer one is there */ }
    fs.rmSync(dead, { force: true });
    if (theirs) return false;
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

/** The staging worktree at `ref`, made when it is missing. Returns why not, else ''. */
function stagingAt(wt, repo, ref, shared) {
  // A separate clone has no shared install: a worktree made there could not run a test.
  if (!shared || !exists(`${repo}/.claude/worktrees/${shared}`)) return 'this is a separate clone, or it has no shared install to run staging with';
  let branch = '';
  if (!exists(wt)) {
    branch = `slipway/${STAGING}-${process.pid}-${Date.now()}`;
    const made = spawnSync('bash', [`${here}/new-worktree.sh`, STAGING, branch, ref], { cwd: repo, env: { ...process.env, GATE_REPO: repo }, encoding: 'utf8' });
    if (made.status !== 0 || !ours(wt, repo)) return `the staging folder could not be made (exit ${made.status}): ${cut(`${made.stdout}${made.stderr}`.trim().split('\n').pop() ?? '', 150)}`;
  }
  if (!ours(wt, repo)) return `${wt} is not the staging worktree of this command; nothing in it was changed`;
  // Locked: Slipway removes finished worktrees and leaves a locked one alone.
  try { git(repo, 'worktree', 'lock', '--reason', 'slipway why runs clean staging here', wt); } catch { /* locked already */ }
  // gate.sh moves its worktree with `checkout --detach` and a reset. -f does both at once: it discards every change to a tracked
  // file. A new file a test left stays, so a folder that holds one is not clean and is not used.
  git(wt, 'checkout', '-q', '-f', '--detach', ref);
  if (branch) try { git(repo, 'branch', '-q', '-D', branch); } catch { /* it stays, harmless */ }
  const left = git(wt, 'status', '--porcelain').split('\n').filter(Boolean).map((l) => l.slice(3));
  return left.length ? `a run left ${left[0]}${left.length > 1 ? ` and ${left.length - 1} more` : ''} in ${slash(path.relative(repo, wt))}: delete ${left.length > 1 ? 'them' : 'it'} there and ask again` : '';
}

/** An absolute path in the config arguments, moved to the staging folder. Null when it lies outside this checkout. */
function movedCfg(cfg, top, wt) {
  const moved = cfg.map((a) => {
    const [, flag = '', value] = /^(--\w+=)?(.*)$/s.exec(a);
    if (value.startsWith('-') || !path.isAbsolute(value)) return a;
    const rel = slash(path.relative(top, real(value)));
    return rel.startsWith('..') || path.isAbsolute(rel) ? null : `${flag}${wt}/${rel}`;
  });
  return moved.includes(null) ? null : moved;
}

/** The failing files run on clean staging: { sha, files, passed, same } in a form that meta.json can keep, or { skip }. */
function stagingRun({ repo, top, cwd, meta }, ref, files, mine) {
  const wt = `${repo}/.claude/worktrees/${STAGING}`;
  const lock = path.join(os.tmpdir(), `slipway-why-${crypto.createHash('sha1').update(repo.toLowerCase()).digest('hex').slice(0, 10)}.lock`);
  if (!take(lock)) return { skip: `another \`why\` is using the staging folder; ask again (${slash(lock)})` };
  try {
    const left = read(`${lock}.run`);
    if (left && alive(left)) return { skip: `a run that an ended \`why\` started is still going there (process ${left}); ask again` };
    const cfg = movedCfg(meta.cfg, top, wt);
    if (!cfg) return { skip: 'the run used a config outside this checkout' };
    const no = stagingAt(wt, repo, ref, teamConfig(top)('TEAM_SHARED_INSTALL_WORKTREE'));
    if (no) return { skip: no };
    const dir = path.join(wt, path.relative(top, cwd));
    if (!exists(dir)) return { skip: `no folder ${slash(path.relative(top, cwd))} there` };
    const run = jt(dir, meta, cfg, files.map((f) => slash(path.relative(dir, path.join(wt, f)))), `${lock}.run`);
    fs.rmSync(`${lock}.run`, { force: true });
    if (!run.result) return { skip: `the run there gave no result (exit ${run.code}${run.log ? `, ${run.log}` : ''})` };
    return {
      sha: git(wt, 'rev-parse', 'HEAD'),
      files,
      passed: mine.filter((f) => passedIn(run.result, wt, f)).map((f) => `${f.suite}\0${f.name}`),
      same: failuresOf(run.result, wt).map((f) => sameAs(f, wt)),
    };
  } catch (e) {
    return { skip: cut(String(e.message).split('\n')[0], 150) };
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Sets f.staging for every failure and returns the lines about the integration branch. */
function staging(run, failures) {
  const { top } = run;
  const branch = teamConfig(top)('TEAM_INTEGRATION_BRANCH', 'staging');
  const ref = `origin/${branch}`;
  let older = '';
  try { git(top, 'fetch', '-q', 'origin', branch); } catch { older = ' (fetch failed: an older one)'; }
  let tip;
  try { tip = git(top, 'rev-parse', '--verify', ref); } catch { return [`${branch}: not compared (no ${ref} here)`]; }
  const has = (f) => { try { git(top, 'cat-file', '-e', `${ref}:${f}`); return true; } catch { return false; } };
  const why = new Map();
  for (const s of new Set(failures.map((f) => f.suite))) why.set(s, branchChanged(top, s) ? 'your branch changed or added its file' : has(s) ? '' : `its file is not on ${branch}`);
  const all = [...why].filter(([, reason]) => !reason).map(([s]) => s);
  const comparable = all.slice(0, RUNS);
  const skipped = [...new Set([...why.values()].filter(Boolean))];
  if (all.length > RUNS) skipped.push(`only ${RUNS} of ${all.length} files are run`);
  const note = skipped.length ? `; not compared: ${skipped.join(', ')}` : '';
  if (!comparable.length) return [`${branch}: ${note.slice(2)}`];
  let there = run.meta.there;
  if (!there || there.sha !== tip || comparable.some((s) => !there.files.includes(s))) {
    there = stagingRun(run, ref, comparable, failures);
    if (there.skip) return [`${branch}: not compared (${there.skip})`];
    run.keep({ there });
  }
  const left = [...there.same];
  for (const f of failures.filter((x) => comparable.includes(x.suite))) {
    const mine = sameAs(f, top);
    const at = TIMEOUT.test(f.message) || !norm(f.message, top) ? -1 : left.findIndex((t) => alike(mine, t));
    if (at >= 0) { left.splice(at, 1); f.staging = 'same'; } else f.staging = there.passed.includes(`${f.suite}\0${f.name}`) ? 'passes' : 'other';
  }
  const behind = failures.some((f) => f.staging === 'passes') ? Number(git(top, 'rev-list', '--count', `HEAD..${ref}`)) : 0;
  return [
    `compared with clean ${branch} ${there.sha.slice(0, 10)}${older}${note}`,
    ...(behind ? [`your branch lacks ${behind} commit${behind === 1 ? '' : 's'} of ${branch}, which may hold the repair: take ${branch} in and run again`] : []),
  ];
}

// --- the answers ---

// --- a run of another test tool (runner.mjs): its own failure list, and no comparison with the integration branch ---

const otherRun = (dir) => readJson(path.join(dir, 'run.json'));
// Lines of a saved output that say nothing about it.
const NOISE = /^(queue|nap|testdeck|slipway): |^\[exited with code \d+\]$/;

/** A run of runner.mjs names its run folder when it starts and when it ends: true when one has started and not ended. */
function unended(lines) {
  const ended = new Set(lines.map((l) => /^slipway: (?:pass|exit \d+), full log .*\/(jt-\d+-\d+)\/run\.log/.exec(l)?.[1]));
  return lines.some((l) => { const id = /^slipway: run (jt-\d+-\d+) starts$/.exec(l)?.[1]; return id && !ended.has(id); });
}

/** A run in a saved output that never started or has no result there, in the words of the output; else nothing. */
function notRun(lines, theirs) {
  const end = lines.findLastIndex((l) => ENDS.test(l));
  // A command that is over with exit 0 waits for nothing: its queue lines are of a command without an end line (heavy.sh).
  const over = lines.filter(Boolean).at(-1) === '[exited with code 0]';
  const found = lines.filter((l, i) => !theirs.has(l) && ((l.startsWith('slipway: ') && !RUNNING.test(l)) || (i > end && BEGINS.test(l) && !(over && l.startsWith('queue: ')))));
  return found.length ? [`a run in this file did not start or has no result in it: ${cut(found.at(-1), 150)}`] : [];
}

/** For a file in which nothing else is red: a command that wrote into it failed all the same. */
function failedCommand(lines) {
  const code = lines.map((l) => /^\[exited with code (\d+)\]$/.exec(l)?.[1]).filter((c) => c && c !== '0').at(-1);
  return code ? [`a command in this file ended with exit ${code}`] : [];
}

/** What the named runs printed themselves, as a saved output is read: without colour codes. */
function saidBy(dirs) {
  return new Set(dirs.flatMap((d) => {
    const other = otherRun(d);
    if (!other) return (read(path.join(d, 'summary.txt')) ?? '').split('\n');
    // Not read() for the log: it trims the file, and an indented first line is compared as it is.
    let log = '';
    try { if (other.full) log = fs.readFileSync(path.join(d, 'run.log'), 'utf8'); } catch { /* the log is gone */ }
    return [...(other.said ?? []), ...log.split('\n')];
  }).map((l) => bare(l).trimEnd()));
}

function explainOther({ dirs, text }) {
  const runs = dirs.map((dir) => ({ dir, ...otherRun(dir) }));
  const red = runs.filter((r) => r.code);
  const theirs = saidBy(dirs);
  const lines0 = (text ?? '').split('\n').map((l) => l.trimEnd());
  const extra = lines0.filter((l) => l && !theirs.has(l) && !NOISE.test(l));
  const more = [
    ...(unended(lines0) ? ['this file has a run with no end line: it may still be going, or was stopped'] : []),
    ...notRun(lines0, theirs),
    ...(extra.length ? [`this file holds more than those runs (${extra.length} line(s), not compared):`, ...faults(extra.join('\n'), null).slice(-3).map((l) => cut(l, 220))] : []),
  ];
  if (!red.length && !more.length) more.push(...failedCommand(lines0));
  if (!red.length && !more.length) end(0, 'RESULT: nothing here is red');
  const failures = red.flatMap((r) => r.failures.map((f) => ({ ...f, top: r.top })));
  const lines = [];
  const shown = more.length ? 2 : SHOWN;
  for (const f of failures.slice(0, shown)) {
    lines.push(cut(f.name ? `${f.suite} > ${f.name}` : f.suite, 200));
    lines.push(`  got: ${cut(f.message.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 4).join(' | '), 220)}`);
    // Not read(): it trims the file, and empty lines at its start count.
    let source = '';
    try { if (f.at) source = fs.readFileSync(path.resolve(f.top, f.at.file), 'utf8').split('\n')[f.at.line - 1]; } catch { /* the file is gone */ }
    if (f.at) lines.push(cut(`  at ${f.at.file}:${f.at.line}  ${(source || '').trim()}`, 220));
  }
  if (failures.length > shown) lines.push(`and ${failures.length - shown} more`);
  // A red run without a named test: what the log ends with.
  for (const r of red.filter((x) => !x.failures.length).slice(0, 2)) {
    const log = `${slash(r.dir)}/run.log`;
    const last = bare(read(log) ?? '').split('\n').map((l) => l.trimEnd()).filter(Boolean);
    lines.push(`${r.tool} run, exit ${r.code}, the end of ${log}:`, ...last.slice(more.length ? -4 : -8).map((l) => `  ${cut(l, 200)}`));
  }
  const what = failures.length ? `${failures.length} failed test${failures.length === 1 ? '' : 's'}` : red.length ? `red (exit ${red[0].code})` : 'red (see above)';
  end(1, ...lines, ...more, `RESULT: ${what}; only a jest run is compared with the clean integration branch`);
}

/** One red run: its failures (with .staging and .random set), the lines about it, and every other reason it is red. */
function judge(dir) {
  const other = otherRun(dir);
  // Beside jest runs, one of another tool is a reason as it stands.
  if (other) return other.code ? { failures: [], notes: [], random: [], reasons: [`a ${other.tool} run is red too: slipway why ${slash(dir)}`] } : null;
  const result = readJson(path.join(dir, 'result.json'));
  const meta = readJson(path.join(dir, 'meta.json'));
  const summary = (read(path.join(dir, 'summary.txt')) ?? '').split('\n').map((l) => l.trimEnd()).filter(Boolean);
  if (summary.some((l) => l.startsWith('jt: pass, full log'))) return null;
  const run = { failures: [], notes: [], reasons: [], random: [], ran: result?.startTime };
  if (!summary.some((l) => /^jt: exit \d/.test(l))) run.reasons.push(`a run has no end line (still going, or no result): ${slash(dir)}/jest.log`);
  run.reasons.push(...summary.filter((l) => !SUMMARY.test(l)));
  const first = result?.testResults?.[0]?.name;
  let roots;
  try { roots = rootsOf(meta?.top ?? (first && exists(path.dirname(first)) ? path.dirname(first) : process.cwd())); } catch { run.reasons.push(`the worktree of a run is gone: ${slash(dir)}/jest.log`); return run; }
  run.top = roots.top;
  run.failures = failuresOf(result, roots.top);
  if (!run.failures.length) {
    if (!run.reasons.length) run.reasons.push(`red without a failed test: ${slash(dir)}/jest.log`);
    return run;
  }
  // The folder jest ran in: from meta, else the nearest folder of the test file that has a jest config.
  let cwd = meta?.cwd;
  if (!cwd) {
    cwd = path.dirname(path.join(roots.top, run.failures[0].suite));
    while (cwd.length > roots.top.length && !(exists(cwd) && fs.readdirSync(cwd).some((n) => n.startsWith('jest.config.')))) cwd = path.dirname(cwd);
  }
  const at = { repo: roots.repo, top: roots.top, cwd, meta: { cfg: [], rdb: false, ...meta } };
  // Kept in the run's own meta.json, so a second question starts nothing.
  at.keep = (more) => {
    Object.assign(at.meta, more);
    const file = path.join(dir, 'meta.json');
    const old = readJson(file);
    if (!old) return;
    try {
      fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify({ ...old, ...more }));
      fs.renameSync(`${file}.${process.pid}`, file);
    } catch { /* asked again, then */ }
  };
  run.notes.push(...staging(at, run.failures));

  const seen = randomSeen(roots.repo);
  const random = run.failures.filter((f) => seen.has(testKey(f, roots.top)) && exists(path.join(roots.top, f.suite)));
  if (random.length && exists(cwd)) {
    let extra = at.meta.extra;
    if (!extra) {
      const files = [...new Set(random.map((f) => f.suite))].slice(0, RUNS);
      const again = jt(cwd, at.meta, at.meta.cfg, files.map((s) => slash(path.relative(cwd, path.join(roots.top, s)))));
      extra = { passed: random.filter((f) => passedIn(again.result, roots.top, f)).map((f) => `${f.suite}\0${f.name}`), log: again.log || `exit ${again.code}` };
      at.keep({ extra });
    }
    const green = random.every((f) => extra.passed.includes(`${f.suite}\0${f.name}`));
    run.random.push(green ? 'green' : 'red again');
    run.notes.push(`known random (${random.reduce((n, f) => n + seen.get(testKey(f, roots.top)), 0)} time(s) in 14 days): first run red, one extra run ${green ? 'passed' : `red again (${extra.log})`}`);
  }
  return run;
}

/** How many jest runs the lines start. A run that was stopped for low RAM and queued again starts twice and ends once. */
function started(lines) {
  let n = 0;
  let again = false;
  for (const l of lines) {
    if (l.startsWith('slipway: low RAM, this run was stopped')) again = true;
    else if (/^jt: (--maxWorkers|workers from)/.test(l)) { if (!again) n++; again = false; }
    else if (!/^(?:queue|rdb-lock): |^jt: (?:projects: |warning: |\d+ MB free )/.test(l)) again = false;
  }
  return n;
}

/** Output of jt.sh runs: what in it is not theirs, and whether it has ended. */
function around(text, dirs) {
  const lines = text.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  const theirs = saidBy(dirs);
  const extra = lines.filter((l) => !theirs.has(l) && !NOISE.test(l) && !KNOWN.test(l));
  // A `jt:` line that is not one of the usual ones ("jt: refused: ...") is a reason as it stands.
  const foreign = extra.filter((l) => !l.startsWith('jt: '));
  const count = (re) => lines.filter((l) => re.test(l)).length;
  // The lines of a run of another tool have no jt: end line.
  const others = saidBy(dirs.filter(otherRun));
  const last = lines.filter((l) => !/^(\[exited with code|(queue|nap|testdeck|slipway): )/.test(l) && !others.has(l)).pop() ?? '';
  // A cached or joined answer shows the end lines of a run that did not start here.
  const open = unended(lines) || started(lines) > count(/^jt: (exit \d|pass|full log)/) - count(/^jt: \((cached|joined)/) || !ENDS.test(last);
  return [
    ...(open ? ['this file has no end line at its end: a run in it may still be going'] : []),
    ...extra.filter((l) => l.startsWith('jt: ')),
    ...notRun(lines, theirs),
    ...(foreign.length ? [`this file holds more than those runs (${foreign.length} line(s), not compared):`, ...faults(foreign.join('\n'), null).slice(-3)] : []),
  ];
}

function explainRuns({ dirs, text }) {
  const here = dirs.filter((d) => isRunFolder(d));
  const runs = here.map(judge).filter(Boolean);
  const reasons = [
    ...(here.length < dirs.length ? ['a run folder named here is gone'] : []),
    ...(text ? around(text, here) : []),
    ...runs.flatMap((r) => r.reasons),
  ];
  if (text && !runs.length && !reasons.length) reasons.push(...failedCommand(text.split('\n').map((l) => l.trimEnd())));
  const failures = runs.flatMap((r) => r.failures.map((f) => ({ ...f, run: r })));
  const random = runs.flatMap((r) => r.random);
  const counts = [['passes', 'pass on clean staging'], ['same', 'also fail on clean staging, the same way'], ['other', 'fail there differently or by time'], [undefined, 'not compared']]
    .map(([k, says]) => [failures.filter((f) => f.staging === k).length, says]).filter(([n]) => n);
  let result = counts.length
    ? `RESULT: ${counts[0][0]} of ${failures.length} failed tests ${counts[0][1]}${counts.slice(1).map(([n, says]) => `, ${n} ${says}`).join('')}`
    : runs.length || reasons.length ? 'RESULT: red, with no failed test to compare (see above)' : 'RESULT: nothing here is red';
  if (random.length) result += `; known as random: red, then ${random.includes('red again') ? 'red again' : 'green'}`;
  const code = runs.length || reasons.length ? 1 : 0;

  const said = [...new Set(reasons)];
  const notes = [...new Set(runs.flatMap((r) => r.notes))];
  const tail = [...notes.slice(0, 3), ...(notes.length > 3 ? [`and ${notes.length - 3} more lines of other runs`] : []), ...said.slice(0, 4), ...(said.length > 4 ? [`and ${said.length - 4} more reasons`] : []), result];
  const shown = Math.min(SHOWN, Math.max(1, Math.floor((LINES - 1 - tail.length) / 3)));
  const lines = [];
  for (const f of failures.slice(0, shown)) {
    lines.push(cut(f.name ? `${f.suite} > ${f.name}` : f.suite, 200), `  got: ${cut(got(f.message), 220)}`);
    const at = codeLine(f.message, f.run.top, f.run.ran);
    if (at) lines.push(`  ${at}`);
  }
  const files = new Set(failures.map((f) => f.suite)).size;
  if (failures.length > shown) lines.push(`and ${failures.length - shown} more (${failures.length} red in ${files} file${files === 1 ? '' : 's'})`);
  end(code, ...lines, ...tail.map((l) => cut(l, l === result ? 300 : 220)));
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

/** The command: prints the answer and returns the exit code. Exported for the selftest, which asks in one process. */
export function why(args) {
  try {
    if (args.length > 1 || args[0]?.startsWith('-')) end(2, 'usage: slipway why [ticket | log | run folder]');
    const what = find(args[0]);
    if (what.dirs?.every(otherRun)) explainOther(what);
    else if (what.dirs) explainRuns(what);
    else explainText(what);
  } catch (e) {
    if (e instanceof Done) return e.code;
    throw e;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = why(process.argv.slice(2));
