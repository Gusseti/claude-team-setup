// `slipway why` in a throwaway repository with its own origin and a stand-in for jest. `why` and its note run against a short
// stand-in for jt.sh, because the real one takes seconds a run here; the real jt.sh runs once red and once green at the end.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const gate = __dirname.replace(/\\/g, '/');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'why-selftest-')).replace(/\\/g, '/');
const repo = `${root}/repo`;
const runs = `${root}/runs.log`;
const flag = `${root}/flaky.flag`;
const copy = `${root}/gate`;
const JT = `#!/usr/bin/env bash
dir="$TMPDIR/jt-$$-$(date +%s%N)"; mkdir -p "$dir"
node "$STUB" "$@" --outputFile="$dir/result.json" 2> "$dir/jest.log"; code=$?
mark="$TMPDIR/jt-red/stand-in"
if [ $code -ne 0 ] || [ -f "$mark" ]; then node "$(dirname "$0")/why-note.mjs" $code "$dir" "$mark" "\${TD_TICKET:-}" "$@"; fi
cat "$dir/jest.log"; echo "jt: exit $code, full log $dir/jest.log"; exit $code
`;
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const env = {
  ...process.env,
  TMPDIR: `${root}/tmp`, TESTDECK_DATA_DIR: `${root}/data`, TEAM_SETUP_ENV: `${root}/machine.env`,
  TESTDECK_DISABLE: '1', TESTDECK_PORT: '1', JT_SLOT_HELD: '1', STUB_RUNS: runs, STUB: `${repo}/node_modules/jest/bin/jest.js`, STUB_FLAG: flag,
};
for (const k of ['TD_TICKET', 'GATE_EXCL_HELD', 'TEAM_REPO', 'TEAM_PROJECT_ENV', 'RDB_JEST_GUARD', 'TEST_DATABASE_URL', 'JT_OUT_FILE', 'JT_TOTALS_WRAP', 'JT_TIMING_FILE']) delete env[k];
const sh = (cwd, args, more = {}) => {
  const p = spawnSync('bash', args, { cwd, env: { ...env, ...more }, encoding: 'utf8', windowsHide: true });
  return { rc: p.status, out: `${p.stdout}${p.stderr}` };
};
const jt = (files, more) => sh(`${repo}/tests`, [`${copy}/jt.sh`, ...files], more);
const realJt = (files) => sh(`${repo}/tests`, [`${gate}/jt.sh`, ...files]);
const why = (...args) => sh(`${repo}/tests`, [`${copy}/slipway.sh`, 'why', ...args]);
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' }).trim();
const jestRuns = () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').split('\n').filter(Boolean).length : 0);
const randomLog = () => { try { return fs.readFileSync(`${root}/data/random.log`, 'utf8').split('\n').filter(Boolean); } catch { return []; } };

// The stand-in: `*.test.js` holds "expect <n>" (compared with src/value.txt), "flaky" (red while the flag file exists) or "many".
const STUB = `
const fs = require('fs'), path = require('path');
fs.appendFileSync(process.env.STUB_RUNS, process.cwd() + '\\n');
const args = process.argv.slice(2);
const out = args.find((a) => a.startsWith('--outputFile=')).slice(13);
const results = args.filter((a) => /\\.test\\.js$/.test(a) && !a.startsWith('-')).map((f) => {
  const name = path.resolve(f), kind = fs.readFileSync(name, 'utf8').split('\\n')[0].replace('// ', '').trim();
  const value = fs.readFileSync(path.join(path.dirname(name), '..', 'src', 'value.txt'), 'utf8').trim();
  const bad = kind === 'flaky' ? fs.existsSync(process.env.STUB_FLAG) : kind === 'many' ? value !== '1' : value !== kind.split(' ')[1];
  const message = 'Error: expect(received).toBe(expected) // Object.is equality\\n\\nExpected: ' + (kind.split(' ')[1] || 'calm') + '\\nReceived: ' + value + '\\n    at Object.toBe (' + name + ':2:1)';
  const assertionResults = Array.from({ length: kind === 'many' ? 20 : 1 }, (_, i) => ({ status: bad ? 'failed' : 'passed', fullName: 'case ' + i, failureMessages: bad ? [message] : [] }));
  console.error((bad ? 'FAIL ' : 'PASS ') + f);
  return { name, status: bad ? 'failed' : 'passed', message: '', assertionResults };
});
const n = (s) => results.flatMap((r) => r.assertionResults).filter((a) => !s || a.status === s).length;
const red = results.filter((r) => r.status === 'failed').length;
fs.writeFileSync(out, JSON.stringify({ success: !red, startTime: Date.now(), numFailedTests: n('failed'), numPassedTests: n('passed'), numTotalTests: n(), numPendingTests: 0, numFailedTestSuites: red, numPassedTestSuites: results.length - red, numPendingTestSuites: 0, numTotalTestSuites: results.length, testResults: results }));
process.exit(red ? 1 : 0);
`;

