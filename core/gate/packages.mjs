// packages.mjs: the work of `slipway packages` (slipway-packages.sh is the command and holds the queue).
//   node packages.mjs state | begin | build | swap | undo | finish <seconds held> | drop
// The shared install is <worktrees folder>/<TEAM_SHARED_INSTALL_WORKTREE>; its packages are the folders in it that have a
// node_modules. Every worktree links to those paths, so a renewal swaps what is at the path:
//   <shared>.next     the new install while it is built and checked, with the plan and the process that owns it
//   <shared>.old      the old folders during the swap. Its rename to .trash-<time> is the moment the new install counts, so a
//                     .old that is still there means: the swap did not finish, put the old folders back
//   <shared>.trash-*  old folders that may go
// Each of the three carries the file `slipway-packages.json`; without it a folder is not ours and nothing in it is deleted.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const env = process.env;
const MARK = 'slipway-packages.json';
const [mode, arg] = process.argv.slice(2);

/** A stop with its reason; the command then says that the old install is in use. */
class Stop extends Error {}
const say = (text) => console.log(`packages: ${text}`);
const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const last = (r) => `${r.stdout || ''}\n${r.stderr || ''}`.split('\n').map((l) => l.trim()).filter(Boolean).slice(-6).map((l) => l.slice(0, 200)).join(' | ');

const main = path.resolve(env.TEAM_REPO);
const root = path.resolve(env.TEAM_WORKTREES_DIR);
const name = env.TEAM_SHARED_INSTALL_WORKTREE || '';
const branch = env.TEAM_INTEGRATION_BRANCH;
if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(name)) { say(`TEAM_SHARED_INSTALL_WORKTREE is not a folder name: "${name}"`); process.exit(1); }
const top = path.join(root, name);
const next = `${top}.next`;
const old = `${top}.old`;
const modules = (dir, pkg) => path.join(dir, pkg, 'node_modules');

const git = (args, options = {}) => {
  const r = spawnSync('git', ['-C', main, ...args], { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true, ...options });
  if (r.status !== 0 && !options.may) throw new Stop(`git ${args[0]} failed: ${String(r.stderr).trim().slice(0, 300)}`);
  return r.status === 0 ? r.stdout : null;
};
const isFolder = (p) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };
const packages = () => {
  if (!isFolder(top)) throw new Stop(`there is no shared install at ${top}`);
  const found = new Set(fs.readdirSync(top).filter((d) => d !== 'node_modules' && isFolder(modules(top, d))));
  // A folder whose node_modules is missing because a swap stopped is still one.
  if (isFolder(old)) for (const d of fs.readdirSync(old)) if (isFolder(modules(old, d))) found.add(d);
  if (!found.size) throw new Stop(`no folder in ${top} has a node_modules`);
  return [...found].sort();
};
const worktrees = () => git(['worktree', 'list', '--porcelain']).split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => path.resolve(l.slice(9)));

// ---- is an install what the lock file says -------------------------------------------------------------------------

const allows = (list, value) => !list || (!list.includes(`!${value}`) && (list.every((x) => x.startsWith('!')) || list.includes(value)));
/** npm leaves an optional package out when it is for another system. One that names this system must be there. */
const wanted = (v) => !v.optional || ((v.os || v.cpu) && !v.libc && allows(v.os, process.platform) && allows(v.cpu, process.arch));
const FIELDS = ['version', 'resolved', 'integrity', 'link'];

