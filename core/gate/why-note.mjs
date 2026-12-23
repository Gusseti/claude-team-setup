#!/usr/bin/env node
// why-note.mjs: what `slipway why` needs to know of a run. jt.sh calls it after a red run, and after a green one only when a red
// came before in the same folder. Best effort: jt.sh ignores its output and exit code.
//   node why-note.mjs <exit code> <run folder> <mark file> <slipway ticket> <jest args...>
// A red run gets meta.json in its run folder and a line in the mark file. A green run on exactly the same files as such a red
// (same tree hash) writes each test file that was red and is green now into random.log of Slipway's data folder, one line
// "<unix time>\t<test file>\t<tree hash>\t<repository>". Nobody keeps that list by hand.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

/** The test files of a result with one status, relative to the repository root. */
export const suites = (result, top, status) => (result?.testResults ?? []).filter((t) => t.status === status).map((t) => slash(path.relative(top, t.name)));

const same = (a, b) => slash(a).toLowerCase() === slash(b).toLowerCase();

/** How often each test file of this repository was red and then green on the same code, in the last RANDOM_DAYS days. */
export function randomSeen(repo, now = Date.now() / 1000) {
  const seen = new Map();
  let text = '';
  try { text = fs.readFileSync(path.join(dataDir(), 'random.log'), 'utf8'); } catch { return seen; }
  for (const line of text.split('\n')) {
    const [at, suite, , where] = line.replace(/\r$/, '').split('\t');
    if (where && same(where, repo) && now - Number(at) < RANDOM_DAYS * DAY) seen.set(suite, (seen.get(suite) ?? 0) + 1);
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

function main([code, dir, mark, ticket, ...args]) {
  const { top, repo } = rootsOf(process.cwd());
  const now = Math.floor(Date.now() / 1000);
  if (Number(code) !== 0) {
    const meta = { ticket: Number(ticket) || null, top, repo, cwd: slash(process.cwd()), cfg: configArgs(args), rdb: !!(process.env.RDB_JEST_GUARD || process.env.TEST_DATABASE_URL), code: Number(code), tree: treeOf(top), time: now };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
    fs.mkdirSync(path.dirname(mark), { recursive: true });
    fs.appendFileSync(mark, `${slash(path.resolve(dir))}\n`);
    return;
  }
  const passed = new Set(suites(readJson(path.join(dir, 'result.json')), top, 'passed'));
  let tree = null;
  const keep = [];
  for (const red of fs.readFileSync(mark, 'utf8').split('\n').filter(Boolean)) {
    const meta = readJson(path.join(red, 'meta.json'));
    if (!meta || now - meta.time > DAY || !same(meta.top, top)) continue;
    const failed = suites(readJson(path.join(red, 'result.json')), top, 'failed');
    const done = new Set(meta.random ?? []);
    const hit = failed.filter((s) => passed.has(s) && !done.has(s));
    if (hit.length && (tree ??= treeOf(top)) === meta.tree && dataDir()) {
      fs.mkdirSync(dataDir(), { recursive: true });
      fs.appendFileSync(path.join(dataDir(), 'random.log'), hit.map((s) => `${now}\t${s}\t${tree}\t${repo}\n`).join(''));
      hit.forEach((s) => done.add(s));
      fs.writeFileSync(path.join(red, 'meta.json'), JSON.stringify({ ...meta, random: [...done] }));
    }
    if (failed.some((s) => !done.has(s))) keep.push(red);
  }
  if (keep.length) fs.writeFileSync(mark, `${keep.join('\n')}\n`);
  else fs.rmSync(mark);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
