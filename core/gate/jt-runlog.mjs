#!/usr/bin/env node
// jt-runlog.mjs: the run log of jt.sh and the red-first check (learn R182: builders ran their E-line tests red only after
// the source change, and nobody saw it before the review).
//
//   node jt-runlog.mjs record <rc> <jt args...>   jt.sh calls it after each run: one JSON line in <git dir>/jt-runs.log
//                                                (time, HEAD, merge base, exit code, the test paths or patterns, and the
//                                                blob of every source file that differs from the merge base right then)
//   node jt-runlog.mjs stats [--days N]         where the minutes of the runs go (setup P4): from the "tm" field of every run
//                                                log of this repository's worktrees, per kind of run the count, the minutes
//                                                and the median/p90 seconds of total, slot wait, lane wait, jest start-up
//                                                (pre), suite span and jest wall time (run)
//   node jt-runlog.mjs check <test file>...     run in the PR's worktree: for each E-line test file, the last commit of
//                                                the branch that changed it and the source (non-test) files of that
//                                                commit; the file passes when a failing run (exit 1) of it was logged
//                                                while at least one of those source files was not yet as that commit has it.
// The base is JT_RUNLOG_BASE, else the merge base with origin/<TEAM_INTEGRATION_BRANCH> (default staging, as in config.sh).
// check prints one line per file and exits 1 when any file has no such run:
//   RED-FIRST  <file>: failing run at <time> before the source of <commit>
//   TEST-ONLY  <file>: its commit changes no source file (a regression guard or a test-only item), nothing to check
//   NO-COMMIT  <file>: the branch does not change it, nothing to check
//   NO-RED     <file>: no failing run of it before the source change of <commit> (<files>)   -> exit 1
// A test path is a file under a tests, test or __tests__ folder, or a name with .test., .spec. or .pw. in it.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const git = (args, input) => execFileSync('git', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] }).trim();
const tryGit = (args, input) => { try { return git(args, input); } catch { return null; } };
export const isTest = (f) => /(^|\/)(tests?|__tests__)\//.test(f) || /\.(test|spec|pw)\./.test(f);
const slash = (s) => String(s).replace(/\\/g, '/');

function base() {
  if (process.env.JT_RUNLOG_BASE) return tryGit(['merge-base', process.env.JT_RUNLOG_BASE, 'HEAD']) || process.env.JT_RUNLOG_BASE;
  return tryGit(['merge-base', `origin/${process.env.TEAM_INTEGRATION_BRANCH || 'staging'}`, 'HEAD']);
}
const blobAt = (rev, f) => tryGit(['rev-parse', '-q', '--verify', `${rev}:${f}`]) || 'deleted';

function record(rc, args) {
  const gitDir = tryGit(['rev-parse', '--absolute-git-dir']);
  const top = tryGit(['rev-parse', '--show-toplevel']);
  if (!gitDir || !top) return;
  const head = tryGit(['rev-parse', 'HEAD']) || '';
  const mb = base() || head;
  const pats = [];
  let skip = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (skip) { skip = false; continue; }
    if (a === '--files-from' || a.startsWith('--files-from=')) {
      const file = a === '--files-from' ? args[++i] : a.slice('--files-from='.length);
      try { pats.push(...fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))); } catch { /* jt.sh refused it */ }
      continue;
    }
    if (/^(--config|-c|--rootDir|--maxWorkers|-w|--testTimeout|--reporters|-t|--testNamePattern|--cacheDirectory|--outputFile|--shard|--seed|--selectProjects|--projects)$/.test(a)) { skip = true; continue; }
    if (!a.startsWith('-')) pats.push(slash(a));
  }
  const changed = new Set([
    ...(tryGit(['-C', top, 'diff', '--name-only', mb]) || '').split('\n'),
    ...(tryGit(['-C', top, 'ls-files', '--others', '--exclude-standard']) || '').split('\n'),
  ].map((s) => s.trim()).filter((f) => f && !isTest(f)));
  const files = [...changed].slice(0, 300);
  const src = {};
  const here = files.filter((f) => fs.existsSync(path.join(top, f)));
  const blobs = here.length ? (tryGit(['-C', top, 'hash-object', '--stdin-paths'], here.map((f) => path.join(top, f)).join('\n')) || '').split('\n') : [];
  for (const f of files) src[f] = 'deleted';
  here.forEach((f, i) => { src[f] = blobs[i] || ''; });
  const prefix = slash(tryGit(['rev-parse', '--show-prefix']) || '');
  // Timing (ms) from the side file of jt.sh (JT_TIMING_FILE), name=value lines; a name that repeats keeps the last value.
  const tm = {};
  try { for (const l of fs.readFileSync(process.env.JT_TIMING_FILE, 'utf8').split(/\r?\n/)) { const m = /^(\w+)=(.+)$/.exec(l); if (m) tm[m[1]] = /^-?\d+$/.test(m[2]) ? Number(m[2]) : m[2]; } } catch { /* no timing file */ }
  const rdb = args.includes('--rdb') ? { rdb: 1 } : {};
  const ff = args.findIndex((a) => a === '--files-from' || a.startsWith('--files-from='));
  const listName = ff < 0 ? '' : path.basename(args[ff] === '--files-from' ? args[ff + 1] || '' : args[ff].slice('--files-from='.length));
  fs.appendFileSync(path.join(gitDir, 'jt-runs.log'), JSON.stringify({ t: new Date().toISOString(), head, mb, rc: Number(rc), prefix, pats, src, ...rdb, ...(listName ? { list: listName } : {}), ...(Object.keys(tm).length ? { tm } : {}) }) + '\n');
}

