#!/usr/bin/env node
// red-proof.mjs: a new test counts as proof only when it fails on the code as it was before (issue #23, E14). check-receipt.sh
// runs it for slipway check and slipway land (machine or project key TEAM_RED_PROOF: block, the default, warn or off).
// From the worktree of the branch:
//   node ~/.claude/gate/red-proof.mjs [--base <ref>] [--body-file <file>] [--cache <folder>]
// It never writes in the worktree. In a folder of its own under TEAM_TMP_DIR/red-proof it makes a clone of the merge base of
// HEAD and origin/<TEAM_INTEGRATION_BRANCH>, with links to the worktree's node_modules folders, puts the PR's test files and
// their helpers on top and runs the test files the PR adds or changes with `slipway test`, so they queue like other runs.
// A test that is new (no test of the changed files had its name before) and green there fails. One that is red there counts
// only when it is green with the PR's code in the same copy: else the copy, not the change, may be why it is red.
// The PR body's "Test changes" section: "no behaviour change" on a line that names no test file skips the whole run; a line
// that names a test file and says "regression guard" or "no behaviour change" lets that file's green tests through.
// Only jest and vitest say which test failed: for everything else the last line says NOT PROVEN.
// Exit: 0 nothing fails, 1 a new test is green without the change, 2 wrong use or it broke. The last line starts
// "red-proof: PASS | FAIL | DECLARED | NOT PROVEN | NOTHING: ...".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bare, real } from './checks.mjs';
import { team } from './config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const slash = (p) => p.replace(/\\/g, '/');
const RUNNABLE = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\/.*\.[cm]?[jt]sx?$/;
// Test files of a kind no runner here names one by one.
const OTHER = /\.pw\.[cm]?[jt]sx?$|\.selftest\.[cm]?js$|(^|\/)test_[^/]*\.py$|_test\.(py|go|gd|rs)$|(^|\/)tests?\/.*\.(rs|py|gd)$/;
// What goes on top of the old code: the tests and what only they use.
const TEST_SIDE = /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|__fixtures__|fixtures|golden|testdata)\/|\.(test|spec|pw)\.[cm]?[jt]sx?$|\.snap$|(^|\/)(jest|vitest)[.-](config|setup|env)[^/]*$/;
const UNCHANGED = /\bno behaviou?r(al)? changes?\b|\bchanges no behaviou?r\b|\bbehaviou?r (is )?unchanged\b/i;
const GUARD = /\bregression guard\b/i;

const env = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
env.GIT_OPTIONAL_LOCKS = '0';
const gitIn = (cwd, args, input, more) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, env: { ...env, ...more }, input, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
const listed = (cwd, args) => gitIn(cwd, args).split('\0').filter(Boolean);

