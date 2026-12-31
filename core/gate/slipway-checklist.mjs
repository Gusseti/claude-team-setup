#!/usr/bin/env node
// slipway checklist   writes .claude/team/checks.json from the lint, types, tests and build this repository has
//
// /orchestrate runs it before the first change. A list that is already there stays as it is. It reads the package.json,
// Cargo.toml and Python settings files up to two folders deep and runs none of what it finds. TEAM_TEST_CMD, where the
// project names one, is the test check; where the check runs the related tests by itself (TEAM_RELATED_TESTS_CMD), the list
// gets no test check. A command that rewrites files or never ends is left out and named.
// Exit: 0 written, already there or nothing to run; 1 a file it has to read is broken, nothing written; 2 wrong use.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { teamConfig } from './config.mjs';

const LIST = '.claude/team/checks.json';
const KINDS = ['lint', 'types', 'tests', 'build'];
const SKIPPED = /(^|\/)(vendor|third_party|node_modules|dist|build|generated|fixtures|__fixtures__|examples?|testdata)(\/|$)/;
const MARKS = /^(package\.json|Cargo\.toml|pyproject\.toml|pytest\.ini|ruff\.toml|\.ruff\.toml|mypy\.ini)$/;
const SCRIPTS = { lint: ['lint:check', 'lint:ci', 'lint'], types: ['typecheck', 'type-check', 'check-types', 'check:types', 'types:check', 'tsc'], tests: ['test:ci', 'test'], build: ['build'] };