/** What differs between the lock file and what is installed in `dir`: npm's own list first, then the folders themselves. */
function differences(lock, dir) {
  const want = json(lock)?.packages;
  if (!want) return ['the lock file has no list of packages'];
  const have = json(read(path.join(dir, 'node_modules', '.package-lock.json')))?.packages;
  if (!have) return ['node_modules has no list of npm'];
  const inside = (list) => Object.entries(list).filter(([k]) => k.startsWith('node_modules/'));
  const short = (k) => k.slice(k.lastIndexOf('node_modules/') + 13);
  const out = [];
  for (const [k, v] of inside(want)) {
    const h = have[k];
    if (!h) { if (wanted(v)) out.push(`${short(k)} is missing`); } else if (FIELDS.some((f) => (v[f] ?? '') !== (h[f] ?? ''))) {
      out.push(v.version === h.version ? `${short(k)} ${v.version} comes from another source` : `${short(k)} ${h.version} -> ${v.version}`);
    }
  }
  for (const [k, h] of inside(have)) {
    if (!want[k]) { out.push(`${short(k)} is no longer used`); continue; }
    if (h.link) continue;
    const real = json(read(path.join(dir, k, 'package.json')))?.version;
    if (real !== h.version) out.push(`${short(k)}: the folder has ${real ?? 'no package.json'}, the list says ${h.version}`);
  }
  return out;
}
const some = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ', ...' : ''}`;

const plain = (text) => text.replace(/[ \t\r]/g, '');   // prisma generate writes its copy of the schema with other spaces
const schemaAt = (commit, pkg) => git(['show', `${commit}:${pkg}/prisma/schema.prisma`], { may: true });
const clientFits = (schema, dir) => {
  const have = read(path.join(dir, 'node_modules', '.prisma', 'client', 'schema.prisma'));
  return have !== null && plain(have) === plain(schema);
};

/** The native files for this system that Node cannot load. A gnu build beside an msvc one is never used on Windows. */
function badNative(dir) {
  const have = json(read(path.join(dir, 'node_modules', '.package-lock.json')))?.packages ?? {};
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory() && e.name !== 'node_modules') walk(f);
      else if (e.isFile() && e.name.endsWith('.node') && (!/[\\/]prebuilds[\\/]/.test(f) || f.includes(`${process.platform}-${process.arch}`))) files.push(f);
    }
  };
  for (const [k, v] of Object.entries(have)) if ((v.os || v.cpu || v.hasInstallScript) && isFolder(path.join(dir, k))) walk(path.join(dir, k));
  const used = files.filter((f) => !/-gnu\b/.test(f) || !exists(f.replaceAll('-gnu', '-msvc')));
  if (!used.length) return [];
  const r = spawnSync(process.execPath, [self, 'native'], { input: used.join('\n'), encoding: 'utf8', windowsHide: true });
  const good = new Set(r.stdout.split('\n'));
  return used.filter((f) => !good.has(f)).map((f) => path.relative(dir, f));
}

/** Everything a new install must be; the first thing that is wrong stops the renewal. `knownBad`: native files the old one could not load either. */
function check(dir, pkg, commit, knownBad) {
  const bad = differences(git(['show', `${commit}:${pkg}/package-lock.json`]), dir);
  if (bad.length) throw new Stop(`${pkg} is not what the lock file says: ${some(bad)}`);
  const native = badNative(dir).filter((f) => !knownBad.includes(f));
  if (native.length) throw new Stop(`${pkg}: Node cannot load ${some(native)}`);
  const schema = schemaAt(commit, pkg);
  if (schema === null) return;
  if (!clientFits(schema, dir)) throw new Stop(`${pkg}: the Prisma client is not made from the schema`);
  const r = spawnSync(process.execPath, ['-e', 'if (!Object.keys(require(process.argv[1]).Prisma.ModelName).length) throw new Error("no models")', path.join(dir, 'node_modules', '@prisma', 'client')], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Stop(`${pkg}: the Prisma client does not load: ${last(r)}`);
}

// ---- moving and deleting -------------------------------------------------------------------------------------------

/** Rename; a file that is open for a moment (a virus scan of new files) gets some seconds. */
function move(from, to) {
  if (exists(to)) throw new Stop(`${to} is in the way`);
  const until = Date.now() + Number(env.TEAM_PACKAGES_RETRY_MS || 10000);
  for (;;) {
    try { fs.renameSync(from, to); return; } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || Date.now() > until) throw new Stop(`Windows refuses to move ${from} (${e.code}): a program has a file or folder in it open`);
      sleep(200);
    }
  }
}
const make = (dir, facts) => { fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, MARK), JSON.stringify(facts)); };
const trashes = () => fs.readdirSync(root).filter((d) => d.startsWith(`${name}.trash-`) && /^\d+$/.test(d.slice(name.length + 7))).map((d) => path.join(root, d));

/** Deletes one of the three folders of this command, its mark last. rmSync takes a link away and never what it points to. */
function remove(dir) {
  if (!exists(dir)) return;
  if (dir !== next && dir !== old && !trashes().includes(dir)) throw new Stop(`${dir} is not a folder of this command`);
  if (!isFolder(dir) || !same(fs.realpathSync.native(dir), path.join(fs.realpathSync.native(root), path.basename(dir)))) throw new Stop(`${dir} is a link, not a folder of this command`);
  const inside = fs.readdirSync(dir);
  if (inside.length && !inside.includes(MARK)) throw new Stop(`${dir} was not made by this command (no ${MARK}): look at it, then move it away yourself`);
  for (const e of inside) if (e !== MARK) fs.rmSync(path.join(dir, e), { recursive: true, force: true, maxRetries: 3 });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
const plan = () => json(read(path.join(next, MARK)));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** The process of a renewal that runs now, not this one. Three hours is longer than any: its number belongs to another program then. */
const other = () => { const p = plan(); return p && p.owner !== env.PACKAGES_OWNER && Date.now() - p.started < 3 * 3600e3 && alive(Number(p.owner)) ? p.owner : null; };

/** The old folders back in place. `missingOnly`: only where nothing is, which can harm no running job. True when all are back. */
function putBack(missingOnly = false) {
  let all = true;
  for (const pkg of fs.readdirSync(old)) {
    if (!isFolder(modules(old, pkg))) continue;
    if (exists(modules(top, pkg))) {
      if (missingOnly) { all = false; continue; }
      if (!exists(next)) make(next, { owner: env.PACKAGES_OWNER, started: Date.now() });
      fs.mkdirSync(path.join(next, pkg), { recursive: true });
      move(modules(top, pkg), modules(next, pkg));
    }
    move(modules(old, pkg), modules(top, pkg));
  }
  if (all) remove(old);
  return all;
}

// ---- the steps -----------------------------------------------------------------------------------------------------

/** The commit to follow and what is old: [{ pkg, why }] for a renewal, plus the lines about what this command does not repair. */
function look() {
  git(['fetch', '-q', 'origin', branch]);
  const commit = git(['rev-parse', `origin/${branch}`]).trim();
  const stale = []; const notes = []; const fine = []; const mainStale = [];
  for (const pkg of packages()) {
    const lock = git(['show', `${commit}:${pkg}/package-lock.json`], { may: true });
    if (lock === null) { notes.push(`${pkg} has no package-lock.json on ${branch}; it is left alone`); continue; }
    const bad = differences(lock, path.join(top, pkg));
    const schema = schemaAt(commit, pkg);
    if (bad.length) stale.push({ pkg, why: `${pkg} (${bad.length} package${bad.length > 1 ? 's' : ''}: ${some(bad)})` });
    else if (schema !== null && !clientFits(schema, path.join(top, pkg))) notes.unshift(`STALE: the Prisma client of ${pkg}. Run: bash ~/.claude/gate/regen-prisma-clients.sh`);
    else fine.push(pkg);
    if (isFolder(modules(main, pkg)) && differences(lock, path.join(main, pkg)).length) mainStale.push(pkg);
    if (schema !== null && isFolder(modules(main, pkg)) && !clientFits(schema, path.join(main, pkg))) notes.push(`the main checkout's own Prisma client of ${pkg} is old. Run: bash ~/.claude/gate/regen-prisma-clients.sh`);
  }
  if (mainStale.length) notes.push(`the main checkout has its own install, and it is old too: ${mainStale.join(', ')}. This command does not renew it.`);
  if (isFolder(path.join(top, 'node_modules'))) notes.push('the packages of the top folder itself are not looked at');
  return { commit, stale, fine, notes: [...notes, ...ownClients()] };
}
/** Worktrees with their own Prisma client hold one link per package; a package that is new since then has none there. */
function ownClients() {
  const out = [];
  const names = (dir) => fs.readdirSync(dir).filter((n) => !n.startsWith('.')).flatMap((n) => (n.startsWith('@') ? fs.readdirSync(path.join(dir, n)).map((s) => `${n}/${s}`) : [n]));
  for (const w of worktrees()) for (const pkg of packages()) {
    if (!isFolder(modules(w, pkg)) || !exists(path.join(modules(w, pkg), '.own-prisma-client')) || !isFolder(modules(top, pkg))) continue;
    const lost = names(modules(top, pkg)).filter((n) => !fs.existsSync(path.join(modules(w, pkg), n)));
    if (lost.length) out.push(`${path.basename(w)} has its own Prisma client and no link to ${some(lost)} in ${pkg}`);
  }
  return out;
}

