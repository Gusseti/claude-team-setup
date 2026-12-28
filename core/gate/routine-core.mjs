// routine-core.mjs: the planned run of the project's core test set, without an agent. Off while TEAM_CORE_CMD is unset.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { HOUR, here, jobState, oneLine, readJson, shell, utc, writeJson } from './routine-lib.mjs';

export function coreSettings(cfg) {
  const command = cfg('TEAM_CORE_CMD');
  if (!command) return null;
  const repo = cfg('TEAM_REPO');
  if (!repo || !fs.existsSync(repo)) throw new Error('TEAM_CORE_CMD is set, but TEAM_REPO names no folder');
  const name = cfg('TEAM_CORE_WORKTREE', 'core-run');
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(name)) throw new Error('TEAM_CORE_WORKTREE is not a folder name');
  return {
    command, repo, name,
    log: path.resolve(repo, cfg('TEAM_CORE_LOG', '.claude/reports/core.log')),
    worktree: path.join(repo, '.claude', 'worktrees', name),
    branch: cfg('TEAM_INTEGRATION_BRANCH', 'staging'),
    paths: cfg('TEAM_CORE_PATHS').split(/\s+/).filter(Boolean),
    at: cfg('TEAM_CORE_AT', '03:09,15:09'),
    alarmHours: Number(cfg('TEAM_CORE_ALARM_H')) || 14,
    testsDir: cfg('TEAM_RELATED_RUN_DIR', 'tests'),
  };
}

export function readResults(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return text.split(/\r?\n/).flatMap((line) => {
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s+(\S+)\s+(PASS|RED|LOAD|SKIP)\b\s*(.*)$/.exec(line);
    return m ? [{ time: Date.parse(m[1]), commit: m[2], result: m[3], note: m[4] }] : [];
  });
}

/** The latest of the UTC times of day `at` ("03:09,15:09") that has passed, in ms; null when `at` names none. */
export function latestSlot(at, now) {
  const passed = at.split(',').flatMap((slot) => {
    const m = /^\s*([01]?\d|2[0-3]):([0-5]\d)\s*$/.exec(slot);
    if (!m) return [];
    const t = new Date(now).setUTCHours(Number(m[1]), Number(m[2]), 0, 0);
    return [t <= now ? t : t - 24 * HOUR];
  });
  return passed.length ? Math.max(...passed) : null;
}

export function coreDue(core, state, now) {
  const slot = latestSlot(core.at, now);
  if (slot === null) throw new Error('TEAM_CORE_AT names no time as HH:MM');
  // A run that never got a result is tried again, at most once an hour.
  return slot > (state.done ?? 0) && now - (state.failed ?? 0) >= HOUR;
}

function append(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let old = '';
  try { old = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const eol = old.includes('\r\n') ? '\r\n' : '\n';
  fs.appendFileSync(file, `${old && !old.endsWith('\n') ? eol : ''}${line}${eol}`);
}

// The test command of somebody else's run (a person, another scheduled task) must not get a second one beside it.
function otherRun(command) {
  const script = command.split(/\s+/).find((w) => /\.([cm]?[jt]s|sh|py|ps1)$/i.test(w));
  const needle = script ? script.split(/[\\/]/).pop() : command;
  const list = process.platform === 'win32'
    ? execFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }"],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
    : execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return list.split(/\r?\n/).some((line) => line.includes(needle) && Number.parseInt(line, 10) !== process.pid);
}

function start(cmd, args, cwd, env, outFile) {
  // Not opened for appending: programs of Git Bash cannot write to such a handle.
  const fd = fs.openSync(outFile, 'w');
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', fd, fd], windowsHide: true });
    const end = (code) => { fs.closeSync(fd); done({ code, out: fs.readFileSync(outFile, 'utf8').replace(/\x1b\[[0-9;]*m/g, '') }); };
    child.on('error', (e) => { fs.appendFileSync(outFile, `${e.message}\n`); child.removeAllListeners('close'); end(null); });
    child.on('close', end);
  });
}

// Error texts of a machine under load, not of a failing expectation. A test name alone ("lost connection") is not one.
const LOST = /ENOBUFS|PROTOCOL_CONNECTION_LOST|Lost connection to (MySQL )?server|Server has closed the connection|Connection lost: The server closed/;
function onlyLoad(out) {
  const failed = out.split(/\r?\n/).filter((l) => /^(SUITE )?FAIL /.test(l));
  return failed.length ? failed.every((l) => LOST.test(l)) : LOST.test(out);
}