const stop = (code, message) => { console.error(`slipway checklist: ${message}`); process.exit(code); };
const args = process.argv.slice(2);
if (args.length) {
  const own = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1);
  console.log(own.slice(0, own.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(/^(-h|--help)$/.test(args[0]) ? 0 : 2);
}
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
let top = '';
try { top = git('rev-parse', '--show-toplevel').trim(); } catch { stop(2, 'not inside a git worktree'); }
if (fs.existsSync(path.join(top, LIST))) {
  console.log(`slipway checklist: ${LIST} is there already; nothing written`);
  process.exit(0);
}

const files = new Set(git('-C', top, '-c', 'core.quotePath=false', 'ls-files', '-co', '--exclude-standard').split('\n').filter((f) => f && fs.existsSync(path.join(top, f))));
const at = (dir, name) => (dir ? `${dir}/${name}` : name);
const has = (dir, name) => files.has(at(dir, name));
const read = (dir, name) => (has(dir, name) ? fs.readFileSync(path.join(top, dir, name), 'utf8') : '');
const up = (dir) => { const all = []; while (dir) { dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : ''; all.push(dir); } return all; };
const manifest = (dir) => {
  try { return JSON.parse(read(dir, 'package.json').replace(/^\uFEFF/, '')); } catch (e) { return stop(1, `${at(dir, 'package.json')} is not JSON (${e.message}); nothing written`); }
};

const found = [], left = [];
const add = (dir, kind, command) => found.push({ dir, kind, command });
const label = (dir, kind) => (dir ? `${dir} ${kind}` : kind);

function node(dir, rootHas) {
  const pkg = manifest(dir);
  const scripts = pkg.scripts ?? {};
  const locked = (name) => [dir, ...up(dir)].some((d) => has(d, name));
  const pm = locked('pnpm-lock.yaml') ? 'pnpm' : locked('yarn.lock') ? 'yarn' : locked('bun.lock') || locked('bun.lockb') ? 'bun' : 'npm';
  for (const kind of KINDS) {
    if (dir && rootHas.has(kind)) continue;
    const name = SCRIPTS[kind].find((n) => typeof scripts[n] === 'string' && !/no test specified/.test(scripts[n]));
    if (name && /(^|\s)--(fix|write)(\s|=|$)/.test(scripts[name])) left.push(`${label(dir, kind)} rewrites files (script "${name}")`);
    else if (name && /(^|\s)--watch(All)?(=true)?(\s|$)/.test(scripts[name])) left.push(`${label(dir, kind)} watch for changes and never end (script "${name}")`);
    else if (name) add(dir, kind, `${pm} run ${name}`);
    else if (kind === 'types' && has(dir, 'tsconfig.json') && (pkg.dependencies?.typescript || pkg.devDependencies?.typescript)) {
      if (/"references"\s*:/.test(read(dir, 'tsconfig.json'))) left.push(`${label(dir, kind)}: tsconfig.json only points at others, so no command is sure to check them`);
      else add(dir, kind, pm === 'npm' ? 'npx --no-install tsc --noEmit' : `${pm} run tsc --noEmit`);
    }
  }
}

function cargo(dir) {
  if (up(dir).some((d) => /^\s*\[workspace[\].]/m.test(read(d, 'Cargo.toml')))) return;
  if (has(dir, 'clippy.toml') || has(dir, '.clippy.toml') || /^\s*\[(workspace\.)?lints[\].]/m.test(read(dir, 'Cargo.toml'))) add(dir, 'lint', 'cargo clippy --all-targets -- -D warnings');
  add(dir, 'types', 'cargo check --all-targets');
  add(dir, 'tests', 'cargo test');
}

function python(dir) {
  const project = read(dir, 'pyproject.toml');
  const below = (name) => [...files].some((f) => (!dir || f.startsWith(`${dir}/`)) && !SKIPPED.test(f) && f.split('/').pop() === name);
  if (has(dir, 'ruff.toml') || has(dir, '.ruff.toml') || /^\s*\[tool\.ruff[\].]/m.test(project)) add(dir, 'lint', 'ruff check .');
  if (has(dir, 'mypy.ini') || /^\s*\[tool\.mypy[\].]/m.test(project)) add(dir, 'types', 'mypy .');
  if (has(dir, 'pytest.ini') || /^\s*\[tool\.pytest[\].]/m.test(project) || (project && below('conftest.py'))) add(dir, 'tests', 'python -m pytest');
}

const folders = [...new Set([...files].filter((f) => MARKS.test(f.split('/').pop())).map((f) => f.slice(0, Math.max(f.lastIndexOf('/'), 0))))]
  .filter((d) => !SKIPPED.test(d) && d.split('/').length <= 2).sort();
const workspaces = has('', 'pnpm-workspace.yaml') || (has('', 'package.json') && !!manifest('').workspaces);
let rootHas = new Set();
for (const dir of folders) {
  if (has(dir, 'package.json')) node(dir, rootHas);
  if (has(dir, 'Cargo.toml')) cargo(dir);
  python(dir);
  if (!dir && workspaces) rootHas = new Set(found.map((c) => c.kind));
}

const cfg = teamConfig(top);
const own = cfg('TEAM_TEST_CMD');
if (cfg('TEAM_RELATED_TESTS_CMD') || own) {
  for (let i = found.length - 1; i >= 0; i--) if (found[i].kind === 'tests') found.splice(i, 1);
  if (cfg('TEAM_RELATED_TESTS_CMD')) left.push('tests are not in the list: the check runs the related tests by itself');
  else add('', 'tests', own);
}
found.sort((a, b) => (a.dir === b.dir ? KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) : a.dir < b.dir ? -1 : 1));

for (const note of left) console.log(`slipway checklist: left out: ${note}`);
if (!found.length) {
  console.log('slipway checklist: nothing to run: no lint, type check, test or build to list; a PR with nothing else to run gets "No-check (head <sha>): nothing to run"');
  process.exit(0);
}
const quoted = (dir) => (/^[\w./-]+$/.test(dir) ? dir : `'${dir.replace(/'/g, "'\\''")}'`);
const checks = found.map(({ dir, kind, command }) => ({
  name: label(dir, kind),
  quick: kind === 'lint' || kind === 'types',
  ...(dir && { when: [`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`] }),
  cmd: dir ? `cd ${quoted(dir)} && ${command}` : command,
}));
fs.mkdirSync(path.join(top, path.dirname(LIST)), { recursive: true });
fs.writeFileSync(path.join(top, LIST), `${JSON.stringify({ checks }, null, 2)}\n`);
console.log(`slipway checklist: wrote ${LIST} (${checks.length} checks)`);
for (const c of checks) console.log(`  ${c.quick ? 'quick' : 'full '}  ${c.name}: ${c.cmd}`);
if (spawnSync('git', ['-C', top, 'check-ignore', '-q', LIST]).status === 0) console.log(`git ignores that file: git add -f ${LIST}`);
console.log(`Commit it with this change. PR body: Checks: new ${LIST} (${checks.map((c) => c.name).join(', ')})`);