function state() {
  const p = other();
  if (!p && exists(old)) { say(`BROKEN: a renewal stopped half-way. The old install lies in ${old}. Run: slipway packages --renew`); return 1; }
  const { commit, stale, fine, notes } = look();
  if (p) say(stale.length || exists(old) ? `a renewal runs now (process ${p})` : `the renewal is done, process ${p} only cleans up the old install`);
  if (stale.length) say(`STALE: ${stale.map((s) => s.why).join('; ')}. Run: slipway packages --renew`);
  else say(`up to date with ${branch} ${commit.slice(0, 9)} (${fine.join(', ')})`);
  notes.forEach(say);
  return stale.length || notes.some((n) => n.startsWith('STALE')) ? 1 : 0;
}

/** 0 there is work and the plan is written, 3 a stopped swap has to be undone while nothing runs, 4 nothing to do. */
function begin() {
  const p = other();
  if (p) throw new Stop(`another renewal runs (process ${p})`);
  if (exists(old)) {
    if (!isFolder(old) || (fs.readdirSync(old).length && !exists(path.join(old, MARK)))) throw new Stop(`${old} was not made by this command: look at it, then move it away yourself`);
    say('a renewal stopped half-way: the old install goes back first');
    if (!putBack(true)) return 3;
  }
  const now = other();   // again: another one may have started while the old folders went back
  if (now) throw new Stop(`another renewal runs (process ${now})`);
  remove(next);
  try { make(next, { owner: env.PACKAGES_OWNER, started: Date.now() }); } catch (e) { throw new Stop(e.code === 'EEXIST' ? 'another renewal started just now' : e.message); }
  for (const t of trashes()) try { remove(t); } catch (e) { say(`${path.basename(t)} is still in use and stays for now (${e.code || e.message})`); }
  const { commit, stale, fine, notes } = look();
  if (!stale.length) {
    remove(next);
    say(`up to date with ${branch} ${commit.slice(0, 9)} (${fine.join(', ')})`);
    notes.forEach(say);
    return notes.some((n) => n.startsWith('STALE')) ? 1 : 4;
  }
  fs.writeFileSync(path.join(next, MARK), JSON.stringify({ ...plan(), commit, pkgs: stale.map((s) => s.pkg) }));
  say(`builds ${stale.map((s) => s.why).join('; ')} beside the old install`);
  return 0;
}

