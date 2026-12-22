#!/usr/bin/env node
// jt-proven.js: jt.sh does not run a test file again that passed on exactly the same content (owner 2026-12-22, #5268).
// Only jt.sh calls it, and only for a run outside the gate, without --rdb and without TESTDECK_NO_CACHE=1:
//   node jt-proven.js key <jt args...>                   the key of this run, or nothing: then every file runs
//   node jt-proven.js store <key> <result.json> <args>   after jest ended: notes the files that passed
//   node jt-proven.js off <reason>                       a control file was red: nothing is left out any more on this computer
// jt-filter.js calls select() inside jest: it leaves out the noted files, except the first one and one of 20 others (the control).
//
// The key is the whole content, never a guess about what a test reads: the worktree and its git tree with no uncommitted or
// untracked file, the environment variables the repository reads, the options, node, and the installed packages and generated
// Prisma client of every package. A name filter, any option this file does not know or a release/ branch gives no key.
// Never noted: a file that was red or skipped a test, one that can start a program or a server, uses the real database or
// looks outside the repository (read from its own text and the test helpers it imports), and a race test.
// The store is <TEAM_TMP_DIR>/jt-proven/<key>.txt, one "<time>\t<file>" per line; a line counts for 12 hours, because a test
// can depend on the date. The file OFF in that folder switches it off: delete it by hand after the cause is found.
// Self-check: node jt-proven.selftest.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const HOURS = 12;
const CONTROL = 20;
const store = () => path.join(process.env.TEAM_TMP_DIR || require('os').tmpdir(), 'jt-proven');
const norm = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const sha = (text) => crypto.createHash('sha1').update(text).digest('hex');
const readable = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

/** The options that count for the result, or null when one of them is unknown here. Test files and patterns are left out. */
function options(args) {
  const kept = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) continue;
    if (/^--(files-from|maxWorkers)=/.test(a) || a === '--ci') continue;
    if (a === '--files-from' || a === '--maxWorkers' || a === '-w') { i++; continue; }
    if (a === '--config' || a === '-c') { kept.push(`--config=${args[++i]}`); continue; }
    if (a.startsWith('--config=')) { kept.push(a); continue; }
    return null;
  }
  return kept;
}

