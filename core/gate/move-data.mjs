#!/usr/bin/env node
// move-data.mjs: moves ~/.t3 and the Claude session folders to TEAM_DATA_DIR and leaves a directory junction at each old
// address; `back` returns them. Started by hand, outside T3 Code (move-data.cmd, move-data-back.cmd; --dry-run changes
// nothing but its log). It ends no process and deletes no data: what it no longer uses stays on disk under another name.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { teamConfig } from './config.mjs';

class Stop extends Error {}
const SEP = path.sep;
const lstat = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const inside = (a, b) => { const r = path.relative(b, a); return r === '' || (r !== '..' && !r.startsWith(`..${SEP}`) && !path.isAbsolute(r)); };
const same = (a, b) => path.relative(a, b) === '';
const day = () => new Date().toLocaleDateString('sv-SE');
const freeName = (base) => { let p = base; for (let i = 2; lstat(p); i++) p = `${base}-${i}`; return p; };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const gb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.ceil(n / 1e6)} MB`);

// A virus scanner or the search index may hold a file for a moment, so a refused rename is tried again.
function rename(from, to) {
  for (let i = 1; ; i++) {
    try { return fs.renameSync(from, to); } catch (e) { if (i === 4) throw e; sleep(500); }
  }
}

function powershell(command, input) {
  for (const exe of ['pwsh', 'powershell']) {
    const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`],
      { input, encoding: 'utf8', maxBuffer: 1 << 27, timeout: 180000, windowsHide: true });
    if (r.error?.code === 'ENOENT') continue;
    if (r.status === 0) return r.stdout;
    break;
  }
  return null;
}

export function listProcesses() {
  const out = powershell('Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress');
  try { return JSON.parse(out).map((p) => ({ pid: p.ProcessId, name: p.Name, cmd: p.CommandLine || '' })); } catch { return null; }
}

const SERVICE = /^codex-windows-sandbox-service\.exe$/i;
const PROGRAM = /^(claude|codex)([-_. ].*)?\.exe$|^t3.*\.exe$/i;
const RUNTIME = /^(node|bun|deno|electron|cmd|pwsh|powershell|bash|sh)\.exe$/i;
// A script of one of the programs in a command line. `.claude\...` folders do not match: the name must follow a separator.
const SCRIPT = /node_modules[\\/](?:@anthropic-ai[\\/]claude|@openai[\\/]codex|@t3tools[\\/]|t3(?:code)?[\\/])[^\s"']*|[\\/](?:claude|codex|t3)(?:\.(?:[cm]?js|cmd|ps1))?(?=["'\s]|$)|[\\/](?:t3code[\\/]|T3 Code)[^\s"']*/i;

/** What runs that may use the folders: [{ name, pid, why }]. `paths` are the folders: a command line naming one counts too. */
export function running(procs, paths) {
  if (!Array.isArray(procs) || !procs.some((p) => p.pid === process.pid)) throw new Stop('The list of running programs cannot be read, so nothing is moved.');
  const named = paths.map((p) => ({ p, re: new RegExp(`${p.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\/g, '[\\\\/]')}(?=[\\\\/"' ]|$)`) }));
  const found = [];
  for (const { pid, name, cmd = '' } of procs) {
    if (pid === process.pid || SERVICE.test(name)) continue;
    const add = (why) => found.push({ pid, name, why });
    if (PROGRAM.test(name)) { add(''); continue; }
    if (/^node\.exe$/i.test(name) && /move-data\.mjs/i.test(cmd)) { add('another move is running'); continue; }
    const script = RUNTIME.test(name) && SCRIPT.exec(cmd);
    if (script) { add(`runs ${script[0]}`); continue; }
    const hit = named.find(({ re }) => re.test(cmd.toLowerCase()));
    if (hit) add(`works in ${hit.p}`);
  }
  return found;
}

/** Everything below `root`, links not followed. */
function scan(root) {
  const files = new Map(), dirs = new Set(), links = new Map();
  let bytes = 0;
  const walk = (rel) => {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = path.join(rel, d.name), full = path.join(root, r);
      if (d.isSymbolicLink()) links.set(r, fs.readlinkSync(full));
      else if (d.isDirectory()) { dirs.add(r); walk(r); }
      else if (d.isFile()) { const s = fs.lstatSync(full); files.set(r, { size: s.size, mtime: s.mtimeMs }); bytes += s.size; }
      else throw new Stop(`${full} is not a file, a folder or a junction.`);
    }
  };
  walk('');
  return { files, dirs, links, bytes };
}