function check(files) {
  const gitDir = tryGit(['rev-parse', '--absolute-git-dir']);
  const top = tryGit(['rev-parse', '--show-toplevel']);
  if (!gitDir || !top) { console.log('jt-runlog: not inside a git worktree'); return 2; }
  const runs = (() => { try { return fs.readFileSync(path.join(gitDir, 'jt-runs.log'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } })();
  const b = base();
  let bad = 0;
  for (const arg of files) {
    const f = slash(path.relative(top, path.resolve(arg)));
    const c = tryGit(['log', '-1', '--format=%H', b ? `${b}..HEAD` : 'HEAD', '--', f]);
    if (!c) { console.log(`NO-COMMIT  ${f}: the branch does not change it, nothing to check`); continue; }
    const srcFiles = (tryGit(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', c]) || '').split('\n').filter((s) => s && !isTest(s));
    if (!srcFiles.length) { console.log(`TEST-ONLY  ${f}: its commit changes no source file (a regression guard or a test-only item), nothing to check`); continue; }
    const want = Object.fromEntries(srcFiles.map((s) => [s, blobAt(c, s)]));
    const hit = runs.filter((r) => r.rc === 1 && (r.pats || []).some((p) => {
      const rel = slash(path.posix.join(r.prefix || '', p));
      return f.includes(p) || f.includes(rel) || slash(path.resolve(top, r.prefix || '', p)).toLowerCase() === slash(path.resolve(top, f)).toLowerCase();
    }) && srcFiles.some((s) => (s in (r.src || {}) ? r.src[s] : blobAt(r.mb || r.head, s)) !== want[s])).pop();
    if (hit) console.log(`RED-FIRST  ${f}: failing run at ${hit.t} before the source of ${c.slice(0, 9)}`);
    else { console.log(`NO-RED     ${f}: no failing run of it before the source change of ${c.slice(0, 9)} (${srcFiles.slice(0, 5).join(', ')})`); bad = 1; }
  }
  return bad;
}

// stats: the run logs of every worktree (<common git dir>/jt-runs.log and worktrees/*/jt-runs.log), runs with a "tm" field.
function stats(days) {
  const common = tryGit(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common) { console.log('jt-runlog: not inside a git worktree'); return 2; }
  const files = [path.join(common, 'jt-runs.log')];
  try { for (const d of fs.readdirSync(path.join(common, 'worktrees'))) files.push(path.join(common, 'worktrees', d, 'jt-runs.log')); } catch { /* no linked worktrees */ }
  const since = days ? Date.now() - days * 86400000 : 0;
  const runs = [];
  for (const f of files) {
    let txt = '';
    try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const l of txt.split('\n')) { try { const r = JSON.parse(l); if (r.tm && Date.parse(r.t) >= since) runs.push(r); } catch { /* not a run line */ } }
  }
  if (!runs.length) { console.log('jt-runlog stats: no run with timing yet (a run through jt.sh of setup P4 or later logs it)'); return 0; }
  const n = (r) => (r.pats || []).length;
  const kind = (r) => `${r.rdb ? 'rdb' : 'cheap'} ${r.list ? `list:${r.list}` : n(r) <= 3 ? '1-3 files' : n(r) <= 30 ? '4-30 files' : '31+ files'}`;
  const groups = {};
  for (const r of runs) (groups[kind(r)] ||= []).push(r);
  const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  const keys = ['total', 'slot', 'lane', 'pre', 'span', 'run'];
  console.log(`runs with timing: ${runs.length}; seconds as median/p90 per kind; sum = minutes of total`);
  console.log(`${'kind'.padEnd(40)}${'runs'.padStart(5)}${'sum'.padStart(6)}${keys.map((k) => k.padStart(10)).join('')}`);
  for (const [k, g] of Object.entries(groups).sort((a, b) => b[1].length - a[1].length)) {
    const cell = (key) => { const v = g.map((r) => r.tm[key]).filter((x) => typeof x === 'number'); return (v.length ? `${Math.round(pct(v, 0.5) / 1000)}/${Math.round(pct(v, 0.9) / 1000)}` : '-').padStart(10); };
    const sum = Math.round(g.reduce((s, r) => s + (r.tm.total || 0), 0) / 60000);
    console.log(`${k.padEnd(40)}${String(g.length).padStart(5)}${String(sum).padStart(6)}${keys.map(cell).join('')}`);
  }
  console.log(`cache hits or joined runs: ${runs.filter((r) => r.tm.cache).length} of ${runs.length}`);
  return 0;
}

if (path.basename(process.argv[1] || '') === 'jt-runlog.mjs') {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === 'record') { try { record(rest[0], rest.slice(1)); } catch { /* a log that cannot be written never fails a run */ } process.exit(0); }
  if (mode === 'check' && rest.length) process.exit(check(rest));
  if (mode === 'stats') process.exit(stats(rest[0] === '--days' ? Number(rest[1]) || 0 : 0));
  console.error('usage: jt-runlog.mjs record <rc> <jt args...> | check <test file>... | stats [--days N]');
  process.exit(2);
}
