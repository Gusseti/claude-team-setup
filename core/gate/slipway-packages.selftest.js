// `slipway packages` on a throwaway repository with tiny packages from files (real npm ci, no network) and a stand-in for the
// Slipway app: what counts as old, a whole renewal, every place it can stop, and what the folders are afterwards. Without --all only the main cases (about 25 s): run it with --all when you change slipway-packages.sh or packages.mjs.
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

if (process.platform !== 'win32') { console.log('slipway-packages.selftest: SKIP (Windows only)'); process.exit(0); }
const all = process.argv.includes('--all');
const fwd = (p) => p.replace(/\\/g, '/');
const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'slipway-packages-')));
const main = path.join(home, 'main');
const root = path.join(main, '.claude', 'worktrees');
const top = path.join(root, 'wShared');
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const env = { ...process.env, TEAM_SETUP_ENV: fwd(path.join(home, 'team.env')), TMPDIR: fwd(path.join(home, 'tmp')), TEAM_PACKAGES_RETRY_MS: '300', npm_config_cache: path.join(home, 'npm'), npm_config_update_notifier: 'false', FREEZE_FILE: fwd(path.join(home, 'none')) };
for (const k of ['GATE_EXCL_HELD', 'JT_SLOT_HELD', 'TD_TICKET', 'NODE_OPTIONS', 'TEAM_REPO', 'TEAM_WORKTREES_DIR', 'TEAM_PROJECT_ENV', 'TEAM_INTEGRATION_BRANCH', 'TEAM_SHARED_INSTALL_WORKTREE', 'TEAM_GATE_WORKTREE', 'TEAM_PACKAGES_CHECK_CMD']) delete env[k];
fs.mkdirSync(path.join(home, 'tmp'));
const sh = (cmd, args, cwd, extra = {}) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env, windowsHide: true, ...extra });
  assert.strictEqual(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};
const git = (cwd, ...args) => sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], cwd);

