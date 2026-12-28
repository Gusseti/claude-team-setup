// move-data.mjs on made-up folders in a temp directory: it moves and returns them, and no refusal and no failure loses a
// file or leaves an old address broken. The list of running programs is made up, so no real program is looked for or started.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

if (process.platform !== 'win32') { console.log('move-data.selftest: SKIP (Windows only)'); process.exit(0); }

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'move data-')));
const home = path.join(root, 'home');
const data = path.join(root, 'disk', 'data');
const envFile = path.join(root, 'team.env');
for (const k of Object.keys(process.env)) if (k.startsWith('TEAM_')) delete process.env[k];
Object.assign(process.env, { HOME: home, USERPROFILE: home, TEAM_SETUP_ENV: envFile, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig') });
assert.strictEqual(os.homedir(), home, 'the test must never see the real home');

const at = (...p) => path.join(home, ...p);
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const read = (f) => fs.readFileSync(f, 'utf8');
const isLink = (p) => fs.lstatSync(p).isSymbolicLink();
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const rows = (f) => { const db = new DatabaseSync(f); try { return db.prepare('select count(*) n from t').get().n; } finally { db.close(); } };
/** Everything under a folder with its content, links as their target: to prove that nothing changed. */
function tree(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((d) => {
    const r = path.join(rel, d.name);
    if (d.isSymbolicLink()) return [`${r} -> ${fs.readlinkSync(path.join(dir, r))}`];
    return d.isDirectory() ? [r, ...tree(dir, r)] : [`${r} ${fs.statSync(path.join(dir, r)).size}`];
  }).sort();
}
const moved = () => [at('.t3'), at('.claude', 'projects'), at('.claude-2', 'projects')];
const snapshot = () => moved().map((p) => [isLink(p), tree(p)]);

const me = { pid: process.pid, name: 'node.exe', cmd: 'node move-data.selftest.js' };
const quiet = [me, { pid: 4, name: 'codex-windows-sandbox-service.exe', cmd: '' }];

(async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, 'move-data.mjs')).href);
  const go = (opts = {}) => {
    const lines = [];
    const code = mod.run({ home, processes: () => quiet, out: (l) => lines.push(l), ...opts });
    return { code, text: lines.join('\n') };
  };
  const ok = (opts) => { const r = go(opts); assert.strictEqual(r.code, 0, r.text); return r; };
  const stops = (reason, opts) => { const r = go(opts); assert.strictEqual(r.code, 1, r.text); assert.match(r.text, reason); return r; };

  // ---- the folders -------------------------------------------------------------------------------------------------
  put(path.join(root, 'gitconfig'), '');
  put(envFile, `TEAM_DATA_DIR="${data}"\nTEAM_SECOND_HOMES="$HOME/.claude-2"\n`);
  put(at('.claude', 'projects', 'p', 'one.jsonl'), 'first session\n');
  put(at('.claude-2', 'projects', 'q', 'two.jsonl'), 'second account\n');
  put(at('.codex', 'keep.txt'), 'stays');
  const long = path.join('.t3', 'deep', 'a'.repeat(100), 'b'.repeat(100), 'c'.repeat(80), 'long.txt');
  put(at(long), 'long path');
  assert.ok(at(long).length > 260);
  put(at('.t3', 'userdata', 'notes', 'n.txt'), 'n');
  fs.mkdirSync(at('.t3', 'empty'));
  fs.symlinkSync(at('.t3', 'userdata', 'notes'), at('.t3', 'inner'), 'junction');
  put(at('.t3', 'blåbær', 'ø.txt'), 'ø');
  fs.symlinkSync(at('.t3', 'blåbær'), at('.t3', 'lenke-æ'), 'junction');
  const repo = path.join(root, 'repo');
  git(root, 'init', '-q', '-b', 'main', 'repo');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'i');
  git(repo, 'worktree', 'add', '-q', at('.t3', 'worktrees', 'wt1'), '-b', 'b1');
  git(at('.t3'), 'init', '-q', '-b', 'main', 'inrepo');
  git(at('.t3', 'inrepo'), 'commit', '-q', '--allow-empty', '-m', 'i');

  // ---- what counts as running --------------------------------------------------------------------------------------
  const why = (name, cmd) => mod.running([me, { pid: 1, name, cmd }], [at('.t3'), at('.claude', 'projects')]).length;
  for (const [name, cmd] of [
    ['claude.exe', ''], ['codex.exe', ''], ['T3 Code (Nightly).exe', ''], ['t3-resource-monitor.exe', ''], ['codex-command-runner.exe', ''],
    ['node.exe', 'node C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js'],
    ['node.exe', '"node.exe" "C:/npm/node_modules/@openai/codex/bin/codex.js" app-server'],
    ['node.exe', 'node C:\\x\\_npx\\1\\node_modules\\t3\\dist\\bin.mjs serve'],
    ['cmd.exe', 'cmd /c "C:\\tools\\npm\\claude.cmd"'],
    ['node.exe', 'node C:\\somewhere\\move-data.mjs'],
    ['notepad.exe', `notepad "${at('.claude', 'projects', 'p', 'one.jsonl')}"`],
    ['node.exe', `node ${at('.t3', 'worktrees', 'wt1', 'server.js').replace(/\\/g, '/')}`],
  ]) assert.strictEqual(why(name, cmd), 1, `${name} ${cmd}`);
  for (const [name, cmd] of [
    ['codex-windows-sandbox-service.exe', ''],
    ['node.exe', `node ${at('.claude', 'hooks', 'run-checks.js')} guard.js`],
    ['cmd.exe', `cmd /c ""${at('.claude', 'gate', 'move-data.cmd')}" "`],
    ['cmd.exe', 'cmd /c "C:\\x\\Roaming\\Claude-NativeHost\\1\\chrome-native-host.exe"'],
    ['node.exe', 'node D:\\GitHub\\claude-team-setup\\scripts\\check.mjs'],
    ['explorer.exe', `explorer ${at('.t3.old-1')}`],
  ]) assert.strictEqual(why(name, cmd), 0, `${name} ${cmd}`);
  assert.throws(() => mod.running(null, []), /cannot be read/);
  assert.throws(() => mod.running([{ pid: 1, name: 'x.exe' }], []), /cannot be read/);
  assert.ok(mod.listProcesses().some((p) => p.pid === process.pid && p.cmd.includes('move-data.selftest')), 'the real list holds this test');

  // ---- refusals: nothing changes ------------------------------------------------------------------------------------
  const start = snapshot();
  stops(/running: claude\.exe \(process 77\)/, { processes: () => [...quiet, { pid: 77, name: 'claude.exe', cmd: '' }] });
  stops(/cannot be read/, { processes: () => null });
  stops(/Not enough space/, { free: () => 10 });
  const dry = ok({ dryRun: true });
  assert.match(dry.text, /t3: \d+ files/);
  assert.match(dry.text, /codex-windows-sandbox-service\.exe runs/);
  const env = read(envFile);
  put(envFile, 'TEAM_SECOND_HOMES="$HOME/.claude-2"\n');
  stops(/TEAM_DATA_DIR is not set/);
  const cmd = spawnSync('cmd', ['/d', '/c', path.join(__dirname, 'move-data.cmd')], { encoding: 'utf8', input: '\r\n', windowsHide: true });
  assert.strictEqual(cmd.status, 1, cmd.stdout + cmd.stderr);
  assert.match(cmd.stdout, /TEAM_DATA_DIR is not set/);
  put(envFile, env);
  assert.deepStrictEqual(snapshot(), start);
  assert.ok(!fs.existsSync(data));

  // ---- a database another process is writing to ----------------------------------------------------------------------
  const db = at('.t3', 'userdata', 'state.sqlite');
  const writer = spawn(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]);
    db.exec('pragma journal_mode=wal; create table t(a)'); let n = 0;
    setInterval(() => { db.exec('insert into t values (randomblob(2000))'); if (++n === 20) console.log('ready'); }, 5);`, db],
  { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  try {
    await new Promise((done) => writer.stdout.once('data', done));
    stops(/STOPPED/);
    assert.ok(!isLink(at('.t3')) && read(at(long)) === 'long path');
    assert.strictEqual(writer.exitCode, null, 'no program is ended');
  } finally {
    writer.kill(); // ends it in the middle of its work, so the newest rows are only in the -wal file
    await new Promise((done) => writer.on('close', done));
  }
  assert.ok(fs.existsSync(`${db}-wal`));
  const written = (() => { const copy = path.join(root, 'count'); fs.mkdirSync(copy); for (const s of ['', '-wal']) fs.copyFileSync(db + s, path.join(copy, `c${s}`)); return rows(path.join(copy, 'c')); })();

  // The other disk lets every account write, as data disks often do: the moved folders must not take that over.
  const everyone = 'S-1-1-0';
  const sids = (p) => {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Acl -LiteralPath $env:ACL_OF).GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value }'],
      { env: { ...process.env, ACL_OF: p, PSModulePath: '' }, encoding: 'utf8', windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    return r.stdout.split(/\s+/).filter(Boolean);
  };
  fs.mkdirSync(data, { recursive: true });
  assert.strictEqual(spawnSync('icacls', [data, '/grant', `*${everyone}:(OI)(CI)F`], { windowsHide: true }).status, 0);
  assert.ok(sids(data).includes(everyone));

  // ---- failures on the way: the old address keeps working -------------------------------------------------------------
  const t3 = tree(at('.t3'));
  const same = (label) => { assert.ok(!isLink(at('.t3')), label); assert.deepStrictEqual(tree(at('.t3')), t3, label); };
  put(at('.t3', 'bad.sqlite'), `SQLite format 3\0${'x'.repeat(4000)}`);
  stops(/database in the copy is not sound.*bad\.sqlite/);
  fs.rmSync(at('.t3', 'bad.sqlite'));
  same('broken database');
  // a half copy, as a killed run leaves it
  stops(/killed/, { hooks: { afterCopy: () => { fs.rmSync(path.join(data, 't3', 'userdata', 'notes', 'n.txt')); throw new Error('killed'); } } });
  same('half copy');
  let calls = 0;
  stops(/running: claude\.exe/, { processes: () => (calls++ ? [...quiet, { pid: 77, name: 'claude.exe', cmd: '' }] : quiet) });
  same('a program started during the copy');
  stops(/put back[\s\S]*Something wrote to .*changed: userdata\\notes\\n\.txt/, { hooks: { afterCopy: () => put(at('.t3', 'userdata', 'notes', 'n.txt'), 'N') } });
  same('written during the copy');
  assert.strictEqual(read(at('.t3', 'userdata', 'notes', 'n.txt')), 'N', 'what was written stays');
  put(at('.t3', 'userdata', 'notes', 'n.txt'), 'n');
  stops(/put back[\s\S]*link broke/, { hooks: { afterLink: () => { throw new Error('link broke'); } } });
  same('failure after the link');
  stops(/a new folder had appeared[\s\S]*put back[\s\S]*EEXIST/, { hooks: { afterRename: () => put(at('.t3', 'fresh.txt'), 'made by a program that just started') } });
  same('a new folder before the link');
  const [made] = fs.readdirSync(home).filter((n) => n.startsWith('.t3.new-'));
  assert.strictEqual(read(at(made, 'fresh.txt')), 'made by a program that just started');
  assert.ok(fs.readdirSync(data).some((n) => n.startsWith('t3.aside-')), 'the half copy is kept under another name');
  // a link that is not a junction is refused (making one needs developer mode or administrator rights)
  let symlink = true;
  try { fs.symlinkSync(at('.t3', 'userdata'), at('.t3', 'sym'), 'dir'); } catch (e) { if (e.code !== 'EPERM') throw e; symlink = false; }
  if (symlink) { stops(/Only junctions can be recreated.*sym \(SymbolicLink\)/); fs.rmdirSync(at('.t3', 'sym')); }

  // a file held open in the second folder: the first one is moved and stays so, the others are untouched
  const fd = fs.openSync(at('.claude', 'projects', 'p', 'one.jsonl'), 'r+');
  stops(/claude.projects cannot be renamed[\s\S]*\.t3 is a link to[\s\S]*projects is a normal folder/);
  fs.closeSync(fd);
  assert.ok(isLink(at('.t3')) && !isLink(at('.claude', 'projects')));
  // A run that was cut off after the link and before the mark: the next one puts the mark right.
  const mark = path.join(data, 't3.move-data.json');
  fs.writeFileSync(mark, JSON.stringify({ state: 'switching', source: at('.t3'), old: at('.t3.old-none') }));
  ok({ processes: () => quiet, hooks: {}, dryRun: true });
  assert.strictEqual(JSON.parse(read(mark)).state, 'switching', 'a dry run changes nothing');

  // ---- the move -------------------------------------------------------------------------------------------------------
  assert.match(ok().text, /t3: .* already moved[\s\S]*FINISHED/);
  assert.ok(moved().every(isLink));
  assert.strictEqual(JSON.parse(read(mark)).state, 'live');
  for (const p of [path.join(data, 't3'), path.join(data, 't3', 'userdata', 'notes', 'n.txt'), path.join(data, 'claude-projects', 'p', 'one.jsonl')]) {
    assert.ok(sids(p).length && !sids(p).includes(everyone), `${p} must keep the rights of its old place`);
  }
  assert.strictEqual(fs.readlinkSync(at('.claude-2', 'projects')).replace(/\\$/, ''), path.join(data, 'claude-2-projects'));
  assert.strictEqual(read(at(long)), 'long path');
  assert.strictEqual(read(at('.t3', 'inner', 'n.txt')), 'n');
  assert.strictEqual(read(at('.t3', 'lenke-æ', 'ø.txt')), 'ø');
  assert.ok(isLink(path.join(data, 't3', 'inner')) && isLink(at('.t3', 'inner')));
  assert.ok(fs.statSync(at('.t3', 'empty')).isDirectory());
  assert.strictEqual(rows(db), written, 'no row of the database is lost');
  assert.strictEqual(git(at('.t3', 'worktrees', 'wt1'), 'status', '--porcelain'), '');
  assert.strictEqual(read(at('.codex', 'keep.txt')), 'stays');
  assert.ok(!isLink(at('.codex')));
  const kept = fs.readdirSync(home).filter((n) => n.startsWith('.t3.old-'));
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(read(path.join(home, kept[0], 'userdata', 'notes', 'n.txt')), 'n');
  assert.match(ok().text, /nothing to do/);

  // ---- work after the move, then back ---------------------------------------------------------------------------------
  put(at('.claude', 'projects', 'p', 'new.jsonl'), 'written after the move\n');
  git(repo, 'worktree', 'add', '-q', at('.t3', 'worktrees', 'wt2'), '-b', 'b2');
  git(at('.t3', 'inrepo'), 'worktree', 'add', '-q', at('.t3', 'worktrees', 'in1'), '-b', 'b3');
  assert.ok(read(path.join(repo, '.git', 'worktrees', 'wt2', 'gitdir')).includes('/disk/data/'), 'git records the real place');
  const linked = snapshot();
  stops(/running: T3 Code\.exe/, { back: true, processes: () => [...quiet, { pid: 8, name: 'T3 Code.exe', cmd: '' }] });
  stops(/Not enough space/, { back: true, free: () => 10 });
  ok({ back: true, dryRun: true });
  const held = fs.openSync(path.join(data, 't3', 'userdata', 'notes', 'n.txt'), 'r+');
  stops(/is in use/, { back: true });
  fs.closeSync(held);
  stops(/Something wrote to/, { back: true, hooks: { afterCopy: () => fs.appendFileSync(path.join(data, 't3', 'userdata', 'notes', 'n.txt'), '!') } });
  put(path.join(data, 't3', 'userdata', 'notes', 'n.txt'), 'n');
  let open;
  stops(/cannot be renamed to .*\.t3 \(\w+\)\. The link is back/, { back: true, hooks: { afterCopy: (f) => { if (f.name !== 't3') return; const copy = fs.readdirSync(home).filter((n) => n.startsWith('.t3.back-')).sort().pop(); open = fs.openSync(at(copy, 'userdata', 'notes', 'n.txt'), 'r+'); } } });
  fs.closeSync(open);
  assert.deepStrictEqual(snapshot(), linked);
  // While the last comparison runs, nothing can write through the old address.
  let tried = 0;
  stops(/killed here/, { back: true, hooks: { whileChecked: () => {
    tried++;
    assert.throws(() => fs.appendFileSync(at('.t3', 'userdata', 'notes', 'n.txt'), 'late'), { code: 'ENOENT' });
    throw new Error('killed here');
  } } });
  assert.strictEqual(tried, 1);
  assert.deepStrictEqual(snapshot(), linked);
  // A run that died while the folder had its check name: the next one gives the name back.
  fs.renameSync(path.join(data, 't3'), path.join(data, 't3.probe'));
  assert.match(ok().text, /t3\.probe is .*t3 again/);
  assert.deepStrictEqual(snapshot(), linked);

  ok({ back: true });
  assert.ok(!moved().some(isLink));
  assert.ok(sids(at('.t3')).length && !sids(at('.t3')).includes(everyone), 'the folder moved back keeps the rights too');
  assert.strictEqual(read(at('.claude', 'projects', 'p', 'new.jsonl')), 'written after the move\n');
  assert.strictEqual(read(path.join(data, 'claude-projects', 'p', 'new.jsonl')), 'written after the move\n', 'the copy on the other disk is kept');
  assert.strictEqual(rows(db), written);
  assert.strictEqual(fs.readlinkSync(at('.t3', 'inner')).replace(/\\$/, ''), at('.t3', 'userdata', 'notes'));
  const real = (p) => read(p).trim().replace(/\//g, '\\');
  assert.strictEqual(real(path.join(repo, '.git', 'worktrees', 'wt2', 'gitdir')), at('.t3', 'worktrees', 'wt2', '.git'));
  assert.strictEqual(real(at('.t3', 'inrepo', '.git', 'worktrees', 'in1', 'gitdir')), at('.t3', 'worktrees', 'in1', '.git'));
  assert.strictEqual(real(at('.t3', 'worktrees', 'in1', '.git')), `gitdir: ${at('.t3', 'inrepo', '.git', 'worktrees', 'in1')}`);
  assert.match(ok({ back: true }).text, /nothing to do/);

  // A folder that is gone with an .old folder beside it is not "nothing there".
  fs.renameSync(at('.claude-2', 'projects'), at('.claude-2', 'projects.old-9999'));
  fs.writeFileSync(path.join(data, 'claude-2-projects.move-data.json'), '');
  stops(/projects is missing, but .*projects\.old-9999 stands beside it/);
  stops(/projects is missing, but .*projects\.old-9999 stands beside it/, { back: true });
  fs.renameSync(at('.claude-2', 'projects.old-9999'), at('.claude-2', 'projects'));
  fs.writeFileSync(path.join(data, 'claude-2-projects.move-data.json'), JSON.stringify({ state: 'left', source: at('.claude-2', 'projects') }));

  // ---- moved again: the kept copy is set aside, not reused ------------------------------------------------------------
  // a run cut off between the rename and the link
  stops(/killed/, { hooks: { afterCopy: () => { throw new Error('killed'); } } });
  fs.renameSync(at('.t3'), at('.t3.cut'));
  fs.writeFileSync(path.join(data, 't3.move-data.json'), JSON.stringify({ state: 'switching', source: at('.t3'), old: at('.t3.cut') }));
  assert.match(ok().text, /an earlier run was cut off/);
  assert.ok(moved().every(isLink));
  assert.ok(fs.readdirSync(data).some((n) => n.startsWith('claude-projects.aside-')));
  assert.strictEqual(read(at('.claude', 'projects', 'p', 'new.jsonl')), 'written after the move\n');

  // a target this script did not fill is never written into
  ok({ back: true });
  put(path.join(data, 't3.move-data.json'), '{}');
  stops(/is not empty and this script did not fill it/);
  assert.ok(!moved().some(isLink));

  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  console.log('move-data.selftest: PASS');
})().catch((e) => { console.log(`move-data.selftest: FAIL (folders kept: ${root})\n${e.stack}`); process.exit(1); });
