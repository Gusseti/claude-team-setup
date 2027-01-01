// `slipway why` in one throwaway repository (its own origin) with a stand-in for jest. The command and its note are called in
// this process; a red run is written here the way jt.sh leaves it. Only the runs `why` itself starts go through a short
// stand-in for jt.sh, and jt.sh's own `_jt_note` runs once, taken out of the real file: a whole jt.sh run takes seconds.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');

const gate = __dirname.replace(/\\/g, '/');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'why-selftest-'))).replace(/\\/g, '/');
const repo = `${root}/repo`;
const tests = `${repo}/tests`;
const wt = `${repo}/.claude/worktrees/why-staging`;
const copy = `${root}/gate`;
const runs = `${root}/runs.log`;
const flag = `${root}/flaky.flag`;
const tmp = `${root}/tmp`;
const mark = `${tmp}/jt-red/this`;
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
// The environment of this process is the one the functions read.
for (const k of [...Object.keys(process.env).filter((n) => n.startsWith('TEAM_')), 'TD_TICKET', 'GATE_EXCL_HELD', 'RDB_JEST_GUARD', 'TEST_DATABASE_URL', 'SLIPWAY_WHY_RUN', 'JT_OUT_FILE', 'JT_TOTALS_WRAP', 'JT_TIMING_FILE']) delete process.env[k];
Object.assign(process.env, { TMPDIR: tmp, TESTDECK_DATA_DIR: `${root}/data`, TEAM_SETUP_ENV: `${root}/machine.env`, TESTDECK_PORT: '0', JT_SLOT_HELD: '1', STUB_RUNS: runs, STUB_FLAG: flag });

const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' }).trim();
const jestRuns = () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').split('\n').filter(Boolean) : []);
const randomLog = () => { try { return fs.readFileSync(`${root}/data/random.log`, 'utf8').split('\n').filter(Boolean); } catch { return []; } };

// The stand-in for jest. The first line of a test file says its kind; "expect <n>" is compared with src/value.txt.
function jest(cwd, args, out) {
  const results = args.map((f) => {
    const name = path.resolve(cwd, f), kind = fs.readFileSync(name, 'utf8').split('\n')[0].replace('// ', '').trim();
    const src = (file) => path.join(path.dirname(name), '..', 'src', file);
    const value = fs.readFileSync(src('value.txt'), 'utf8').trim();
    const at = (file, line) => '\n    at Object.toBe (' + file + ':' + line + ':1)';
    const said = {
      other: () => 'Error: one\ntwo\nthree\nfour ' + fs.readFileSync(src('other.txt'), 'utf8').trim() + at(name, 2),
      helper: () => 'Error: the helper says no' + at(src('helper.js'), 1),
      slow: () => 'thrown: "Exceeded timeout of 5000 ms for a test."' + at(name, 2),
      // One helper assertion, called from the first or the second of two identical lines.
      twice: () => 'Error: status 500' + at(src('helper.js'), 1) + at(name, fs.readFileSync(src('other.txt'), 'utf8').trim() === 'there' ? 2 : 3),
    }[kind] || (() => 'Error: expect(received).toBe(expected)\n\nExpected: ' + (kind.split(' ')[1] || 'calm') + '\nReceived: ' + value + at(name, 2));
    const bad = kind === 'flaky' ? fs.existsSync(process.env.STUB_FLAG) : kind === 'many' ? value !== '1' : kind.startsWith('expect') ? value !== kind.split(' ')[1] : true;
    const assertionResults = Array.from({ length: kind === 'many' ? 20 : 1 }, (_, i) => ({ status: bad ? 'failed' : 'passed', fullName: 'case ' + i, failureMessages: bad ? [said()] : [] }));
    // A file with a skipped test is "focused" when it is not red.
    return { name, status: bad ? 'failed' : kind === 'flaky' ? 'focused' : 'passed', message: '', assertionResults };
  });
  const red = results.some((r) => r.status === 'failed');
  fs.writeFileSync(out, JSON.stringify({ success: !red, startTime: Date.now(), testResults: results }));
  return red ? 1 : 0;
}

