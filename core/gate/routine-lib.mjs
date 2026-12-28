// routine-lib.mjs: what routine.mjs and history-copy.mjs share: settings, state files, the lock and log of a job.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { team, teamConfig } from './config.mjs';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const stateDir = () => process.env.ROUTINE_STATE_DIR || here;
export const home = () => process.env.HOME || process.env.USERPROFILE || os.homedir();
export const HOUR = 3600_000;
export const utc = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
export const oneLine = (s, max = 300) => String(s).replace(/\s+/g, ' ').trim().slice(0, max);

// The planned work has no working directory of its own, so the project file is that of TEAM_REPO.
export function settings() {
  const repo = team('TEAM_REPO');
  return repo && fs.existsSync(repo) ? teamConfig(repo) : team;
}
export const secondHomes = (cfg) => cfg('TEAM_SECOND_HOMES').split(/\s+/).filter(Boolean);

export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {}; } catch { return {}; }
}
export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file);
}
export const jobState = (job) => path.join(stateDir(), `routine-${job}.json`);

const lockFile = (job) => path.join(stateDir(), `routine-${job}.lock`);
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
// A lock from before the last start of the computer is stale even when its process id is in use again.
export function held(job) {
  let text;
  try { text = fs.readFileSync(lockFile(job), 'utf8'); } catch { return false; }
  try {
    const { pid, at } = JSON.parse(text);
    return at > Date.now() - os.uptime() * 1000 - 60_000 && alive(pid);
  } catch {
    try { return Date.now() - fs.statSync(lockFile(job)).mtimeMs < 60_000; } catch { return false; }
  }
}
export function lock(job) {
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(lockFile(job), JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
      return () => fs.rmSync(lockFile(job), { force: true });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    if (held(job)) return null;
    fs.rmSync(lockFile(job), { force: true });
  }
  return null;
}

// Runs one job under its lock. Nothing goes to the console: under the app there is none.
// Exit code: 0 done, 1 failed, 3 the same job is already running.
export async function runJob(job, work) {
  fs.mkdirSync(path.join(stateDir(), 'routine-logs'), { recursive: true });
  const release = lock(job);
  if (!release) return 3;
  const stamp = utc(Date.now()).replace(/[-:]/g, '');
  const file = path.join(stateDir(), 'routine-logs', `${job}-${stamp}.log`);
  const log = (text) => fs.appendFileSync(file, `${utc(Date.now())} ${text}\n`);
  try {
    log(`start ${job}`);
    const ok = await work(log, path.join(stateDir(), 'routine-logs', `${job}-${stamp}`));
    log(ok ? 'end' : 'end with a failure');
    return ok ? 0 : 1;
  } catch (e) {
    log(`error: ${e.stack || e.message}`);
    return 1;
  } finally {
    release();
  }
}

// A program started by the app has the PATH of a GUI program, where `bash` may be the one of WSL.
export function shell() {
  const env = { ...process.env };
  let bash = 'bash';
  let gitBin = '';
  if (process.platform === 'win32') {
    let dir = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
    while (path.dirname(dir) !== dir && !(fs.existsSync(path.join(dir, 'bin', 'bash.exe')) && fs.existsSync(path.join(dir, 'usr', 'bin')))) dir = path.dirname(dir);
    if (fs.existsSync(path.join(dir, 'bin', 'bash.exe'))) {
      gitBin = path.join(dir, 'bin');
      bash = path.join(gitBin, 'bash.exe');
    }
  }
  const old = Object.keys(env).filter((k) => k.toUpperCase() === 'PATH');
  const value = old.length ? env[old[0]] : '';
  for (const k of old) delete env[k];
  env.PATH = [gitBin, path.dirname(process.execPath), value].filter(Boolean).join(path.delimiter);
  return { bash, env };
}