/** Where prisma generate would write outside the folder that is built, or null. */
function strayOutput(schema, dir) {
  for (const [, value] of schema.matchAll(/^\s*output\s*=\s*(.+)$/gm)) {
    const to = value.match(/^"([^"]*)"/)?.[1];
    const rel = to === undefined ? '..' : path.relative(dir, path.resolve(dir, 'prisma', to));
    if (rel.startsWith('..') || path.isAbsolute(rel)) return value.trim();
  }
  return null;
}

function build() {
  const { commit, pkgs } = plan();
  const run = (what, command, cwd) => {
    const e = { ...env, DATABASE_URL: 'mysql://x@127.0.0.1:1/x' };
    delete e.NODE_ENV;   // production would leave the dev packages out
    const t = Date.now();
    const r = spawnSync(command, { cwd, env: e, shell: true, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
    if (r.status !== 0) throw new Stop(`${what} failed: ${last(r)}`);
    return `${what} ${((Date.now() - t) / 1000).toFixed(0)} s`;
  };
  for (const pkg of pkgs) {
    const linked = Object.entries(json(git(['show', `${commit}:${pkg}/package-lock.json`]))?.packages ?? {}).find(([, v]) => v.link);
    if (linked) throw new Stop(`${pkg}: the lock file makes ${linked[0]} a link to a folder, and npm would point it into ${path.basename(next)}, which is gone after the swap`);
    const dir = path.join(next, pkg);
    const tar = git(['archive', commit, pkg], { encoding: 'buffer' });
    const x = spawnSync('tar', ['-xf', '-'], { cwd: next, input: tar, encoding: 'utf8', windowsHide: true });
    if (x.status !== 0) throw new Stop(`cannot unpack ${pkg}: ${last(x)}`);
    const done = [run('npm ci', 'npm ci --no-audit --no-fund', dir)];
    const schema = schemaAt(commit, pkg);
    if (schema !== null) {
      const stray = strayOutput(schema, dir);
      if (stray) throw new Stop(`${pkg}: the Prisma schema writes its client outside the new install (output = ${stray})`);
      if (!isFolder(path.join(dir, 'node_modules', '@prisma', 'client'))) throw new Stop(`${pkg} has a Prisma schema and no @prisma/client`);
      done.push(run('prisma generate', 'npx --no-install prisma generate', dir));
    }
    const t = Date.now();
    check(dir, pkg, commit, badNative(path.join(top, pkg)));
    say(`${pkg} is built and good (${done.join(', ')}, check ${((Date.now() - t) / 1000).toFixed(1)} s)`);
  }
}

/** Programs that use the install now: they run a file of it, their command names a node_modules that leads to it, or it is a
    JavaScript program with a native file of it loaded (reading the loaded files of every program takes up to 25 s). */
function users(pkgs, trees) {
  if (process.platform !== 'win32') return [];
  const dirs = pkgs.map((p) => `${modules(top, p)}\\`);
  const names = [...dirs, ...trees.flatMap((w) => pkgs.map((p) => modules(w, p))).filter((m) => exists(m) && (!isFolder(m) || exists(path.join(m, '.own-prisma-client')))).map((m) => `${m}\\`)];
  const script = `$d = $env:PK_DIRS -split '\\|'; $n = $env:PK_NAMES -split '\\|'
foreach ($p in Get-Process | Where-Object ProcessName -match 'node|bun|deno|electron|code') { try { foreach ($m in $p.Modules) { foreach ($x in $d) { if ($m.FileName -and $m.FileName.StartsWith($x, 'OrdinalIgnoreCase')) { "$($p.ProcessName) (process $($p.Id))" } } } } catch {} }
foreach ($p in Get-CimInstance Win32_Process -ErrorAction Stop) { $c = "$($p.ExecutablePath) $($p.CommandLine)".Replace('/', '\\'); foreach ($x in $n) { if ($c.IndexOf($x, [StringComparison]::OrdinalIgnoreCase) -ge 0) { "$($p.Name) (process $($p.ProcessId))" } } }
'looked'`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...env, PK_DIRS: dirs.join('|'), PK_NAMES: names.join('|') }, encoding: 'utf8', windowsHide: true });
  const lines = r.stdout.split(/\r?\n/).filter(Boolean);
  if (lines.pop() !== 'looked') throw new Stop(`cannot see which programs run: ${last(r)}`);
  return [...new Set(lines)];
}

