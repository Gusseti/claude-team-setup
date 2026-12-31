#!/usr/bin/env node
// red-proof.mjs: a new test counts as proof only when it fails on the code as it was before (issue #23, E14). check-receipt.sh
// runs it for slipway check and slipway land (machine or project key TEAM_RED_PROOF: block, the default, warn or off).
// From the worktree of the branch:
//   node ~/.claude/gate/red-proof.mjs [--base <ref>] [--body-file <file>] [--cache <folder>]
// It never writes in the worktree. In a folder of its own under TEAM_TMP_DIR/red-proof it makes a clone of the merge base of
// HEAD and origin/<TEAM_INTEGRATION_BRANCH>, puts the PR's test files and their helpers on top and runs the test files the PR
// adds or changes with 'slipway test', so they queue like other runs. A node_modules folder of the copy is its own, with a link
// per package of the worktree's: what a runner writes beside them (.vite, .cache) stays in the copy. One that holds tracked
// files is not linked at all.
// A test that is new (its file had no test of its name before, and none moved in from a file that lost it) and green there
// fails. One that is red there counts only when it is green with the PR's code in the same copy: else the copy, not the
// change, may be why it is red. Where the PR changes no product code (only test files, what they use, documents and
// pictures), a green one is run once more with the helper code the PR changes as it was: red there and green with the PR's
// code is proven. It is "not proven", not a failure, when a helper or data file the PR changes, or the installed packages (a
// dependency list or lock file it changes), may be why it is green.
// The PR body's "Test changes" section: "no behaviour change" on a line that names no test file skips the whole run; a line
// that names a test file (its whole path, or its bare name when only one has it) and says "regression guard" or "no behaviour
// change" lets that file's green tests through.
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
const CODE = 'py|rb|java|kt|kts|cs|swift|php|rs|go|gd|sh|bash|ps1|c|cc|cpp|ex|exs|dart|scala|clj|lua|pl|zig|fs|m|mm|groovy|r|jl|hs|erl|ml|nim';
const OTHER = new RegExp(['\\.(pw|cy)\\.[cm]?[jt]sx?$', '\\.selftest\\.[cm]?js$', '\\.bats$', '(^|/)test_[^/]*\\.py$', '_spec\\.rb$',
  '_test\\.(' + CODE + '|[cm]?[jt]sx?)$', '(Test|Tests)\\.(java|kt|cs|swift|php)$'].join('|'));
