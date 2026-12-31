const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checklist-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };
const json = (name, value) => write(name, JSON.stringify(value));

const env = { ...process.env, TEAM_SETUP_ENV: fwd('machine.env'), GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(env)) if (k.startsWith('TEAM_') && k !== 'TEAM_SETUP_ENV') delete env[k];
write('machine.env', '');
write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');

const git = (repo, ...a) => execFileSync('git', a, { cwd: fwd(repo), encoding: 'utf8', env }).trim();
function repo(name, files) {
  for (const [file, text] of Object.entries(files)) typeof text === 'string' ? write(`${name}/${file}`, text) : json(`${name}/${file}`, text);
  git(name, 'init', '-q', '-b', 'main');
  git(name, 'add', '-A');
  git(name, 'commit', '-q', '-m', 'base');
  return name;
}
function run(name, args = [], cwd = '') {
  const r = spawnSync('node', [path.join(__dirname, 'slipway-checklist.mjs'), ...args], { cwd: fwd(name, cwd), encoding: 'utf8', env });
  return { rc: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}
const listFile = (name) => fwd(name, '.claude/team/checks.json');
const list = (name) => JSON.parse(fs.readFileSync(listFile(name), 'utf8'));
const shape = (name) => list(name).checks.map((c) => [c.name, c.quick, c.cmd, c.when]);

try {
  repo('node', {
    'package.json': { scripts: { lint: 'node lint.js', typecheck: 'node -e 0', test: 'node -e 0', build: 'node -e 0' } },
    'lint.js': 'process.exit(require("fs").existsSync("faulty") ? 3 : 0);\n',
    'web/package.json': { scripts: { lint: 'eslint . --fix', test: 'echo "Error: no test specified" && exit 1' }, devDependencies: { typescript: '1' } },
    'web/tsconfig.json': '{}\n',
    'fixtures/app/package.json': { scripts: { lint: 'exit 1' } },
    'docs/a.md': 'a\n',
  });
  const made = run('node', [], 'docs');
  assert.strictEqual(made.rc, 0, made.err);
  assert.deepStrictEqual(shape('node'), [
    ['lint', true, 'npm run lint', undefined],
    ['types', true, 'npm run typecheck', undefined],
    ['tests', false, 'npm run test', undefined],
    ['build', false, 'npm run build', undefined],
    ['web types', true, 'cd web && npx --no-install tsc --noEmit', ['^web/']],
  ]);
  assert.match(made.out, /wrote \.claude\/team\/checks\.json/);
  assert.match(made.out, /left out: web lint rewrites files/);
  assert.match(made.out, /PR body: Checks: new \.claude\/team\/checks\.json \(lint, types, tests, build, web types\)/);
  assert.doesNotMatch(made.out, /git add -f/);

  git('node', 'add', '-A'); git('node', 'commit', '-q', '-m', 'the list');
  write('node/web/a.ts', 'export const a = 1;\n');
  git('node', 'add', '-A'); git('node', 'commit', '-q', '-m', 'web');
  write('typed', '');
  const planned = execFileSync('node', [path.join(__dirname, 'checks.mjs'), 'plan', 'HEAD~1', fwd('typed')], { cwd: fwd('node'), encoding: 'utf8', env });
  assert.match(planned, /check\tquick\tcd web && npx --no-install tsc --noEmit\n/);
  assert.match(planned, /check\tfull\tnpm run build\n/);
  const rootOnly = execFileSync('node', [path.join(__dirname, 'checks.mjs'), 'plan', 'HEAD~2', fwd('typed')], { cwd: fwd('node'), encoding: 'utf8', env });
  assert.match(rootOnly, /npm run lint/);
  const lint = () => spawnSync('bash', ['-c', list('node').checks[0].cmd], { cwd: fwd('node'), encoding: 'utf8', env }).status;
  assert.strictEqual(lint(), 0);
  write('node/faulty', '');
  assert.strictEqual(lint(), 3);

  fs.writeFileSync(listFile('node'), '{"checks":[]}');
  const again = run('node');
  assert.deepStrictEqual([again.rc, fs.readFileSync(listFile('node'), 'utf8')], [0, '{"checks":[]}']);
  assert.match(again.out, /is there already; nothing written/);

  repo('bare', { 'README.md': 'x\n', 'package.json': { scripts: { test: 'echo "Error: no test specified" && exit 1' } } });
  const none = run('bare');
  assert.strictEqual(none.rc, 0, none.err);
  assert.strictEqual(none.out.split('\n').length, 1, none.out);
  assert.match(none.out, /nothing to run/);
  assert.ok(!fs.existsSync(listFile('bare')));

  repo('tools', {
    'core/Cargo.toml': '[workspace]\nmembers = ["a"]\n[workspace.lints.rust]\n',
    'core/a/Cargo.toml': '[package]\nname = "a"\n',
    'svc/pyproject.toml': '[tool.ruff]\n[tool.mypy]\n',
    'svc/tests/conftest.py': '',
  });
  assert.strictEqual(run('tools').rc, 0);
  assert.deepStrictEqual(shape('tools'), [
    ['core lint', true, 'cd core && cargo clippy --all-targets -- -D warnings', ['^core/']],
    ['core types', true, 'cd core && cargo check --all-targets', ['^core/']],
    ['core tests', false, 'cd core && cargo test', ['^core/']],
    ['svc lint', true, 'cd svc && ruff check .', ['^svc/']],
    ['svc types', true, 'cd svc && mypy .', ['^svc/']],
    ['svc tests', false, 'cd svc && python -m pytest', ['^svc/']],
  ]);

  repo('spaces', {
    'package.json': { workspaces: ['pk'], scripts: { lint: 'x' } },
    'pnpm-lock.yaml': '',
    'pk/one/package.json': { scripts: { lint: 'x', build: 'x', test: 'vitest --watch' } },
    'pk/two/package.json': { scripts: {}, devDependencies: { typescript: '1' } },
    'pk/two/tsconfig.json': '{ "files": [], "references": [{ "path": "./a" }] }',
  });
  const spaces = run('spaces');
  assert.deepStrictEqual(shape('spaces').map((c) => c.slice(0, 3)), [
    ['lint', true, 'pnpm run lint'],
    ['pk/one build', false, 'cd pk/one && pnpm run build'],
  ]);
  assert.match(spaces.out, /left out: pk\/one tests watch for changes and never end/);
  assert.match(spaces.out, /left out: pk\/two types/);

  repo('own', {
    'package.json': { scripts: { test: 'x' } },
    '.claude/team-setup.env': 'TEAM_TEST_CMD="bash scripts/test.sh"\n',
    '.gitignore': '.claude/*\n!.claude/team-setup.env\n',
  });
  git('own', 'add', '-f', '.claude/team-setup.env'); git('own', 'commit', '-q', '--allow-empty', '-m', 'settings');
  const own = run('own');
  assert.deepStrictEqual(shape('own'), [['tests', false, 'bash scripts/test.sh', undefined]]);
  assert.match(own.out, /git add -f \.claude\/team\/checks\.json/);

  repo('related', { 'package.json': { scripts: { test: 'x', lint: 'x' } } });
  write('machine.env', 'TEAM_RELATED_TESTS_CMD="node list.js"\n');
  const related = run('related');
  assert.deepStrictEqual(shape('related').map((c) => c[0]), ['lint']);
  assert.match(related.out, /tests are not in the list: the check runs the related tests by itself/);
  write('machine.env', '');

  repo('broken', { 'package.json': '{ nope', 'web/package.json': { scripts: { lint: 'x' } } });
  const broken = run('broken');
  assert.strictEqual(broken.rc, 1);
  assert.match(broken.err, /package\.json/);
  assert.ok(!fs.existsSync(listFile('broken')));
  assert.strictEqual(run('bare', ['now']).rc, 2);

  const help = spawnSync('bash', [path.join(__dirname, 'slipway.sh').replace(/\\/g, '/'), 'help'], { encoding: 'utf8', env }).stdout;
  assert.match(help, /slipway checklist +writes \.claude\/team\/checks\.json/);
  console.log('checklist selftest: PASS');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