async function judge(core, sh, outFile, out) {
  if (/CORE SET: PASS/.test(out)) {
    const tests = out.match(/^Tests:\s.*total.*$/gm);
    return { result: 'PASS', note: tests ? oneLine(tests.at(-1)) : /CORE SET: PASS \(([^)]*)\)/.exec(out)?.[1] ?? '' };
  }
  const reds = [...out.matchAll(/^CORE RED: ([^:\r\n]+): (\S+\.[cm]?[jt]sx?)[ \t]*\r?$/gm)].map((m) => ({ flow: m[1], file: m[2] }));
  const names = reds.map((r) => `${r.flow}: ${r.file}`).join('; ');
  if (!reds.length) {
    if (onlyLoad(out)) return { result: 'LOAD', note: `lost connection or ENOBUFS, log ${outFile}` };
    return { result: 'RED', note: `${oneLine(/CORE SET: FAIL.*$/m.exec(out)[0])}, log ${outFile}` };
  }
  // More failures than the command listed: a green rerun of the listed files would prove nothing about the rest.
  const cut = /^CORE RED: jt\.sh did not show/m.test(out);
  const listFile = outFile.replace(/\.out\.log$/, '.red.txt');
  const againFile = outFile.replace(/\.out\.log$/, '.rerun.log');
  fs.writeFileSync(listFile, `${reds.map((r) => r.file).join('\n')}\n`);
  const jt = (process.env.ROUTINE_JT || path.join(here, 'jt.sh')).replace(/\\/g, '/');
  const again = await start(sh.bash, [jt, '--rdb', '--files-from', listFile.replace(/\\/g, '/')],
    path.join(core.worktree, core.testsDir), { ...sh.env, TESTDECK_NO_CACHE: '1' }, againFile);
  if (again.code === 0 && !cut) return { result: 'LOAD', note: `red once, green when run again: ${names}` };
  // 75: jt.sh stopped the run for low memory.
  if (again.code === 75 || (again.code !== 0 && onlyLoad(again.out))) return { result: 'LOAD', note: `no clean rerun (load): ${names}, log ${againFile}` };
  return { result: 'RED', note: `${names}${cut ? '; more than the listed ones may be red' : ''}, log ${again.code === 0 ? outFile : againFile}` };
}

// Returns 'done' (a result line was written), 'busy' (another run is going: try at a later tick) or why nothing ran.
async function once(core, log, stem) {
  if (otherRun(core.command)) return 'busy';
  const sh = shell();
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: sh.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const remote = `origin/${core.branch}`;
  git(core.repo, 'fetch', '-q', 'origin', core.branch);
  const target = git(core.repo, 'rev-parse', remote);

  const pass = readResults(core.log).filter((r) => r.result === 'PASS' && /^[0-9a-f]{7,40}$/.test(r.commit)).at(-1);
  if (pass) {
    try {
      git(core.repo, 'diff', '--quiet', pass.commit, remote, '--', ...core.paths);
      append(core.log, `${utc(Date.now())} ${target} SKIP no change since the last PASS`);
      return 'done';
    } catch { /* a change, or a commit this computer does not know: run */ }
  }

  if (!fs.existsSync(path.join(core.worktree, '.git'))) {
    const made = await start(sh.bash, [path.join(here, 'new-worktree.sh').replace(/\\/g, '/'), core.name, `live/${core.name}`, remote],
      core.repo, { ...sh.env, GATE_REPO: core.repo.replace(/\\/g, '/') }, `${stem}.worktree.log`);
    if (made.code !== 0) return `the worktree was not made (${made.code}), see ${stem}.worktree.log`;
  } else {
    const on = git(core.worktree, 'rev-parse', '--abbrev-ref', 'HEAD');
    if (on !== `live/${core.name}`) return `the worktree ${core.worktree} is on ${on}, not on live/${core.name}`;
    git(core.worktree, 'merge', '--ff-only', '-q', remote);
  }
  // Locked, so the cleaner leaves it. git refuses a second lock, which is fine.
  try { git(core.repo, 'worktree', 'lock', '--reason', 'planned core tests', core.worktree); } catch { /* already locked */ }
  const commit = git(core.worktree, 'rev-parse', 'HEAD');

  const outFile = `${stem}.out.log`;
  log(`${core.command} at ${commit}, output in ${outFile}`);
  const run = await start(sh.bash, ['-c', core.command], core.worktree, sh.env, outFile);
  if (run.code === 3) return 'busy';
  if (!/CORE SET: (PASS|FAIL)/.test(run.out)) return `the command ended with ${run.code} and no result, see ${outFile}`;
  const { result, note } = await judge(core, sh, outFile, run.out);
  append(core.log, `${utc(Date.now())} ${commit} ${result} ${note}`.trimEnd());
  return 'done';
}

export async function runCore(core, log, stem) {
  const started = Date.now();
  const file = jobState('core');
  let end;
  try {
    end = await once(core, log, stem);
  } catch (e) {
    end = oneLine(e.stderr || e.message);
  }
  log(end);
  if (end === 'busy') return true;
  const state = readJson(file);
  writeJson(file, end === 'done' ? { done: started } : { done: state.done, failed: started, error: end });
  return end === 'done';
}
