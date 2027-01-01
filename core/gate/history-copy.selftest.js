// history-copy.mjs through routine.mjs, on a made-up home folder and made-up databases, with a writer process that writes
// all the time while the weekly copy runs. The session folders are copied with robocopy, so those checks are Windows only.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'history-selftest-'))).replace(/\\/g, '/');
const [userHome, state, dir] = ['home', 'state', 'history'].map((n) => `${root}/${n}`);
const local = `${userHome}/local`;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const windows = process.platform === 'win32';
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const json = (file) => JSON.parse(read(file) || '{}');
const age = (file, ms) => fs.utimesSync(file, new Date(Date.now() - ms), new Date(Date.now() - ms));
const list = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []);

const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('TEAM_')) delete env[k];
Object.assign(env, { HOME: userHome, USERPROFILE: userHome, LOCALAPPDATA: local, ROUTINE_STATE_DIR: state, TEAM_SETUP_ENV: `${root}/machine.env` });
const machine = (extra = '') => put(`${root}/machine.env`, [`TEAM_HISTORY_DIR="${dir}"`, 'TEAM_SECOND_HOMES="$HOME/.claude-2"', extra].join('\n'));
const routine = (args, more = {}) => spawnSync(process.execPath, [`${__dirname}/routine.mjs`, ...args], { cwd: root, env: { ...env, ...more }, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
const tick = () => {
  const r = routine(['tick']);
  assert.strictEqual(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
  return { due: lines.filter((l) => l[0] === 'DUE').map((l) => l[1]), problems: lines.filter((l) => l[0] === 'PROBLEM').map(([, key, fresh, text]) => ({ key, fresh, text })) };
};
const logLines = () => read(`${dir}/copy.log`).split(/\r?\n/).filter(Boolean);
const run = (job, status = 0, more = {}) => {
  const before = logLines().length;
  const r = routine(['run', job], more);
  assert.strictEqual(r.status, status, `${r.stderr}\n${list(`${state}/routine-logs`).map((f) => read(`${state}/routine-logs/${f}`)).join('\n')}`);
  assert.strictEqual(r.stdout, '');
  return logLines().slice(before);
};
const makeDb = (file, rows, wal = true) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  if (wal) db.exec('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE t(x BLOB); BEGIN');
  const insert = db.prepare('INSERT INTO t VALUES (randomblob(4000))');
  for (let i = 0; i < rows; i++) insert.run();
  db.exec('COMMIT');
  db.close();
};
const query = (file, sql) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).get(); } finally { db.close(); } };
const copies = (name) => list(`${dir}/db/${name}`);
const today = new Date().toISOString().slice(0, 10);

