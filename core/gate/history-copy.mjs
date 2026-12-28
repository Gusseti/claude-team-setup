#!/usr/bin/env node
// history-copy.mjs: copies of the agents' history into TEAM_HISTORY_DIR. Off while that key is unset.
//   node history-copy.mjs daily    the session folders, new and changed files only; nothing there is ever deleted
//   node history-copy.mjs weekly   consistent copies of the SQLite databases that have none newer than 7 days
// Both write one "<UTC> <name> ok|FAILED <detail>" line per source or database to <TEAM_HISTORY_DIR>/copy.log.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { DatabaseSync, backup } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { HOUR, home, jobState, oneLine, runJob, secondHomes, settings, utc, writeJson } from './routine-lib.mjs';

const DAY = 24 * HOUR;
const system = (exe) => path.join(process.env.SystemRoot || 'C:/Windows', 'System32', exe);

// An entry of TEAM_HISTORY_DBS is a file, or <folder>/*<ending> for the files directly in a folder.
// A file that is named stays in the list while there are copies of it: a source that is gone or renamed then fails and is
// reported, instead of dropping out without a word.
function expand(entry, dir) {
  const name = path.basename(entry);
  const stem = path.basename(entry, path.extname(entry));
  const copied = () => [stem, `${path.basename(path.dirname(entry))}-${stem}`].some((n) => fs.existsSync(path.join(dir, 'db', n)));
  if (!name.startsWith('*')) return fs.existsSync(entry) || copied() ? [path.resolve(entry)] : [];
  try {
    return fs.readdirSync(path.dirname(entry)).filter((f) => f.endsWith(name.slice(1))).map((f) => path.resolve(path.dirname(entry), f));
  } catch { return []; }
}

export function historySettings(cfg) {
  const dir = cfg('TEAM_HISTORY_DIR');
  if (!dir) return null;
  const h = home();
  const local = process.env.LOCALAPPDATA || path.join(h, 'AppData', 'Local');
  const copied = lastOk({ dir: path.resolve(dir) });
  const sources = [
    [path.join(h, '.claude', 'projects'), 'claude'],
    ...secondHomes(cfg).map((s) => [path.join(s, 'projects'), path.basename(s).replace(/^\./, '')]),
    [path.join(h, '.codex', 'sessions'), 'codex\\sessions'],
    [path.join(h, '.codex', 'archived_sessions'), 'codex\\archived_sessions'],
  ].filter(([from, name], i, all) => (fs.existsSync(from) || copied.has(name)) && all.findIndex(([other]) => path.resolve(other) === path.resolve(from)) === i);
  const list = cfg('TEAM_HISTORY_DBS');
  const entries = list ? list.split(';').map((s) => s.trim()).filter(Boolean)
    : [path.join(h, '.t3', 'userdata', 'statev2.sqlite'), path.join(local, 'Testdeck', 'history.db'), path.join(h, '.codex', '*.sqlite')];
  const files = [...new Set(entries.flatMap((entry) => expand(entry, path.resolve(dir))))];
  const stem = (f) => path.basename(f, path.extname(f));
  const dbs = files.map((file) => ({ file, name: files.filter((f) => stem(f) === stem(file)).length > 1 ? `${path.basename(path.dirname(file))}-${stem(file)}` : stem(file) }));
  return { dir: path.resolve(dir), sources, dbs };
}

/** Per name the time of its newest ok line in copy.log, in ms. */
export function lastOk(history) {
  const found = new Map();
  let text = '';
  try { text = fs.readFileSync(path.join(history.dir, 'copy.log'), 'utf8'); } catch { /* no copy yet */ }
  for (const line of text.split(/\r?\n/)) {
    const [time, name, result] = line.split(' ');
    const t = Date.parse(time);
    if (result === 'ok' && t > (found.get(name) ?? 0)) found.set(name, t);
  }
  return found;
}

