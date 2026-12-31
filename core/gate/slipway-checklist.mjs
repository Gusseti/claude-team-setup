#!/usr/bin/env node
// slipway checklist   writes .claude/team/checks.json from the lint, types, tests and build this repository has
//
// /orchestrate runs it before the first change. A list that is already there stays as it is. It reads the package.json,
// Cargo.toml and Python settings files up to two folders deep and runs none of what it finds. TEAM_TEST_CMD, where the
// project names one, is the test check, written as the settings say it; where the check runs the related tests by itself
// (TEAM_RELATED_TESTS_CMD), the list gets no test check. A package.json script is left out and named when it, its pre or
// post script or a script it calls changes a database or publishes (migrate, reset, seed, push, deploy, publish), rewrites
// files or never ends. Only the script text is read, not what a file it starts does, and only known forms are recognised, so
// the text of every script behind a listed command is printed under it: read it before you commit the list. In a workspace,
// and for a package with a file: or link: dependency, the checks of a package run on every change.
// Exit: 0 written, already there or nothing to run; 1 a file it has to read is broken, nothing written; 2 wrong use.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { teamConfig } from './config.mjs';

const LIST = '.claude/team/checks.json';
const KINDS = ['lint', 'types', 'tests', 'build'];
const SKIPPED = /(^|\/)(vendor|third_party|node_modules|dist|build|generated|fixtures|__fixtures__|examples?|testdata)(\/|$)/;
const MARKS = /^(package\.json|Cargo\.toml|pyproject\.toml|pytest\.ini|ruff\.toml|\.ruff\.toml|mypy\.ini)$/;
const SCRIPTS = { lint: ['lint:check', 'lint:ci', 'lint'], types: ['typecheck', 'type-check', 'check-types', 'check:types', 'types:check', 'tsc'], tests: ['test:ci', 'test'], build: ['build'] };

