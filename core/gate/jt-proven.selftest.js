// Self-check for jt-proven.js: node jt-proven.selftest.js (its own repository in the temp folder, no jest needed).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jt-proven-')));
process.env.TEAM_TMP_DIR = path.join(dir, 'tmp');
const { norm, options, passed, store } = require('./jt-proven');
const SCRIPT = path.join(__dirname, 'jt-proven.js');
const repo = path.join(dir, 'repo');
const tests = path.join(repo, 'tests');
const env = { ...process.env };
for (const n of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[n];
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', ...a], { cwd: repo, env, stdio: 'pipe' });
const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
const call = (args, more = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: tests, env: { ...env, ...more }, encoding: 'utf8' });
const key = (args = ['meta/'], more) => call(['key', ...args], more).stdout;
const names = ['a', 'b', 'c', 'helper', 'spawns', 'stock-race', 'red', 'skips'].map((n) => path.join(tests, 'meta', `${n}.test.js`));

try {
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'work');
  put('.gitignore', 'node_modules/\n');
  put('package.json', '{}');
  for (const n of ['a', 'b', 'c', 'stock-race', 'red', 'skips']) put(`tests/meta/${n}.test.js`, `test('${n}', () => {});\n`);
  put('tests/meta/helper.test.js', "const { run } = require('../support/run');\n");
  put('tests/support/run.js', "exports.run = require('./deep');\n");
  put('tests/support/deep.js', "require('child_process');\n");
  put('tests/meta/spawns.test.js', "import { spawnSync } from 'child_process';\n");
  put('src/x.js', 'module.exports = process.env.MY_SWITCH;\n');
  git('add', '-A');
  git('commit', '-qm', 'one');

  // the key: the whole content, and nothing when it is not known
  const k = key();
  assert.match(k, /^[0-9a-f]{40}$/);
  assert.strictEqual(key(['--files-from', 'x.txt', '--maxWorkers=3', '--ci']), k, 'the list and the worker count do not count');
  assert.notStrictEqual(key(['meta/'], { MY_SWITCH: '1' }), k, 'a variable the repository reads');
  assert.notStrictEqual(key(['--config', 'other.js']), k, 'another config');
  assert.strictEqual(key(['meta/', '-t', 'one']), '', 'a name filter');
  assert.strictEqual(options(['--coverage']), null, 'an unknown option');
  put('new.txt', 'x');
  assert.strictEqual(key(), '', 'an untracked file');
  fs.rmSync(path.join(repo, 'new.txt'));
  put('src/x.js', 'module.exports = 1;\n');
  assert.strictEqual(key(), '', 'an uncommitted change');
  git('commit', '-qam', 'two');
  const k2 = key();
  assert.notStrictEqual(k2, k, 'another content');
  put('node_modules/.package-lock.json', '{}');
  assert.notStrictEqual(key(), k2, 'other installed packages');
  put('node_modules/.prisma/client/schema.prisma', 'model A {}');
  const now = key();
  put('node_modules/.prisma/client/schema.prisma', 'model B {}');
  assert.notStrictEqual(key(), now, 'another generated client');
  git('checkout', '-q', '-b', 'release/v1');
  assert.strictEqual(key(), '', 'a release branch');
  git('checkout', '-q', 'work');

  // what is noted
  const result = { testResults: names.map((name) => ({ name, status: name.includes('red') ? 'failed' : 'passed', assertionResults: [{ status: name.includes('red') ? 'failed' : 'passed' }, ...(name.includes('skips') ? [{ status: 'pending' }] : [])] })) };
  assert.deepStrictEqual(passed(result, tests).map((f) => path.basename(f)), ['a.test.js', 'b.test.js', 'c.test.js'], 'no red, skipping, starting or race file');
  const json = path.join(dir, 'result.json');
  fs.writeFileSync(json, JSON.stringify(result));
  const last = key();
  call(['store', 'f'.repeat(40), json, 'meta/']);
  assert.deepStrictEqual(fs.readdirSync(store()), [], 'another key than now: the content changed during the run');
  call(['store', last, json, 'meta/']);
  assert.strictEqual(fs.readFileSync(path.join(store(), `${last}.txt`), 'utf8').trim().split('\n').length, 3);

  // what is left out, as jest calls the filter: once per project
  const out = path.join(dir, 'proven.txt');
  const filter = (files, more = {}) => {
    fs.rmSync(out, { force: true });
    const r = spawnSync(process.execPath, ['-e', `const f=require(${JSON.stringify(path.join(__dirname, 'jt-filter.js'))});(async()=>{const a=${JSON.stringify(files)};const x=await f(a);const y=await f([]);console.log(JSON.stringify([...x.filtered,...y.filtered]))})()`], { cwd: tests, env: { ...env, JT_PROVEN_KEY: last, JT_PROVEN_OUT: out, ...more }, encoding: 'utf8' });
    return JSON.parse(r.stdout).map((f) => path.basename(f, '.test.js'));
  };
  const ran = filter(names);
  assert.ok(ran.includes('a') && ['helper', 'spawns', 'stock-race', 'red', 'skips'].every((n) => ran.includes(n)), 'the first proven file is a control, the others run');
  const lines = fs.readFileSync(out, 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 3);
  assert.ok(lines.includes(`control\t${names[0]}`));
  assert.strictEqual(ran.length + lines.filter((l) => l.startsWith('proven')).length, names.length, 'every file runs or is named as proven');
  const list = path.join(dir, 'list.txt');
  fs.writeFileSync(list, 'meta/b.test.js\nmeta/red.test.js\n');
  assert.deepStrictEqual(filter(names, { JT_FILES_FROM: list }), ['b', 'red'], 'a list keeps its own files only');
  assert.strictEqual(filter(names, { JT_PROVEN_KEY: 'e'.repeat(40) }).length, names.length, 'an unknown key leaves nothing out');
  const old = path.join(store(), `${last}.txt`);
  fs.writeFileSync(old, `${Date.now() - 13 * 3600e3}\t${norm(names[0])}\n`);
  assert.strictEqual(filter(names).length, names.length, 'after 12 hours the file runs again');

  // a red control switches it off
  call(['off', 'red on content it passed on: meta/a.test.js']);
  assert.strictEqual(key(), '', 'off: no key, so every file runs');
  console.log('jt-proven selftest: ok');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