async function main() {
  fs.mkdirSync(state, { recursive: true });
  const sessions = [['.claude/projects/p/a.jsonl', 'claude/p/a.jsonl'], ['.claude-2/projects/q/b.jsonl', 'claude-2/q/b.jsonl'],
    ['.codex/sessions/2026/c.jsonl', 'codex/sessions/2026/c.jsonl'], ['.codex/archived_sessions/d.jsonl', 'codex/archived_sessions/d.jsonl']];
  for (const [from] of sessions) put(`${userHome}/${from}`, `${from}\n`);
  const busy = `${userHome}/.t3/userdata/statev2.sqlite`;
  // About 80 MB: a copy in several steps, restarted by each write, does not end on a database of this size.
  makeDb(busy, 20_000);
  makeDb(`${local}/Testdeck/history.db`, 10);
  makeDb(`${userHome}/.codex/state_5.sqlite`, 10, false);
  machine();

  const first = tick();
  assert.deepStrictEqual(first.due, ['daily', 'weekly']);
  assert.deepStrictEqual(first.problems, [], 'nothing is late on the first day');

  if (windows) {
    const lines = run('daily');
    assert.deepStrictEqual(lines.map((l) => l.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ /, '')),
      ['claude', 'claude-2', 'codex\\sessions', 'codex\\archived_sessions'].map((n) => `${n} ok robocopy=1`));
    for (const [from, to] of sessions) assert.strictEqual(read(`${dir}/${to}`), `${from}\n`);
    // What is deleted at the source stays in the copy.
    fs.rmSync(`${userHome}/.claude/projects/p/a.jsonl`);
    assert.ok(run('daily').every((l) => / ok robocopy=[0-7]$/.test(l)));
    assert.ok(fs.existsSync(`${dir}/claude/p/a.jsonl`));
    assert.ok(!tick().due.includes('daily'));
    // By hand, without routine.mjs; and a drive that is not there ends with a failure instead of hanging.
    const count = logLines().length;
    const byHand = () => spawnSync(process.execPath, [`${__dirname}/history-copy.mjs`, 'daily'], { cwd: root, env, encoding: 'utf8', timeout: 60_000 }).status;
    assert.strictEqual(byHand(), 0);
    assert.strictEqual(logLines().length, count + 4);
    const drive = 'QRSTUVWXYZ'.split('').find((d) => !fs.existsSync(`${d}:/`));
    put(`${root}/machine.env`, `TEAM_HISTORY_DIR="${drive}:/no/history"`);
    assert.strictEqual(byHand(), 1);
    machine();
  }

  // Weekly, while another process writes into the biggest database without a pause.
  const counter = `${root}/written`;
  put(`${root}/writer.mjs`, `import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const db = new DatabaseSync(process.argv[2]);
db.exec('PRAGMA busy_timeout=10000');
setInterval(() => { db.exec('INSERT INTO t VALUES (randomblob(4000))'); fs.appendFileSync(process.argv[3], '.'); }, 1);
`);
  const writer = spawn(process.execPath, [`${root}/writer.mjs`, busy, counter], { stdio: 'ignore' });
  // One dot for each row. A count written over itself can be read while the file is empty, as 0.
  const written = () => read(counter).length;
  try {
    while (written() < 20) await new Promise((done) => setTimeout(done, 20));
    // Old good copies: only the two newest stay, and only after the new one is there.
    for (const d of ['2020-01-01', '2020-01-02']) { put(`${dir}/db/statev2/statev2-${d}.sqlite`, d); age(`${dir}/db/statev2/statev2-${d}.sqlite`, 20 * DAY); }
    put(`${dir}/db/statev2/statev2-2019-01-01.sqlite.tmp`, 'left by a run that was stopped');
    const before = written();
    const lines = run('weekly');
    const during = written() - before;
    assert.deepStrictEqual(lines.map((l) => l.split(' ').slice(1, 3).join(' ')), ['db\\statev2 ok', 'db\\history ok', 'db\\state_5 ok']);
    assert.ok(during > 0, 'the writer went on while the copy ran');
    const after = written();
    await new Promise((done) => setTimeout(done, 200));
    assert.ok(written() > after && writer.exitCode === null, 'and was never made to stop');
  } finally {
    writer.kill();
    await new Promise((done) => writer.on('exit', done));
  }
  assert.deepStrictEqual(copies('statev2'), ['statev2-2020-01-02.sqlite', `statev2-${today}.sqlite`]);
  const copy = `${dir}/db/statev2/statev2-${today}.sqlite`;
  assert.strictEqual(query(copy, 'PRAGMA integrity_check').integrity_check, 'ok');
  assert.strictEqual(query(copy, 'PRAGMA journal_mode').journal_mode, 'delete');
  assert.ok(query(copy, 'SELECT count(*) n FROM t').n >= 20_000);
  assert.deepStrictEqual(copies('statev2'), ['statev2-2020-01-02.sqlite', `statev2-${today}.sqlite`], 'reading the copy leaves no file beside it');
  assert.deepStrictEqual(run('weekly'), [], 'a database with a fresh copy is not copied again');
  assert.ok(!tick().due.includes('weekly'));

  if (windows) {
    // A new folder: the current user, SYSTEM and Administrators, and nothing inherited.
    for (const folder of [dir, `${dir}/db`, `${dir}/claude`]) {
      const aces = execFileSync(`${process.env.SystemRoot}/System32/icacls.exe`, [folder], { encoding: 'latin1' }).split('\n').filter((l) => l.includes(':('));
      assert.strictEqual(aces.length, 3, aces.join(''));
    }
  }

  // The list can be named. A file that is no database fails, keeps what was there, and waits 6 hours.
  put(`${root}/other/broken.sqlite`, 'not a database, but long enough to be read as one'.repeat(100));
  put(`${dir}/db/broken/broken-2020-01-01.sqlite`, 'the last good one');
  age(`${dir}/db/broken/broken-2020-01-01.sqlite`, 9 * DAY);
  machine(`TEAM_HISTORY_DBS="${root}/other/*.sqlite;${local}/Testdeck/history.db"`);
  put(`${state}/routine-weekly.json`, '{}');
  assert.ok(tick().due.includes('weekly'));
  const failed = run('weekly', 1);
  assert.match(failed.join('\n'), /^\S+Z db\\broken FAILED .*not a database/);
  assert.strictEqual(failed.length, 1);
  assert.deepStrictEqual(copies('broken'), ['broken-2020-01-01.sqlite']);
  assert.ok(!tick().due.includes('weekly'));
  put(`${state}/routine-weekly.json`, JSON.stringify({ start: Date.now() - 7 * HOUR }));
  const seen = tick();
  assert.ok(seen.due.includes('weekly'));
  assert.deepStrictEqual(seen.problems.map((p) => p.key.split(':').slice(0, 2).join(':')), ['history-db:broken']);
  assert.match(seen.problems[0].text, /^No good copy of the broken database since \d{4}-\d\d-\d\d \d\d:\d\d\.$/);
  assert.strictEqual(tick().problems[0].fresh, 'old');

  // Too little room on the disk: nothing is written.
  fs.rmSync(`${dir}/db/history`, { recursive: true });
  fs.rmSync(`${root}/other/broken.sqlite`);
  assert.match(run('weekly', 1, { ROUTINE_FREE_BYTES: '1000' })[0], /db\\history FAILED not enough free space/);
  assert.deepStrictEqual(copies('history'), []);

  // A source without a good line for 36 hours.
  put(`${dir}/copy.log`, `${new Date(Date.now() - 40 * HOUR).toISOString().slice(0, 16)}Z claude ok robocopy=1\r\n${new Date().toISOString().slice(0, 16)}Z claude FAILED robocopy=16\r\n`);
  const late = tick();
  assert.ok(late.problems.some((p) => p.key.startsWith('history-daily:claude:') && p.fresh === 'new'));
  assert.ok(!late.problems.some((p) => p.key.startsWith('history-daily:claude-2')), 'never copied counts from the day it was first seen');
  const seenState = json(`${state}/routine-state.json`);
  seenState.firstSeen['source:claude-2'] = Date.now() - 37 * HOUR;
  put(`${state}/routine-state.json`, JSON.stringify(seenState));
  assert.ok(tick().problems.some((p) => p.key.startsWith('history-daily:claude-2:')));

  // A source that is gone or renamed stays in the list once it has been copied, and is reported.
  machine();
  put(`${dir}/db/statev2/statev2-2020-01-02.sqlite`, 'old copy');
  for (const f of copies('statev2')) age(`${dir}/db/statev2/${f}`, 9 * DAY);
  for (const s of ['', '-wal', '-shm']) fs.rmSync(`${busy}${s}`, { force: true });
  fs.rmSync(`${userHome}/.claude/projects`, { recursive: true });
  const gone = tick().problems.map((p) => p.key);
  assert.ok(gone.some((k) => k.startsWith('history-db:statev2:')), gone.join());
  assert.ok(gone.some((k) => k.startsWith('history-daily:claude:')), gone.join());
  if (windows) {
    const lines = run('daily', 1);
    assert.ok(lines.some((l) => / claude FAILED /.test(l)), lines.join('\n'));
    // A file that cannot be copied because the copy has a folder there is not "ok".
    put(`${userHome}/.claude-2/projects/q/clash.jsonl`, 'x');
    fs.mkdirSync(`${dir}/claude-2/q/clash.jsonl`, { recursive: true });
    assert.ok(run('daily', 1).some((l) => / claude-2 FAILED robocopy=[4-7]$/.test(l)));
  }

  // Off without the key.
  put(`${root}/machine.env`, '');
  assert.deepStrictEqual(tick(), { due: [], problems: [] });
  assert.strictEqual(routine(['run', 'weekly']).status, 0);
  console.log('history-copy.selftest: PASS');
}

main().then(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }), (e) => {
  console.error(e);
  console.error(`history-copy.selftest: FAIL (files left in ${root})`);
  process.exitCode = 1;
});