const DB = [
  /(?<![a-z])(db)?(migrat(e|es|ing|ion|ions|or)|seed(s|er|ers|ing)?|reset|push|deploy|publish)(db)?(?![a-z])/,
  /(?<![a-z])(db|database|schema)[ :_-]?(drop|sync|execute|setup|wipe|flush)(?![a-z])|(?<![\w-])(dropdb|createdb)(?![\w-])/,
  /(?<![\w-])alembic (upgrade|downgrade|stamp)(?![\w-])|(?<![\w-])(flyway|liquibase|goose|dbmate)\s|manage\.py (flush|loaddata)(?![\w-])/,
  /(?<![\w./-])(psql|mysql|mariadb|mongosh|sqlcmd|redis-cli)\s+\S|(?<![\w-])(drop|truncate) (table|database|schema)(?![\w-])/,
];
const PUBLISHES = [
  /(?<![\w=./@-])(?<!--preset\s)vercel(@[\w.-]+)?(?=["']?\s*$|\s+-)/,
  /(?<![\w./-])(semantic-release|release-it|standard-version|goreleaser|gh-pages|gh release|(npm|yarn|pnpm) version|twine upload)(?![\w-])/,
  /(?<![\w-])([\w-]+-)?release\.([cm]?[jt]s|sh|py)(?!\w)/,
  /(?<![\w-])(terraform (apply|destroy)|pulumi (up|destroy)|kubectl (apply|delete)|helm (install|upgrade)|aws s3 (sync|cp|mv|rm))(?![\w-])/,
];
const HARMLESS = /(?<=^|\s)--(no-[\w-]+(=\S*)?|reset-?(mocks|modules|cache)(=\S*)?|([\w-]+\.)*seed[=\s]\s*(\d+|\$\w+)(?!\S)|(ignore-pattern|ignore-path|exclude)[=\s]\s*\S+)/gi;
const words = (part) => part.replace(HARMLESS, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
const REWRITES = [
  /(?<![\w-])--(fix|write|apply|apply-unsafe|updateSnapshot|update-snapshots)(?![\w-])/,
  /(?<![\w-])(prettier|gofmt)(?![\w-]).*\s-w(\s|$)/,
  /(?<![\w-])(jest|vitest|playwright)(?![\w-]).*\s(-u|--update)(?![\w-])/,
  /(?<![\w-])(ruff format|cargo fmt|dprint fmt|go fmt|black)(?![\w-])(?!.*\s--(check|diff))/,
];
const NEVER_ENDS = [
  /(?<![\w-])--watch(All)?(?![\w-])(?!(=|\s+)false)/,
  /(?<![\w-])(tsc|vue-tsc|rollup|rolldown|webpack|rspack|vite|vitest|mocha|sass|postcss|swc|babel|tailwindcss)(?![\w-]).*\s-[a-zA-Z]{0,2}w[a-zA-Z]{0,2}(\s|=|$)/,
  /(?<![\w-])(vitest (watch|dev)|(next|nuxt|astro|vite|storybook|ng|webpack) (dev|start|serve|preview)|nodemon|tsc-watch|chokidar|http-server|live-server|webpack-dev-server|ts-node-dev)(?![\w-])/,
  /(?<![\w-])(cypress open(-ct)?|playwright (open|codegen|show-report)|(turbo|nx|tsx|parcel|rspack) (watch|dev|serve)|(gatsby|remix|wrangler) (develop|dev)|tail -f)(?![\w-])/,
  /(?<![\w-])(vitest|playwright)(?![\w-]).*\s--ui(?![\w-])/,
  /(?<![\w-])vite(\s+--?(?!version)[\w-]+(=\S+)?)*\s*$/,
  /(?<![\w-])ng test(?![\w-])(?!.*(--watch(=|\s+)false|--no-watch))/,
  /(?<![\w-])react-scripts (test|start)(?![\w-])(?!.*--watchAll(=|\s+)false)/,
  /(?<![\w-])karma start(?!.*--single-run)/,
];
const FAULTS = [
  ['migrates, resets, seeds, pushes, deploys or publishes', (part) => DB.some((r) => r.test(words(part))) || PUBLISHES.some((r) => r.test(part))],
  ['rewrites files', (part) => REWRITES.some((r) => r.test(part))],
  ['watches for changes and never ends', (part) => NEVER_ENDS.some((r) => r.test(part))],
];
const RUNNER = /(?<![\w.-])(npm|pnpm|yarn|bun|run-s|run-p|npm-run-all2?|concurrently|turbo|nx|lerna)(?![\w.-])/;
const ELSEWHERE = /(?<![\w-])(--workspaces?|-ws|--ws|-r|--recursive|--filter|-F|-w|--prefix|-C|--cwd|--dir|turbo|nx|lerna|workspaces?)(?![\w-])/;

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
  try { return JSON.parse(read(dir, 'package.json').replace(/^\uFEFF/, '')) ?? {}; } catch (e) {
    return dir ? null : stop(1, `package.json is not JSON (${e.message}); nothing written`);
  }
};
const folderOf = (f) => f.slice(0, Math.max(f.lastIndexOf('/'), 0));
const packages = new Map([...files].filter((f) => f.split('/').pop() === 'package.json' && !SKIPPED.test(folderOf(f)))
  .map((f) => [folderOf(f), manifest(folderOf(f))]));

function runs(dir, name, texts, seen = new Set()) {
  const out = [];
  for (const own of [`pre${name}`, name, `post${name}`]) {
    const script = packages.get(dir)?.scripts?.[own];
    if (typeof script !== 'string' || seen.has(`${dir}:${own}`)) continue;
    seen.add(`${dir}:${own}`);
    texts.push(`${dir ? `${dir} ` : ''}${JSON.stringify(own)}: ${JSON.stringify(script)}`);
    const moved = /(^|[\s;&|(])cd\s/.test(script);
    for (const part of script.split(/&&|\|\||[;|&\n]/)) {
      out.push(part.replace(/\s+/g, ' '));
      if (!RUNNER.test(part)) continue;
      const where = moved || ELSEWHERE.test(part) ? [...packages.keys()] : [dir];
      for (const word of part.split(/\s+/).map((w) => w.replace(/^["']|["']$/g, '').replace(/^npm:/, ''))) {
        const like = new RegExp(`^${(word === 't' ? 'test' : word).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
        for (const d of where) for (const called of Object.keys(packages.get(d)?.scripts ?? {})) if (like.test(called)) out.push(...runs(d, called, texts, seen));
      }
    }
  }
  return out;
}

const found = [], left = [];
const add = (dir, kind, command, always = false, texts = []) => found.push({ dir, kind, command, always, texts });
const label = (dir, kind) => (dir ? `${dir} ${kind}` : kind);

function node(dir, rootHas, workspaces) {
  const pkg = packages.get(dir);
  if (!pkg) return left.push(`${dir}: package.json is not JSON, so nothing of it is listed`);
  const scripts = pkg.scripts ?? {};
  const always = workspaces || Object.values({ ...pkg.dependencies, ...pkg.devDependencies }).some((v) => /^(file|link|portal):/.test(v));
  const locked = (name) => [dir, ...up(dir)].some((d) => has(d, name));
  const pm = locked('pnpm-lock.yaml') ? 'pnpm' : locked('yarn.lock') ? 'yarn' : locked('bun.lock') || locked('bun.lockb') ? 'bun' : 'npm';
  for (const kind of KINDS) {
    if (dir && rootHas.has(kind)) continue;
    const name = SCRIPTS[kind].find((n) => typeof scripts[n] === 'string' && !/no test specified/.test(scripts[n]));
    if (name) {
      const texts = [];
      const parts = runs(dir, name, texts);
      const fault = FAULTS.find(([, is]) => parts.some(is));
      if (fault) left.push(`${label(dir, kind)}: ${fault[0]} (script "${name}")`);
      else add(dir, kind, `${pm} run ${name}`, always, texts);
    } else if (kind === 'types' && has(dir, 'tsconfig.json') && (pkg.dependencies?.typescript || pkg.devDependencies?.typescript)) {
      if (/"references"\s*:/.test(read(dir, 'tsconfig.json'))) left.push(`${label(dir, kind)}: tsconfig.json only points at others, so no command is sure to check them`);
      else add(dir, kind, { npm: 'npx --no-install tsc --noEmit', pnpm: 'pnpm exec tsc --noEmit' }[pm] ?? `${pm} run tsc --noEmit`, always);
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

const folders = [...new Set([...files].filter((f) => MARKS.test(f.split('/').pop())).map(folderOf))]
  .filter((d) => !SKIPPED.test(d) && d.split('/').length <= 2).sort();
const workspaces = has('', 'pnpm-workspace.yaml') || !!packages.get('')?.workspaces;
let rootHas = new Set();
for (const dir of folders) {
  if (has(dir, 'package.json')) node(dir, rootHas, workspaces);
  if (!dir && workspaces) rootHas = new Set(found.map((c) => c.kind));
  if (has(dir, 'Cargo.toml')) cargo(dir);
  python(dir);
}

const cfg = teamConfig(top);
const own = cfg.raw('TEAM_TEST_CMD');
const slashed = (s) => s.replace(/\\/g, '/').replace(/(?<![\w:.])\/([a-z])\//gi, '$1:/').toLowerCase();
const home = [process.env.HOME, process.env.USERPROFILE, os.homedir()].filter((h) => h && h.length > 1).map(slashed);
if (cfg('TEAM_RELATED_TESTS_CMD') || own) {
  for (let i = found.length - 1; i >= 0; i--) if (found[i].kind === 'tests') found.splice(i, 1);
  if (cfg('TEAM_RELATED_TESTS_CMD')) left.push('tests are not in the list: the check runs the related tests by itself');
  else if (home.some((h) => slashed(own).includes(h))) left.push('tests: TEAM_TEST_CMD names a folder of this computer; write it with $HOME');
  else add('', 'tests', own);
}
found.sort((a, b) => (a.dir === b.dir ? KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) : a.dir < b.dir ? -1 : 1));

for (const note of left) console.log(`slipway checklist: left out: ${note}`);
if (!found.length) {
  console.log('slipway checklist: nothing to run: no lint, type check, test or build to list; a PR with nothing else to run gets "No-check (head <sha>): nothing to run"');
  process.exit(0);
}
const quoted = (dir) => (/^[\w./-]+$/.test(dir) ? dir : `'${dir.replace(/'/g, "'\\''")}'`);
const checks = found.map(({ dir, kind, command, always }) => ({
  name: label(dir, kind),
  quick: kind === 'lint' || kind === 'types',
  ...(dir && !always && { when: [`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`] }),
  cmd: dir ? `cd ${quoted(dir)} && ${command}` : command,
}));
fs.mkdirSync(path.join(top, path.dirname(LIST)), { recursive: true });
fs.writeFileSync(path.join(top, LIST), `${JSON.stringify({ checks }, null, 2)}\n`);
console.log(`slipway checklist: wrote ${LIST} (${checks.length} checks)`);
checks.forEach((c, i) => {
  console.log(`  ${c.quick ? 'quick' : 'full '}  ${c.name}: ${c.cmd}`);
  for (const text of found[i].texts) console.log(`           ${text}`);
});
if (found.some((c) => c.texts.length)) console.log('Read the script text under each command: take a check out of the list when it changes a database, publishes, rewrites files or never ends.');
if (spawnSync('git', ['-C', top, 'check-ignore', '-q', LIST]).status === 0) console.log(`git ignores that file: git add -f ${LIST}`);
console.log(`Commit it with this change. PR body: Checks: new ${LIST} (${checks.map((c) => c.name).join(', ')})`);