const ascii = (value) => JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// A new folder takes the access rules of the disk it stands on, and on a data disk those often let every account write.
// It gets the rules of the folder it replaces instead, cut off from the disk. Files copied into it inherit them.
function sameRights(from, to) {
  fs.mkdirSync(to, { recursive: true });
  const done = powershell('$p = [Console]::In.ReadToEnd() | ConvertFrom-Json; $a = Get-Acl -LiteralPath $p[0]; $a.SetAccessRuleProtection($true, $true); Set-Acl -LiteralPath $p[1] -AclObject $a; "done"', ascii([from, to]));
  if (done?.trim() !== 'done') throw new Stop(`The access rights of ${from} cannot be given to ${to}, so nothing is copied there.`);
}

function onlyJunctions(root, links) {
  if (!links.size) return;
  const all = [...links.keys()].map((r) => path.join(root, r));
  const types = powershell('([Console]::In.ReadToEnd() | ConvertFrom-Json) | ForEach-Object { "$((Get-Item -LiteralPath $_ -Force).LinkType)" }', ascii(all))?.trim().split(/\r?\n/);
  const bad = all.flatMap((p, i) => (types?.[i] === 'Junction' ? [] : [`${p} (${types?.[i] || 'unknown link'})`]));
  if (bad.length) throw new Stop(`Only junctions can be recreated. Other links: ${bad.join(', ')}`);
}

/** The first differences of two scans. Sizes always; times only when both are the same folder at two moments. */
function differences(want, got, { times }) {
  const out = [];
  for (const [r, f] of want.files) {
    const g = got.files.get(r);
    if (!g) out.push(`missing: ${r}`);
    else if (g.size !== f.size || (times && g.mtime !== f.mtime)) out.push(`changed: ${r}`);
  }
  for (const r of got.files.keys()) if (!want.files.has(r)) out.push(`new: ${r}`);
  for (const r of want.dirs) if (!got.dirs.has(r)) out.push(`missing folder: ${r}`);
  if (times) for (const [r, t] of want.links) if (got.links.get(r) !== t) out.push(`changed link: ${r}`);
  return out.length ? `${out.length} difference(s): ${out.slice(0, 5).join('; ')}` : '';
}

function isSqlite(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    return fs.readSync(fd, head, 0, 16, 0) === 16 && head.toString('latin1') === 'SQLite format 3\0';
  } finally { fs.closeSync(fd); }
}

function integrity(file) {
  const check = (readOnly) => {
    const db = new DatabaseSync(path.toNamespacedPath(file), { readOnly });
    try { return db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check).slice(0, 3).join('; '); } finally { db.close(); }
  };
  try {
    try { return check(true); } catch (e) { if (!/readonly/i.test(e.message)) throw e; return check(false); }
  } catch (e) { return e.message; }
}

/** robocopy, then: same files and sizes, every database sound, the junctions made again. */
function copyChecked(from, to, man, say, retarget = (t) => t) {
  say(`  copying ${man.files.size} files (${gb(man.bytes)}) to ${to} - this can take long`);
  fs.mkdirSync(to, { recursive: true });
  const r = spawnSync('robocopy', [from, to, '/E', '/XJ', '/COPY:DAT', '/DCOPY:DAT', '/R:1', '/W:1', '/NP', '/NFL', '/NDL', '/NJH'],
    { encoding: 'latin1', maxBuffer: 1 << 28, windowsHide: true });
  if (r.error || r.status === null || r.status >= 8) throw new Stop(`The copy failed (robocopy exit ${r.status}): ${(r.stdout || String(r.error)).trim().split(/\r?\n/).slice(-15).join('\n')}`);
  say('  comparing the copy with the list');
  const got = scan(to);
  const diff = differences(man, got, { times: false });
  if (diff) throw new Stop(`The copy is not complete or the folder changed. ${diff}`);
  let n = 0;
  for (const rel of got.files.keys()) {
    const file = path.join(to, rel);
    if (!isSqlite(file)) continue;
    const res = integrity(file);
    if (res !== 'ok') throw new Stop(`A database in the copy is not sound: ${file}: ${res}`);
    n++;
  }
  say(`  ${n} database(s) checked: ok`);
  for (const [rel, target] of man.links) fs.symlinkSync(retarget(target), path.join(to, rel), 'junction');
}