/** The names of the environment variables that can change a test, as in td_cache_key of testdeck-client.sh. */
function environment(top) {
  let names = '';
  try { names = git('-C', top, 'grep', '-IohE', 'process\\.env(\\.|\\[["\'])[A-Za-z_][A-Za-z0-9_]*'); } catch (e) { if (e.status !== 1) throw e; }
  const read = new Set(names.split(/\r?\n/).map((l) => l.replace(/^process\.env(\.|\[.)/, '')).filter((n) => n && n !== 'PATH' && n !== 'SystemRoot'));
  return Object.keys(process.env).filter((n) => read.has(n) || /^(TEST_|CUSTOM_|REAL_DB_|RDB_|NODE_|JEST_)|^CI$/.test(n)).sort().map((n) => `${n}=${process.env[n]}`);
}

/** What npm and Prisma put beside each package.json: the real folder, npm's own list and the generated schema. */
function installed(top) {
  const out = [];
  for (const dir of ['.', ...fs.readdirSync(top, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)]) {
    if (!fs.existsSync(path.join(top, dir, 'package.json'))) continue;
    const modules = path.join(top, dir, 'node_modules');
    let real = 'none';
    try { real = fs.realpathSync.native(modules); } catch { /* not installed */ }
    let list = '';
    try { const s = fs.statSync(path.join(modules, '.package-lock.json')); list = `${s.size} ${s.mtimeMs}`; } catch { /* not npm's */ }
    out.push([dir, real, list, sha(readable(path.join(modules, '.prisma', 'client', 'schema.prisma')) || '')].join(' '));
  }
  return out;
}

function key(args) {
  const opts = options(args);
  if (!opts || fs.existsSync(path.join(store(), 'OFF'))) return '';
  if (/^release\//.test(git('rev-parse', '--abbrev-ref', 'HEAD').trim())) return '';
  if (git('status', '--porcelain').trim()) return '';
  const top = git('rev-parse', '--show-toplevel').trim();
  return sha(JSON.stringify([norm(top), norm(process.cwd()), git('rev-parse', 'HEAD^{tree}').trim(), opts, process.version, environment(top), installed(top)]));
}

// what makes a test depend on more than the content: a program, a server, the real database, git's own files, a home folder, a build
const OUTSIDE = /child_process|worker_threads|node:cluster|createServer|\.listen\(|real-db|homedir\(|USERPROFILE|['"`/\\]\.git\b|['"`/\\](?:dist|\.next)\b/;
const IMPORT = /(?:\bfrom|\brequire\(|\bimport\(|\bimport)\s*['"](\.[^'"]+)['"]/g;
const ENDS = ['', '.ts', '.tsx', '.js', '.cjs', '.mjs', '.jsx', '/index.ts', '/index.js'];
const seen = new Map();
/** True when the text of the file, or of a helper below `root` that it imports, looks outside the content. */
function outside(file, root) {
  if (seen.has(file)) return seen.get(file);
  seen.set(file, false); // a circle of imports ends here
  const text = readable(file);
  let found = text === null || OUTSIDE.test(text);
  for (const m of found ? [] : text.matchAll(IMPORT)) {
    const base = path.resolve(path.dirname(file), m[1]);
    if (!norm(base).startsWith(norm(root) + path.sep)) continue;
    const next = ENDS.map((e) => base + e).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    if (next && outside(next, root)) { found = true; break; }
  }
  seen.set(file, found);
  return found;
}

/** The files noted under a key in the last 12 hours. */
function noted(k, now = Date.now()) {
  const files = new Set();
  for (const line of (readable(path.join(store(), `${k}.txt`)) || '').split('\n')) {
    const [at, file] = line.split('\t');
    if (file && now - Number(at) < HOURS * 3600e3) files.add(file);
  }
  return files;
}

let first = true;
/** Splits the files jest is about to run into those that run and those left out; `controls` are noted files that run anyway. */
function select(files, k, dice = Math.random) {
  const known = noted(k);
  const run = []; const proven = []; const controls = [];
  for (const f of files) {
    if (!known.has(norm(f))) run.push(f);
    else if (first || dice() < 1 / CONTROL) { first = false; run.push(f); controls.push(f); } else proven.push(f);
  }
  return { run, proven, controls };
}

/** The files of a jest result that may be noted: passed, no test skipped, nothing outside the content. */
function passed(result, root) {
  const good = new Map();
  for (const t of result.testResults || []) {
    const ok = t.status === 'passed' && t.assertionResults.length > 0 && t.assertionResults.every((a) => a.status === 'passed');
    good.set(t.name, ok && good.get(t.name) !== false);
  }
  return [...good].filter(([f, ok]) => ok && !/race/i.test(path.basename(f)) && !outside(f, root)).map(([f]) => f);
}

function main([what, ...rest]) {
  if (what === 'key') { process.stdout.write(key(rest)); return; }
  fs.mkdirSync(store(), { recursive: true });
  if (what === 'off') { fs.writeFileSync(path.join(store(), 'OFF'), `${new Date().toISOString()} ${rest.join(' ')}\n`); return; }
  const [k, json, ...args] = rest;
  if (what !== 'store' || key(args) !== k) return; // something changed while the tests ran
  const files = passed(JSON.parse(fs.readFileSync(json, 'utf8')), process.cwd());
  if (files.length) fs.appendFileSync(path.join(store(), `${k}.txt`), files.map((f) => `${Date.now()}\t${norm(f)}\n`).join(''));
  for (const f of fs.readdirSync(store())) {
    const p = path.join(store(), f);
    if (/^[0-9a-f]{40}\.txt$/.test(f) && Date.now() - fs.statSync(p).mtimeMs > 2 * HOURS * 3600e3) fs.rmSync(p, { force: true });
  }
}

if (require.main === module) { try { main(process.argv.slice(2)); } catch { /* no key and nothing noted: every file runs */ } }
module.exports = { norm, options, outside, passed, select, store };