// Any code file in a test folder, but for what is only used by tests. A JavaScript one there is a helper where jest or vitest
// tests are in the PR too.
const IN_TESTS = new RegExp('(^|/)(tests?|spec|[^/]+\\.Tests?)/.*\\.(' + CODE + ')$');
const IN_TESTS_JS = /(^|\/)(tests?|spec)\/.*\.[cm]?[jt]sx?$/;
const DATA = /(^|\/)(fixtures|__fixtures__|__mocks__|golden|testdata|node_modules)\//;
const HELPER = /(^|\/)(support|helpers?)\/|(^|\/)(jest|vitest)[.-](config|setup|env)[^/]*$/;
// What goes on top of the old code: the tests and what only they use.
const TEST_SIDE = /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|__fixtures__|fixtures|golden|testdata)\/|\.(test|spec|pw)\.[cm]?[jt]sx?$|\.snap$|(^|\/)(jest|vitest)[.-](config|setup|env)[^/]*$/;
// What no test runs: a change of one is no change of the product code.
const PROSE = /\.(md|markdown|rst|adoc|png|jpe?g|gif|webp|ico|pdf)$|(^|\/)(LICENSE|CODEOWNERS|\.gitignore|\.gitattributes|\.editorconfig)$/;
const SOURCE = new RegExp('\\.(' + CODE + '|[cm]?[jt]sx?)$');
const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;
const DEPENDENCIES = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides', 'resolutions', 'pnpm'];
// What runners and build tools write in node_modules.
const CACHES = new Set(['.vite', '.vite-temp', '.vitest', '.cache']);
// A copy folder of this script, and the file that says it is one.
const MINE = /^(\d+)-[A-Za-z0-9]{6}$/;
const MARK = 'made-by-red-proof';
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
/** The copy goes first: the mark stays while anything of it is left, so a later run knows the folder. */
function discard(dir, tries) {
  drop(path.join(dir, 'copy'), tries);
  if (!fs.existsSync(path.join(dir, 'copy'))) drop(dir, tries);
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** The lines of the "Test changes" section, as diff-guard.mjs reads it, without the comments of a template. */
function testChanges(body) {
  const lines = body.replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const head = /^\s*(#+\s*)?\**test changes\**\s*(:|$)|^\s*#+\s*\**test changes\b/i;
  const at = lines.findIndex((l) => head.test(l));
  if (at < 0) return [];
  const out = [lines[at].replace(head, '')];
  for (const l of lines.slice(at + 1)) { if (/^\s*#/.test(l)) break; out.push(l); }
  const joined = [];
  let bullet = false;
  for (const l of out.filter((x) => x.trim())) {
    if (bullet && /^\s+(?![-*+]\s|\d+\.\s)/.test(l)) joined[joined.length - 1] += ` ${l.trim()}`;
    else { joined.push(l); bullet = /^\s*([-*+]|\d+\.)\s/.test(l); }
  }
  return joined;
}

/** Whether the line has this path or name as a whole one: no path character directly before or after it. */
function mentions(line, text) {
  const exact = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_/-])(?<![\\p{L}\\p{N}_]\\.)(?:\\./)?${exact}(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}_])`, 'u').test(slash(line));
}
/** The words of a line that may be file names. */
const words = (line) => slash(line).split(/[\s`'"(),;:<>|*]+/).map((w) => w.replace(/^[[{_]+|[\]}_.!?]+$/g, ''));

class NotProven extends Error {}
/** A step that makes the copy: where it cannot be made, nothing is proven. */
function copying(step) {
  try { return step(); } catch (e) {
    if (e instanceof NotProven) throw e;
    throw new NotProven(`the copy of the old code could not be made: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }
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

const norm = (p) => (process.platform === 'win32' ? slash(p).toLowerCase() : slash(p)).replace(/\/$/, '');
const realOf = (p) => norm(fs.realpathSync.native(p));

/** A link in node_modules to this repository, or to a folder of it the PR changes, would run the PR's code: its path, or ''. */
function linkedCode(top, changed) {
  // The worktree, and the main checkout that a shared install lies in.
  const roots = [top, path.dirname(gitIn(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim())].map(realOf);
  const files = roots.flatMap((r) => changed.map((f) => norm(r + '/' + f)));
  for (const d of moduleDirs(top)) {
    const nm = path.join(top, d, 'node_modules');
    const mine = realOf(nm);
    const entries = fs.readdirSync(nm).flatMap((e) => (e.startsWith('@') ? fs.readdirSync(path.join(nm, e)).map((n) => e + '/' + n) : [e]));
    for (const e of entries) {
      const at = path.join(nm, e);
      let to;
      try { to = realOf(at); } catch { continue; }
      if (to === norm(mine + '/' + e)) continue;   // not a link
      if (roots.includes(to) || files.some((f) => f === to || f.startsWith(to + '/'))) return (d === '.' ? '' : d + '/') + 'node_modules/' + e;
    }
  }
  return '';
}

/** The first part of this path that is a link inside the copy, the last one only when it leads to a folder; or ''. */
function linkIn(dir, file) {
  const parts = file.split('/');
  let at = dir;
  for (let i = 0; i < parts.length; i++) {
    at = path.join(at, parts[i]);
    let s;
    try { s = fs.lstatSync(at); } catch { return ''; }
    if (!s.isSymbolicLink()) continue;
    if (i < parts.length - 1 || fs.statSync(at, { throwIfNoEntry: false })?.isDirectory()) return parts.slice(0, i + 1).join('/');
  }
  return '';
}

/** The copy gets a node_modules folder of its own with a link to each package: a cache written beside them stays here. */
function linkModules(top, dir, base, d) {
  const rel = d === '.' ? 'node_modules' : d + '/node_modules';
  // Tracked files belong to the code: git writes them, and a link would let it write in the worktree.
  if ([['ls-files'], ['ls-tree', '-r', '--name-only', base], ['ls-tree', '-r', '--name-only', 'HEAD']].some((a) => listed(top, [...a, '-z', '--', rel]).length)) return;
  const from = path.resolve(top, rel);
  const to = path.join(dir, rel);
  if (linkIn(dir, rel + '/x') || fs.existsSync(to)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from)) {
    if (CACHES.has(e)) continue;
    const s = fs.statSync(path.join(from, e), { throwIfNoEntry: false });
    if (s?.isDirectory()) fs.symlinkSync(path.join(from, e), path.join(to, e), 'junction');
    else if (s) fs.copyFileSync(path.join(from, e), path.join(to, e));
  }
}

/** A clone of the merge base that borrows the objects of this repository, with links to the installed packages. */
function makeCopy(top, dir, base) {
  const common = gitIn(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  const eol = spawnSync('git', ['config', '--get', 'core.autocrlf'], { cwd: top, env, encoding: 'utf8' }).stdout.trim();
  gitIn(top, ['clone', '--quiet', '--shared', '--no-checkout', '-c', 'core.longpaths=true', ...(eol ? ['-c', 'core.autocrlf=' + eol] : []), common, dir]);
  // The project is known by its origin (config.sh), so the copy names the same one.
  const origin = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: top, env, encoding: 'utf8' }).stdout.trim();
  if (origin) gitIn(dir, ['remote', 'set-url', 'origin', origin]);
  gitIn(dir, ['update-ref', '--no-deref', 'HEAD', base]);
  gitIn(dir, ['update-ref', 'refs/remotes/origin/' + (team('TEAM_INTEGRATION_BRANCH') || 'main'), base]);
  gitIn(dir, ['read-tree', base]);
  gitIn(dir, ['checkout-index', '--all', '--force']);
  for (const d of moduleDirs(top)) linkModules(top, dir, base, d);
}

/** Puts these paths of a commit into the copy, files and index alike; a path marked deleted is removed. */
function take(dir, from, list, filter) {
  return copying(() => put(dir, from, list, filter));
}
function put(dir, from, list, filter) {
  const there = list.filter((c) => c.status !== 'D' && filter(c.file)).map((c) => c.file);
  const gone = list.flatMap((c) => (c.status === 'D' ? [c.file] : c.status === 'R' ? [c.old] : [])).filter(filter);
  const refuse = (files) => {
    for (const f of files) {
      const link = linkIn(dir, f);
      if (link) throw new NotProven(f + ' lies behind the link ' + link + ' in the copy, so it is not written');
    }
  };
  const nul = (files) => files.map((f) => f + '\0').join('');
  refuse(gone);
  for (const f of gone) {
    fs.rmSync(path.join(dir, f), { force: true });
    // A folder that is empty now may become a file.
    for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) { try { fs.rmdirSync(path.join(dir, d)); } catch { break; } }
  }
  // Removed before added: a name can be a folder on one side and a file on the other.
  if (gone.length) gitIn(dir, ['update-index', '--force-remove', '-z', '--stdin'], nul(gone));
  if (!there.length) return;
  refuse(there);
  // From an index of its own: the copy's index keeps naming only what the copy holds, for tests that ask git.
  const more = { GIT_INDEX_FILE: path.join(dir, '.git', 'pr-index') };
  gitIn(dir, ['read-tree', from], '', more);
  gitIn(dir, ['checkout-index', '--force', '-z', '--stdin'], nul(there), more);
  gitIn(dir, ['update-index', '--add', '--replace', '-z', '--stdin'], nul(there));
}

/** The changes that put these paths back as they were. */
const undone = (list) => list.flatMap((c) => (c.status === 'R' ? [{ status: 'M', file: c.old }, { status: 'D', file: c.file }] : [{ status: c.status === 'D' ? 'M' : c.status, file: c.file }]));

/** The first dependency list or lock file the PR changes, or ''. */
function depsChanged(top, base, list) {
  const read = (rev, f) => {
    try { const p = JSON.parse(gitIn(top, ['show', rev + ':' + f])); return JSON.stringify(DEPENDENCIES.map((k) => p[k] ?? null)); }
    catch { return JSON.stringify(DEPENDENCIES.map(() => null)); }
  };
  return list.flatMap((c) => [c.file, c.old ?? c.file]).find((f) => !TEST_SIDE.test(f) && !/(^|\/)node_modules\//.test(f)
    && (LOCK.test(f) || (path.posix.basename(f) === 'package.json' && read(base, f) !== read('HEAD', f)))) ?? '';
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
  const root = realOf(dir);
  for (const s of suites) {
    let name;
    try { name = realOf(s.name); } catch { name = norm(s.name); }
    const file = files.find((f) => name === `${root}/${norm(f)}`);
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

/** What the runs say about each new test: { kind: green|proven|unproven, file, name, why }; a green one with a why is in doubt. */
function judge(top, dir, head, base, list, tests, groups) {
  const said = [];
  // The test files the PR changes, under the name they had and the one they have (null: deleted).
  const before = list.filter((c) => c.status !== 'A' && RUNNABLE.test(c.old ?? c.file)).map((c) => ({ now: c.status === 'D' ? null : c.file, then: c.old ?? c.file }));
  const names = before.length ? run(dir, before.map((b) => b.then).filter((f) => groups(f) !== null), groups, ['-t', '(?!)'], said) : new Map();
  const had = (b) => names.get(b.then)?.tests ?? new Map();
  const unread = new Set(before.filter((b) => !names.has(b.then) || names.get(b.then).broken).map((b) => b.now));
  // What the PR changes of what tests use, without adding it.
  const helpers = list.filter((c) => c.status !== 'A' && [c.file, c.old ?? c.file].some((f) => TEST_SIDE.test(f) && !RUNNABLE.test(f)));
  const deps = depsChanged(top, base, list);
  take(dir, head, list, (f) => TEST_SIDE.test(f) || RUNNABLE.test(f));
  const without = run(dir, tests, groups, [], said);
  const items = [];
  const open = new Map();   // file -> the names that are red on the old code, or null when the file did not load
  const red = (file, name) => open.set(file, [...(open.get(file) ?? []), name]);
  let green = [];
  // Old in its own file, or in the one it was renamed from.
  const own = (file, name) => before.some((b) => b.now === file && had(b).has(name));
  for (const file of tests) {
    const s = without.get(file);
    if (!s) items.push({ kind: 'unproven', file, why: 'the runner did not run it' });
    else if (s.broken) open.set(file, null);
    else for (const [name, status] of s.tests) {
      if (own(file, name)) continue;
      if (status === 'failed') red(file, name);
      else if (status === 'skipped') items.push({ kind: 'unproven', file, name, why: 'skipped on the code before the PR' });
      else green.push({ kind: 'green', file, name });
    }
  }
  // A helper is what the PR changes only where no product code changes: a new function or key is missing from the old file
  // whatever the change does. Old data is no proof at all, so only helper code is put back.
  const product = list.flatMap((c) => [c.file, c.old ?? c.file]).some((f) => !TEST_SIDE.test(f) && !RUNNABLE.test(f) && !PROSE.test(f));
  const code = product ? [] : helpers.filter((c) => SOURCE.test(c.old ?? c.file));
  if (green.length && code.length) {
    take(dir, base, undone(code), () => true);
    const old = run(dir, [...new Set(green.map((g) => g.file))], groups, [], said);
    green = green.filter((g) => {
      if (old.get(g.file)?.tests.get(g.name) !== 'failed') return true;
      red(g.file, g.name);
      return false;
    });
  }
  if (helpers.length) {
    const why = 'green on the code before the PR, and ' + (helpers[0].old ?? helpers[0].file) + ' changes too, so that file may be why';
    green = green.map((g) => ({ ...g, why }));
  }
  const doubt = (g) => g.why ?? (deps ? 'green on the code before the PR, but the installed packages are those of the PR (' + deps + ' changes)'
    : unread.has(g.file) ? 'green, and the old file does not load, so it may not be new' : undefined);
  items.push(...green.map((g) => ({ ...g, why: doubt(g) })));
  let after = new Map();
  if (open.size) {
    take(dir, head, list, () => true);
    after = run(dir, [...open.keys()], groups, [], said);
    for (const [file, failed] of open) {
      const s = after.get(file);
      if (!s || s.broken) { items.push({ kind: 'unproven', file, why: 'it does not load with the PR\'s code either in the copy' }); continue; }
      for (const name of failed ?? [...s.tests.keys()].filter((n) => !own(file, n))) {
        items.push(s.tests.get(name) === 'passed' ? { kind: 'proven', file, name } : { kind: 'unproven', file, name, why: 'not green with the PR\'s code either in the copy' });
      }
    }
  }
  // Moved in from another file, which no longer has it.
  const atHead = (file) => [without.get(file), after.get(file)].find((s) => s && !s.broken)?.tests;
  const moved = (i) => i.name !== undefined && before.some((b) => b.now !== i.file && had(b).has(i.name)
    && (b.now === null || !RUNNABLE.test(b.now) || atHead(b.now)?.has(i.name) === false));
  return { items: items.filter((i) => !moved(i)), again: open.size, output: said.join('') };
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
  const pattern = team('TEAM_TEST_FILE_RE');
  const project = pattern ? new RegExp(pattern) : null;
  const isTest = (f) => RUNNABLE.test(f) || OTHER.test(f) || !!project?.test(f) || (!DATA.test(f) && IN_TESTS.test(f));
  const other = present.map((c) => c.file).filter((f) => !tests.includes(f)
    && (isTest(f) || (!tests.length && !DATA.test(f) && !HELPER.test(f) && IN_TESTS_JS.test(f))));
  if (present.some((c) => c.file.endsWith('.rs') && !other.includes(c.file)) && /^\+.*#\[(\w+::)?test\]/m.test(gitIn(top, ['diff', base, 'HEAD', '--', '*.rs']))) other.push('the Rust tests');
  if (!tests.length && !other.length) return end('NOTHING', 'the PR adds or changes no test file');

  const section = testChanges(o['body-file'] ? fs.readFileSync(o['body-file'], 'utf8') : '');
  // Every test file of the diff, the deleted ones too: a bare name stands for one of them only.
  const all = [...new Set(list.map((c) => c.file).concat(other).filter((f) => tests.includes(f) || other.includes(f) || isTest(f)))];
  const names = (line, file) => mentions(line, file)
    || (mentions(line, path.posix.basename(file)) && all.filter((f) => path.posix.basename(f) === path.posix.basename(file)).length === 1);
  // A line that names any test file, also one that is gone, speaks of that file and not of the PR.
  const sides = list.flatMap((c) => [c.file, c.old ?? c.file]).filter((f) => isTest(f) || TEST_SIDE.test(f)).concat(other);
  // A bare name without a dot is a word like any other.
  const ofAFile = (line) => sides.some((f) => mentions(line, f) || (path.posix.basename(f).includes('.') && mentions(line, path.posix.basename(f))))
    || words(line).some(isTest);
  const whole = section.find((l) => UNCHANGED.test(l) && !ofAFile(l));
  if (whole) return end('DECLARED', 'the PR body says under Test changes "' + whole.trim().slice(0, 120) + '", so ' + (tests.length + other.length) + ' test file(s) not run');
  const cannot = other.length ? `it cannot run ${other.slice(0, 3).join(', ')}${other.length > 3 ? ` and ${other.length - 3} more` : ''} (only jest and vitest say which test failed)` : '';
  if (!tests.length) return end('NOT PROVEN', cannot);
  const runner = runnerOf(top, tests);
  if (runner.why) return end('NOT PROVEN', `${tests.length} test file(s) not run: ${runner.why}`);
  const linked = linkedCode(top, list.flatMap((c) => [c.file, c.old ?? c.file]).filter((f) => !TEST_SIDE.test(f)));
  if (linked) return end('NOT PROVEN', `${tests.length} test file(s) not run: ${linked} links to code the PR changes, so a copy would run the new code`);

  const keep = o.cache ? path.join(o.cache, `red-proof-${base}.json`) : '';
  let got;
  if (keep && fs.existsSync(keep)) got = { ...JSON.parse(fs.readFileSync(keep, 'utf8')), kept: true };
  else {
    const root = path.join(team('TEAM_TMP_DIR') || os.tmpdir(), 'red-proof');
    fs.mkdirSync(root, { recursive: true });
    // A killed run leaves its copy; a later one removes it. Only what this script made: the folder may hold other things.
    for (const e of fs.readdirSync(root)) {
      const at = path.join(root, e);
      const made = MINE.exec(e);
      if (made && !alive(Number(made[1])) && fs.lstatSync(at, { throwIfNoEntry: false })?.isDirectory() && fs.existsSync(path.join(at, MARK))) discard(at, 10);
    }
    const dir = fs.mkdtempSync(path.join(root, process.pid + '-'));
    try {
      fs.writeFileSync(path.join(dir, MARK), '');
      const copy = path.join(dir, 'copy');
      copying(() => makeCopy(top, copy, base));
      got = judge(top, copy, gitIn(top, ['rev-parse', 'HEAD']).trim(), base, list, tests, runner.of);
    } catch (e) {
      if (!(e instanceof NotProven)) throw e;
      return end('NOT PROVEN', tests.length + ' test file(s) not run: ' + e.message);
    } finally { discard(dir, 50); }
    const added = present.filter((c) => c.status === 'A' && tests.includes(c.file)).length;
    got.ran = `ran ${tests.length} test file(s) (${added} added, ${tests.length - added} changed) against ${base.slice(0, 9)}${got.again ? `, ${got.again} again with the PR's code` : ''}, in ${Math.round((Date.now() - started) / 1000)} s`;
  }

  const { items } = got;
  const excused = (file) => section.some((l) => names(l, file) && (GUARD.test(l) || UNCHANGED.test(l)));
  const green = items.filter((i) => i.kind === 'green' && !i.why && !excused(i.file));
  const named = items.filter((i) => i.kind === 'green' && excused(i.file));
  const unproven = items.filter((i) => i.kind === 'unproven' || (i.kind === 'green' && i.why && !excused(i.file)));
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