/** Ctrl+C must not land between two renames: with a handler Node goes on to the end of the step. */
const noSignals = () => { for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => {}); };

/** Everybody who waits in the queue sees in the Slipway window why nothing starts (hold.rs knows this phase). */
function tellQueue() {
  const post = 'fetch(process.argv[1], { method: "POST", headers: { "content-type": "application/json" }, body: process.argv[2], signal: AbortSignal.timeout(3000) }).catch(() => {})';
  if (env.TD_TICKET) spawnSync(process.execPath, ['-e', post, `http://127.0.0.1:${env.TESTDECK_PORT || 47123}/started`, JSON.stringify({ ticket: Number(env.TD_TICKET), phase: 'packages-stuck' })], { windowsHide: true });
}
/** The programs that may keep a folder open; one that only stands in a folder cannot be found this way. */
function suspects() {
  let found = [];
  try { found = users(fs.readdirSync(old).filter((p) => isFolder(path.join(old, p))), worktrees()); } catch { /* the question is only a help */ }
  return found.length ? `These use the install: ${found.join(', ')}` : 'No program names the install in its command: look for a terminal or an editor that is open in that folder';
}

/** Puts the old install back, however long that takes: the queue is held as long as this runs, and no job may start on half an install.
    The queue is held by the shell that started this. When that is gone, jobs may run, so nothing moves any more. */