const markFile = (f) => `${f.dst}.move-data.json`;
const readMark = (f) => { try { const m = JSON.parse(fs.readFileSync(markFile(f), 'utf8')); return same(m.source, f.src) ? m : null; } catch { return null; } };
function writeMark(f, state, old) {
  fs.mkdirSync(path.dirname(f.dst), { recursive: true });
  const tmp = `${markFile(f)}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify({ state, source: f.src, old })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  rename(tmp, markFile(f));
}

// A folder that is gone while `<name>.old-<date>` stands beside it must not read as "nothing there".
function missingWithOld(f) {
  const dir = path.dirname(f.src), start = `${path.basename(f.src)}.old-`;
  const old = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((n) => n.startsWith(start));
  if (old.length) throw new Stop(`${f.src} is missing, but ${old.map((n) => path.join(dir, n)).join(', ')} stands beside it. Rename the right one to ${f.src} by hand, or delete nothing and ask for help.`);
}

function state(f) {
  const st = lstat(f.src);
  if (st?.isSymbolicLink()) return `${f.src} is a link to ${fs.readlinkSync(f.src)}${fs.existsSync(f.src) ? '' : ' (WHICH CANNOT BE REACHED)'}`;
  return st ? `${f.src} is a normal folder in its old place` : `${f.src} does not exist`;
}

/** What to do with one folder: { skip } or { from } (the folder that will be copied). Changes nothing. */
function planMove(f) {
  const st = lstat(f.src), mark = readMark(f);
  if (st?.isSymbolicLink()) {
    if (!same(fs.readlinkSync(f.src), f.dst)) return { skip: `is already a link to ${fs.readlinkSync(f.src)}: left as it is` };
    if (!fs.existsSync(f.src)) throw new Stop(`${f.src} points to ${f.dst}, which cannot be reached. Is that disk connected?`);
    return { skip: 'already moved' };
  }
  if (mark?.state === 'switching' && st && lstat(mark.old)) throw new Stop(`An earlier run stopped half way: your data is in ${mark.old}, and the folder now at ${f.src} was made after that. Rename the new one away and ${mark.old} back by hand.`);
  if (!st) {
    if (mark?.state === 'live') throw new Stop(`${f.src} is missing and your data is in ${f.dst}. Run move-data-back.`);
    missingWithOld(f);
    return { skip: 'does not exist: nothing to move' };
  }
  if (!st.isDirectory()) throw new Stop(`${f.src} is not a folder.`);
  const t = lstat(f.dst);
  if (!t) return { from: f.src };
  if (!t.isDirectory()) throw new Stop(`${f.dst} exists and is not a folder.`);
  if (!fs.readdirSync(f.dst).length) return { from: f.src };
  if (!mark) throw new Stop(`${f.dst} is not empty and this script did not fill it.`);
  if (mark.state === 'live') throw new Stop(`${f.dst} was in use through a link, but ${f.src} is a normal folder again. Newer work may be in either: look by hand.`);
  return { from: f.src, aside: true };
}

function planBack(f) {
  const st = lstat(f.src), mark = readMark(f), there = fs.existsSync(f.dst);
  if (st?.isSymbolicLink()) {
    if (!same(fs.readlinkSync(f.src), f.dst)) return { skip: `is a link to ${fs.readlinkSync(f.src)}, not one this script made: left as it is` };
    if (!there) throw new Stop(`${f.src} points to ${f.dst}, which cannot be reached. Is that disk connected? Is there a ${f.dst}.probe? Then rename that back.`);
    return { from: f.dst };
  }
  if (mark?.state === 'live') {
    if (st) throw new Stop(`${f.src} should be the link to ${f.dst} but is a normal folder. Newer work may be in either: look by hand.`);
    if (!there) throw new Stop(`${f.src} is missing and ${f.dst} cannot be reached. Is that disk connected?`);
    return { from: f.dst };
  }
  if (!st) missingWithOld(f);
  return { skip: 'is not moved' };
}

function move(f, plan, man, ctx) {
  const { say } = ctx;
  if (plan.aside) {
    const aside = freeName(`${f.dst}.aside-${day()}`);
    rename(f.dst, aside);
    say(`  an earlier copy was at ${f.dst}: kept as ${aside}`);
  }
  writeMark(f, 'copying');
  sameRights(f.src, f.dst);
  copyChecked(f.src, f.dst, man, say);
  ctx.hooks.afterCopy?.(f);
  ctx.quiet();
  const old = freeName(`${f.src}.old-${day()}`);
  writeMark(f, 'switching', old);
  say(`  renaming ${f.src} to ${old}`);
  try { rename(f.src, old); } catch (e) {
    writeMark(f, 'copying');
    throw new Stop(`${f.src} cannot be renamed (${e.code}): something holds a file or folder in it open (a terminal standing in it, an editor, a virus scanner). It stays in use, unchanged.`);
  }
  try {
    ctx.hooks.afterRename?.(f);
    const diff = differences(man, scan(old), { times: true });
    if (diff) throw new Stop(`Something wrote to ${f.src} while it was copied. ${diff}`);
    fs.symlinkSync(f.dst, f.src, 'junction');
    writeMark(f, 'live', old); // at once: a run cut off from here on leaves a working link
    ctx.hooks.afterLink?.(f);
    const [first] = man.files.keys();
    const head = (root) => { const fd = fs.openSync(path.join(root, first), 'r'); try { const b = Buffer.alloc(65536); return b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); } };
    if (!same(fs.realpathSync.native(f.src), fs.realpathSync.native(f.dst)) || (first ? !head(f.src).equals(head(old)) : fs.readdirSync(f.src).length !== man.dirs.size + man.links.size)) throw new Stop(`Reading through the link at ${f.src} gives the wrong content.`);
  } catch (e) {
    // Put the old folder back at its address.
    try {
      const now = lstat(f.src);
      if (now?.isSymbolicLink()) fs.rmdirSync(f.src);
      else if (now) { const made = freeName(`${f.src}.new-${day()}`); rename(f.src, made); say(`  a new folder had appeared at ${f.src}: kept as ${made}`); }
      rename(old, f.src);
      writeMark(f, 'copying');
      say(`  put back: ${f.src} is the old folder again`);
    } catch (e2) { say(`  COULD NOT PUT IT BACK (${e2.message}). Your data is in ${old}: close everything and rename it to ${f.src}.`); }
    throw e;
  }
  say(`  done: ${f.src} now lives in ${f.dst}. The old folder is kept as ${old}`);
}

// git records the real place of a worktree, so one made while the folder was moved still names the other disk.
function repairWorktrees(f, man, say) {
  const home = (p) => (inside(p, f.dst) ? path.join(f.src, path.relative(f.dst, p)) : p);
  for (const rel of man.files.keys()) {
    if (path.basename(rel) !== '.git') continue;
    const tree = path.join(f.src, path.dirname(rel));
    let admin, record;
    try {
      admin = path.resolve(tree, /^gitdir: (.+)$/m.exec(fs.readFileSync(path.join(f.src, rel), 'utf8'))[1].trim());
      record = path.resolve(home(admin), fs.readFileSync(path.join(home(admin), 'gitdir'), 'utf8').trim());
    } catch { continue; }
    if (!inside(admin, f.dst) && !inside(record, f.dst)) continue;
    const repo = path.dirname(path.dirname(home(admin)));
    const r = spawnSync('git', ['-C', repo, 'worktree', 'repair', tree], { encoding: 'utf8', windowsHide: true });
    say(r.status === 0 ? `  git worktree pointed back: ${tree}` : `  WARNING: run by hand: git -C "${repo}" worktree repair "${tree}"`);
  }
}

function moveBack(f, man, ctx) {
  const { say } = ctx;
  const copy = freeName(`${f.src}.back-${day()}`);
  sameRights(f.dst, copy);
  copyChecked(f.dst, copy, man, say, (t) => (inside(t, f.dst) ? path.join(f.src, path.relative(f.dst, t)) : t));
  ctx.hooks.afterCopy?.(f);
  ctx.quiet();
  // From here to the swap the folder on the other disk has another name: the link leads nowhere and nothing can write
  // through it. A rename that works also proves that nothing holds a file in it open.
  const probe = freeName(`${f.dst}.probe`);
  try { rename(f.dst, probe); } catch (e) { throw new Stop(`${f.dst} is in use (${e.code}): something holds a file or folder in it open.`); }
  try {
    ctx.hooks.whileChecked?.(f);
    const diff = differences(man, scan(probe), { times: true });
    if (diff) throw new Stop(`Something wrote to ${f.dst} while it was copied. ${diff}`);
    const linked = !!lstat(f.src);
    if (linked) fs.rmdirSync(f.src); // not recursive: removes the junction only, never what it points to
    try { rename(copy, f.src); } catch (e) {
      if (linked) fs.symlinkSync(f.dst, f.src, 'junction');
      throw new Stop(`${copy} cannot be renamed to ${f.src} (${e.code}). The link is back; the copy is kept.`);
    }
  } finally {
    try { rename(probe, f.dst); } catch (e) { say(`  Rename ${probe} back to ${f.dst} by hand (${e.message}).`); }
  }
  writeMark(f, 'left');
  say(`  done: ${f.src} is a normal folder again. ${f.dst} is kept as it is`);
  repairWorktrees(f, man, say);
}

function freeBytes(dir) {
  let p = dir;
  while (!fs.existsSync(p) && path.dirname(p) !== p) p = path.dirname(p);
  if (!fs.existsSync(p)) throw new Stop(`The disk of ${dir} is not there.`);
  const s = fs.statfsSync(p);
  return s.bavail * s.bsize;
}

/** Settings from team-setup.env; refuses without TEAM_DATA_DIR. */
function settings(home) {
  const team = teamConfig(home);
  const dataDir = team('TEAM_DATA_DIR');
  if (!dataDir) throw new Stop('TEAM_DATA_DIR is not set in team-setup.env (the folder on the other disk). Nothing is moved.');
  if (!/^[A-Za-z]:[\\/]/.test(dataDir)) throw new Stop(`TEAM_DATA_DIR must be a full path with a drive letter, not "${dataDir}".`);
  const layers = team.layers('TEAM_SECOND_HOMES');
  const second = (layers.machine || layers.env).split(/\s+/).filter(Boolean).map((h) => h.replace(/\$\{?(HOME|USERPROFILE)\}?/g, () => home));
  return { dataDir: path.resolve(dataDir), secondHomes: second };
}

function folders(home, dataDir, secondHomes) {
  const list = [{ name: 't3', src: path.join(home, '.t3') }, { name: 'claude-projects', src: path.join(home, '.claude', 'projects') }];
  for (const h of secondHomes) {
    if (!path.isAbsolute(h)) throw new Stop(`TEAM_SECOND_HOMES: "${h}" is not a full path.`);
    const src = path.join(h, 'projects');
    if (!list.some((f) => same(f.src, src))) list.push({ name: `${path.basename(h).replace(/^\.+/, '')}-projects`, src });
  }
  for (const f of list) {
    f.dst = path.join(dataDir, f.name);
    if (list.some((g) => g !== f && (g.name.toLowerCase() === f.name.toLowerCase() || inside(f.src, g.src)))) throw new Stop(`The folders to move overlap or share a name: ${f.src}`);
    if (inside(dataDir, f.src) || inside(f.src, dataDir)) throw new Stop(`TEAM_DATA_DIR (${dataDir}) and ${f.src} are inside one another.`);
  }
  return list;
}

/** One run. Returns the exit code. `processes`, `free`, `hooks` and `out` are replaced by the selftest only. */
export function run({ back = false, dryRun = false, home = os.homedir(), processes = listProcesses, free = freeBytes, hooks = {}, out = console.log } = {}) {
  const logDir = path.join(home, '.claude', 'move-data-logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = freeName(path.join(logDir, `move-data-${new Date().toISOString().replace(/[:.]/g, '-')}.log`));
  const say = (line) => { out(line); fs.appendFileSync(logFile, `${line}\r\n`); };
  say(`${back ? 'MOVE BACK' : 'MOVE'} of the T3 Code and Claude folders${dryRun ? ' - DRY RUN, nothing is changed' : ''}`);
  say(`Log: ${logFile}`);
  let list = [], code = 1;
  try {
    const cfg = settings(home);
    list = folders(home, cfg.dataDir, cfg.secondHomes);
    const paths = list.flatMap((f) => [f.src, f.dst]);
    let told = false;
    const quiet = () => {
      const procs = processes();
      const found = running(procs, paths);
      if (!told && procs.some((p) => SERVICE.test(p.name))) say('codex-windows-sandbox-service.exe runs: a Windows service that does not use these folders, not a reason to stop.');
      told = true;
      if (!found.length) return;
      const lines = new Map();
      for (const p of found) { const k = `${p.name}${p.why ? `: ${p.why}` : ''}`; lines.set(k, [...(lines.get(k) || []), p.pid]); }
      for (const [k, pids] of lines) say(`  running: ${k} (process ${pids.slice(0, 5).join(', ')}${pids.length > 5 ? `, ${pids.length} in all` : ''})`);
      throw new Stop('Close these programs (also T3 Code in the tray) and start again.');
    };
    try { quiet(); } catch (e) { if (!dryRun) throw e; say(`A real run would refuse now: ${e.message}`); }
    // What a run that was cut off left behind is put right first.
    for (const f of list) {
      // A move back that stopped while the folder on the other disk had its check name.
      const probe = `${f.dst}.probe`;
      if (lstat(probe) && !lstat(f.dst)) {
        if (dryRun) say(`${f.name}: would first rename ${probe} back to ${f.dst}`);
        else { rename(probe, f.dst); say(`${f.name}: an earlier run was cut off; ${probe} is ${f.dst} again`); }
      }
      // A link that works, with a mark that does not say so: later runs must know the other disk holds the newest data.
      const link = lstat(f.src);
      if (!dryRun && link?.isSymbolicLink() && same(fs.readlinkSync(f.src), f.dst) && fs.existsSync(f.src)) {
        const known = readMark(f);
        if (known?.state !== 'live') writeMark(f, 'live', known?.old);
      }
      // Cut off between the rename and the link: give the old folder its name back.
      const mark = readMark(f);
      if (mark?.state !== 'switching' || lstat(f.src) || !lstat(mark.old)) continue;
      if (dryRun) { say(`${f.name}: would first rename ${mark.old} back to ${f.src} (an earlier run was cut off)`); continue; }
      rename(mark.old, f.src);
      say(`${f.name}: an earlier run was cut off; ${mark.old} is ${f.src} again`);
    }
    // All folders are checked before the first one is touched.
    say('Checking all folders');
    const todo = [], bad = [], need = new Map();
    for (const f of list) {
      try {
        const plan = back ? planBack(f) : planMove(f);
        if (plan.skip) { say(`${f.name}: ${f.src} ${plan.skip}`); continue; }
        const man = scan(plan.from);
        onlyJunctions(plan.from, man.links);
        const onto = back ? path.dirname(f.src) : cfg.dataDir;
        const disk = path.parse(onto).root.toUpperCase();
        need.set(disk, { dir: onto, bytes: (need.get(disk)?.bytes || 0) + man.bytes });
        say(`${f.name}: ${man.files.size} files, ${gb(man.bytes)}: ${plan.from} -> ${back ? f.src : f.dst}${plan.aside ? ' (the earlier copy there is kept under another name)' : ''}`);
        todo.push({ f, plan });
      } catch (e) { bad.push(`${f.name}: ${e.message}`); }
    }
    for (const [disk, { dir, bytes }] of need) {
      const have = free(dir), want = Math.ceil(bytes * 1.1);
      say(`Space on ${disk} ${gb(want)} needed, ${gb(have)} free`);
      if (have < want) bad.push(`Not enough space on ${disk} ${gb(want)} needed, ${gb(have)} free.`);
    }
    if (bad.length) { for (const b of bad) say(b); throw new Stop('Nothing is moved.'); }
    if (dryRun) { say('Dry run finished: nothing was changed.'); return 0; }
    for (const { f, plan } of todo) {
      say(`${f.name}:`);
      // Listed again: time has passed since the check.
      const man = scan(plan.from);
      (back ? moveBack : (g, m, c) => move(g, plan, m, c))(f, man, { say, hooks, quiet });
    }
    say(todo.length ? 'FINISHED. All went well.' : 'FINISHED. There was nothing to do.');
    if (todo.length && !back) say('The .old folders still take space on this disk. Delete them by hand only after some days of normal work.');
    code = 0;
  } catch (e) {
    say(`STOPPED: ${e instanceof Stop ? e.message : e.stack}`);
  }
  if (!dryRun && list.length) { say('Where the folders are now:'); for (const f of list) say(`  ${state(f)}`); }
  return code;
}

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return ''; } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== 'back' && a !== '--dry-run');
  if (unknown.length) { console.log(`unknown: ${unknown.join(' ')} (use: move-data.mjs [back] [--dry-run])`); process.exit(2); }
  process.chdir(os.homedir()); // a current folder inside a moved folder would block its rename
  process.exitCode = run({ back: args.includes('back'), dryRun: args.includes('--dry-run') });
}