// ---- tiny packages ----
const tgz = {};
function pack(name, version, files = {}, facts = {}) {
  const dir = path.join(home, 'pack', `${name.replace('/', '-')}-${version}`);
  put(path.join(dir, 'package', 'package.json'), JSON.stringify({ name, version, ...facts }));
  put(path.join(dir, 'package', 'index.js'), `module.exports = '${version}';`);
  for (const [f, text] of Object.entries(files)) put(path.join(dir, 'package', f), text);
  sh('tar', ['-czf', 'p.tgz', 'package'], dir);
  const data = fs.readFileSync(path.join(dir, 'p.tgz'));
  tgz[`${name}@${version}`] = { data, file: `${path.basename(dir)}.tgz`, integrity: `sha512-${crypto.createHash('sha512').update(data).digest('base64')}`, facts };
}
/** Writes package.json, the lock file and the packed files of one folder. */
function folder(dir, uses, change = {}) {
  const all = {}; const lock = {};
  for (const id of uses) {
    const at = id.lastIndexOf('@'); const name = id.slice(0, at); const p = tgz[id];
    const kind = p.facts.os ? 'optionalDependencies' : 'dependencies';
    (all[kind] ??= {})[name] = `file:vendor/${p.file}`;
    lock[`node_modules/${name}`] = { version: id.slice(at + 1), resolved: `file:vendor/${p.file}`, integrity: p.integrity, ...(p.facts.bin ? { bin: p.facts.bin } : {}), ...(p.facts.os ? { optional: true, os: p.facts.os } : {}), ...change[id] };
    put(path.join(dir, 'vendor', p.file), p.data);
  }
  const own = { name: path.basename(dir), version: '1.0.0', ...all };
  put(path.join(dir, 'package.json'), JSON.stringify(own));
  put(path.join(dir, 'package-lock.json'), JSON.stringify({ name: own.name, version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': own, ...lock } }));
}
pack('a', '1.0.0'); pack('a', '2.0.0', { 'wait.js': 'setInterval(() => {}, 1000)' }); pack('b', '1.0.0'); pack('d', '1.0.0');
pack('c', '1.0.0'); pack('c', '2.0.0'); pack('other-system', '1.0.0', {}, { os: ['linux'] });
pack('native', '1.0.0', { 'native.node': 'not a native file' }, { os: ['win32'] });
pack('@prisma/client', '1.0.0', { 'index.js': 'module.exports = require("../../.prisma/client");' });
pack('prisma', '1.0.0', { 'cli.js': `#!/usr/bin/env node
const fs = require('fs'); const d = 'node_modules/.prisma/client';
if (!/127.0.0.1:1/.test(process.env.DATABASE_URL)) throw new Error('a real address');
fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(d + '/schema.prisma', fs.readFileSync('prisma/schema.prisma', 'utf8').replace(/ +/g, '  '));
fs.writeFileSync(d + '/index.js', 'exports.Prisma = { ModelName: { A: "A" } };');` }, { bin: { prisma: 'cli.js' } });
const PRISMA = ['prisma@1.0.0', '@prisma/client@1.0.0'];

// ---- the repository ----
sh('git', ['init', '-q', '--bare', 'origin.git'], home);
sh('git', ['init', '-q', '-b', 'staging', 'main'], home);
git(main, 'remote', 'add', 'origin', fwd(path.join(home, 'origin.git')));
put(path.join(main, '.gitignore'), 'node_modules/\n.claude/\n');
put(path.join(home, 'team.env'), `TEAM_REPO="${fwd(main)}"\nTEAM_SHARED_INSTALL_WORKTREE="wShared"\nTEAM_GATE_WORKTREE="wGate"\n`);
const save = (text) => { git(main, 'add', '-A'); git(main, 'commit', '-q', '-m', text); git(main, 'push', '-q', '-f', 'origin', 'HEAD:staging'); return git(main, 'rev-parse', 'HEAD'); };
const server = path.join(main, 'server'); const client = path.join(main, 'client');
const v1 = () => { folder(server, ['a@1.0.0', 'b@1.0.0', 'other-system@1.0.0', ...PRISMA]); folder(client, ['c@1.0.0']); };
const v2 = () => { folder(server, ['a@2.0.0', 'd@1.0.0', 'other-system@1.0.0', ...PRISMA]); folder(client, ['c@2.0.0']); };
put(path.join(server, 'prisma', 'schema.prisma'), 'generator client {\n  provider = "prisma-client-js"\n}\nmodel A { id Int @id }\n');
v1(); save('v1');
for (const w of ['wShared', 'wGate', 'w1', 'wOwn']) git(main, 'worktree', 'add', '-q', '--detach', fwd(path.join(root, w)));
for (const p of ['server', 'client']) sh('npm ci --no-audit --no-fund --offline', [], path.join(top, p), { shell: true });
sh('npx --no-install prisma generate', [], path.join(top, 'server'), { shell: true, env: { ...env, DATABASE_URL: 'mysql://x@127.0.0.1:1/x' } });
const nm = (w, p) => path.join(root, w, p, 'node_modules');
const link = (from, to) => fs.symlinkSync(to, from, 'junction');
for (const w of ['wGate', 'w1']) for (const p of ['server', 'client']) link(nm(w, p), nm('wShared', p));
fs.mkdirSync(nm('wOwn', 'server')); put(path.join(nm('wOwn', 'server'), '.own-prisma-client'), 'x');
for (const n of ['a', 'b', 'prisma']) link(path.join(nm('wOwn', 'server'), n), path.join(nm('wShared', 'server'), n));
fs.mkdirSync(path.join(nm('wOwn', 'server'), '@prisma', 'client'), { recursive: true });
fs.cpSync(nm('wShared', 'client'), path.join(client, 'node_modules'), { recursive: true });

// ---- the app ----
const asked = []; const phases = []; let status = () => ({ gate_asking: null, line: 'slipway: 0 running, 0 queued' }); let grant = () => true; let port = 0;
const app = http.createServer((q, r) => {
  let body = ''; q.on('data', (d) => { body += d; }); q.on('end', () => {
    asked.push(q.url);
    const b = body ? JSON.parse(body) : {};
    if (b.phase) phases.push(`${b.ticket} ${b.phase}`);
    if (b.kind) app.kind = b.kind;
    const answer = { '/health': { app: 'testdeck' }, '/status': q.url === '/status' && status(), '/acquire': grant(app.kind) ? { status: 'granted', ticket: 7, workers: 2 } : { status: 'waiting', ticket: 7, position: 1, why: 'x' } }[q.url] ?? { status: 'ok' };
    setTimeout(() => r.end(JSON.stringify(answer)), q.url === '/acquire' && answer.status === 'waiting' ? 300 : 0);
  });
});
const start = (cmd, args, extra = {}, cwd = main, heard = () => {}) => new Promise((done) => {
  const p = spawn(cmd, args, { cwd, env: { ...env, TESTDECK_PORT: String(port), ...extra }, windowsHide: true });
  let out = ''; p.stdout.on('data', (d) => { out += d; heard(out); }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (rc) => done({ rc, out }));
});
const slipway = (args = [], extra = {}, heard) => start('bash', [fwd(path.join(__dirname, 'slipway-packages.sh')), ...args], extra, main, heard);
/** One step of packages.mjs, as slipway-packages.sh starts it. */
const stepEnv = { TEAM_REPO: main, TEAM_WORKTREES_DIR: root, TEAM_SHARED_INSTALL_WORKTREE: 'wShared', TEAM_GATE_WORKTREE: 'wGate', TEAM_INTEGRATION_BRANCH: 'staging', PACKAGES_OWNER: String(process.pid), GATE_EXCL_HELD: '1' };
const step = (name, extra = {}, heard) => start(process.execPath, [path.join(__dirname, 'packages.mjs'), name], { ...stepEnv, ...extra }, main, heard);
const seen = () => ['server/node_modules/a', 'client/node_modules/c'].map((p) => { try { return JSON.parse(fs.readFileSync(path.join(root, 'w1', p, 'package.json'), 'utf8')).version[0]; } catch { return '-'; } }).join('');
const leftovers = () => fs.readdirSync(root).filter((d) => d.startsWith('wShared.')).sort();
const program = (args, cwd) => new Promise((done) => { const p = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); setTimeout(() => done(p), 700); });
const end = (p) => new Promise((done) => { p.once('exit', done); p.kill(); });

(async () => {
  await new Promise((r) => app.listen(0, '127.0.0.1', r)); port = app.address().port;

  // ---- reading ----
  let r = await slipway();
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /up to date with staging [0-9a-f]{9} \(client, server\)/);
  v2(); const c2 = save('v2');
  const before = fs.readdirSync(root).concat(fs.readdirSync(nm('wShared', 'server')));
  r = await slipway();
  assert.strictEqual(r.rc, 1);
  assert.match(r.out, /STALE: client \(1 package: c 1\.0\.0 -> 2\.0\.0\); server \(3 packages: a 1\.0\.0 -> 2\.0\.0, d is missing, b is no longer used\)\. Run: slipway packages --renew/);
  assert.doesNotMatch(r.out, /other-system/);
  assert.match(r.out, /the main checkout has its own install, and it is old too: client\. This command does not renew it\./);
  assert.deepStrictEqual(fs.readdirSync(root).concat(fs.readdirSync(nm('wShared', 'server'))), before, 'the question writes nothing');
  assert.strictEqual((await slipway(['--now'])).rc, 2);
  assert.strictEqual((await slipway(['--renew'], { JT_SLOT_HELD: '1' })).rc, 2);
  r = await slipway(['--renew'], { TESTDECK_PORT: '1' });
  assert.strictEqual(r.rc, 5, r.out);

  const schema = path.join(server, 'prisma', 'schema.prisma'); const good = fs.readFileSync(schema, 'utf8');
  const old = () => { assert.strictEqual(seen(), '11'); assert.deepStrictEqual(leftovers(), []); };

  // ---- the build is wrong: the old install was never touched ----
  if (all) {
    folder(client, ['c@2.0.0'], { 'c@2.0.0': { integrity: `sha512-${'A'.repeat(86)}==` } }); save('wrong checksum');
    r = await slipway(['--renew']);
    assert.strictEqual(r.rc, 1); assert.match(r.out, /NOT renewed: npm ci failed: .*EINTEGRITY.*The old install is in use\./); old();
    folder(client, ['c@2.0.0', 'native@1.0.0']); save('a native file that does not load');
    await step('begin'); r = await step('build');
    assert.strictEqual(r.rc, 1); assert.match(r.out, /client: Node cannot load node_modules.native.native\.node/); await step('drop'); old();
    folder(client, ['c@2.0.0']); put(schema, good.replace('}\n', '  output = "../../../elsewhere"\n}\n')); save('a client outside');
    await step('begin'); r = await step('build');
    assert.strictEqual(r.rc, 1); assert.match(r.out, /writes its client outside the new install/); await step('drop'); old();
    put(schema, good); folder(client, ['c@2.0.0']);
    const lock = path.join(client, 'package-lock.json'); const plain = fs.readFileSync(lock, 'utf8'); const withLink = JSON.parse(plain);
    withLink.packages['node_modules/local'] = { resolved: 'local', link: true }; put(lock, JSON.stringify(withLink)); save('a link');
    await step('begin'); r = await step('build');
    assert.strictEqual(r.rc, 1); assert.match(r.out, /client: the lock file makes node_modules.local a link to a folder/); await step('drop'); old();
    put(lock, plain); save('good again');
  }

  // ---- no turn: the place in the queue is given back ----
  if (all) {
    grant = (kind) => kind !== 'gate';
    let polls = 0;   // the owner presses Allow after the first look, and the two jobs do not end
    status = () => ({ gate_asking: polls++ ? null : 7, line: 'slipway: 2 running, 1 queued' });
    asked.length = 0; r = await slipway(['--renew'], { TEAM_PACKAGES_WAIT_SECS: '10' });
    assert.strictEqual(r.rc, 1, r.out);
    assert.match(r.out, /waits for Allow in the Slipway window[\s\S]*waits until 2 running job\(s\) end[\s\S]*NOT renewed: other jobs ran/);
    assert.ok(asked.includes('/cancel')); old();
    grant = () => true;
  }

  put(path.join(main, 'later.txt'), 'x'); folder(client, ['c@2.0.0']); const c3 = save('v2 with one more file');

  // ---- the swap, stopped at every rename; the new folders are built once and copied back for each case ----
  assert.strictEqual((await step('begin')).rc, 0); r = await step('build'); assert.strictEqual(r.rc, 0, r.out);
  const kept = path.join(home, 'kept');
  const copy = (from, to) => { fs.rmSync(to, { recursive: true, force: true }); fs.cpSync(from, to, { recursive: true }); };
  copy(`${top}.next`, path.join(kept, 'next')); for (const p of ['server', 'client']) copy(nm('wShared', p), path.join(kept, p));
  const again = () => { for (const p of ['server', 'client']) copy(path.join(kept, p), nm('wShared', p)); for (const l of leftovers()) fs.rmSync(path.join(root, l), { recursive: true, force: true }); copy(path.join(kept, 'next'), `${top}.next`); };
  put(path.join(home, 'kill.cjs'), `if (process.argv[2] === 'swap') { const fs = require('fs'); const real = fs.renameSync; let n = 0;
    fs.renameSync = (a, b) => { real(a, b); if (++n === Number(process.env.KILL_AT)) process.kill(process.pid, 'SIGKILL'); }; }`);
  // client goes first: old out, new in, then server the same, then the rename that counts.
  for (const [at, during, begins] of [[1, '1-', 0], [2, '12', 3], [3, '-2', 3], [4, '22', 3], [5, '22', 4]].filter(([n]) => all || n === 3)) {
    again(); await step('swap', { NODE_OPTIONS: `--require ${fwd(path.join(home, 'kill.cjs'))}`, KILL_AT: String(at) });
    assert.strictEqual(seen(), during, `killed after rename ${at}`);
    r = await step('state', { PACKAGES_OWNER: '1' });   // seen by somebody else while the renewal still lives
    assert.match(r.out, at < 5 ? /a renewal runs now/ : /the renewal is done, process \d+ only cleans up the old install/);
    put(path.join(`${top}.next`, 'slipway-packages.json'), JSON.stringify({ owner: '999999', started: Date.now() }));   // the process is gone
    r = await step('state');
    assert.match(r.out, at < 5 ? /BROKEN: a renewal stopped half-way\. The old install lies in .*wShared\.old\. Run: slipway packages --renew/ : /up to date/);
    r = await step('begin'); assert.strictEqual(r.rc, begins, `begin after ${at}: ${r.out}`);
    if (begins === 3) { r = await step('undo'); assert.strictEqual(r.rc, 0, r.out); assert.strictEqual(seen(), '11'); assert.strictEqual((await step('begin')).rc, 0); }
    assert.strictEqual(seen(), at < 5 ? '11' : '22', `after the next start, killed after ${at}`);
    await step('drop'); assert.deepStrictEqual(leftovers(), []);
  }

  // ---- a red after the swap, a refused rename, a program that uses the install ----
  again(); r = await step('swap', { TEAM_PACKAGES_CHECK_CMD: 'cat server/node_modules/a/index.js; exit 1' });
  assert.strictEqual(r.rc, 1); assert.match(r.out, /NOT renewed: the test run in wGate is red: module\.exports = '2\.0\.0'/);
  assert.strictEqual(seen(), '11'); assert.deepStrictEqual(leftovers(), ['wShared.next']);
  // ---- a check that hangs: all it started ends, and the old install goes back ----
  const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
  const inside = `require('fs').writeFileSync('${fwd(path.join(home, 'pid'))}', String(process.pid)); setInterval(() => {}, 1000)`;
  again(); r = await step('swap', { TEAM_PACKAGES_CHECK_MS: '2500', TEAM_PACKAGES_CHECK_CMD: `cd server/node_modules/a && node -e "${inside}"; true` });
  const hung = Number(fs.readFileSync(path.join(home, 'pid'), 'utf8'));
  assert.strictEqual(r.rc, 1); assert.match(r.out, /NOT renewed: the test run in wGate is red: it did not end within 3 s/);
  assert.doesNotMatch(r.out, /BROKEN/); assert.ok(gone(hung)); assert.strictEqual(seen(), '11'); assert.deepStrictEqual(leftovers(), ['wShared.next']);

  // ---- somebody committed in the shared worktree: its files stay ----
  again(); const was0 = git(top, 'rev-parse', 'HEAD'); git(top, 'commit', '-q', '--allow-empty', '-m', 'only here'); const own = git(top, 'rev-parse', 'HEAD');
  r = await step('finish'); assert.match(r.out, /wShared has a commit that staging does not have, so its files stay at/); assert.strictEqual(git(top, 'rev-parse', 'HEAD'), own);
  git(top, 'checkout', '-q', '--detach', was0);

  const outside = path.join(home, 'outside'); put(path.join(outside, 'precious.txt'), 'x');
  let p;
  if (all) {
    again(); p = await program(['-e', 'setInterval(() => {}, 1000)'], path.join(nm('wShared', 'server'), 'a'));
    r = await step('swap'); await end(p);
    assert.strictEqual(r.rc, 1); assert.match(r.out, /NOT renewed: Windows refuses to move .*server.node_modules \(EPERM\)/); assert.strictEqual(seen(), '11');
    again(); put(path.join(nm('wShared', 'server'), 'a', 'wait.js'), 'setInterval(() => {}, 1000)');
    p = await program([path.join(nm('w1', 'server'), 'a', 'wait.js')], home);
    r = await step('swap'); await end(p);
    assert.strictEqual(r.rc, 1); assert.match(r.out, new RegExp(`programs outside the queue use the install: node\\.exe \\(process ${p.pid}\\)`)); assert.strictEqual(seen(), '11');
  }
  assert.strictEqual((await step('swap', { GATE_EXCL_HELD: '' })).rc, 1);

  // ---- two at once, folders that are not ours, links, a program in the old folders ----
  if (all) {
    put(path.join(`${top}.next`, 'slipway-packages.json'), JSON.stringify({ owner: String(process.pid), started: Date.now() }));
    r = await slipway(['--renew']); assert.strictEqual(r.rc, 1); assert.match(r.out, /another renewal runs/); assert.ok(fs.existsSync(path.join(`${top}.next`, 'server')));
    fs.rmSync(path.join(`${top}.next`, 'slipway-packages.json'));
    r = await slipway(['--renew']); assert.strictEqual(r.rc, 1); assert.match(r.out, /was not made by this command/); assert.ok(fs.existsSync(path.join(`${top}.next`, 'server')));
    fs.rmSync(`${top}.next`, { recursive: true });
    link(`${top}.next`, outside); r = await step('begin'); assert.strictEqual(r.rc, 1); assert.match(r.out, /is a link/); fs.unlinkSync(`${top}.next`);
    const trash = `${top}.trash-1`; put(path.join(trash, 'slipway-packages.json'), '{}'); put(path.join(trash, 'server', 'x', 'y'), 'x'); link(path.join(trash, 'server', 'link'), outside);
    p = await program(['-e', 'setInterval(() => {}, 1000)'], path.join(trash, 'server', 'x'));
    r = await step('begin'); assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /wShared\.trash-1 is still in use and stays for now/); await end(p); await step('drop');
  }

  // ---- another renewal starts while this one looks at what is left ----
  if (all) {
    put(path.join(home, 'plant.cjs'), `if (process.argv[2] === 'begin') { const fs = require('fs'); const next = process.env.PLANT_IN; let done = false;
      const plant = () => { if (done || fs.readdirSync(require('path').dirname(next)).includes('wShared.next')) return; done = true; fs.writeFileSync(process.env.PLANTED, ''); fs.mkdirSync(next); fs.writeFileSync(next + '/slipway-packages.json', JSON.stringify({ owner: '${process.pid}', started: Date.now() })); };
      for (const [f, end] of [['lstatSync', '.old'], ['rmSync', '-1']]) { const real = fs[f]; fs[f] = (p, ...a) => { if (process.env.PLANT_AT === f && String(p).includes('wShared' + (end === '-1' ? '.trash-1' : end))) plant(); return real(p, ...a); }; } }`);
    for (const at of ['lstatSync', 'rmSync']) {
      for (const l of leftovers()) fs.rmSync(path.join(root, l), { recursive: true });
      put(path.join(`${top}.trash-1`, 'slipway-packages.json'), '{}'); put(path.join(`${top}.trash-1`, 'server', 'x'), 'x');
      r = await step('begin', { PACKAGES_OWNER: '1', NODE_OPTIONS: `--require ${fwd(path.join(home, 'plant.cjs'))}`, PLANT_AT: at, PLANT_IN: `${top}.next`, PLANTED: path.join(home, `planted-${at}`) });
      const owner = JSON.parse(fs.readFileSync(path.join(`${top}.next`, 'slipway-packages.json'), 'utf8')).owner;
      // The other one came first: this one stops and leaves its folder. From the moment the old folders are deleted none can come first.
      if (at === 'lstatSync') { assert.strictEqual(r.rc, 1, r.out); assert.match(r.out, /another renewal runs/); assert.strictEqual(owner, String(process.pid)); }
      else { assert.strictEqual(r.rc, 0, r.out); assert.ok(!fs.existsSync(path.join(home, 'planted-rmSync')), 'the folder of another renewal was deleted'); }
    }
    for (const l of leftovers()) fs.rmSync(path.join(root, l), { recursive: true });

    // ---- the old install cannot go back at once: the queue stays held until it is back ----
    asked.length = 0; let held; app.kind = ''; let freed = 0;
    const stays = `node -e "const p = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: 'server/node_modules/a', detached: true, stdio: 'ignore' }); require('fs').writeFileSync('${fwd(path.join(home, 'pid'))}', String(p.pid)); p.unref()"; exit 1`;
    r = await slipway(['--renew'], { TEAM_PACKAGES_CHECK_CMD: stays }, (out) => {
      if (freed || !/BROKEN: the test run in wGate is red.*cannot go back yet.*The queue stays held[\s\S]*No program names the install/.test(out)) return;
      freed = Number(fs.readFileSync(path.join(home, 'pid'), 'utf8')); held = asked.slice(asked.lastIndexOf('/acquire')); process.kill(freed);
    });
    assert.ok(freed, r.out); assert.deepStrictEqual(phases, ['7 packages-stuck'], 'the queue is told why, once'); assert.ok(!held.includes('/release'), 'no release while the new install is in place'); assert.ok(asked.slice(asked.lastIndexOf('/acquire')).includes('/release'));
    assert.strictEqual(r.rc, 1); assert.match(r.out, /NOT renewed: the test run in wGate is red/); old();

    // ---- the command that holds the queue is ended while the old install cannot go back: nothing moves any more ----
    again(); const shell = await program(['-e', 'setInterval(() => {}, 1000)'], home); let ended = false;
    put(path.join(`${top}.next`, 'slipway-packages.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(`${top}.next`, 'slipway-packages.json'), 'utf8')), owner: String(shell.pid) }));
    r = await step('swap', { PACKAGES_OWNER: String(shell.pid), TEAM_PACKAGES_CHECK_CMD: stays }, (out) => { if (!ended && /cannot go back yet/.test(out)) { ended = true; shell.kill(); } });
    process.kill(Number(fs.readFileSync(path.join(home, 'pid'), 'utf8')));
    assert.ok(ended, r.out); assert.strictEqual(r.rc, 1); assert.match(r.out, /BROKEN: the test run in wGate is red.*the command that held the queue was ended before the old install was back\. The old install lies in .*wShared\.old\. Run: slipway packages --renew/);
    assert.ok(fs.existsSync(`${top}.old`)); r = await step('begin'); assert.strictEqual(r.rc, 3, r.out);
    r = await step('undo'); assert.strictEqual(r.rc, 0, r.out); assert.strictEqual(seen(), '11'); await step('begin'); await step('drop'); old();

    // ---- only the swap is ended: the command puts the old install back and says so ----
    again(); await step('swap', { NODE_OPTIONS: `--require ${fwd(path.join(home, 'kill.cjs'))}`, KILL_AT: '3' }); assert.strictEqual(seen(), '-2');
    r = await start(process.execPath, [path.join(__dirname, 'packages.mjs'), 'undo', 'ended'], stepEnv);
    assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /NOT renewed: somebody ended the swap in the middle\. The old install is in use\./); await step('drop'); old();
  }

  // ---- the whole renewal, from a swap that stopped half-way ----
  again(); await step('swap', { NODE_OPTIONS: `--require ${fwd(path.join(home, 'kill.cjs'))}`, KILL_AT: '3' }); assert.strictEqual(seen(), '-2');
  put(path.join(`${top}.next`, 'slipway-packages.json'), JSON.stringify({ owner: '999999', started: Date.now() }));
  // In the middle of the swap somebody ends the command: it goes on to its end, and only then the queue is free.
  const term = 'kill -TERM "$(ps | awk -v w="$PACKAGES_OWNER" \'$4 == w { print $1 }\')" && ';
  r = await slipway(['--renew'], { TEAM_PACKAGES_CHECK_CMD: term + 'test "$(node -p "require(\'./server/node_modules/a\')")" = 2.0.0 && test -n "$GATE_EXCL_HELD"' });
  assert.strictEqual(r.rc, 0, r.out);
  assert.match(r.out, new RegExp(`renewed client, server to staging ${c3.slice(0, 9)}; checked before and after, with a test run; queue held \\d+ s`));
  assert.match(r.out, /wOwn has its own Prisma client and no link to d in server/);
  assert.strictEqual(seen(), '22'); assert.deepStrictEqual(leftovers(), []); assert.strictEqual(git(top, 'rev-parse', 'HEAD'), c3); assert.notStrictEqual(c2, c3);
  assert.ok(fs.existsSync(path.join(outside, 'precious.txt')), 'a delete never follows a link');
  r = await slipway(['--renew']); assert.strictEqual(r.rc, 0); assert.match(r.out, /up to date/); assert.deepStrictEqual(leftovers(), []);

  // ---- the list is right, the folder or the client is not ----
  const a = path.join(nm('wShared', 'server'), 'a', 'package.json'); const text = fs.readFileSync(a, 'utf8');
  put(a, text.replace('2.0.0', '1.0.0')); r = await slipway(); assert.strictEqual(r.rc, 1); assert.match(r.out, /a: the folder has 1\.0\.0, the list says 2\.0\.0/); put(a, text);
  // ---- a stored test result from before a renewal is not one after it ----
  const key = () => sh('bash', ['-c', `. "${fwd(path.join(__dirname, 'testdeck-client.sh'))}"; td_cache_key x`], path.join(root, 'w1'));
  assert.strictEqual(spawnSync('bash', ['-c', `. "${fwd(path.join(__dirname, 'testdeck-client.sh'))}"; td_cache_key x`], { cwd: path.join(root, 'wOwn'), env, encoding: 'utf8' }).status, 1, 'no key with an own Prisma client');
  const k = key(); assert.match(k, /^[0-9a-f]{40}([0-9a-f]{12}){3}$/); assert.strictEqual(key(), k);
  const list = path.join(nm('wShared', 'client'), '.package-lock.json'); const was = fs.readFileSync(list, 'utf8');
  put(list, `${was} `); assert.notStrictEqual(key(), k); put(list, was); assert.strictEqual(key(), k);
  fs.cpSync(nm('wShared', 'server'), path.join(server, 'node_modules'), { recursive: true });
  r = await slipway(); assert.doesNotMatch(r.out, /own Prisma client of server/);
  put(schema, `${good}model B { id Int @id }\n`); save('schema');
  r = await slipway(); assert.strictEqual(r.rc, 1); assert.match(r.out, /STALE: the Prisma client of server\. Run: .*regen-prisma-clients\.sh/);
  assert.match(r.out, /the main checkout's own Prisma client of server is old\. Run: bash .*regen-prisma-clients\.sh/);

  app.close(); app.closeAllConnections();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  console.log(`slipway-packages.selftest: PASS${all ? ' (all cases)' : ''}`);
})().catch((e) => { console.error(e.stack); console.error(`left for a look: ${home}`); process.exit(1); });
