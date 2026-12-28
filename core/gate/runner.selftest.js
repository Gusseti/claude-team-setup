// `slipway test` where there is no jest config (runner.mjs): TEAM_TEST_CMD, cargo, vitest (a stand-in), the message when nothing is known, the
// queue and `slipway why` on such a run. The cargo cases build three tiny crates and are skipped without cargo. Throwaway repositories and a queue of its own in a private temp folder, without the
// Slipway app; no network.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slipway-runner-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };
const gate = __dirname.replace(/\\/g, '/');

const env = { ...process.env, GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(env)) if (/^(TEAM_|TD_|JT_)|^(GATE_EXCL_HELD|FREEZE_OK)$/.test(k)) delete env[k];
Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TMPDIR: fwd('tmp'), TEMP: fwd('tmp'), TMP: fwd('tmp'), TESTDECK_PORT: '0', FREEZE_FILE: fwd('none.txt') });

const sh = (file, cwd, more, args) => new Promise((done) => {
  let out = '';
  const p = spawn(file.endsWith('.mjs') ? process.execPath : 'bash', [file.startsWith('../') ? fwd(file.slice(3)) : `${gate}/${file}`, ...args], { cwd: fwd(cwd), windowsHide: true, env: { ...env, ...more } });
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (rc) => done({ rc, out }));
});
const test = (cwd, more, ...args) => sh('slipway-test.sh', cwd, more, args);
const why = (cwd, ...args) => sh('slipway-why.mjs', cwd, {}, args);
const check = (r, rc, says, what) => { assert.strictEqual(r.rc, rc, `${what}: ${r.out}`); for (const s of [].concat(says)) assert.match(r.out, s, `${what}: ${r.out}`); };

function repo(name, files) {
  write(`${name}/README.md`, 'x\n');
  for (const [file, text] of Object.entries(files)) write(`${name}/${file}`, text);
  const git = (...a) => execFileSync('git', a, { cwd: fwd(name), env });
  git('init', '-q', '-b', 'staging'); git('add', '-A'); git('commit', '-q', '-m', 'base');
}

// A stand-in for vitest: it says its words, calls the reporters it is given as vitest does, "runs" the *.test.ts files it
// finds (none under e2e/, as a config's include would have it), and writes the report. src/red.txt in its folder plants a
// failed test, src/none.txt a run with no affected test, and no test imports a lonely.ts.
const FAKE_VITEST = `
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const args = process.argv.slice(2);
const top = process.cwd().replace(/\\\\/g, '/');
console.log('VT ' + args.join(' '));
const projects = [{ config: { maxWorkers: 1 } }, { config: { maxWorkers: 31, poolOptions: { forks: { maxForks: 31, minForks: 31 } } } }];
const vitest = { config: { maxWorkers: 31 }, projects };
for (const a of args) if (/^--reporter=.*vitest-cap/.test(a)) new (await import(pathToFileURL(a.slice(11)).href)).default().onInit(vitest);
console.log('held to ' + [vitest.config, ...projects.map((p) => p.config)].map((c) => c.maxWorkers + '/' + c.minWorkers).join(' ') + ' forks ' + Object.values(projects[1].config.poolOptions.forks));
if (fs.existsSync('src/none.txt')) { console.log('No affected test files found, exiting with code 0'); process.exit(0); }
const names = args.filter((a, i) => i > 0 && !a.startsWith('-') && args[i - 1] !== '-t');
const excluded = args.filter((a) => a.startsWith('--exclude=')).map((a) => a.slice(10, -2));
const walk = (dir) => fs.readdirSync(dir || '.', { withFileTypes: true }).flatMap((e) => (e.isDirectory()
  ? (['node_modules', '.git', 'e2e'].includes(e.name) ? [] : walk(dir + e.name + '/'))
  : (e.name.endsWith('.test.ts') ? [dir + e.name] : [])));
let files = walk('').filter((f) => !excluded.some((x) => f.startsWith(x)));
if (args[0] === 'related') files = names[0].endsWith('lonely.ts') ? [] : files;
else if (names.length) files = files.filter((f) => names.some((n) => (top + '/' + f).startsWith(n)));
if (!files.length) { console.log('No test files found, exiting with code'); process.exit(args.includes('--passWithNoTests') ? 0 : 1); }
const red = fs.existsSync('src/red.txt');
const message = 'AssertionError: expected 2 to be 3\\n    at ' + top + '/' + files[0] + ':2:17\\n    at ' + top + '/node_modules/vitest/x.js:1:1';
const report = args.find((a) => a.startsWith('--outputFile.json=')).slice(18);
fs.writeFileSync(report, JSON.stringify({ numPassedTests: files.length, numFailedTests: red ? 1 : 0, numPendingTests: 0, numTodoTests: 0,
  testResults: files.map((f, i) => ({ name: top + '/' + f, status: red && !i ? 'failed' : 'passed', message: '', assertionResults: red && !i ? [{ status: 'failed', fullName: 'adds wrong', failureMessages: [message] }] : [] })) }));
process.exit(red ? 1 : 0);
`;