// What the runs of `why` start in place of jt.sh.
const STUB = `
const fs = require('fs'), path = require('path');
${jest}
const args = process.argv.slice(3);
fs.appendFileSync(process.env.STUB_RUNS, [process.env.SLIPWAY_WHY_RUN, ...args].join(' ') + '\\n');
process.exit(jest(process.cwd(), args.filter((a) => /\\.test\\.js$/.test(a)), process.argv[2]));
`;
const JT = `#!/usr/bin/env bash
dir="$TMPDIR/jt-$$-1"; mkdir -p "$dir"
node "$STUB" "$dir/result.json" "$@"; code=$?
echo "jt: exit $code, full log $dir/jest.log"; exit $code
`;

async function main() {
  put(process.env.TEAM_SETUP_ENV, '');
  fs.mkdirSync(tmp);
  execFileSync('git', ['init', '-q', '-b', 'staging', repo]);
  put(`${repo}/.gitignore`, 'node_modules/\n.claude/worktrees/\n');
  put(`${repo}/.claude/team-setup.env`, 'TEAM_SHARED_INSTALL_WORKTREE="shared"\n');
  put(`${repo}/.claude/team/checks.json`, JSON.stringify({ checks: [], repair: { 'error TS': 'run the type check again' } }));
  put(`${repo}/src/value.txt`, '1\n');
  put(`${repo}/src/other.txt`, 'there\n');
  put(`${repo}/src/helper.js`, 'check(1);\n');
  put(`${tests}/jest.config.js`, 'module.exports = {};\n');
  for (const [file, kind] of [['a', 'expect 1'], ['flaky', 'flaky'], ['gone', 'expect 1'], ['many', 'many'], ['other', 'other'], ['helper', 'helper'], ['slow', 'slow'], ['twice', 'twice']]) put(`${tests}/${file}.test.js`, `// ${kind}\nexpect(value).toBe(1);\nexpect(value).toBe(1);\n`);
  put(`${copy}/jt.sh`, JT);
  put(`${root}/stub.js`, STUB);
  process.env.STUB = `${root}/stub.js`;
  for (const f of ['slipway-why.mjs', 'why-note.mjs', 'checks.mjs', 'config.mjs', 'config.sh', 'nap.sh', 'new-worktree.sh']) fs.copyFileSync(`${gate}/${f}`, `${copy}/${f}`);
  fs.mkdirSync(`${repo}/.claude/worktrees/shared`, { recursive: true });
  git('add', '-A'); git('commit', '-qm', 'base');
  git('remote', 'add', 'origin', repo);
  git('checkout', '-qb', 'feat');
  process.chdir(tests);

  const command = await import(pathToFileURL(`${copy}/slipway-why.mjs`).href);
  const { failuresOf, note, passedIn, randomSeen, treeOf } = await import(pathToFileURL(`${copy}/why-note.mjs`).href);

  // The line "got": both sides of a diff, and the own error of a program that failed inside the test.
  const { got } = command;
  const stack = '\n    at Object.x (D:/r/tests/a.test.js:2:1)';
  assert.strictEqual(got(`Error: expect(received).toMatchObject(expected)\n\n- Expected  - 1\n+ Received  + 1\n\n  Object {\n-   "ok": false,\n+   "ok": true,\n  }${stack}`), 'expected "ok": false, | received "ok": true,');
  assert.strictEqual(got(`Error: no result: node:internal/loader:1\n  throw err;\n  ^\n\nError: Cannot find module 'x'${stack}`), "Error: no result: node:internal/loader:1 | Error: Cannot find module 'x'");
  const why = (...args) => {
    const said = [];
    const log = console.log;
    console.log = (text) => said.push(text);
    try { const rc = command.why(args); return { rc, out: `${said.join('\n')}\n` }; } finally { console.log = log; }
  };
  // One run as jt.sh leaves it: the hash before jest, result.json, the log, the summary and the note.
  let n = 0;
  const run = (files, { ticket = '', args = [] } = {}) => {
    const dir = `${tmp}/jt-9-${++n}`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${dir}/tree`, treeOf(repo));
    const code = jest(tests, files, `${dir}/result.json`);
    const summary = `${code ? 'FAIL x > y: z\n' : ''}jt: ${code ? `exit 1, full log ${dir}/jest.log` : `pass, full log ${dir}/jest.log (run folder with result.json)`}\n`;
    fs.writeFileSync(`${dir}/jest.log`, '');
    fs.writeFileSync(`${dir}/summary.txt`, summary);
    if (code || fs.existsSync(mark)) note([String(code), dir, mark, ticket, ...args, ...files]);
    return { dir, code, summary: `jt: --maxWorkers=8\n${summary}` };
  };
  const output = (text) => { put(`${root}/output.txt`, text); return `${root}/output.txt`; };
  const lastLine = (said) => said.out.trim().split('\n').pop();

  // Wrong use, and no red run on record.
  assert.deepStrictEqual([why().rc, why('--x').rc, why('nowhere.log').rc], [1, 2, 2]);

  // Output that is no jest run: its error lines and the project's hint.
  const tscLine = "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.";
  assert.deepStrictEqual(why(output(`> tsc\n${'noise\n'.repeat(30)}${tscLine}\n`)), { rc: 1, out: `${tscLine}\nrepair: run the type check again\nRESULT: not a jest run, so nothing is compared\n` });

  // An afterAll error stands only in the file's message, beside the failed test (the form jest writes).
  const both = { testResults: [{ name: `${repo}/x.test.js`, status: 'failed', message: '  ● one\n\n    Expected: 2\n\n  ● Test suite failed to run\n\n    cleanup broke\n', assertionResults: [{ status: 'failed', fullName: 'one', failureMessages: ['Error: x'] }] }] };
  assert.deepStrictEqual(failuresOf(both, repo).map((f) => [f.name, /cleanup broke/.test(f.message)]), [['one', false], ['', true]]);
  assert.strictEqual(passedIn(both, repo, { suite: 'x.test.js', name: '' }), false);

  // This branch's own red: test, value and line; staging passes, in a locked, detached worktree of its own. The branch lacks a
  // commit of staging.
  git('checkout', '-q', 'staging');
  git('commit', '-q', '--allow-empty', '-m', 'one more');
  git('checkout', '-q', 'feat');
  put(`${repo}/src/value.txt`, '2\n');
  run(['a.test.js'], { ticket: '77' });
  const own = why();
  assert.strictEqual(own.rc, 1, own.out);
  assert.match(own.out, /^tests\/a\.test\.js > case 0\n {2}got: .*Expected: 1 \| Received: 2\n {2}at tests\/a\.test\.js:2 {2}expect\(value\)\.toBe\(1\);\ncompared with clean staging [0-9a-f]+\nyour branch lacks 1 commit of staging, which may hold the repair: take staging in and run again\nRESULT: 1 of 1 failed tests pass on clean staging\n$/);
  assert.match(git('worktree', 'list', '--porcelain'), /why-staging\nHEAD [0-9a-f]+\ndetached\nlocked /);
  assert.strictEqual(git('branch', '--list', 'slipway/*'), '');
  assert.match(jestRuns()[0], /^1 /, 'the run of why is marked, so jt.sh leaves it out of the memory');

  // A second question starts nothing, and a run is also named by its ticket.
  let before = jestRuns().length;
  assert.deepStrictEqual(why('77'), own);
  assert.strictEqual(jestRuns().length, before);

  // A test this branch changed or added is not compared.
  put(`${tests}/a.test.js`, '// expect 4\nexpect(value).toBe(4);\n');
  put(`${tests}/new.test.js`, '// expect 9\n');
  run(['a.test.js'], { ticket: '78' });
  run(['new.test.js'], { ticket: '78' });
  // Every red run of a ticket is taken.
  assert.match(why('78').out, /staging: not compared: your branch changed or added its file\nRESULT: 2 of 2 failed tests not compared/);
  assert.strictEqual(jestRuns().length, before);
  // Exit 0 only where nothing is red.
  git('checkout', '-q', '--', '.');
  const green = run(['a.test.js']);
  for (const input of [green.dir, output(green.summary)]) assert.deepStrictEqual(why(input), { rc: 0, out: 'RESULT: nothing here is red\n' });
  // A saved output with a run that never started or has no result is not green, whatever else in it passed.
  const preamble = 'slipway: no file named, so this runs the 2 test file(s) this worktree adds or changes\n';
  const refusal = 'slipway: no such test file: x.test.js\n';
  for (const [what, text] of [
    ['a second run that waits in the file queue', `${green.summary}queue: waiting for a free test slot (/t/slots)\n`],
    ['a second run that waits in Slipway', `${green.summary}queue: waiting in Slipway, position 2: no free cores\n`],
    ['a second run that waits for RAM', `${green.summary}queue: waiting for RAM (900 MB free)\n`],
    ['a second run that has only said what it will run', `${green.summary}${preamble}`],
    ['a later run that was refused', `${green.summary}${refusal}[exited with code 2]\n`],
    ['an earlier run that was refused', `${refusal}${green.summary}`],
    ['a later run that was cancelled', `${green.summary}queue: waiting in Slipway, position 2\nslipway: request cancelled in the Slipway queue\n`],
    ['a command that failed behind the run', `${green.summary}[exited with code 1]\n`],
  ]) {
    const said = why(output(text));
    assert.ok(said.rc === 1 && !/nothing here is red/.test(said.out), `${what}: ${said.out}`);
  }
  const stored = `${green.summary.split('\n').find((l) => l.startsWith('jt: pass'))}\n`;
  // What a run says itself leaves it green.
  for (const text of [`${preamble}queue: waiting for a free test slot (/t/slots)\n${green.summary}[exited with code 0]\n`,
    `${green.summary}${green.summary}slipway: two runs: without the real database PASS, with it PASS\n`,
    `${green.summary}${stored}jt: (cached 3m ago; TESTDECK_NO_CACHE=1 reruns)\n`]) assert.deepStrictEqual(why(output(text)), { rc: 0, out: 'RESULT: nothing here is red\n' }, text);
  // A command that is over (exit 0) does not wait, and the lines a green run says by itself are no reason.
  // Its summary stands for the run that was queued again, which prints the only end line.
  const requeue = 'jt: --maxWorkers=4\nslipway: low RAM, this run was stopped and requeued\nqueue: waiting for RAM (900 MB free)\njt: --maxWorkers=2\n';
  for (const [what, text] of [
    ['a later command that queued and said nothing', `${green.summary}queue: waiting in Slipway, position 1\n[exited with code 0]\n`],
    ['lane lines', `rdb-lock: taking over stale lock /t/l (owner pid '1')\nrdb-lock: waiting for a free lane (A pid 1: x)\nrdb-lock: not in use, its MySQL 9.7.4 or its Redis does not answer: lane C (MySQL :3, Redis :4). Start it and waiting runs take it.\nrdb-lock: the Redis of lane B (:2) does not answer; starting it for this run\nrdb-lock: forced lane C (MySQL :3) is stopped; starting it for this run\nrdb-lock: lane B (MySQL :1) is stopped; starting it for this run\nrdb-lock: lane B (MySQL :1, Redis :2)\n${green.summary}`],
    ['fewer workers for RAM', `jt: 3000 MB free RAM carries 1 worker(s), not 4 (TEAM_JT_WORKER_MB 700, reserve 2048 MB)\n${green.summary}`],
    ['another node', `jt: warning: node 26.1.0 runs this, but package.json asks for engines.node ">=20 <23"\n${green.summary}`],
    ['a run that was stopped for RAM and queued again', `${requeue}${stored}`],
    ...['the generated Prisma client is made again', 'the project does not say whether it needs one', 'lost the broker while waiting; the file queue takes over', 'it was restarted while this run waited; asking again', 'this runs every test, because there is no common commit with origin/staging', 'every test in app, because Cargo.lock changed']
      .map((said) => [said, `slipway: ${said}\n${green.summary}`]),
  ]) assert.deepStrictEqual(why(output(text)), { rc: 0, out: 'RESULT: nothing here is red\n' }, what);
  for (const [what, text] of [
    ['a killed run behind a cached answer', `jt: --maxWorkers=4\n${stored}jt: (cached 3m ago; TESTDECK_NO_CACHE=1 reruns)\n`],
    ['a killed run behind a joined answer', `jt: --maxWorkers=4\n${stored}jt: (joined an identical run)\n[exited with code 0]\n`],
    ['another command that the app being closed refused', `slipway: the Slipway app does not answer on port 5000, so nobody can say that no job runs. Nothing was changed.\n${green.summary}[exited with code 0]\n`],
    ['a lane that refused', `rdb-lock: refusing: TEST_REDIS_URL must be loopback only\n${green.summary}`],
    ['an earlier command that failed', `${green.summary}[exited with code 2]\n${green.summary}[exited with code 0]\n`],
  ]) {
    const said = why(output(text));
    assert.ok(said.rc === 1 && !/nothing here is red/.test(said.out), `${what}: ${said.out}`);
  }
  git('checkout', '-q', '--', '.');
  fs.rmSync(`${tests}/new.test.js`);

  // Staging is red too, and one test file is gone there.
  git('checkout', '-q', 'staging');
  put(`${repo}/src/value.txt`, '2\n');
  git('rm', '-q', 'tests/gone.test.js');
  git('commit', '-qam', 'staging is red');
  git('checkout', '-q', 'feat');
  put(`${repo}/src/value.txt`, '2\n');
  const same = run(['a.test.js']);
  const red = why(output(same.summary));
  assert.strictEqual(red.rc, 1, red.out);
  assert.match(red.out, /\nRESULT: 1 of 1 failed tests also fail on clean staging, the same way\n$/);
  before = jestRuns().length;

  // Everything else in the input that is red or unclear is said: another tool, a run still going, a line of jt.sh.
  const tsc = why(output(`${tscLine}\n${same.summary}`));
  assert.ok(tsc.rc === 1 && tsc.out.includes(tscLine), tsc.out);
  assert.match(why(output(`${same.summary}jt: --maxWorkers=8\n`)).out, /no end line/);
  assert.match(why(output(`jt: refused: no test file given\n${same.summary}`)).out, /\njt: refused: no test file given\n/);
  const plain = fs.readFileSync(`${same.dir}/summary.txt`, 'utf8');
  fs.writeFileSync(`${same.dir}/summary.txt`, `jt: the pattern "x" matched no test file, so the run counts as failed\n${plain}`);
  assert.match(why(same.dir).out, /matched no test file/);
  fs.writeFileSync(`${same.dir}/summary.txt`, plain);
  // A fetch that fails leaves an older staging: and said.
  git('remote', 'set-url', 'origin', `${root}/nowhere`);
  const older = why(same.dir);
  assert.ok(older.rc === 1 && /fetch failed: an older one/.test(older.out), older.out);
  git('remote', 'set-url', 'origin', repo);
  assert.strictEqual(jestRuns().length, before);
  // A meta.json that cannot be read is not written over.
  fs.writeFileSync(`${same.dir}/meta.json`, '{');
  why(same.dir);
  assert.strictEqual(fs.readFileSync(`${same.dir}/meta.json`, 'utf8'), '{');

  // The same way means the whole error and every frame in the repository, never a timeout. Two runs in one input are both taken,
  // and more than 20 red tests are still a short answer.
  put(`${repo}/src/other.txt`, 'here\n');
  put(`${repo}/src/helper.js`, 'check(2);\n');
  const mixed = run(['many.test.js', 'other.test.js', 'helper.test.js', 'slow.test.js', 'twice.test.js', 'gone.test.js']);
  const two = why(output(`${same.summary}${mixed.summary}`));
  assert.ok(two.rc === 1 && two.out.trim().split('\n').length <= 12, two.out);
  assert.match(two.out, /\nand \d+ more \(26 red in 7 files\)\n/);
  assert.match(two.out, /not compared: its file is not on staging\nRESULT: 21 of 26 failed tests also fail on clean staging, the same way, 4 fail there differently or by time, 1 not compared\n$/);
  git('checkout', '-q', '--', '.');

  // The staging folder: held, left behind and not ours. None of these starts a run or changes a file there.
  put(`${repo}/src/value.txt`, '2\n');
  const next = run(['a.test.js'], { args: [`--config=${tests}/jest.config.js`] });
  const lock = path.join(os.tmpdir(), `slipway-why-${require('node:crypto').createHash('sha1').update(repo.toLowerCase()).digest('hex').slice(0, 10)}.lock`);
  const refused = (re) => { const said = why(next.dir); assert.ok(said.rc === 1 && re.test(said.out), said.out); };
  before = jestRuns().length;
  put(lock, String(process.pid));
  refused(/another `why` is using the staging folder/);
  const dead = '2147483647'; // no process has it; the id of an ended one is given out again on a busy computer
  put(lock, dead);
  put(`${lock}.run`, String(process.pid));
  refused(/still going there/);
  fs.rmSync(`${lock}.run`);
  put(`${wt}/left.txt`, 'by a test\n');
  put(lock, dead);
  refused(/a run left left\.txt in \.claude\/worktrees\/why-staging: delete it there and ask again/);
  fs.rmSync(`${wt}/left.txt`);
  git('worktree', 'unlock', wt);
  fs.renameSync(wt, `${root}/moved`);
  put(`${wt}/keep.txt`, 'mine\n');
  refused(/not the staging worktree of this command; nothing in it was changed/);
  assert.strictEqual(fs.readFileSync(`${wt}/keep.txt`, 'utf8'), 'mine\n');
  fs.rmSync(wt, { recursive: true });
  // new-worktree.sh that fails after it made the folder.
  const real = fs.readFileSync(`${copy}/new-worktree.sh`);
  git('worktree', 'prune');
  put(`${copy}/new-worktree.sh`, 'git worktree add -q -b "$2" ".claude/worktrees/$1" "$3"; exit 3\n');
  refused(/could not be made \(exit 3\)/);
  fs.writeFileSync(`${copy}/new-worktree.sh`, real);
  assert.strictEqual(jestRuns().length, before);
  // A change a test made to a tracked file is discarded, and a config of this checkout is the one of the staging folder.
  fs.writeFileSync(`${wt}/src/value.txt`, '9\n');
  assert.match(why(next.dir).out, /RESULT: 1 of 1 failed tests also fail on clean staging/);
  assert.strictEqual(fs.readFileSync(`${wt}/src/value.txt`, 'utf8').trim(), '2');
  assert.ok(jestRuns().pop().includes(`--config=${wt}/tests/jest.config.js`), jestRuns().pop());
  const outside = run(['a.test.js'], { args: [`--config=${root}/other.config.js`] });
  assert.match(why(outside.dir).out, /config outside this checkout/);
  git('checkout', '-q', '--', '.');

  // Random: red and then green of the same files on the same code, by test and error.
  fs.rmSync(`${tmp}/jt-red`, { recursive: true, force: true });
  const flaky = (red, files = ['flaky.test.js']) => { if (red) put(flag, ''); else fs.rmSync(flag, { force: true }); return run(files); };
  flaky(true);
  put(`${repo}/src/loose.txt`, 'changed\n');
  flaky(false);
  fs.rmSync(`${repo}/src/loose.txt`);
  flaky(false, ['flaky.test.js', 'a.test.js']);
  put(`${tests}/flaky.test.js`, '// flaky\n// changed here\n');
  flaky(true);
  flaky(false);
  git('checkout', '-q', '--', '.');
  assert.deepStrictEqual(randomLog(), [], 'changed code, other files or a changed test file teach nothing');
  fs.rmSync(`${tmp}/jt-red`, { recursive: true, force: true });
  flaky(true);
  flaky(false);
  flaky(false);
  assert.strictEqual(randomLog().length, 1);
  assert.match(randomLog()[0], /^\d+\ttests\/flaky\.test\.js\t[0-9a-f]{40}\t.*\/repo\t"case 0"\t[0-9a-f]{40}$/);
  assert.strictEqual(randomSeen(repo, Date.now() / 1000 + 15 * 86400).size, 0);

  // A random test gets exactly one extra run, and its outcome is said.
  for (const [again, word] of [[false, 'green'], [true, 'red again']]) {
    const red = flaky(true);
    if (!again) fs.rmSync(flag);
    before = jestRuns().length;
    const said = why(red.dir);
    assert.strictEqual(jestRuns().length - before, 2, 'staging once and one extra run');
    assert.ok(said.rc === 1 && lastLine(said).endsWith(`; known as random: red, then ${word}`), said.out);
    assert.deepStrictEqual(why(red.dir), said);
    assert.strictEqual(jestRuns().length - before, 2);
  }
  // Another error of the same test is not the known one.
  put(`${repo}/src/value.txt`, '7\n');
  assert.doesNotMatch(why(flaky(true).dir).out, /random/);
  git('checkout', '-q', '--', '.');
  fs.rmSync(flag);

  // jt.sh calls `_jt_note` before both of its exits. A green run without an earlier red and a run of `why` leave nothing; a red
  // leaves what `why` reads, with the hash taken before jest.
  const jtSh = fs.readFileSync(`${gate}/jt.sh`, 'utf8');
  assert.strictEqual(jtSh.match(/^ *_jt_note "\$CODE"\n *exit "\$CODE"$/gm).length, 2);
  fs.rmSync(`${tmp}/jt-red`, { recursive: true, force: true });
  const seen = `${tmp}/jt-9-99`;
  put(flag, '');
  fs.mkdirSync(seen);
  jest(tests, ['flaky.test.js'], `${seen}/result.json`);
  put(`${copy}/note.sh`, `${/^_jt_note\(\) \{\n[\s\S]*?\n\}\n/m.exec(jtSh)[0]}${/^_jt_tree_pid=""\n[\s\S]*?\nfi\n/m.exec(jtSh)[0].replace('_jt_tree_pid=""', 'DIR="$1"; _jt_orig=(flaky.test.js)')}
_jt_note 0; SLIPWAY_WHY_RUN=1 _jt_note 1; [ ! -e "$TMPDIR/jt-red" ] || exit 3
_jt_note 1
`);
  execFileSync('bash', [`${copy}/note.sh`, seen], { cwd: tests });
  const meta = JSON.parse(fs.readFileSync(`${seen}/meta.json`, 'utf8'));
  assert.deepStrictEqual([meta.code, meta.cfg, meta.rdb, meta.tree], [1, [], false, treeOf(repo)]);

  console.log('slipway-why.selftest: PASS');
}

const start = process.cwd();
main().finally(() => {
  process.chdir(start);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}).catch((e) => { console.error(e); process.exitCode = 1; });
