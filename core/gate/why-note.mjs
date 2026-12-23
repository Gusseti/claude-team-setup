#!/usr/bin/env node
// why-note.mjs: what `slipway why` needs to know of a run. jt.sh calls `tree` before jest starts and the note after a red run, or
// after a green one when a red came before in the same folder. Best effort: jt.sh ignores its output and exit code.
//   node why-note.mjs tree                                                    the hash of the code as it is now
//   node why-note.mjs <exit code> <run folder> <mark file> <slipway ticket> <jest args...>
// A red run gets meta.json in its run folder and a line in the mark file. A later green run of the same test files on exactly the
// same code (the hash before jest, unchanged at the end, both times) writes each test that was red and passed now into random.log
// of Slipway's data folder: "<unix time>\t<test file>\t<tree hash>\t<repository>\t<test name as JSON>\t<hash of the error>".
// A test file the branch changed is not learned. Nobody keeps that list by hand.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bare } from './checks.mjs';
import { teamConfig } from './config.mjs';

const DAY = 86400;
export const RANDOM_DAYS = 14;
export const slash = (p) => p.replace(/\\/g, '/');

export function dataDir() {
  if (process.env.TESTDECK_DATA_DIR) return process.env.TESTDECK_DATA_DIR;
  return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Testdeck') : null;
}

export function git(dir, ...args) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return execFileSync('git', ['-C', dir, '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { encoding: 'utf8', env, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r?\n$/, '');
}

export function rootsOf(dir) {
  const [top, common] = git(dir, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir').split(/\r?\n/);
  return { top, repo: slash(path.dirname(common)) };
}

/** One hash for HEAD, every uncommitted change and every untracked file: the same hash means the same code. */
export function treeOf(top) {
  const h = crypto.createHash('sha1');
  h.update(git(top, 'rev-parse', 'HEAD'));
  h.update(git(top, 'diff', 'HEAD', '--binary'));
  for (const f of git(top, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
    h.update(`\0${f}\0`);
    try { h.update(fs.readFileSync(path.join(top, f))); } catch { /* gone or locked: the name alone counts */ }
  }
  return h.digest('hex');
}

export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Every failed test of a result: { suite (from the repository root), name, message }. A file that failed as a whole, or has an
 *  error outside its tests (an afterAll), has an entry without a name for that. */
export function failuresOf(result, top) {
  return (result?.testResults ?? []).filter((t) => t.status === 'failed').flatMap((t) => {
    const suite = slash(path.relative(top, t.name));
    const bad = t.assertionResults.filter((a) => a.status === 'failed').map((a) => ({ suite, name: a.fullName, message: a.failureMessages.join('\n') }));
    // Beside failed tests jest puts such an error only into the file's message, in a block of its own.
    const outside = bare(t.message ?? '').split(/^(?=\s*● )/m).filter((b) => /^\s*● Test suite failed to run/.test(b)).join('');
    return outside || !bad.length ? [...bad, { suite, name: '', message: outside || (t.message ?? '') }] : bad;
  });
}

/** Did this test run and pass? A file with a skipped test has the status `focused`, so only `failed` is not green. */
export function passedIn(result, top, { suite, name }) {
  const file = (result?.testResults ?? []).find((t) => slash(path.relative(top, t.name)) === suite);
  if (!file) return false;
  if (!name) return !failuresOf(result, top).some((f) => f.suite === suite && !f.name);
  const statuses = file.assertionResults.filter((a) => a.fullName === name).map((a) => a.status);
  return statuses.includes('passed') && !statuses.includes('failed');
}

/** A whole error message as two checkouts can compare it: no colours, no stack, the checkout's folder as ".". */
export const norm = (message, root) => slash(bare(message)).split('\n').filter((l) => !/^\s+at /.test(l)).join('\n').split(slash(root)).join('.').trim();

export const errorHash = (message, root) => crypto.createHash('sha1').update(norm(message, root)).digest('hex');

export const testKey = (f, root) => `${f.suite}\0${f.name}\0${errorHash(f.message, root)}`;

/** True when the branch changed or added this file, or when nobody can tell. */
export function branchChanged(top, file) {
  try {
    const base = git(top, 'merge-base', 'HEAD', `origin/${teamConfig(top)('TEAM_INTEGRATION_BRANCH', 'staging')}`);
    return git(top, 'diff', '--name-only', base, '--', file) !== '' || git(top, 'ls-files', '--others', '--exclude-standard', '--', file) !== '';
  } catch { return true; }
}

/** The tests of this repository that were red and then green on the same code in the last RANDOM_DAYS days: testKey to how often. */
export function randomSeen(repo, now = Date.now() / 1000) {
  const seen = new Map();
  let text = '';
  try { text = fs.readFileSync(path.join(dataDir(), 'random.log'), 'utf8'); } catch { return seen; }
  for (const line of text.split('\n')) {
    const [at, suite, , where, name, hash] = line.replace(/\r$/, '').split('\t');
    if (!hash || !same(where, repo) || now - Number(at) >= RANDOM_DAYS * DAY) continue;
    const key = `${suite}\0${JSON.parse(name)}\0${hash}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return seen;
}

function configArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (/^--(config|rootDir|selectProjects|projects)=/.test(args[i])) out.push(args[i]);
    else if (/^(-c|--(config|rootDir|selectProjects|projects))$/.test(args[i])) out.push(args[i], args[++i] ?? '');
  }
  return out;
}

const same = (a, b) => slash(a).toLowerCase() === slash(b).toLowerCase();

const fileList = (result, top) => (result?.testResults ?? []).map((t) => slash(path.relative(top, t.name))).sort().join('\n');

export function note([code, dir, mark, ticket, ...args]) {
  const { top, repo } = rootsOf(process.cwd());
  const now = Math.floor(Date.now() / 1000);
  let start = '';
  try { start = fs.readFileSync(path.join(dir, 'tree'), 'utf8').trim(); } catch { /* not taken: nothing is learned */ }
  if (Number(code) !== 0) {
    const meta = { ticket: Number(ticket) || null, top, repo, cwd: slash(process.cwd()), cfg: configArgs(args), rdb: !!(process.env.RDB_JEST_GUARD || process.env.TEST_DATABASE_URL), code: Number(code), tree: start && treeOf(top) === start ? start : null, time: now };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
    fs.mkdirSync(path.dirname(mark), { recursive: true });
    fs.appendFileSync(mark, `${slash(path.resolve(dir))}\n`);
    return;
  }
  const green = readJson(path.join(dir, 'result.json'));
  let end = null;
  const keep = [];
  for (const red of fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean)) {
    const meta = readJson(path.join(red, 'meta.json'));
    if (!meta || now - meta.time > DAY || !same(meta.top, top)) continue;
    const result = readJson(path.join(red, 'result.json'));
    if (!meta.tree || meta.tree !== start || fileList(result, top) !== fileList(green, top) || (end ??= treeOf(top)) !== start) { keep.push(red); continue; }
    const hit = failuresOf(result, top).filter((f) => passedIn(green, top, f) && !branchChanged(top, f.suite));
    if (!hit.length || !dataDir()) continue;
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.appendFileSync(path.join(dataDir(), 'random.log'), hit.map((f) => `${now}\t${f.suite}\t${start}\t${repo}\t${JSON.stringify(f.name)}\t${errorHash(f.message, top)}\n`).join(''));
  }
  if (keep.length) fs.writeFileSync(mark, `${keep.join('\n')}\n`);
  else fs.rmSync(mark);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'tree') console.log(treeOf(rootsOf(process.cwd()).top));
  else note(process.argv.slice(2));
}