/** Removes a folder without ever going into a link: the links to the node_modules folders go, what they point at stays. */
function removeTree(p) {
  let s;
  try { s = fs.lstatSync(p); } catch { return; }
  if (s.isDirectory()) {
    for (const e of fs.readdirSync(p)) removeTree(path.join(p, e));
    fs.rmdirSync(p);
  } else {
    try { fs.unlinkSync(p); } catch (e) { if (!s.isSymbolicLink()) throw e; fs.rmdirSync(p); }
  }
}
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** A folder another process still stands in (Windows: a test run's last writer) is tried again for `tries` x 200 ms. */
function drop(p, tries) {
  for (let i = 0; ; i++) {
    try { return removeTree(p); } catch (e) {
      if (i >= tries) return console.error(`red-proof: could not remove ${p} yet (${e.code}); a later run does`);
      pause(200);
    }
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** The lines of the "Test changes" section, as diff-guard.mjs reads it, without the comments of a template. */
function testChanges(body) {
  const lines = body.replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const head = /^\s*(#+\s*)?\**test changes\**\s*:?/i;
  const at = lines.findIndex((l) => head.test(l));
  if (at < 0) return [];
  const out = [lines[at].replace(head, '')];
  for (const l of lines.slice(at + 1)) { if (/^\s*#/.test(l)) break; out.push(l); }
  return out.filter((l) => l.trim());
}

/** The paths the PR changes: { status: A|M|D|R, file, old }. */
function changes(top, base) {
  const f = listed(top, ['diff', '--name-status', '-z', '-M', base, 'HEAD']);
  const out = [];
  for (let i = 0; i < f.length;) {
    const status = f[i++][0];
    const old = status === 'R' || status === 'C' ? f[i++] : undefined;
    out.push({ status: status === 'T' ? 'M' : status, old, file: f[i++] });
  }
  return out;
}

/** The folders whose test files can be run by name, or why there is none. */
function runnerOf(top, files) {
  const jest = [...new Set(listed(top, ['ls-files', '-z', '--', '*jest.config.*']).map((f) => path.posix.dirname(f)))];
  if (jest.length) {
    const home = team('TEAM_RELATED_RUN_DIR', '.').replace(/^\.\/|\/$/g, '') || '.';
    // As slipway test: the nearest folder upwards with a jest config, else the only one or the project's run folder.
    const of = (file) => {
      for (let d = path.posix.dirname(file); ; d = path.posix.dirname(d)) { if (jest.includes(d)) return d; if (d === '.') break; }
      return jest.length === 1 ? jest[0] : jest.includes(home) ? home : null;
    };
    const lost = files.find((f) => of(f) === null);
    return lost ? { why: `no jest config says it runs ${lost}` } : { of };
  }
  const vitest = !team('TEAM_TEST_CMD') && !listed(top, ['ls-files', '-z', '--', '*Cargo.toml']).length
    && listed(top, ['ls-files', '-z', '--', 'package.json', '*/package.json']).some((f) => fs.existsSync(path.join(top, f)) && fs.readFileSync(path.join(top, f), 'utf8').includes('"vitest"'));
  return vitest ? { of: () => '.' } : { why: 'there is no jest config and no vitest, so no runner says which test failed' };
}

const moduleDirs = (top) => [...new Set(['.', ...listed(top, ['ls-files', '-z', '--', 'package.json', '*/package.json']).map((f) => path.posix.dirname(f))])]
  .filter((d) => fs.existsSync(path.join(top, d, 'node_modules')));

/** A package of this repository that node_modules links to would run the PR's code in the copy too: its path, or ''. */
function linkedCode(top, changed) {
  for (const d of moduleDirs(top)) {
    const nm = path.join(top, d, 'node_modules');
    const entries = fs.readdirSync(nm).flatMap((e) => (e.startsWith('@') ? fs.readdirSync(path.join(nm, e)).map((s) => `${e}/${s}`) : [e]));
    for (const e of entries) {
      const at = path.join(nm, e);
      if (!fs.lstatSync(at).isSymbolicLink()) continue;
      let to;
      try { to = slash(fs.realpathSync.native(at)).toLowerCase(); } catch { continue; }
      if (to.includes('/node_modules/')) continue;
      const hit = changed.find((f) => f.toLowerCase().split('/').slice(0, -1).some((_, i, parts) => to.endsWith(`/${parts.slice(0, i + 1).join('/')}`)));
      if (hit) return `${d === '.' ? '' : `${d}/`}node_modules/${e}`;
    }
  }
  return '';
}

/** A clone of the merge base that borrows the objects of this repository, with links to its node_modules folders. */
function makeCopy(top, dir, base) {
  const common = gitIn(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  const eol = spawnSync('git', ['config', '--get', 'core.autocrlf'], { cwd: top, env, encoding: 'utf8' }).stdout.trim();
  gitIn(top, ['clone', '--quiet', '--shared', '--no-checkout', '-c', 'core.longpaths=true', ...(eol ? ['-c', `core.autocrlf=${eol}`] : []), common, dir]);
  // The project is known by its origin (config.sh), so the copy names the same one.
  const origin = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: top, env, encoding: 'utf8' }).stdout.trim();
  if (origin) gitIn(dir, ['remote', 'set-url', 'origin', origin]);
  gitIn(dir, ['update-ref', '--no-deref', 'HEAD', base]);
  gitIn(dir, ['update-ref', `refs/remotes/origin/${team('TEAM_INTEGRATION_BRANCH') || 'main'}`, base]);
  gitIn(dir, ['read-tree', base]);
  gitIn(dir, ['checkout-index', '--all', '--force']);
  for (const d of moduleDirs(top)) {
    const to = path.join(dir, d, 'node_modules');
    if (fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(path.resolve(top, d, 'node_modules'), to, 'junction');
  }
}

/** Puts these paths of the PR's head into the copy, files and index alike; a path the head does not have is removed. */
function take(dir, head, list, filter) {
  const there = list.filter((c) => c.status !== 'D' && filter(c.file)).map((c) => c.file);
  const gone = list.flatMap((c) => (c.status === 'D' ? [c.file] : c.status === 'R' ? [c.old] : [])).filter(filter);
  for (const f of gone) fs.rmSync(path.join(dir, f), { force: true });
  if (there.length) {
    // From an index of its own: the copy's index keeps naming only what the copy holds, for tests that ask git.
    const more = { GIT_INDEX_FILE: path.join(dir, '.git', 'pr-index') };
    gitIn(dir, ['read-tree', head], '', more);
    gitIn(dir, ['checkout-index', '--force', '-z', '--stdin'], there.map((f) => `${f}\0`).join(''), more);
  }
  gitIn(dir, ['update-index', '--add', '--remove', '-z', '--stdin'], [...there, ...gone].map((f) => `${f}\0`).join(''));
}

/** Runs the files with slipway test in the copy: Map file -> { broken, tests: Map name -> passed|failed|skipped }. */
function run(dir, files, groups, more, said) {
  const suites = [];
  for (const folder of new Set(files.map(groups))) {
    const some = files.filter((f) => groups(f) === folder);
    const r = spawnSync('bash', [slash(path.join(here, 'slipway-test.sh')), ...some, ...more], { cwd: dir, env: {
      ...env, TESTDECK_NO_CACHE: '1', SLIPWAY_WHY_RUN: '1', JT_CACHE_DIR: slash(path.join(team('TEAM_TMP_DIR') || os.tmpdir(), 'jest-cache-red-proof')),
    }, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
    const out = bare(`${r.stdout}${r.stderr}`);
    said.push(out);
    for (const [, at] of out.matchAll(/full log (.+?)[\\/](?:jest|run)\.log/g)) {
      const folderOfRun = real(at);
      let names;
      try { names = fs.readdirSync(folderOfRun).filter((n) => n === 'result.json' || /^report-\d+\.json$/.test(n)); } catch { continue; }
      for (const n of names) suites.push(...(JSON.parse(fs.readFileSync(path.join(folderOfRun, n), 'utf8')).testResults ?? []));
    }
  }
  const seen = new Map();
  const rank = { skipped: 0, passed: 1, failed: 2 };
  for (const s of suites) {
    const name = slash(s.name).toLowerCase();
    const file = files.find((f) => name.endsWith(`/${f.toLowerCase()}`));
    if (!file) continue;
    const at = seen.get(file) ?? { broken: false, tests: new Map() };
    seen.set(file, at);
    if (s.status === 'failed' && !s.assertionResults?.length) at.broken = true;
    for (const a of s.assertionResults ?? []) {
      const status = a.status === 'passed' || a.status === 'failed' ? a.status : 'skipped';
      if (!at.tests.has(a.fullName) || rank[status] > rank[at.tests.get(a.fullName)]) at.tests.set(a.fullName, status);
    }
  }
  return seen;
}

/** What the runs say about each new test: { kind: green|proven|unproven, file, name, why }. */
function judge(dir, head, list, tests, groups) {
  const said = [];
  // The names the changed test files had before, so a test that was moved or renamed with its file is not new.
  const before = list.filter((c) => c.status !== 'A' && RUNNABLE.test(c.old ?? c.file)).map((c) => ({ now: c.file, then: c.old ?? c.file }));
  const names = before.length ? run(dir, before.map((b) => b.then).filter((f) => groups(f) !== null), groups, ['-t', '(?!)'], said) : new Map();
  const old = new Set([...names.values()].flatMap((s) => [...s.tests.keys()]));
  const unread = new Set(before.filter((b) => !names.has(b.then) || names.get(b.then).broken).map((b) => b.now));
  take(dir, head, list, (f) => TEST_SIDE.test(f) || RUNNABLE.test(f));
  const without = run(dir, tests, groups, [], said);
  const items = [];
  const open = new Map();   // file -> the new names that are red on the old code, or null when the file did not load
  for (const file of tests) {
    const s = without.get(file);
    if (!s) items.push({ kind: 'unproven', file, why: 'the runner did not run it' });
    else if (s.broken) open.set(file, null);
    else for (const [name, status] of s.tests) {
      if (old.has(name)) continue;
      if (status === 'failed') open.set(file, [...(open.get(file) ?? []), name]);
      else if (status === 'skipped') items.push({ kind: 'unproven', file, name, why: 'skipped on the code before the PR' });
      else if (unread.has(file)) items.push({ kind: 'unproven', file, name, why: 'green, and the old file does not load, so it may not be new' });
      else items.push({ kind: 'green', file, name });
    }
  }
  if (open.size) {
    take(dir, head, list, () => true);
    const after = run(dir, [...open.keys()], groups, [], said);
    for (const [file, red] of open) {
      const s = after.get(file);
      if (!s || s.broken) { items.push({ kind: 'unproven', file, why: 'it does not load with the PR\'s code either in the copy' }); continue; }
      for (const name of red ?? [...s.tests.keys()].filter((n) => !old.has(n))) {
        items.push(s.tests.get(name) === 'passed' ? { kind: 'proven', file, name } : { kind: 'unproven', file, name, why: 'not green with the PR\'s code either in the copy' });
      }
    }
  }
  return { items, again: open.size, output: said.join('') };
}

function end(label, text) {
  console.log(`red-proof: ${label}: ${text}`);
  return label === 'FAIL' ? 1 : 0;
}

function main(argv) {
  const started = Date.now();
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--base', '--body-file', '--cache'].includes(argv[i]) || argv[i + 1] === undefined) throw new Error('usage: red-proof.mjs [--base <ref>] [--body-file <file>] [--cache <folder>]');
    o[argv[i].slice(2)] = argv[i + 1];
  }
  const top = gitIn(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const base = gitIn(top, ['merge-base', o.base || `origin/${team('TEAM_INTEGRATION_BRANCH') || 'main'}`, 'HEAD']).trim();
  const list = changes(top, base);
  const present = list.filter((c) => c.status !== 'D');
  const tests = present.map((c) => c.file).filter((f) => RUNNABLE.test(f) && !/\.pw\./.test(f));
  const other = present.map((c) => c.file).filter((f) => !tests.includes(f) && OTHER.test(f));
  if (present.some((c) => c.file.endsWith('.rs') && !other.includes(c.file)) && /^\+.*#\[(\w+::)?test\]/m.test(gitIn(top, ['diff', base, 'HEAD', '--', '*.rs']))) other.push('the Rust tests');
  if (!tests.length && !other.length) return end('NOTHING', 'the PR adds or changes no test file');

  const section = testChanges(o['body-file'] ? fs.readFileSync(o['body-file'], 'utf8') : '');
  const names = (line, file) => line.includes(file) || line.includes(path.posix.basename(file));
  const whole = section.find((l) => UNCHANGED.test(l) && !tests.concat(other).some((f) => names(l, f)));
  if (whole) return end('DECLARED', `the PR body says under Test changes "${whole.trim().slice(0, 120)}", so ${tests.length + other.length} test file(s) not run`);
  const cannot = other.length ? `it cannot run ${other.slice(0, 3).join(', ')}${other.length > 3 ? ` and ${other.length - 3} more` : ''} (only jest and vitest say which test failed)` : '';
  if (!tests.length) return end('NOT PROVEN', cannot);
  const runner = runnerOf(top, tests);
  if (runner.why) return end('NOT PROVEN', `${tests.length} test file(s) not run: ${runner.why}`);
  const linked = linkedCode(top, list.map((c) => c.file).filter((f) => !TEST_SIDE.test(f)));
  if (linked) return end('NOT PROVEN', `${tests.length} test file(s) not run: ${linked} links to code the PR changes, so a copy would run the new code`);

  const keep = o.cache ? path.join(o.cache, `red-proof-${base}.json`) : '';
  let got;
  if (keep && fs.existsSync(keep)) got = { ...JSON.parse(fs.readFileSync(keep, 'utf8')), kept: true };
  else {
    const root = path.join(team('TEAM_TMP_DIR') || os.tmpdir(), 'red-proof');
    fs.mkdirSync(root, { recursive: true });
    // A killed run leaves its copy; the next one removes it.
    for (const e of fs.readdirSync(root)) if (!alive(Number(e.split('-')[0]))) drop(path.join(root, e), 10);
    const dir = fs.mkdtempSync(path.join(root, `${process.pid}-`));
    try {
      makeCopy(top, dir, base);
      got = judge(dir, gitIn(top, ['rev-parse', 'HEAD']).trim(), list, tests, runner.of);
    } finally { drop(dir, 50); }
    const added = present.filter((c) => c.status === 'A' && tests.includes(c.file)).length;
    got.ran = `ran ${tests.length} test file(s) (${added} added, ${tests.length - added} changed) against ${base.slice(0, 9)}${got.again ? `, ${got.again} again with the PR's code` : ''}, in ${Math.round((Date.now() - started) / 1000)} s`;
  }

  const { items } = got;
  const excused = (file) => section.some((l) => names(l, file) && (GUARD.test(l) || UNCHANGED.test(l)));
  const green = items.filter((i) => i.kind === 'green' && !excused(i.file));
  const named = items.filter((i) => i.kind === 'green' && excused(i.file));
  const unproven = items.filter((i) => i.kind === 'unproven');
  const proven = items.filter((i) => i.kind === 'proven').length;
  for (const i of green) console.log(`RED-PROOF ${i.file} > ${i.name}: green on the code before the PR too, so it proves nothing`);
  for (const i of named) console.log(`NAMED RED-PROOF ${i.file} > ${i.name}: green on the code before the PR, named under Test changes`);
  for (const i of unproven.slice(0, 10)) console.log(`UNPROVEN ${i.file}${i.name ? ` > ${i.name}` : ''}: ${i.why}`);
  // What the runs said, when there is no verdict to read instead.
  if (unproven.length && got.output) console.error(got.output.trimEnd().split('\n').slice(-12).join('\n'));
  if (green.length) console.log('red-proof: make each of these fail without the change, or say under "Test changes" in the PR body "<file>: regression guard, <reason>" or "no behaviour change"');
  if (keep && !unproven.length && !got.kept) fs.writeFileSync(keep, JSON.stringify({ items, ran: got.ran }));
  const tail = `${got.ran}${got.kept ? ' (kept from an earlier call on this head)' : ''}${cannot ? `; ${cannot}` : ''}`;
  if (green.length) return end('FAIL', `${green.length} new test(s) green without the change, ${proven} proven red; ${tail}`);
  if (unproven.length || cannot) return end('NOT PROVEN', `${proven} new test(s) red without the change, ${unproven.length} not proven; ${tail}`);
  if (proven) return end('PASS', `${proven} new test(s) red without the change${named.length ? `, ${named.length} green ones named under Test changes` : ''}; ${tail}`);
  if (named.length) return end('DECLARED', `${named.length} green test(s) named under Test changes; ${tail}`);
  return end('NOTHING', `no new test in the changed files; ${tail}`);
}

try { process.exitCode = main(process.argv.slice(2)); } catch (e) {
  console.error(`red-proof: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  process.exitCode = 2;
}