function undo(why) {
  noSignals();
  for (let said; exists(old);) {
    if (!alive(Number(env.PACKAGES_OWNER))) throw new Stop(`${why ? `${why.message}; ` : ''}the command that held the queue was ended before the old install was back`);
    try { putBack(); } catch (e) {
      if (e.message !== said) {
        tellQueue();
        say(`BROKEN: ${why ? `${why.message}; ` : ''}the old install cannot go back yet: ${e.message}. End that program. The queue stays held until then, and this goes on by itself.`);
        say(suspects());
      }
      said = e.message;
      sleep(1000);
    }
  }
}
/** `undo ended`: after a swap that somebody ended, which could not say so itself. */
function undoStep() {
  if (!exists(old)) return;
  undo();
  if (arg === 'ended') say('NOT renewed: somebody ended the swap in the middle. The old install is in use.');
}

function swap() {
  if (!env.GATE_EXCL_HELD) throw new Stop('the swap runs only while slipway-packages.sh holds the queue');
  const { commit, pkgs, owner } = plan() ?? {};
  if (!pkgs || owner !== env.PACKAGES_OWNER) throw new Stop('the new install is not the one this renewal built');
  const trees = worktrees().filter((w) => !same(w, top));
  const busy = users(pkgs, trees);
  if (busy.length) throw new Stop(`programs outside the queue use the install: ${some(busy)}. End them and start again`);
  // The checks look through the link of a real worktree, the gate's first.
  const gate = env.TEAM_GATE_WORKTREE ? path.join(root, env.TEAM_GATE_WORKTREE) : '';
  const links = (w, pkg) => { try { return same(fs.readlinkSync(modules(w, pkg)), modules(top, pkg)); } catch { return false; } };
  const linked = trees.filter((w) => pkgs.some((p) => links(w, p))).sort((a, b) => Number(same(b, gate || b)) - Number(same(a, gate || a)));
  const knownBad = Object.fromEntries(pkgs.map((p) => [p, badNative(path.join(top, p))]));
  noSignals();
  try {
    make(old, { owner, started: Date.now() });
    for (const pkg of pkgs) {
      fs.mkdirSync(path.join(old, pkg));
      move(modules(top, pkg), modules(old, pkg));
      move(modules(next, pkg), modules(top, pkg));
    }
    for (const pkg of pkgs) check(path.join(linked.find((w) => links(w, pkg)) ?? top, pkg), pkg, commit, knownBad[pkg]);
    const command = env.TEAM_PACKAGES_CHECK_CMD;
    if (command && !linked.length) throw new Stop('no worktree links to the install, so TEAM_PACKAGES_CHECK_CMD has no place to run');
    if (command) {
      // Its output goes to a file: a pipe would keep this step waiting for every process the command leaves behind.
      const log = path.join(next, 'check.log'); const fd = fs.openSync(log, 'w');
      const r = spawnSync(process.execPath, [self, 'command'], { cwd: linked[0], env: { ...env, TESTDECK_NO_CACHE: '1' }, stdio: ['ignore', fd, fd], windowsHide: true });
      fs.closeSync(fd);
      if (r.status !== 0) throw new Stop(`the test run in ${path.basename(linked[0])} is red: ${last({ stdout: read(log) }) || `exit ${r.status}, it printed nothing`}`);
    }
    move(old, `${top}.trash-${Date.now()}`);
  } catch (e) {
    undo(e);
    throw e;
  }
}