const VITEST = {
  'node_modules/vitest/vitest.mjs': FAKE_VITEST,
  'node_modules/vitest/package.json': '{ "version": "5.0.0" }\n',
};
const NAMES_VITEST = '{ "devDependencies": { "vitest": "5.0.0" } }\n';

/** A repository with several Vitest projects: no folder with tests of its own is left out. */
async function vitestRoots() {
  const test2 = "// line 1\n// line 2\n";
  repo('vt-two', {
    '.gitignore': 'node_modules\n', 'package.json': NAMES_VITEST, 'vitest.config.ts': 'export default {}\n', 'src/a.test.ts': test2,
    'server/package.json': NAMES_VITEST, 'server/vitest.config.ts': 'export default {}\n', 'server/s.test.ts': test2, ...VITEST,
  });
  write('vt-two/server/src/red.txt', 'x\n');
  check(await test('vt-two', {}, '--all'), 1, [/FAIL server\/s\.test\.ts > adds wrong/, /Tests: +1 failed, 2 passed, 3 total/], 'a project below another');
  // No config beside one folder, none above it: the other folder's tests run too.
  repo('vt-side', {
    '.gitignore': 'node_modules\n', 'package.json': NAMES_VITEST, 'packages/a/vitest.config.ts': 'export default {}\n',
    'packages/a/a.test.ts': test2, 'packages/b/b.test.ts': test2, ...VITEST,
  });
  check(await test('vt-side', {}, '--all', '--full'), 0, [/^VT run --exclude=packages\/a\/\*\* --reporter/m, /Tests: +2 passed, 2 total/], 'two folders side by side');
  // The config above lists the folder: it runs once, as a project of that one.
  repo('vt-listed', {
    '.gitignore': 'node_modules\n', 'package.json': NAMES_VITEST, 'vitest.config.ts': "export default { test: { projects: ['packages/*'] } }\n",
    'packages/a/vitest.config.ts': 'export default {}\n', 'packages/a/a.test.ts': test2, ...VITEST,
  });
  check(await test('vt-listed', {}, '--all', '--full'), 0, [/^VT run --reporter/m, /Tests: +1 passed, 1 total/], 'a listed project');
}

