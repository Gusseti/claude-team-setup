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
  assert.match(made.out, /left out: web lint: rewrites files/);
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
  assert.match(spaces.out, /left out: pk\/one tests: watches for changes and never ends/);
  assert.match(spaces.out, /left out: pk\/two types/);
  assert.deepStrictEqual(shape('spaces').map((c) => c[3]), [undefined, undefined]);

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

  const planFor = (name, file, text) => {
    write(`${name}/${file}`, text);
    git(name, 'add', '-A'); git(name, 'commit', '-q', '-m', file);
    write('typed', '');
    return execFileSync('node', [path.join(__dirname, 'checks.mjs'), 'plan', 'HEAD~1', fwd('typed')], { cwd: fwd(name), encoding: 'utf8', env })
      .split('\n').filter(Boolean).map((l) => l.split('\t')[2]).sort();
  };

  write('node/.claude/team/checks.json', JSON.stringify({ checks: [{ name: 'web', quick: true, when: ['^web/'], cmd: 'web-check' }] }));
  git('node', 'add', '-A'); git('node', 'commit', '-q', '-m', 'one folder check');
  assert.deepStrictEqual(planFor('node', 'web/bl\u00e5.ts', 'export const b = 2;\n'), ['web-check']);

  repo('mono', {
    'package.json': { workspaces: ['pk/*'] },
    'package-lock.json': '{}\n',
    'pk/lib/package.json': { scripts: { typecheck: 'tsc --noEmit' } },
    'pk/web/package.json': { scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' }, dependencies: { lib: '*' } },
  });
  assert.strictEqual(run('mono').rc, 0);
  git('mono', 'add', '-A'); git('mono', 'commit', '-q', '-m', 'the list');
  const all = ['cd pk/lib && npm run typecheck', 'cd pk/web && npm run test', 'cd pk/web && npm run typecheck'];
  assert.deepStrictEqual(planFor('mono', 'pk/lib/index.ts', 'export const a = 1;\n'), all);
  assert.deepStrictEqual(planFor('mono', 'package-lock.json', '{"a":1}\n'), all);

  repo('linked', {
    'lib/package.json': { scripts: { lint: 'eslint .' } },
    'web/package.json': { scripts: { lint: 'eslint .' }, dependencies: { lib: 'file:../lib' } },
  });
  assert.strictEqual(run('linked').rc, 0);
  assert.deepStrictEqual(shape('linked').map((c) => [c[0], c[3]]), [['lib lint', ['^lib/']], ['web lint', undefined]]);

  repo('mixed', {
    'package.json': { workspaces: ['web'] },
    'Cargo.toml': '[package]\nname = "a"\n',
    'web/package.json': { scripts: { lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'vitest run' } },
  });
  assert.strictEqual(run('mixed').rc, 0);
  assert.deepStrictEqual(shape('mixed').map((c) => c[0]), ['types', 'tests', 'web lint', 'web types', 'web tests']);

  for (const [name, lock, command] of [['pnpm', 'pnpm-lock.yaml', 'pnpm exec tsc --noEmit'], ['yarn', 'yarn.lock', 'yarn run tsc --noEmit']]) {
    repo(name, { 'package.json': { devDependencies: { typescript: '1' } }, 'tsconfig.json': '{}\n', [lock]: '' });
    assert.strictEqual(run(name).rc, 0);
    assert.deepStrictEqual(shape(name).map((c) => c[2]), [command]);
  }

  const DB = 'migrates, resets, seeds, pushes, deploys or publishes';
  const REWRITES = 'rewrites files';
  const ENDLESS = 'watches for changes and never ends';
  const said = [
    [DB, { build: 'prisma migrate deploy && next build' }],
    [DB, { test: 'prisma migrate reset --force && vitest run' }],
    [DB, { test: 'vitest run', pretest: 'node scripts/seed.js' }],
    [DB, { build: 'next build', postbuild: 'npm publish' }],
    [DB, { typecheck: 'npm run gen && tsc --noEmit', gen: 'drizzle-kit push' }],
    [DB, { test: 'run-s db:* unit', 'db:up': 'knex migrate:latest', unit: 'vitest run' }],
    [DB, { test: 'yarn prepare-db && jest', 'prepare-db': 'node scripts/db-reset.js' }],
    [DB, { test: 'typeorm migration:run && jest' }],
    [DB, { build: 'node build.js --deploy' }],
    [DB, { test: 'node -e 0', pretest: 'node scripts/run-migrations.js' }],
    [DB, { test: 'node scripts/runMigrations.js && jest' }],
    [DB, { test: 'node scripts/dbReset.js && jest' }],
    [DB, { test: 'node scripts/resetdb.js && jest' }],
    [DB, { test: 'RESET_DB=1 jest' }],
    [DB, { test: 'node server.js --run-migrations && jest' }],
    [DB, { test: 'node db.js --seed && jest' }],
    [DB, { test: 'prisma db execute --file x.sql && jest' }],
    [DB, { typecheck: 'alembic upgrade head && tsc' }],
    [DB, { test: 'psql -f schema.sql && jest' }],
    [DB, { build: 'vercel --prod' }],
    [DB, { build: 'npx vercel@latest' }],
    [DB, { build: 'semantic-release' }],
    [DB, { build: 'tsc && node scripts/release.js' }],
    [DB, { build: 'terraform apply -auto-approve' }],
    [DB, { test: 'prisma  db  execute --file x.sql' }],
    [DB, { test: 'npm run --ignore-scripts deploy' }],
    [REWRITES, { lint: 'npm run lint:fix', 'lint:fix': 'eslint . --fix' }],
    [REWRITES, { lint: 'prettier -w .' }],
    [REWRITES, { lint: 'biome check --apply .' }],
    [REWRITES, { lint: 'ruff format .' }],
    [REWRITES, { test: 'jest -u' }],
    [ENDLESS, { typecheck: 'tsc -w --noEmit' }],
    [ENDLESS, { build: 'tsc -b -w' }],
    [ENDLESS, { test: 'vitest watch' }],
    [ENDLESS, { test: 'ng test' }],
    [ENDLESS, { build: 'vite' }],
    [ENDLESS, { test: 'react-scripts test' }],
    [ENDLESS, { test: 'pnpm unit', unit: 'jest --watchAll' }],
    [ENDLESS, { test: 'cypress open' }],
    [ENDLESS, { build: 'rollup -cw' }],
    [ENDLESS, { build: 'rollup -wc rollup.config.js' }],
    [ENDLESS, { test: 'vitest -w' }],
    [ENDLESS, { test: 'playwright show-report' }],
    [ENDLESS, { build: 'turbo watch compile' }],
    ['', { lint: 'prettier --check . && eslint . --max-warnings 0' }],
    ['', { lint: 'ruff format --check . && cargo fmt --check' }],
    ['', { test: 'jest -w 2 --resetMocks --seed=1' }],
    ['', { test: 'ng test --watch=false' }],
    ['', { test: 'react-scripts test --watchAll=false' }],
    ['', { test: 'vitest run', unit: 'vitest watch' }],
    ['', { build: 'vite build && tsc -p tsconfig.build.json' }],
    ['', { build: 'vercel build' }],
    ['', { build: 'nitro build --preset vercel' }],
    ['', { build: 'cargo build --release' }],
    ['', { lint: 'eslint . --ignore-pattern migrations' }],
    ['', { test: 'cypress run && rollup -c' }],
    ['', { test: 'npm run only -w pk', only: 'vitest run' }],
  ];
  const folder = (i) => `s${String(i).padStart(2, '0')}`;
  repo('says', Object.fromEntries(said.map(([, scripts], i) => [`${folder(i)}/package.json`, { scripts }])));
  const says = run('says');
  assert.strictEqual(says.rc, 0, says.err);
  const listed = new Set(shape('says').map((c) => c[0].split(' ')[0]));
  said.forEach(([why, scripts], i) => {
    const line = says.out.split('\n').find((l) => l.startsWith(`slipway checklist: left out: ${folder(i)} `)) ?? '';
    assert.strictEqual(listed.has(folder(i)), !why, `${JSON.stringify(scripts)}: ${line}`);
    assert.ok(why ? line.includes(`: ${why} (script "`) : !line, `${JSON.stringify(scripts)}: ${line}`);
  });

  repo('shown', {
    'package.json': { scripts: { pretest: 'node prepare.js', test: 'npm run unit', unit: 'node\nunit.js', other: 'node other.js', build: 'cd web && npm run compile' } },
    'web/package.json': { scripts: { compile: 'node compile.js' } },
  });
  const shown = run('shown').out.split('\n');
  const under = shown.indexOf('  full   tests: npm run test');
  assert.deepStrictEqual(shown.slice(under, under + 7), [
    '  full   tests: npm run test',
    '           "pretest": "node prepare.js"',
    '           "test": "npm run unit"',
    '           "unit": "node\\nunit.js"',
    '  full   build: npm run build',
    '           "build": "cd web && npm run compile"',
    '           web "compile": "node compile.js"',
  ]);
  assert.ok(!shown.join('\n').includes('other.js'));
  assert.match(shown.join('\n'), /Read the script text under each command/);

  repo('fanned', {
    'package.json': { workspaces: ['pk/*'], scripts: { test: 'npm test --workspaces', lint: 'cd pk/a && npm run check', build: 'turbo run compile' } },
    'pk/a/package.json': { scripts: { test: 'vitest run', check: 'eslint . --fix', compile: 'tsc' } },
    'pk/b/package.json': { scripts: { test: 'prisma db push && vitest run', compile: 'tsc -w' } },
  });
  const fanned = run('fanned');
  assert.match(fanned.out, /left out: tests: migrates/);
  assert.match(fanned.out, /left out: lint: rewrites files/);
  assert.match(fanned.out, /left out: build: watches/);
  assert.match(fanned.out, /left out: pk\/b tests: migrates/);
  assert.deepStrictEqual(shape('fanned').map((c) => c[0]), ['pk/a tests']);

  repo('template', {
    'package.json': { scripts: { lint: 'eslint .', test: 'vitest run' } },
    'templates/app/package.json': '{ "name": {{name}} }',
  });
  const template = run('template');
  assert.strictEqual(template.rc, 0, template.err);
  assert.match(template.out, /left out: templates\/app: package\.json is not JSON/);
  assert.deepStrictEqual(shape('template').map((c) => c[0]), ['lint', 'tests']);

  const settingsRepo = (name, line) => {
    repo(name, { 'package.json': { scripts: { lint: 'eslint .' } }, '.claude/team-setup.env': `${line}\n` });
    return run(name);
  };
  assert.strictEqual(settingsRepo('raw', 'TEAM_TEST_CMD="bash $HOME/tools/t.sh ${USERPROFILE}/a $TEAM_REPO"').rc, 0);
  assert.strictEqual(shape('raw')[1][2], 'bash $HOME/tools/t.sh ${USERPROFILE}/a $TEAM_REPO');
  const spelled = settingsRepo('spelled', `TEAM_TEST_CMD="bash ${os.homedir().replace(/\\/g, '/')}/t.sh"`);
  assert.match(spelled.out, /left out: tests: TEAM_TEST_CMD names a folder of this computer/);
  assert.deepStrictEqual(shape('spelled').map((c) => c[0]), ['lint']);

  const help = spawnSync('bash', [path.join(__dirname, 'slipway.sh').replace(/\\/g, '/'), 'help'], { encoding: 'utf8', env }).stdout;
  assert.match(help, /slipway checklist +writes \.claude\/team\/checks\.json/);
  console.log('checklist selftest: PASS');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