const copiesOf = (history, name) => {
  const dir = path.join(history.dir, 'db', name);
  const good = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{4}-\\d\\d-\\d\\d\\.sqlite$`);
  try { return fs.readdirSync(dir).filter((f) => good.test(f)).sort().reverse().map((f) => path.join(dir, f)); } catch { return []; }
};
export const newestCopy = (history, name) => Math.max(0, ...copiesOf(history, name).map((f) => fs.statSync(f).mtimeMs)) || null;

// The history holds everything the agents read, so a new folder is for this user, the system and administrators only.
function restrict(dir) {
  if (process.platform !== 'win32') return fs.chmodSync(dir, 0o700);
  const me = /S-1-[0-9-]+/.exec(execFileSync(system('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))[0];
  const grants = [me, 'S-1-5-18', 'S-1-5-32-544'].map((sid) => `*${sid}:(OI)(CI)F`);
  execFileSync(system('icacls.exe'), [dir, '/inheritance:r', '/grant:r', ...grants, '/Q'], { stdio: 'ignore', windowsHide: true });
}
function makeDir(dir) {
  if (fs.existsSync(dir)) return;
  let top = dir;
  // The second test ends the walk on a drive that is not there.
  while (path.dirname(top) !== top && !fs.existsSync(path.dirname(top))) top = path.dirname(top);
  fs.mkdirSync(dir, { recursive: true });
  try {
    restrict(top);
  } catch (e) {
    // Left in place it would count as done at the next run, with everybody's access.
    for (let d = dir; d.length >= top.length; d = path.dirname(d)) fs.rmdirSync(d);
    throw e;
  }
}

function note(history, log, name, ok, detail) {
  const line = `${utc(Date.now()).slice(0, 16)}Z ${name} ${ok ? 'ok' : 'FAILED'} ${detail}`;
  log(line);
  fs.appendFileSync(path.join(history.dir, 'copy.log'), `${line}${process.platform === 'win32' ? '\r\n' : '\n'}`);
}

// Never /PURGE or /MIR: what is gone at the source stays in the copy. Exit codes of robocopy below 8 are good, but the
// bit 4 says that something was not copied (a file where the copy has a folder).
const robocopy = (from, to) => new Promise((done) => {
  const p = spawn(system('robocopy.exe'), [from, to, '/E', '/XJ', '/COPY:DAT', '/DCOPY:T', '/R:2', '/W:2', '/MT:4', '/NP', '/NFL', '/NDL', '/NJH', '/NJS'], { stdio: 'ignore', windowsHide: true });
  p.on('error', () => done(16));
  p.on('close', (code) => done(code ?? 16));
});

export async function daily(history, log) {
  writeJson(jobState('daily'), { start: Date.now() });
  makeDir(history.dir);
  let good = true;
  for (const [from, name] of history.sources) {
    const to = path.join(history.dir, ...name.split('\\'));
    let code = 16;
    try {
      if (!fs.existsSync(from)) throw new Error(`${from} is not there`);
      makeDir(to);
      code = await robocopy(from, to);
    } catch (e) {
      log(`${name}: ${oneLine(e.message)}`);
    }
    const ok = code < 8 && !(code & 4);
    good &&= ok;
    note(history, log, name, ok, `robocopy=${code}`);
  }
  return good;
}

const sizeOf = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };
const gb = (n) => `${(n / 1e9).toFixed(2)} GB`;

async function copyDatabase(history, { file, name }) {
  const started = Date.now();
  const dir = path.join(history.dir, 'db', name);
  const size = sizeOf(file) + sizeOf(`${file}-wal`);
  const disk = fs.statfsSync(history.dir);
  const free = Number(process.env.ROUTINE_FREE_BYTES ?? disk.bavail * disk.bsize);
  if (free < size * 1.1 + 1e9) throw new Error(`not enough free space: ${gb(free)} free, the database is ${gb(size)}`);
  makeDir(dir);
  const clear = () => { for (const f of fs.readdirSync(dir)) if (/\.tmp(-journal|-wal|-shm)?$/.test(f)) fs.rmSync(path.join(dir, f), { force: true }); };
  clear();
  const final = path.join(dir, `${name}-${utc(started).slice(0, 10)}.sqlite`);
  const tmp = `${final}.tmp`;
  try {
    const source = new DatabaseSync(file, { readOnly: true, timeout: 30_000 });
    // All pages in one step: with more steps every write of another process starts the copy over, for ever on a busy database.
    try {
      await backup(source, tmp, { rate: -1 });
    } catch (e) {
      // What node says when SQLite answered "busy" for the whole timeout.
      throw e.message === 'not an error' ? new Error('the database stayed locked by another program') : e;
    } finally { source.close(); }
    const copy = new DatabaseSync(tmp);
    try {
      const rows = copy.prepare('PRAGMA integrity_check').all();
      if (rows.length !== 1 || rows[0].integrity_check !== 'ok') throw new Error(`integrity_check: ${oneLine(rows[0]?.integrity_check)}`);
      if (size && !copy.prepare('PRAGMA page_count').get().page_count) throw new Error('the copy is empty');
      // One file, without a -wal beside it.
      copy.exec('PRAGMA journal_mode=DELETE');
    } finally { copy.close(); }
    fs.renameSync(tmp, final);
  } finally {
    clear();
  }
  // Only now that a newer good copy is there: keep two.
  for (const old of copiesOf(history, name).slice(2)) fs.rmSync(old, { force: true });
  return `${gb(sizeOf(final))} in ${Math.round((Date.now() - started) / 1000)} s`;
}

export const staleDbs = (history, now) => history.dbs.filter((db) => now - (newestCopy(history, db.name) ?? 0) > 7 * DAY);

export async function weekly(history, log) {
  writeJson(jobState('weekly'), { start: Date.now() });
  makeDir(history.dir);
  let good = true;
  for (const db of staleDbs(history, Date.now())) {
    try {
      note(history, log, `db\\${db.name}`, true, await copyDatabase(history, db));
    } catch (e) {
      good = false;
      note(history, log, `db\\${db.name}`, false, oneLine(e.message));
    }
  }
  return good;
}

const real = (f) => fs.realpathSync.native(f);
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const job = { daily, weekly }[process.argv[2]];
  if (!job) {
    console.error('usage: history-copy.mjs daily|weekly');
    process.exit(2);
  }
  const history = historySettings(settings());
  process.exit(history ? await runJob(process.argv[2], (log) => job(history, log)) : 0);
}