/** What the configs say is read with care: a case that cannot be read runs twice or is red, never skipped. */
async function vitestUnsure() {
  const test2 = "// line 1\n// line 2\n";
  const none = 'export default {}\n';
  const runs = (r) => r.out.match(/^VT .*$/gm) ?? [];
  // Only what `projects: [...]` itself lists counts: not another include, exclude or comment.
  repo('vt-mention', {
    '.gitignore': 'node_modules\n', 'package.json': NAMES_VITEST,
    'vitest.config.ts': `export default { test: {
  projects: [{ test: { include: ['src/**'] } }, /* 'gone' */
    // 'gone'
  ], // was: ['gone']
  coverage: { include: ['packages/**'] }, exclude: ['server'] } }
/* projects: ['gone'] */
`,
    'src/a.test.ts': test2, 'packages/a/vitest.config.ts': none, 'packages/a/a.test.ts': test2,
    'server/vitest.config.ts': none, 'server/s.test.ts': test2, 'gone/vitest.config.ts': none, 'gone/g.test.ts': test2, ...VITEST,
  });
  for (const d of ['packages/a', 'server', 'gone']) write(`vt-mention/${d}/src/red.txt`, 'x\n');
  check(await test('vt-mention', {}, '--all'), 1, [/FAIL packages\/a\/a\.test\.ts/, /FAIL server\/s\.test\.ts/, /FAIL gone\/g\.test\.ts/], 'folders only mentioned');
  // --exclude reaches into every project, and counts from `dir` or `root`: none where the config has one of them.
  for (const config of ["projects: ['packages/*']", "dir: 'src'", "root: 'src'"]) {
    const name = `vt-noex-${config.slice(0, config.indexOf(':'))}`;
    repo(name, {
      '.gitignore': 'node_modules\n', 'package.json': NAMES_VITEST, 'vitest.config.ts': `export default { test: { ${config} } }\n`,
      'src/a.test.ts': test2, 'tools/vitest.config.ts': none, 'tools/t.test.ts': test2, ...VITEST,
    });
    const r = await test(name, {}, '--all', '--full');
    check(r, 0, /slipway: pass/, config);
    assert.strictEqual(runs(r).length, 2, `${config}: ${r.out}`);
    assert.doesNotMatch(r.out, /--exclude/, config);
  }
  // A vite config without a `test` part, below another project, is part of that one.
  repo('vt-plain', {
    '.gitignore': 'node_modules\n', 'package.json': NAMES_VITEST, 'vitest.config.ts': none, 'src/a.test.ts': test2,
    'web/vite.config.ts': none, 'web/g.test.ts': test2, ...VITEST,
  });
  const plain = await test('vt-plain', {}, '--all', '--full');
  check(plain, 0, /Tests: +2 passed, 2 total/, 'a plain vite config below');
  assert.deepStrictEqual(runs(plain).map((l) => l.split(' --reporter')[0]), ['VT run'], plain.out);
  // ... and when that one does not run its tests, the run is red (the stand-in runs nothing under e2e/).
  repo('vt-left', {
    '.gitignore': 'node_modules\n', 'package.json': NAMES_VITEST, 'vitest.config.ts': none, 'src/a.test.ts': test2,
    'e2e/vite.config.ts': none, 'e2e/x.test.ts': test2, ...VITEST,
  });
  check(await test('vt-left', {}, '--all'), 1, /SUITE FAIL e2e: vitest ran no test of it from the folder above/, 'a plain folder the one above leaves out');
}

