#!/usr/bin/env node
// jt-proven.js: jt.sh does not run a test file again that passed on exactly the same content (owner 2026-12-22, #5268).
// Only jt.sh calls it, and only for a run outside the gate, without --rdb and without TESTDECK_NO_CACHE=1:
//   node jt-proven.js key <jt args...>                   the key of this run, or nothing: then every file runs
//   node jt-proven.js store <key> <result.json> <args>   after jest ended: notes the files that passed
//   node jt-proven.js red <result.json>                  after a red run of any kind: a red file loses every note it has, and when
//                                                        no file is red (a log line after the tests), every file of the run does
//   node jt-proven.js drop                               jest ended without a result: nobody knows which file did it, all notes go
//   node jt-proven.js off <reason>                       a control file was red: all notes go and nothing is left out on this computer
// jt-filter.js calls select() inside jest: it leaves out the noted files, except the first one and one of 20 others (the control).
//
// The key is the whole content, never a guess about what a test reads: the worktree and its git tree with no uncommitted or
// untracked file, every environment variable (but not those of the agent, the shell and this queue), the options, node, and the
// installed packages and generated Prisma client of every package. No key, so every file runs: a name filter, an option this file
// does not know, a detached HEAD, a main, release/ or hotfix/ branch, and a worktree with its own Prisma client.
// Never noted: a file that was red, skipped a test or has an obsolete snapshot, one that uses the real database or looks outside
// the repository, one that can start a program or a server (read from its own text and from everything it imports), a race test,
// and every file of a run that was red without a red file.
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

/** Every environment variable, without what differs from call to call: the agent, the shell, the queue. */
const environment = () => Object.keys(process.env).filter((n) => !/^(_|SHLVL|PWD|OLDPWD|TERM|MYSLOT|AI_AGENT|(CLAUDE|T3CODE_|JT_|TD_|TESTDECK_).*)$/.test(n)).sort().map((n) => `${n}=${process.env[n]}`);

/** What npm and Prisma put beside each package.json: the real folder, npm's own list and the generated schema. */
function installed(top) {
  const out = [];
  for (const dir of ['.', ...fs.readdirSync(top, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)]) {
    if (!fs.existsSync(path.join(top, dir, 'package.json'))) continue;
    const modules = path.join(top, dir, 'node_modules');
    if (fs.existsSync(path.join(modules, '.own-prisma-client'))) return null; // links into the shared install: npm's list there is a copy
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
  if (/^(HEAD|main|master|(release|hotfix)\/.*)$/.test(git('rev-parse', '--abbrev-ref', 'HEAD').trim())) return '';
  if (git('status', '--porcelain').trim()) return '';
  const top = git('rev-parse', '--show-toplevel').trim();
  const packages = installed(top);
  return packages ? sha(JSON.stringify([norm(top), norm(process.cwd()), git('rev-parse', 'HEAD^{tree}').trim(), opts, process.version, environment(), packages])) : '';
}

// what makes a test depend on more than the content: a program, a server, the real database, git's own files, a home folder, a build
const STARTS = /child_process|worker_threads|node:cluster/;
const OUTSIDE = /createServer|\.listen\(|real-db|homedir\(|USERPROFILE|['"`/\\]\.git\b|['"`/\\](?:dist|\.next)\b/;
const IMPORT = /(?:\bfrom|\brequire\(|\bimport\(|\bimport)\s*['"](\.[^'"]+)['"]/g;
const ENDS = ['', '.ts', '.tsx', '.js', '.cjs', '.mjs', '.jsx', '/index.ts', '/index.tsx', '/index.js'];
const facts = new Map();
/** What the text of one file says: does it start programs or look outside, and which files does it import. */
function factsOf(file, tests) {
  if (!facts.has(file)) {
    const text = readable(file);
    const bad = text === null || STARTS.test(text) || (norm(file).startsWith(norm(tests) + path.sep) && OUTSIDE.test(text));
    const next = bad ? [] : [...text.matchAll(IMPORT)].map((m) => path.resolve(path.dirname(file), m[1]))
      .map((base) => ENDS.map((e) => base + e).find((f) => fs.existsSync(f) && fs.statSync(f).isFile())).filter(Boolean);
    facts.set(file, { bad, next });
  }
  return facts.get(file);
}
/** True when the test, or anything it imports from the repository, depends on more than the content. */
function outside(file, tests) {
  const seen = new Set([file]);
  for (const f of seen) {
    const { bad, next } = factsOf(f, tests);
    if (bad) return true;
    for (const n of next) if (!n.includes('node_modules')) seen.add(n);
  }
  return false;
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

/** The files of a jest result that may be noted. */
function passed(result, tests) {
  const { success, numFailedTestSuites = 0, snapshot = {}, testResults = [] } = result;
  if (snapshot.filesRemoved || (success === false && !numFailedTestSuites)) return [];
  const good = new Map((snapshot.uncheckedKeysByFile || []).map((s) => [norm(s.filePath), false]));
  for (const t of testResults) {
    const ok = t.status === 'passed' && t.assertionResults.length > 0 && t.assertionResults.every((a) => a.status === 'passed');
    good.set(norm(t.name), ok && good.get(norm(t.name)) !== false);
  }
  return [...new Set(testResults.map((t) => t.name))].filter((f) => good.get(norm(f)) && !/race/i.test(path.basename(f)) && !outside(f, tests));
}

const notes = () => fs.readdirSync(store()).filter((f) => /^[0-9a-f]{40}\.txt$/.test(f)).map((f) => path.join(store(), f));

/** Red files lose their notes, on this content and on every other. */
function red(result) {
  const all = result.testResults || [];
  const bad = all.filter((t) => t.status !== 'passed');
  const files = new Set((bad.length ? bad : all).map((t) => norm(t.name)));
  for (const p of files.size ? notes() : []) {
    const lines = (readable(p) || '').split('\n');
    const keep = lines.filter((l) => !files.has(l.split('\t')[1]));
    if (keep.length < lines.length) fs.writeFileSync(p, keep.join('\n'));
  }
}

function main([what, ...rest]) {
  if (what === 'key') { process.stdout.write(key(rest)); return; }
  fs.mkdirSync(store(), { recursive: true });
  if (what === 'red') red(JSON.parse(fs.readFileSync(rest[0], 'utf8')));
  if (what === 'off') fs.writeFileSync(path.join(store(), 'OFF'), `${new Date().toISOString()} ${rest.join(' ')}\n`);
  if (what === 'off' || what === 'drop') for (const p of notes()) fs.rmSync(p, { force: true });
  const [k, json, ...args] = rest;
  if (what !== 'store' || key(args) !== k) return; // something changed while the tests ran
  const files = passed(JSON.parse(fs.readFileSync(json, 'utf8')), process.cwd());
  if (files.length) fs.appendFileSync(path.join(store(), `${k}.txt`), files.map((f) => `${Date.now()}\t${norm(f)}\n`).join(''));
  for (const p of notes()) if (Date.now() - fs.statSync(p).mtimeMs > 2 * HOURS * 3600e3) fs.rmSync(p, { force: true });
}

if (require.main === module) { try { main(process.argv.slice(2)); } catch { /* no key and nothing noted: every file runs */ } }
module.exports = { norm, options, outside, passed, select, store };
