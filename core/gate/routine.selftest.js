// routine.mjs tick and run core against a made-up repository, its own bare origin, a made-up test command and a stand-in
// for jt.sh. On Windows the PATH is that of a GUI program (git and System32, where `bash` may be the one of WSL).
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync, spawn, spawnSync } = require('node:child_process');

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'routine-selftest-'))).replace(/\\/g, '/');
const [repo, origin, userHome, state] = ['repo', 'origin.git', 'home', 'state'].map((n) => `${root}/${n}`);
const coreLog = `${repo}/.claude/reports/core.log`;
const wt = `${repo}/.claude/worktrees/core-run`;
const script = `made-up-set-${path.basename(root).slice(-6)}.mjs`; // a name no other process on this computer holds
const files = { mode: `${root}/mode`, runs: `${root}/runs`, jt: `${root}/jt.calls`, jtMode: `${root}/jt.mode` };
const HOUR = 3600_000;
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const json = (file) => JSON.parse(read(file) || '{}');
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (file, text) => { put(`${repo}/${file}`, text); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', file); git(repo, 'push', '-q', 'origin', 'staging'); return git(repo, 'rev-parse', 'HEAD'); };

const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('TEAM_')) delete env[k];
Object.assign(env, {
  HOME: userHome, USERPROFILE: userHome, ROUTINE_STATE_DIR: state, TEAM_SETUP_ENV: `${root}/machine.env`,
  ROUTINE_JT: `${root}/jt.sh`, MADE_MODE: files.mode, MADE_RUNS: files.runs, MADE_JT: files.jt, MADE_JT_MODE: files.jtMode,
});
if (process.platform === 'win32') {
  let dir = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  while (path.dirname(dir) !== dir && !fs.existsSync(path.join(dir, 'cmd', 'git.exe'))) dir = path.dirname(dir);
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  env.PATH = `${path.join(dir, 'cmd')};${env.SystemRoot}\\System32`;
}
const routine = (...args) => spawnSync(process.execPath, [`${__dirname}/routine.mjs`, ...args], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
const tick = () => {
  const r = routine('tick');
  assert.strictEqual(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
  return { due: lines.filter((l) => l[0] === 'DUE').map((l) => l[1]), problems: lines.filter((l) => l[0] === 'PROBLEM').map(([, key, age, text]) => ({ key, age, text })), raw: r.stdout };
};
const results = () => read(coreLog).split('\n').filter(Boolean);
const lastLine = () => results().at(-1);
const runCore = (mode, jtMode = 'green', status = 0) => {
  put(files.mode, mode);
  put(files.jtMode, jtMode);
  const r = routine('run', 'core');
  assert.strictEqual(r.status, status, `${r.stderr}\n${logs()}`);
  assert.strictEqual(r.stdout, '', 'a run writes nothing to the console');
};
const logs = () => fs.readdirSync(`${state}/routine-logs`).sort().map((f) => `--- ${f}\n${read(`${state}/routine-logs/${f}`)}`).join('\n').slice(-3000);
const runCount = () => read(files.runs).split('\n').filter(Boolean).length;
const slotBefore = (ms) => new Date(Date.now() - ms).toISOString().slice(11, 16);
const machine = (extra = '') => put(`${root}/machine.env`, [
  `TEAM_REPO="${repo}"`, 'TEAM_INTEGRATION_BRANCH="staging"', 'TEAM_SHARED_INSTALL_WORKTREE="wShared"', 'TEAM_SECOND_HOMES="$HOME/.claude-2"', extra].join('\n'));
const coreKeys = () => [`TEAM_CORE_CMD="node scripts/${script}"`, 'TEAM_CORE_LOG=".claude/reports/core.log"', 'TEAM_CORE_WORKTREE="core-run"',
  'TEAM_CORE_PATHS="server tests"', `TEAM_CORE_AT="${slotBefore(120_000)}"`].join('\n');

async function main() {
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(userHome, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'staging', origin]);
  execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' });
  git(repo, 'checkout', '-q', '-b', 'staging');
  put(`${repo}/.gitignore`, '.claude/\n');
  put(`${repo}/tests/flows/a.test.ts`, '// a\n');
  const first = commit(`scripts/${script}`, `import fs from 'node:fs';
const mode = fs.readFileSync(process.env.MADE_MODE, 'utf8');
fs.appendFileSync(process.env.MADE_RUNS, process.cwd() + '\\n');
if (mode === 'pass') console.log('Tests:       7 passed, 7 total\\nCORE SET: PASS (2 suites)');
if (mode === 'red') { console.log('CORE RED: stock: flows/a.test.ts\\nCORE RED: orders: flows/b.test.ts\\nCORE SET: FAIL (stock, orders)'); process.exitCode = 1; }
if (mode === 'exit3') process.exit(3);
if (mode === 'crash') process.exit(1);
`);
  put(`${root}/jt.sh`, `#!/usr/bin/env bash
{ echo "cwd=\${PWD##*/} $1 $2 nocache=$TESTDECK_NO_CACHE"; cat "$3"; } >> "$MADE_JT"
case "$(cat "$MADE_JT_MODE")" in
  red) echo "FAIL flows/a.test.ts > recovers a lost connection: expected 1"; exit 1 ;;
  load) echo "SUITE FAIL flows/a.test.ts: spawnSync ENOBUFS"; exit 1 ;;
esac
`);

  // Nothing configured: nothing due, nothing wrong, and a run is a no-op.
  machine();
  assert.strictEqual(tick().raw, '');
  assert.strictEqual(routine('run', 'core').status, 0);
  assert.strictEqual(routine('run', 'daily').status, 0);
  assert.strictEqual(routine('run', 'nonsense').status, 2);

  // First run: due, the worktree is made and locked, PASS with the test count.
  machine(coreKeys());
  assert.deepStrictEqual(tick().due, ['core']);
  runCore('pass');
  assert.match(lastLine() ?? logs(), new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ ${first} PASS Tests: 7 passed, 7 total$`));
  assert.strictEqual(read(files.runs).trim().replace(/\\/g, '/').toLowerCase(), wt.toLowerCase(), 'the command runs in the worktree');
  assert.match(git(repo, 'worktree', 'list', '--porcelain'), /branch refs\/heads\/live\/core-run\nlocked/);
  assert.deepStrictEqual(tick().due, []);

  // No change in the watched paths: SKIP, and the command does not run.
  const docs = commit('docs/a.md', 'a\n');
  runCore('pass');
  assert.match(lastLine(), new RegExp(` ${docs} SKIP `));
  assert.strictEqual(runCount(), 1);

  // A change: the worktree is moved forward; a red that is green on the rerun is LOAD.
  const changed = commit('server/a.txt', '1\n');
  runCore('red', 'green');
  assert.match(lastLine(), new RegExp(` ${changed} LOAD red once, green when run again: stock: flows/a.test.ts; orders: flows/b.test.ts$`));
  assert.strictEqual(git(wt, 'rev-parse', 'HEAD'), changed);
  assert.strictEqual(read(files.jt), 'cwd=tests --rdb --files-from nocache=1\nflows/a.test.ts\nflows/b.test.ts\n');
  assert.deepStrictEqual(tick().problems, []);

  // ENOBUFS in the rerun is LOAD; a failing test is RED even when its name speaks of a lost connection.
  runCore('red', 'load');
  assert.match(lastLine(), / LOAD no clean rerun \(load\): stock: flows\/a\.test\.ts/);
  runCore('red', 'red');
  assert.match(lastLine(), new RegExp(` ${changed} RED stock: flows/a.test.ts; orders: flows/b.test.ts, log .*core-.*\\.rerun\\.log$`));
  assert.ok(fs.existsSync(lastLine().split(', log ')[1]));
  let seen = tick().problems;
  assert.deepStrictEqual(seen.map((p) => [p.key, p.age]), [[`core-red:${changed}`, 'new']]);
  assert.match(seen[0].text, /red on staging at .*stock: flows\/a\.test\.ts/);
  assert.strictEqual(tick().problems[0].age, 'old');

  // Another run is going (exit code 3, or a process that runs the script): no line, still due at the next tick.
  const count = results().length;
  put(`${state}/routine-core.json`, JSON.stringify({ done: Date.now() - 30 * HOUR }));
  runCore('exit3');
  assert.strictEqual(results().length, count);
  assert.deepStrictEqual(tick().due, ['core']);
  put(`${root}/elsewhere/${script}`, 'setTimeout(() => {}, 60000);\n');
  const other = spawn(process.execPath, [`${root}/elsewhere/${script}`], { stdio: 'ignore' });
  const before = runCount();
  try {
    await new Promise((done) => other.on('spawn', done));
    runCore('pass');
    assert.strictEqual(runCount(), before, 'the command is not started beside another run');
  } finally {
    other.kill();
    await new Promise((done) => other.on('exit', done));
  }
  assert.strictEqual(results().length, count);
  assert.deepStrictEqual(tick().due, ['core']);

  // A crash without a result: no line, tried again after an hour and not before.
  runCore('crash', 'green', 1);
  assert.strictEqual(results().length, count);
  assert.deepStrictEqual(tick().due, []);
  const failed = json(`${state}/routine-core.json`);
  assert.match(failed.error, /ended with 1 and no result/);
  put(`${state}/routine-core.json`, JSON.stringify({ ...failed, failed: failed.failed - HOUR - 1000 }));
  assert.deepStrictEqual(tick().due, ['core']);

  // The lock: a second run stops; a lock of a process that is gone does not count.
  put(`${state}/routine-core.lock`, JSON.stringify({ pid: process.pid, at: Date.now() }));
  assert.deepStrictEqual(tick().due, []);
  runCore('pass', 'green', 3);
  assert.strictEqual(results().length, count);
  put(`${state}/routine-core.lock`, JSON.stringify({ pid: process.pid, at: Date.now() - os.uptime() * 1000 - HOUR }));
  runCore('pass');
  assert.strictEqual(results().length, count + 1);
  assert.ok(!fs.existsSync(`${state}/routine-core.lock`));

  // The slots: the latest one that has passed, yesterday's when today's has not.
  const { latestSlot } = await import(pathToFileURL(`${__dirname}/routine-core.mjs`));
  const at = (t) => Date.parse(`2026-03-10T${t}Z`);
  assert.strictEqual(latestSlot('03:09,15:09', at('16:00:00')), at('15:09:00'));
  assert.strictEqual(latestSlot('03:09,15:09', at('03:08:59')), at('15:09:00') - 24 * HOUR);
  assert.strictEqual(latestSlot('25:00, x', at('12:00:00')), null);

  // No result for too long, after a time the computer slept: both are said, once as new.
  put(coreLog, `${new Date(Date.now() - 20 * HOUR).toISOString()} ${changed} PASS 1 suites\n`);
  const old = json(`${state}/routine-state.json`);
  put(`${state}/routine-state.json`, JSON.stringify({ ...old, lastTick: Date.now() - 16 * HOUR, gaps: [] }));
  seen = tick().problems;
  assert.deepStrictEqual(seen.map((p) => p.key.split(':')[0]).sort(), ['core-stale', 'gap']);
  assert.match(seen.find((p) => p.key.startsWith('core-stale')).text, /for (19|20) hours \(the computer slept or Slipway was closed/);
  assert.match(seen.find((p) => p.key.startsWith('gap')).text, /from \d{4}-\d\d-\d\d \d\d:\d\d to \d{4}-\d\d-\d\d \d\d:\d\d\.$/);
  assert.ok(tick().problems.every((p) => p.age === 'old'));
  const later = json(`${state}/routine-state.json`);
  later.gaps = later.gaps.map((g) => ({ from: g.from - 4 * HOUR, to: g.to - 4 * HOUR }));
  put(`${state}/routine-state.json`, JSON.stringify(later));
  assert.ok(!tick().raw.includes('gap:'), 'a gap is shown for 3 hours');

  // The weekly limit: only the account and the reset text come out of a session file.
  machine();
  const entry = (text, ageH, isError = true) => JSON.stringify({ type: 'assistant', timestamp: new Date(Date.now() - ageH * HOUR).toISOString(), isApiErrorMessage: isError, cwd: '/private-thing', message: { content: [{ type: 'text', text }] } });
  put(`${userHome}/.claude/projects/p/a.jsonl`, `${entry('private words: weekly limit resets never', 0, false)}\n${entry("You've hit your weekly limit · resets Dec 31, 6am (Europe/Oslo)", 1)}\n`);
  put(`${userHome}/.claude-2/projects/p/s/subagents/b.jsonl`, `${entry("You've hit your weekly limit · resets Jan 2, 8pm (Europe/Oslo)", 13)}\n`);
  const got = tick();
  assert.deepStrictEqual(got.problems.filter((p) => p.key.startsWith('limit')), [{ key: 'limit:.claude:Dec 31, 6am (Europe/Oslo)', age: 'new', text: 'The account .claude reached its weekly limit; it resets Dec 31, 6am (Europe/Oslo).' }]);
  assert.ok(!/private/.test(got.raw + read(`${state}/routine-state.json`)));
  assert.strictEqual(tick().problems.find((p) => p.key.startsWith('limit')).age, 'old', 'kept while the file does not change');
  put(`${userHome}/.claude/projects/p/a.jsonl`, `${entry("You've hit your weekly limit · resets Dec 31, 6am (Europe/Oslo)", 13)}\n`);
  const limited = json(`${state}/routine-state.json`);
  for (const l of Object.values(limited.limits)) l.seen -= 12 * HOUR;
  put(`${state}/routine-state.json`, JSON.stringify(limited));
  assert.ok(!tick().raw.includes('limit:'), 'dropped after 12 hours without a new one');
  console.log('routine.selftest: PASS');
}

main().then(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }), (e) => {
  console.error(e);
  console.error(`routine.selftest: FAIL (files left in ${root})`);
  process.exitCode = 1;
});