try {
  put(env.TEAM_SETUP_ENV, '');
  fs.mkdirSync(env.TMPDIR);
  execFileSync('git', ['init', '-q', '--bare', `${root}/origin.git`]);
  execFileSync('git', ['init', '-q', '-b', 'staging', repo]);
  put(`${repo}/.gitignore`, 'node_modules/\n.claude/worktrees/\n');
  put(`${repo}/.claude/team-setup.env`, 'TEAM_SHARED_INSTALL_WORKTREE="shared"\n');
  put(`${repo}/.claude/team/checks.json`, JSON.stringify({ checks: [], repair: { 'error TS': 'run the type check again' } }));
  put(`${repo}/src/value.txt`, '1\n');
  put(`${repo}/tests/a.test.js`, '// expect 1\nexpect(value).toBe(1);\n');
  put(`${repo}/tests/flaky.test.js`, '// flaky\nexpect(calm).toBe(true);\n');
  put(`${repo}/tests/many.test.js`, '// many\nexpect(value).toBe(1);\n');
  put(`${repo}/node_modules/jest/bin/jest.js`, STUB);
  put(`${copy}/jt.sh`, JT);
  for (const f of ['slipway.sh', 'slipway-why.mjs', 'why-note.mjs', 'checks.mjs', 'config.mjs', 'config.sh', 'nap.sh', 'new-worktree.sh']) fs.copyFileSync(`${gate}/${f}`, `${copy}/${f}`);
  fs.mkdirSync(`${repo}/.claude/worktrees/shared`, { recursive: true });
  git('add', '-A'); git('commit', '-qm', 'base');
  git('remote', 'add', 'origin', `${root}/origin.git`);
  git('push', '-q', 'origin', 'staging');
  git('checkout', '-qb', 'feat');

  assert.deepStrictEqual([why().rc, why('--x').rc, why('a', 'b').rc, why('nowhere.log').rc], [1, 2, 2, 2]);
  assert.match(why().out, /no red test run of this worktree/);

  // A green run with no red before it leaves nothing behind.
  assert.strictEqual(jt(['a.test.js']).rc, 0);
  assert.ok(!fs.existsSync(`${env.TMPDIR}/jt-red`));

  // This branch's own red: jt.sh answers as before, `why` names test, value and line, and staging passes.
  put(`${repo}/src/value.txt`, '2\n');
  const red = jt(['a.test.js'], { TD_TICKET: '77' });
  assert.strictEqual(red.rc, 1, red.out);
  const own = why();
  assert.strictEqual(own.rc, 1, own.out);
  assert.match(own.out, /^tests\/a\.test\.js > case 0\n {2}got: .*Expected: 1 \| Received: 2\n {2}at tests\/a\.test\.js:2 {2}expect\(value\)\.toBe\(1\);\nstaging \([0-9a-f]+\): 1 pass there\nRESULT: your branch causes 1 of 1 red\n$/);
  assert.match(git('worktree', 'list', '--porcelain'), /why-staging\nHEAD [0-9a-f]+\ndetached\nlocked /);
  assert.strictEqual(git('branch', '--list', 'slipway/*'), '');

  // The same run by ticket, by run folder, and by an output file that names the log.
  const folder = /full log (\S+)\/jest\.log/.exec(red.out)[1];
  put(`${root}/output.txt`, red.out);
  for (const named of ['77', folder, `${root}/output.txt`]) assert.match(why(named).out, /RESULT: your branch causes 1 of 1 red/, named);
  assert.strictEqual(why('99').rc, 1);
  assert.match(why('99').out, /no red run with ticket 99/);

  // Staging fails the same way, then differently.
  git('checkout', '-q', '--', '.');
  git('checkout', '-q', 'staging');
  put(`${repo}/src/value.txt`, '2\n');
  git('commit', '-qam', 'staging is red');
  git('push', '-q', 'origin', 'staging');
  git('checkout', '-q', 'feat');
  git('merge', '-q', 'staging');
  assert.strictEqual(jt(['a.test.js']).rc, 1);
  const theirs = why();
  assert.strictEqual(theirs.rc, 0, theirs.out);
  assert.match(theirs.out, /1 fail there the same way\nRESULT: not your branch/);
  put(`${repo}/src/value.txt`, '3\n');
  assert.strictEqual(jt(['a.test.js']).rc, 1);
  assert.match(why().out, /1 fail there differently\nRESULT: treat 1 of 1 red as yours/);

  // A test file this branch changed, or added, is not compared and starts no run.
  put(`${repo}/tests/a.test.js`, '// expect 4\nexpect(value).toBe(4);\n');
  put(`${repo}/tests/new.test.js`, '// expect 9\n');
  assert.strictEqual(jt(['a.test.js', 'new.test.js']).rc, 1);
  let before = jestRuns();
  const changed = why();
  assert.match(changed.out, /staging: your branch changed or added its file|staging: not compared: your branch changed or added its file/);
  assert.strictEqual(jestRuns(), before);
  git('checkout', '-q', '--', '.');
  fs.rmSync(`${repo}/tests/new.test.js`);

  // Twenty red tests are still a short answer.
  put(`${repo}/src/value.txt`, '5\n');
  assert.strictEqual(jt(['many.test.js']).rc, 1);
  const many = why().out.trim().split('\n');
  assert.ok(many.length <= 12, many.join('\n'));
  assert.ok(many.includes('and 17 more (20 red in 1 file)'), many.join('\n'));
  git('checkout', '-q', '--', '.');

  // Random: red and then green on the same code is noted; green on changed code is not.
  put(flag, '');
  assert.strictEqual(jt(['flaky.test.js']).rc, 1);
  fs.rmSync(flag);
  put(`${repo}/src/other.txt`, 'changed\n');
  assert.strictEqual(jt(['flaky.test.js']).rc, 0);
  assert.deepStrictEqual(randomLog(), []);
  fs.rmSync(`${repo}/src/other.txt`);
  assert.strictEqual(jt(['flaky.test.js']).rc, 0);
  assert.strictEqual(randomLog().length, 1);
  assert.match(randomLog()[0], /^\d+\ttests\/flaky\.test\.js\t[0-9a-f]{40}\t.*\/repo$/);
  assert.strictEqual(jt(['flaky.test.js']).rc, 0);
  assert.strictEqual(randomLog().length, 1, 'one red is noted once');

  // A known random file gets exactly one extra run, and both results are said.
  put(flag, '');
  assert.strictEqual(jt(['flaky.test.js']).rc, 1);
  before = jestRuns();
  const again = why();
  assert.strictEqual(jestRuns() - before, 2, 'staging once and one extra run');
  assert.match(again.out, /known random \(1 time\(s\) in 14 days\): first run red, one extra run red again/);
  fs.rmSync(flag);
  const calm = why();
  assert.match(calm.out, /first run red, one extra run passed\nRESULT: not your branch/);
  assert.strictEqual(calm.rc, 0, calm.out);

  // An entry older than 14 days counts no more.
  put(`${root}/data/random.log`, randomLog().map((l) => l.replace(/^\d+/, '1000')).join('\n'));
  put(flag, '');
  assert.strictEqual(jt(['flaky.test.js']).rc, 1);
  assert.doesNotMatch(why().out, /known random/);
  fs.rmSync(flag);

  // Output that is no jest run: its error lines and the project's hint.
  put(`${root}/tsc.txt`, `> tsc\n${'noise\n'.repeat(30)}src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n`);
  const tsc = why(`${root}/tsc.txt`);
  assert.strictEqual(tsc.out, "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\nrepair: run the type check again\nRESULT: not a jest run, so nothing is compared\n");
  assert.strictEqual(tsc.rc, 1);

  // A folder in the staging folder's place that is not its worktree is left alone.
  git('worktree', 'unlock', `${repo}/.claude/worktrees/why-staging`);
  fs.renameSync(`${repo}/.claude/worktrees/why-staging`, `${root}/moved`);
  put(`${repo}/.claude/worktrees/why-staging/keep.txt`, 'mine\n');
  put(`${repo}/src/value.txt`, '6\n');
  assert.strictEqual(jt(['a.test.js']).rc, 1);
  assert.match(why().out, /not the staging worktree of this command; nothing in it was changed/);
  assert.strictEqual(fs.readFileSync(`${repo}/.claude/worktrees/why-staging/keep.txt`, 'utf8'), 'mine\n');

  // The real jt.sh: a red answers as before and leaves what `why` reads, the green after it on the same code writes the list.
  fs.rmSync(`${env.TMPDIR}/jt-red`, { recursive: true, force: true });
  fs.rmSync(`${root}/data`, { recursive: true, force: true });
  git('checkout', '-q', '--', 'src');
  put(flag, '');
  const real = realJt(['flaky.test.js']);
  assert.strictEqual(real.rc, 1, real.out);
  assert.match(real.out, /FAIL flaky\.test\.js > case 0: /);
  const made = /full log \S*\/(jt-[\d-]+)\/jest\.log/.exec(real.out)[1];
  const meta = JSON.parse(fs.readFileSync(`${env.TMPDIR}/${made}/meta.json`, 'utf8'));
  assert.deepStrictEqual([meta.code, meta.cfg, meta.rdb], [1, [], false]);
  fs.rmSync(flag);
  assert.strictEqual(realJt(['flaky.test.js']).rc, 0);
  assert.strictEqual(randomLog().length, 1);

  console.log('slipway-why.selftest: PASS');
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