async function vitestCases() {
  await vitestRoots();
  await vitestUnsure();
  repo('vt', {
    '.gitignore': 'node_modules\n',
    'package.json': '{ "devDependencies": { "vitest": "5.0.0" } }\n',
    'vite.config.ts': 'export default {}\n',
    'src/a.ts': 'export const two = 2\n',
    'src/a.test.ts': "import './a'\n// line 2\n",
    'src/lonely.ts': 'export const one = 1\n',
    'e2e/x.test.ts': '\n',
    ...VITEST,
  });
  const cwd = fwd('vt');
  const git = (...a) => execFileSync('git', a, { cwd, env });
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  const add = (file, text = '\n') => fs.appendFileSync(fwd('vt', file), text);
  const green = [/slipway: vitest, \d+ worker\(s\)/, /slipway: pass, full log/];

  check(await test('vt', {}), 2, /this worktree changes nothing against origin\/staging: name files, or --all/, 'nothing changed');

  add('src/a.ts');
  const changed = await test('vt', {}, '--full');
  check(changed, 0, [/no file named, so this runs what your changes touch: vitest run --changed=\w{8} --passWithNoTests$/m, /^VT run --changed=\w{40} --passWithNoTests --reporter=default --reporter=json /m, ...green, /Tests: +1 passed, 1 total/], 'a source changed');
  // Every project is held to the workers of the run, and a smaller number of its own stays.
  const n = /slipway: vitest, (\d+) worker/.exec(changed.out)[1];
  assert.match(changed.out, new RegExp(`held to ${n}/1 1/1 ${n}/1 forks ${n},${n}\\b`), changed.out);
  write('vt-green.txt', changed.out);
  check(await why('vt', fwd('vt-green.txt')), 0, /nothing here is red/, 'a saved green run of vitest');

  add('package.json');
  const whole = await test('vt', {}, '--full');
  check(whole, 0, [/every test, because package\.json changed/, /^VT run --reporter=default /m, ...green], 'package.json changed');
  write('vt-whole.txt', whole.out);
  check(await why('vt', fwd('vt-whole.txt')), 0, /nothing here is red/, 'a saved green run of every vitest test');
  git('commit', '-qam', 'next'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD');

  // A planted red test: the test, the file, the line and the message.
  write('vt/src/red.txt', 'x\n');
  check(await test('vt', {}), 1, [/FAIL src\/a\.test\.ts > adds wrong: AssertionError: expected 2 to be 3$/m, /Tests: +1 failed, 1 passed, 2 total/], 'red');
  check(await why('vt'), 1, [/src\/a\.test\.ts > adds wrong/, /got: AssertionError: expected 2 to be 3$/m, /at src\/a\.test\.ts:2 +\/\/ line 2/, /RESULT: 1 failed test;/], 'why names it');
  fs.rmSync(fwd('vt/src/red.txt'));

  // No test imports the change: that is no pass.
  write('vt/src/none.txt', 'x\n');
  check(await test('vt', {}), 1, [/no test ran, so the run counts as failed/, /no test imports what this worktree changes/], 'no affected test');
  fs.rmSync(fwd('vt/src/none.txt'));

  // Names, a filter, --all, and what would hold the place in the queue.
  check(await test('vt', {}, '--full', 'src/a.test.ts', '-t', 'adds'), 0, [/^VT run \S+\/vt\/src\/a\.test\.ts -t adds --reporter/m, /slipway: pass/], 'a test file');
  check(await test('vt/src', {}, '--full', 'a.ts'), 0, /^VT related --run \S+\/vt\/src\/a\.ts --passWithNoTests --reporter/m, 'a source file');
  check(await test('vt', {}, '--full', '--all'), 0, /^VT run --reporter/m, '--all');
  // Named, and no test of it ran: red, and it says which.
  check(await test('vt', {}, 'src/a.test.ts', 'e2e/x.test.ts'), 1, /SUITE FAIL e2e\/x\.test\.ts: named, but vitest ran no test of it/, 'a test file outside the include');
  check(await test('vt', {}, 'src/a.ts', 'src/lonely.ts'), 1, /SUITE FAIL src\/lonely\.ts: no test imports this file/, 'a source file without tests');
  // A folder named beside a file does not swallow it.
  check(await test('vt', {}, '.', 'e2e/x.test.ts'), 1, /SUITE FAIL e2e\/x\.test\.ts: named, but vitest ran no test of it/, 'a folder and a file outside its include');
  check(await test('vt', {}, '.', 'src/lonely.ts'), 1, /SUITE FAIL src\/lonely\.ts: no test imports this file/, 'a folder and a source without tests');
  // vitest 4 does not see every changed file: every test runs, and the saved output still reads green.
  write('vt/node_modules/vitest/package.json', '{ "version": "4.1.2" }\n');
  add('src/a.ts');
  const old = await test('vt', {}, '--full');
  check(old, 0, [/every test, because vitest 4\.1\.2 does not see every changed file/, /^VT run --reporter/m], 'vitest 4');
  write('vt-old.txt', old.out);
  check(await why('vt', fwd('vt-old.txt')), 0, /nothing here is red/, 'a saved green run of vitest 4');
  check(await test('vt', {}, '--watch'), 2, /--watch keeps vitest open/, 'watch');
  check(await test('vt', {}, 'nothing.ts'), 2, /no such file or folder: nothing\.ts/, 'no such file');
  // A raw vitest run through heavy.sh (the queue hook): held to the grant, not where less is asked for.
  const held = async (config, command, more = {}) => {
    write('vt/vite.config.ts', `export default { test: { ${config} } }\n`);
    const r = await sh('heavy.sh', 'vt', { JT_SLOT_HELD: '1', TD_WORKERS: '3', ...more }, [`echo "got=\$VITEST_MAX_WORKERS/\$VITEST_MAX_FORKS/\$VITEST_MAX_THREADS" ${command}`]);
    return /got=(\d+)\/\1\/\1\b/.exec(r.out)?.[1] ?? r.out;
  };
  // The smallest number asked for anywhere counts, and a serial script or config never takes the limit away.
  for (const [config, command, want, more] of [['', '', '3'], ['maxWorkers: 8', '', '3'], ['maxWorkers: Number(process.env.JT_WORKERS) || 4', '', '3'], ['maxWorkers: 1', '', '1'],
    ['fileParallelism: false', '', '1'], ['', '--no-file-parallelism', '1'], ['', '--maxWorkers=2', '2'], ['', '--maxWorkers 12', '3'], ['maxWorkers: 8 }, x: { maxWorkers: 2', '', '2'],
    ['poolOptions: { forks: { maxForks: 1, minForks: 1 } }', '', '1'], ['poolOptions: { threads: { maxThreads: 2 } }', '', '2'],
    ['', '', '2', { VITEST_MAX_WORKERS: '2', VITEST_MAX_FORKS: '2', VITEST_MAX_THREADS: '2' }], ['', '', '3', { VITEST_MAX_WORKERS: '16' }]]) {
    assert.strictEqual(await held(config, command, more), want, `heavy.sh: ${config} ${command} ${JSON.stringify(more ?? {})}`);
  }
  repo('vt-bare', { 'package.json': '{ "devDependencies": { "vitest": "5.0.0" } }\n', 'a.test.ts': '\n' });
  check(await test('vt-bare', {}, '--all'), 2, /vitest is not installed for /, 'not installed');
}

/** Three crates: b depends on a, c stands alone. */
async function cargoCases() {
  const manifest = (name, more = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${more}`;
  repo('rust', {
    '.gitignore': 'target\n',
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    'crates/a/Cargo.toml': manifest('a'),
    'crates/a/src/lib.rs': 'pub fn two() -> u32 { 2 }\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn is_two() { assert_eq!(super::two(), 2); }\n}\n',
    'crates/b/Cargo.toml': manifest('b', '[dependencies]\na = { path = "../a" }\n'),
    'crates/b/src/lib.rs': 'pub fn four() -> u32 { a::two() + a::two() }\n',
    'crates/b/tests/sum.rs': '#[test]\nfn adds() { assert_eq!(b::four(), 4); }\n',
    'crates/c/Cargo.toml': manifest('c'),
    'crates/c/src/lib.rs': '#[test]\nfn slow() {\n    println!("threads={}", std::env::var("RUST_TEST_THREADS").unwrap_or_default());\n    std::thread::sleep(std::time::Duration::from_secs(4));\n}\n',
  });
  const cwd = fwd('rust');
  execFileSync('cargo', ['generate-lockfile', '--quiet'], { cwd, env });
  const git = (...a) => execFileSync('git', a, { cwd, env });
  const base = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'next'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); };
  const add = (file, text) => fs.appendFileSync(fwd('rust', file), text);
  base();

  check(await test('rust', {}), 2, /nothing this worktree changes is part of a Rust package/, 'nothing changed');
  add('README.md', 'y\n');
  check(await test('rust', {}), 2, /nothing this worktree changes/, 'prose only');
  base();

  // A changed test target runs alone; its planted red is named by why, with test, file, line and message.
  add('crates/b/tests/sum.rs', '#[test]\nfn planted() { assert_eq!(b::four(), 5, "four is off"); }\n');
  check(await test('rust', {}), 101, [/cargo test --no-fail-fast -p b --test sum/, /FAIL crates\/b\/tests\/sum\.rs > planted: .*four is off/, /Tests: +1 failed, 1 passed, 2 total/], 'test file only');
  check(await why('rust'), 1, [/crates\/b\/tests\/sum\.rs > planted/, /got: .*four is off/, /at crates\/b\/tests\/sum\.rs:4 +fn planted/, /RESULT: 1 failed test;/], 'why names it');
  base();

  // A changed source runs its package and those that depend on it, not the others.
  const source = fs.readFileSync(fwd('rust/crates/a/src/lib.rs'), 'utf8');
  write('rust/crates/a/src/lib.rs', source.replace('{ 2 }', '{ 3 }'));
  const src = await test('rust', {});
  check(src, 101, [/cargo test --no-fail-fast -p a -p b$/m, /FAIL crates\/a\/src\/lib\.rs > tests::is_two: /, /FAIL crates\/b\/tests\/sum\.rs > adds: /], 'source of a');
  write('rust/crates/a/src/lib.rs', source);

  // A file every package may read runs everything, and says why.
  add('Cargo.lock', '\n');
  check(await test('rust', {}, '-t', 'is_two'), 0, [/every test, because Cargo\.lock changed/, /--workspace -- is_two/, /slipway: pass/], 'lock file, with a name');
  base();

  // What the compiler refused.
  write('rust/crates/b/src/lib.rs', 'pub fn four() -> u32 { "no" }\n');
  check(await test('rust', {}, '-p', 'b'), 101, /SUITE FAIL crates\/b\/src\/lib\.rs: \[E0308\] mismatched types/, 'compile error');
  check(await why('rust'), 1, [/got: \[E0308\] mismatched types/, /at crates\/b\/src\/lib\.rs:1 /], 'why on a compile error');
  write('rust/crates/b/src/lib.rs', 'pub fn four() -> u32 { a::two() + a::two() }\n');

  // Two packages with a test file of one name: each failure keeps its own file.
  write('rust/crates/a/tests/it.rs', '#[test]\nfn same() { assert_eq!(1, 2); }\n');
  write('rust/crates/c/tests/it.rs', '#[test]\nfn same() { assert_eq!(1, 2); }\n');
  check(await test('rust', {}, '-q'), 101, [/FAIL crates\/a\/tests\/it\.rs > same/, /FAIL crates\/c\/tests\/it\.rs > same/, /Tests: +2 failed/], 'one name, two packages');
  write('rust/crates/a/tests/it.rs', '#[test]\n#[should_panic]\nfn must_panic() {}\n#[test]\nfn fine() { println!("hello"); }\n');
  fs.rmSync(fwd('rust/crates/c/tests'), { recursive: true });
  const shows = await test('rust', {}, 'crates/a/tests/it.rs', '--', '--show-output');
  check(shows, 101, [/FAIL crates\/a\/tests\/it\.rs > must_panic: note: test did not panic as expected/, /Tests: +1 failed, 1 passed/], 'should_panic and --show-output');
  assert.doesNotMatch(shows.out, /FAIL .* > fine/);
  fs.rmSync(fwd('rust/crates/a/tests'), { recursive: true });

  // A file another package compiles in, prose too: that package runs.
  write('rust/crates/b/tests/sum.rs', '#[test]\nfn adds() { assert_eq!(b::four(), 4); }\n');
  write('rust/docs/notes.md', 'two\n');
  add('crates/c/src/lib.rs', 'pub const NOTES: &str = include_str!("../../../docs/notes.md");\n');
  base();
  write('rust/docs/notes.md', 'three\n');
  check(await test('rust', {}), 0, /cargo test --no-fail-fast -p c$/m, 'a compiled-in file outside its package');
  base();
  // A .rs file of another package, taken in by #[path].
  write('rust/crates/b/tests/common/mod.rs', 'pub const N: u32 = 1;\n');
  add('crates/c/src/lib.rs', '#[cfg(test)]\n#[path = "../../b/tests/common/mod.rs"]\nmod common;\n');
  base();
  add('crates/b/tests/common/mod.rs', '// more\n');
  check(await test('rust', {}), 0, /cargo test --no-fail-fast -p b -p c$/m, 'a source file of another package');
  base();
  // Who only tests with a changed package runs, and does not pass it on; a threads number is the workers given.
  write('rust/crates/d/Cargo.toml', manifest('d', '[dev-dependencies]\nc = { path = "../c" }\n'));
  write('rust/crates/d/src/lib.rs', '');
  write('rust/crates/e/Cargo.toml', manifest('e', '[dependencies]\nd = { path = "../d" }\n'));
  write('rust/crates/e/src/lib.rs', '');
  base();
  add('crates/c/src/lib.rs', '// more\n');
  const dev = await test('rust', { TD_WORKERS: '3' }, '--full');
  check(dev, 0, [/cargo test --no-fail-fast -p c -p d$/m, /3 worker\(s\)/], 'a dev-dependency');
  base();

  // A raw cargo command through heavy.sh: the grant holds it, and it waits for the run that uses the folder.
  write('rust/raw.sh', `exec bash "${gate}/heavy.sh" bash -c 'cargo check -q && echo jobs=$CARGO_BUILD_JOBS threads=$RUST_TEST_THREADS'\n`);
  const first = test('rust', {}, '-p', 'c');
  await new Promise((done) => setTimeout(done, 3000));
  const raw = await sh('../rust/raw.sh', 'rust', { TD_WORKERS: '3', CARGO_BUILD_JOBS: '64' }, []);
  check(raw, 0, [/queue: waiting for the cargo run that uses this target folder/, /jobs=3 threads=3/], 'a raw command');
  check(await first, 0, /slipway: pass/, 'the run beside it');

  // Two runs on one target folder: one at a time, and the test threads are the workers given.
  const two = await Promise.all([1, 2].map(() => test('rust', {}, '--full', '-p', 'c', '--', '--nocapture')));
  for (const r of two) check(r, 0, [/threads=[1-9]\d*/, /slipway: pass/], 'both ran');
  assert.match(two.map((r) => r.out).join(), /queue: waiting for the cargo run that uses this target folder/);
}

(async () => { try {
  fs.mkdirSync(fwd('tmp'));
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');

  // Nothing is known here: the message says what to write, and where.
  repo('none', {});
  check(await test('none', {}), 2, [/no jest\.config file, no Cargo\.toml, no package\.json with vitest and no TEAM_TEST_CMD/, /TEAM_TEST_CMD="<command>"/, /none\/\.claude\/team-setup\.env/], 'no tool');

  // The project's own command: its exit code decides, its words and files go behind it, from the top of the worktree.
  repo('own', {
    '.claude/team-setup.env': 'TEAM_TEST_CMD="bash run.sh --fast"\n',
    'run.sh': 'printf "<%s>" "${PWD##*/}" "$@" "workers=$SLIPWAY_WORKERS"; echo; [ -z "${F_RED:-}" ] || { echo "planted: 2 is not 3"; exit 5; }\n',
    'sub/a.spec': '1\n',
  });
  check(await test('own', {}), 0, [/<own><--fast><workers=\d+>/, /runs as it is written, for everything/, /slipway: pass, full log .*run\.log/], 'green');
  check(await test('own/sub', {}, '-k', 'two words', 'a.spec'), 0, /<own><--fast><-k><two words><sub\/a\.spec><workers=\d+>/, 'named');
  check(await why('own'), 1, /no red test run of this worktree is on record/, 'a green run is no red run');

  const red = await test('own', { F_RED: '1' });
  check(red, 5, [/planted: 2 is not 3/, /slipway: exit 5, full log .*run\.log .*slipway why/], 'red');
  const told = [/command run, exit 5, the end of .*run\.log:/, /planted: 2 is not 3/, /RESULT: red \(exit 5\)/];
  check(await why('own/sub'), 1, told, 'why, the latest red run');
  write('red-output.txt', red.out);
  check(await why('none', fwd('red-output.txt')), 1, told, 'why, from the saved output of the run');

  // Words arrive as typed: a Git Bash that Node starts would expand or cut these.
  repo('words', { '.claude/team-setup.env': 'TEAM_TEST_CMD="bash run.sh"\n', 'run.sh': 'printf "<%s>" "$@"; echo\n', 't/a.spec': '1\n' });
  const typed = ['-t', "user's", "cart's", 't/**/*.spec', 'x[1].txt', 'a{b,c}', 'C:\\a b', 'say "hi"', '$HOME', 'two\nlines'];
  // Typed in a shell, as an agent does: the words do not pass from Node to the first bash, which would change them.
  write('typed.sh', `exec bash "${gate}/slipway-test.sh" ${typed.map((w) => `'${w.replace(/'/g, "'\\''")}'`).join(' ')}\n`);
  const got = await sh('../typed.sh', 'words', {}, []);
  assert.ok(got.out.includes(typed.map((w) => `<${w}>`).join('')), `words as typed: ${got.out}`);
  write('words.txt', got.out);
  check(await why('words', fwd('words.txt')), 0, /nothing here is red/, 'a word with a newline');

  // What else a saved output holds is shown, and is red also beside a green run.
  const fine = await test('own', {});
  write('mixed.txt', `${fine.out}src/a.ts(3,5): error TS2322: planted type error\n`);
  check(await why('own', fwd('mixed.txt')), 1, [/holds more than those runs/, /error TS2322: planted type error/], 'an error behind a green run');
  write('clean.txt', fine.out);
  check(await why('own', fwd('clean.txt')), 0, /nothing here is red/, 'a saved green run');
  // A run without a start line: a jest run that waits, or one that was refused before it could say anything else.
  for (const [name, text] of [['queued', 'queue: waiting for a free test slot (JT_SLOTS=1)\n'], ['refused', 'slipway: no such test file: x\n[exited with code 2]\n']]) {
    write(`${name}.txt`, fine.out + text);
    check(await why('own', fwd(`${name}.txt`)), 1, /did not start or has no result/, `a second run that was ${name}`);
  }
  // Also when the second one only waits or was cancelled, and when `tail` cut the start of the first.
  const starts = 'slipway: run jt-1-2 starts\nqueue: waiting for a free test slot (JT_SLOTS=1)\n';
  for (const [name, text] of [['waits', fine.out + starts], ['cancelled', `${fine.out}${starts}slipway: request cancelled in the Slipway queue\n`],
    ['cut', fine.out.trimEnd().split('\n').slice(-2).join('\n') + `\n${starts}`]]) {
    write(`${name}.txt`, text);
    check(await why('own', fwd(`${name}.txt`)), 1, /a run with no end line/, `a second run that ${name}`);
  }

  // A saved --full run: an indented first line, colour codes and no last newline are all its own.
  repo('full', { '.claude/team-setup.env': 'TEAM_TEST_CMD="bash run.sh"\n', 'run.sh': "printf ' RUN  v1\\n\\033[32mok 1\\033[0m\\n2\\n3\\n4\\n5\\n6\\n6 passed'\n" });
  const whole = await test('full', {}, '--full');
  check(whole, 0, [/ok 1/, /^slipway: pass, full log /m], 'full');
  write('full.txt', whole.out);
  check(await why('full', fwd('full.txt')), 0, /nothing here is red/, 'a saved --full run');

  // One queue for every project, and the second run waits for the first.
  write('mark.sh', 'echo "in" >> "$F_MARKS"; sleep 3; echo "out" >> "$F_MARKS"\n');
  repo('one', { '.claude/team-setup.env': `TEAM_TEST_CMD="bash ${fwd('mark.sh')}"\n` });
  repo('two', { '.claude/team-setup.env': `TEAM_TEST_CMD="bash ${fwd('mark.sh')}"\n` });
  const both = await Promise.all(['one', 'two'].map((name) => test(name, { JT_SLOTS: '1', F_MARKS: fwd('marks') })));
  for (const r of both) check(r, 0, /slipway: pass/, 'both ran');
  assert.strictEqual(fs.readFileSync(fwd('marks'), 'utf8'), 'in\nout\nin\nout\n', 'the runs overlap');
  assert.match(both.map((r) => r.out).join(), /queue: waiting for a free test slot/);
  await vitestCases();
  if (spawnSync('cargo', ['--version']).status !== 0) console.log('runner: no cargo here, so the cargo cases did not run');
  else await cargoCases();
  console.log('runner: ok');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left in the temp folder */ }
} })();