/** TEAM_PACKAGES_CHECK_CMD with its time limit: the whole tree ends while bash, its root, still lives. */
function command() {
  const p = spawn('bash', ['-c', env.TEAM_PACKAGES_CHECK_CMD], { stdio: 'inherit', windowsHide: true });
  const limit = Number(env.TEAM_PACKAGES_CHECK_MS || 300e3);
  const timer = setTimeout(() => {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(p.pid)], { stdio: 'ignore', windowsHide: true });
    console.log(`it did not end within ${Math.round(limit / 1000)} s`);
    process.exit(1);
  }, limit);
  p.on('error', (e) => { console.log(e.message); process.exit(1); });
  p.on('exit', (code) => { clearTimeout(timer); process.exit(code ?? 1); });
}

function finish() {
  const { commit, pkgs } = plan();
  say(`renewed ${pkgs.join(', ')} to ${branch} ${commit.slice(0, 9)}; checked before and after${env.TEAM_PACKAGES_CHECK_CMD ? ', with a test run' : ' (no test run: TEAM_PACKAGES_CHECK_CMD is empty)'}; queue held ${arg} s`);
  for (const t of trashes()) try { remove(t); } catch (e) { say(`the old folders in ${path.basename(t)} are still in use (${e.code || e.message}); the next renewal deletes them`); }
  // The files of the shared install follow its packages; a branch or a change of somebody stays.
  const at = (args) => spawnSync('git', ['-C', top, ...args], { encoding: 'utf8', windowsHide: true });
  if (at(['symbolic-ref', '-q', 'HEAD']).status === 0 || at(['status', '--porcelain']).stdout.trim()) say(`${name} is on a branch or has changes, so its files stay at ${at(['rev-parse', '--short=9', 'HEAD']).stdout.trim()}`);
  else if (at(['merge-base', '--is-ancestor', 'HEAD', commit]).status !== 0) say(`${name} has a commit that ${branch} does not have, so its files stay at ${at(['rev-parse', '--short=9', 'HEAD']).stdout.trim()}`);
  else { const r = at(['checkout', '-q', '--detach', commit]); if (r.status !== 0) say(`the files of ${name} stay at the old commit: ${last(r)}`); }
  remove(next);
  ownClients().forEach(say);
}

if (mode === 'native') {
  for (const f of fs.readFileSync(0, 'utf8').split('\n').filter(Boolean)) try { process.dlopen({ exports: {} }, f); fs.writeSync(1, `${f}\n`); } catch { /* not printed: it does not load */ }
  process.exit(0);
}
const steps = { state, begin, build, swap, finish, undo: undoStep, command, drop: () => { if (plan()?.owner === env.PACKAGES_OWNER) remove(next); } };
if (!steps[mode]) { say(`there is no step ${mode}`); process.exit(2); }
try { process.exitCode = steps[mode]() ?? 0; } catch (e) {
  if (!(e instanceof Stop)) console.error(e.stack);
  say(mode === 'state' ? `cannot say: ${e.message}` : mode === 'drop' || mode === 'finish' ? `cannot delete all leftovers: ${e.message}; the next renewal does it` : other() ? `NOT renewed: ${e.message}.` : exists(old) ? `BROKEN: ${e.message}. The old install lies in ${old}. Run: slipway packages --renew` : `NOT renewed: ${e.message}. The old install is in use.`);
  process.exitCode = 1;
}
