#!/usr/bin/env node
// jt-projects.js: prints the names of the jest projects that own the test files of a jt.sh run, space-separated, so
// jt.sh can pass --selectProjects. Without a selection jest builds a file map for every project on each run: 11 s for
// a config with 86 projects against 0.8 s for one (measured 2026-11-25, owner answer: select them by default).
// usage: node jt-projects.js <list file or ''> <jest args...>   (run from the directory that owns the jest config)
// A positional argument that is no existing file is a path pattern (`meta/`): jest's own matcher picks its files from the
// folder on disk, so a new file that git does not know yet counts too. A picked file no project owns is left out, as jest
// does. Prints nothing, so jt.sh selects nothing, when: the config has no projects or cannot be read, a listed or given
// file has no owning project, an owning project has no name, or a pattern comes with a project that sets `roots`, an
// option this file does not know (its value could be read as a pattern) or a jest without that matcher.
// A project owns a file when its testMatch (jest's default when unset) or testRegex matches it; roots and ignore
// patterns only narrow that, so the selection is never smaller than the set of projects jest would run the file in.
// Self-check: node jt-projects.selftest.js
const fs = require('fs');
const path = require('path');

const VALUE_FLAGS = new Set(['--config', '-c', '--rootDir', '--selectProjects', '--projects', '--maxWorkers', '-w',
  '--testTimeout', '--reporters', '-t', '--testNamePattern', '--files-from', '--cacheDirectory', '--outputFile']);
// Options without a value. Only a run with a path pattern asks for them.
const PLAIN_FLAGS = new Set(['--json', '--runInBand', '-i', '--verbose', '--silent', '--ci', '--coverage', '--no-coverage',
  '--forceExit', '--detectOpenHandles', '--logHeapUsage', '--passWithNoTests', '--updateSnapshot', '-u', '--no-cache']);
const SKIP_DIRS = new Set(['node_modules', '.git']);
const DEFAULT_MATCH = ['**/__tests__/**/*.?([mc])[jt]s?(x)', '**/?(*.)+(spec|test).?([mc])[jt]s?(x)'];
const slash = (p) => p.replace(/\\/g, '/');

/** Every file below dir. */
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out); } else out.push(path.join(dir, e.name));
  }
  return out;
}

/** Names of the projects owning every file, or null when one has no named owner; a `found` file without an owner is left out. */
function owners(projects, rootDir, files, globMatcher, found = []) {
  const prepared = projects.map((p) => {
    const root = slash(p.rootDir || rootDir);
    const name = p.displayName && (typeof p.displayName === 'string' ? p.displayName : p.displayName.name);
    const fill = (s) => s.replace(/<rootDir>/g, root);
    const regexes = [].concat(p.testRegex || []).map((r) => new RegExp(r));
    const globs = regexes.length ? [] : (p.testMatch || DEFAULT_MATCH).map((g) => globMatcher(fill(g)));
    return { name, test: (f) => regexes.some((r) => r.test(f)) || globs.some((m) => m(f)) };
  });
  const picked = new Set();
  const given = new Set(files);
  for (const file of new Set([...files, ...found])) {
    const own = prepared.filter((p) => p.test(file));
    if (!own.length && !given.has(file)) continue;
    if (!own.length || own.some((p) => !p.name || /\s/.test(p.name))) return null;
    for (const p of own) picked.add(p.name);
  }
  return [...picked];
}

function main() {
  const [listFile, ...args] = process.argv.slice(2);
  const cwd = process.cwd();
  let config = 'jest.config.js';
  const files = [];
  const patterns = [];
  let unknown = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--config' || a === '-c') { config = args[++i]; continue; }
    if (a.startsWith('--config=')) { config = a.slice(9); continue; }
    if (VALUE_FLAGS.has(a)) { i++; continue; }
    if (a.startsWith('-')) {
      const name = a.split('=')[0];
      if (!PLAIN_FLAGS.has(name) && !(VALUE_FLAGS.has(name) && name !== a) && name !== '--filter') unknown = true;
      continue;
    }
    const abs = path.resolve(cwd, a);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) files.push(a); else patterns.push(a);
  }
  if (listFile) {
    for (const line of fs.readFileSync(listFile, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (t && !t.startsWith('#')) files.push(t);
    }
  }
  if (patterns.length && unknown) return;
  if (!(files.length || patterns.length) || !/\.(c?js|json)$/.test(config)) return;
  const cfgPath = path.resolve(cwd, config);
  const cfg = require(cfgPath);
  if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.projects) || !cfg.projects.length) return;
  if (cfg.projects.some((p) => typeof p !== 'object')) return;
  const picomatch = require(require.resolve('picomatch', { paths: [cwd] }));
  const rootDir = slash(cfg.rootDir ? path.resolve(path.dirname(cfgPath), cfg.rootDir) : path.dirname(cfgPath));
  const abs = files.map((f) => slash(path.resolve(cwd, f)));
  let found = [];
  if (patterns.length) {
    if (cfg.projects.some((p) => p.roots || (p.rootDir && slash(p.rootDir) !== rootDir))) return;
    const core = require.resolve('@jest/core', { paths: [require.resolve('jest', { paths: [cwd] })] });
    const { TestPathPatterns } = require(require.resolve('@jest/pattern', { paths: [core] }));
    const matcher = new TestPathPatterns(patterns).toExecutor({ rootDir: path.resolve(rootDir) });
    found = walk(path.resolve(rootDir)).filter((f) => matcher.isMatch(f)).map(slash);
  }
  const names = owners(cfg.projects, rootDir, abs, (g) => picomatch(g, { dot: true }), found);
  if (names && names.length) process.stdout.write(names.join(' ') + '\n');
}

if (require.main === module) { try { main(); } catch { /* no selection */ } }
module.exports = { owners };
