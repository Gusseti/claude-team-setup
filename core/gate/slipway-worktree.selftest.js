// `slipway worktree` and new-worktree.sh on a throwaway repository with a stand-in for prisma: what is made, what is refused, and
// that no refusal and no failure loses a commit or deletes a folder.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.platform !== 'win32') { console.log('slipway-worktree.selftest: SKIP (Windows only)'); process.exit(0); }
const fwd = (p) => p.replace(/\\/g, '/');
const home = fwd(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'slipway-worktree-'))));
const main = `${home}/main`;
const root = `${main}/.claude/worktrees`;
const shared = `${root}/wShared`;
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const env = { ...process.env, TEAM_SETUP_ENV: `${home}/team.env` };
for (const k of ['GATE_REPO', 'SRC', 'TEAM_REPO', 'TEAM_WORKTREES_DIR', 'TEAM_PROJECT_ENV', 'TEAM_INTEGRATION_BRANCH', 'TEAM_SHARED_INSTALL_WORKTREE', 'TEAM_GATE_WORKTREE']) delete env[k];
put(`${home}/team.env`, 'TEAM_SHARED_INSTALL_WORKTREE="wShared"\nTEAM_INTEGRATION_BRANCH="staging"\n');
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', env, windowsHide: true });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const bash = (script, args, cwd = main, extra = {}) => {
  const r = spawnSync('bash', [fwd(path.join(__dirname, script)), ...args], { cwd, encoding: 'utf8', env: { ...env, ...extra }, windowsHide: true });
  const out = `${r.stdout}${r.stderr}`;
  return { rc: r.status, out, last: out.trim().split('\n').pop() };
};
const make = (...args) => bash('new-worktree.sh', args);
const slipway = (args, cwd) => bash('slipway.sh', ['worktree', ...args], cwd);
const commit = (cwd, file, text) => { put(`${cwd}/${file}`, text); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', `change ${file}`); return git(cwd, 'rev-parse', 'HEAD'); };
const tip = (ref) => git(main, 'rev-parse', ref);
const linked = (name, pkg) => { try { return fwd(fs.readlinkSync(`${root}/${name}/${pkg}/node_modules`)).replace(/\/$/, '') === `${shared}/${pkg}/node_modules`; } catch { return false; } };
/** A refusal: this exit code, the reason, and nothing new in the worktrees folder. */
const refused = (rc, reason, ...args) => {
  const state = () => [fs.readdirSync(root), git(main, 'for-each-ref', 'refs/heads')]; const before = state();
  const r = make(...args);
  assert.match(r.last, reason); assert.strictEqual(r.rc, rc, r.out);
  assert.deepStrictEqual(state(), before);
};

git(home, 'init', '-q', '--bare', 'origin.git');
git(home, 'init', '-q', '-b', 'staging', 'main');
git(main, 'remote', 'add', 'origin', `${home}/origin.git`);
put(`${main}/.gitignore`, 'node_modules/\n.claude/worktrees/\n');
for (const p of ['server', 'client']) put(`${main}/${p}/package-lock.json`, '{}');
const SCHEMA = 'generator client {\n  provider = "prisma-client-js"\n}\nmodel A { id Int @id }\n';
commit(main, 'server/prisma/schema.prisma', SCHEMA);
git(main, 'push', '-q', 'origin', 'staging');
git(main, 'worktree', 'add', '-q', '--detach', shared);
const nm = `${shared}/server/node_modules`;
put(`${shared}/client/node_modules/c/index.js`, '');
put(`${nm}/@prisma/client/index.js`, '');
put(`${nm}/.prisma/client/schema.prisma`, SCHEMA); put(`${nm}/.prisma/client/index.d.ts`, '');
put(`${nm}/prisma/cli.js`, "const fs = require('fs'); const d = 'node_modules/.prisma/client'; fs.mkdirSync(d, { recursive: true }); fs.copyFileSync('prisma/schema.prisma', `${d}/schema.prisma`);");
put(`${nm}/.bin/prisma.cmd`, '@node "%~dp0..\\prisma\\cli.js" %*\r\n');
put(`${nm}/.bin/prisma`, '#!/bin/sh\nexec node "$(dirname "$0")/../prisma/cli.js" "$@"\n');
/** A branch on origin, with one commit of its own, that no worktree has. */
const pushed = (branch, file = `${branch.replace('/', '-')}.txt`, text = branch) => {
  git(main, 'checkout', '-q', '-b', branch, 'origin/staging'); const at = commit(main, file, text);
  git(main, 'push', '-q', 'origin', branch); git(main, 'checkout', '-q', 'staging');
  return at;
};

const GIT = spawnSync('bash', ['-c', 'cygpath -m "$(command -v git)"'], { encoding: 'utf8' }).stdout.trim();
/** A git in front of the real one, which does `first` before. */
const shim = (first) => put(`${home}/bin/git`, `#!/usr/bin/env bash\n${first}\nexec "${GIT}" "$@"\n`);

let bad = 0; const names = [];
const test = (name, run) => { names.push(name); try { run(); } catch (e) { bad++; console.log(`FAIL: ${name}\n  ${String(e.message).slice(0, 700).replace(/\n/g, '\n  ')}`); } };

test('slipway worktree makes the worktree from inside another one, and the last line names path, branch and base', () => {
  let r = slipway(['w1', 'fix/a']);
  assert.strictEqual(r.rc, 0, r.out);
  assert.strictEqual(r.last, `READY: ${root}/w1 on fix/a (base origin/staging)`);
  r = slipway(['w2', 'fix/b', 'fix/a'], `${root}/w1/server/prisma`);
  assert.strictEqual(r.rc, 0, r.out);
  assert.strictEqual(r.last, `READY: ${root}/w2 on fix/b (base fix/a)`);
  for (const w of ['w1', 'w2']) for (const p of ['server', 'client']) assert.ok(linked(w, p), `${w}/${p}`);
  assert.ok(!fs.existsSync(`${root}/w1/server/node_modules/.own-prisma-client`));
});
test('a name that is no folder name, a bad branch and a wrong call are refused before git runs', () => {
  for (const name of ['a/b', 'a b', '..', 'a..b', '-x']) refused(2, /is not a folder name/, name, 'fix/n');
  for (const branch of ['a b', '-x', 'origin/fix/n']) refused(2, /is not a branch name/, 'wn', branch);
  refused(2, /usage/, 'wn'); refused(2, /usage/, 'wn', 'fix/n', 'staging', 'more');
  refused(1, /EXISTS/, 'w1', 'fix/n');
});
test('a local branch with commits that are not on origin is never moved', () => {
  pushed('fix/ahead'); git(main, 'checkout', '-q', 'fix/ahead'); const mine = commit(main, 'mine.txt', 'x'); git(main, 'checkout', '-q', 'staging');
  refused(1, /fix\/ahead.* 1 commit.* origin\/fix\/ahead does not hold/, 'wl', 'fix/ahead');
  assert.strictEqual(tip('fix/ahead'), mine);
  git(main, 'branch', 'fix/local', mine);
  refused(1, /fix\/local.* 2 commit.* origin\/staging does not hold/, 'wl', 'fix/local');
});
test('a branch on origin is checked out at the commit of origin, also when the local one is behind', () => {
  const at = pushed('fix/there'); git(main, 'branch', '-q', '-f', 'fix/there', 'origin/staging');
  const r = make('wt', 'fix/there', 'staging');
  assert.strictEqual(r.rc, 0, r.out);
  assert.strictEqual(r.last, `READY: ${root}/wt on fix/there (base origin/fix/there)`);
  assert.strictEqual(git(`${root}/wt`, 'rev-parse', 'HEAD'), at);
});
test('a branch that was deleted on origin starts from the base, not from its old commit', () => {
  pushed('fix/gone'); git(main, 'branch', '-q', '-D', 'fix/gone'); git(`${home}/origin.git`, 'update-ref', '-d', 'refs/heads/fix/gone');
  const r = make('wo', 'fix/gone');
  assert.strictEqual(r.rc, 0, r.out);
  assert.strictEqual(git(`${root}/wo`, 'rev-parse', 'HEAD'), tip('origin/staging'));
});
test('a local branch with a commit of its own stays, also when origin deleted the branch and the old ref is still here', () => {
  const mine = pushed('fix/closed'); git(`${home}/origin.git`, 'update-ref', '-d', 'refs/heads/fix/closed');
  refused(1, /fix\/closed.* 1 commit.* origin\/staging does not hold/, 'wk', 'fix/closed');
  assert.strictEqual(tip('fix/closed'), mine); assert.strictEqual(tip('origin/fix/closed'), mine);
});
test('a branch that differs only in case from one that is here is refused, also when its ref is packed', () => {
  const [a, closed] = [tip('fix/a'), tip('fix/closed')];
  refused(1, /fix\/a is checked out in .*\/worktrees\/w1/, 'wu', 'Fix/A');
  git(main, 'pack-refs', '--all');
  refused(1, /fix\/a is checked out in .*\/worktrees\/w1/, 'wu', 'Fix/A');
  refused(1, /fix\/closed/, 'wu', 'fix/Closed');
  assert.deepStrictEqual([tip('fix/a'), tip('fix/closed')], [a, closed]);
});
test('two calls at once with one name: one makes the folder, the other says that it is not its own', () => {
  for (const [name, mine, other] of [['wr1', 'fix/r1', 'fix/r2'], ['wr2', 'fix/r3', 'fix/r3']]) {
    // The second call runs from start to end while the first one fetches.
    shim(`case " $* " in *" fetch "*) ! mkdir "${home}/${name}" 2>/dev/null || bash "${fwd(path.join(__dirname, 'new-worktree.sh'))}" ${name} ${other} > "${home}/${name}.txt" 2>&1 ;; esac`);
    const lines = [bash('new-worktree.sh', [name, mine], main, { PATH: `${home}/bin;${process.env.PATH}` }).last, fs.readFileSync(`${home}/${name}.txt`, 'utf8').trim().split('\n').pop()];
    const ready = lines.filter((l) => l.startsWith('READY: '));
    assert.strictEqual(ready.length, 1, lines.join('\n'));
    assert.match(lines.find((l) => l !== ready[0]), new RegExp(`${name} .*[Aa]nother call made it or is making it.*do not use it`));
    assert.ok(ready[0].includes(` on ${git(`${root}/${name}`, 'rev-parse', '--abbrev-ref', 'HEAD')} (`)); assert.ok(linked(name, 'server'));
  }
});
test('a branch that another worktree has is refused with the path of that worktree', () => {
  refused(1, /fix\/a is checked out in .*\/worktrees\/w1/, 'wc', 'fix/a');
});
test('a base that does not exist is named; a local base behind origin is not used', () => {
  refused(1, /no base nowhere/, 'wb', 'fix/base', 'nowhere');
  refused(2, /HEAD/, 'wb', 'fix/base', 'HEAD');
  const old = tip('staging'); const now = commit(main, 'new.txt', 'x'); git(main, 'push', '-q', 'origin', 'staging');
  git(main, 'reset', '-q', '--hard', old);
  const r = make('wb', 'fix/base', 'staging');
  assert.strictEqual(r.last, `READY: ${root}/wb on fix/base (base origin/staging)`);
  assert.strictEqual(git(`${root}/wb`, 'rev-parse', 'HEAD'), now);
});
test('a fetch that meets another one is tried again, and one that fails makes nothing', () => {
  shim(`case " $* " in *" fetch "*) [ -e "${home}/met" ] || { touch "${home}/met"; echo "cannot lock ref" >&2; exit 1; } ;; esac`);
  const r = bash('new-worktree.sh', ['wf', 'fix/fetch'], main, { PATH: `${home}/bin;${process.env.PATH}` });
  assert.ok(fs.existsSync(`${home}/met`)); assert.strictEqual(r.rc, 0, r.out);
  git(main, 'remote', 'set-url', 'origin', `${home}/none.git`);
  try { refused(1, /NOT MADE: git fetch failed/, 'wf2', 'fix/fetch2'); } finally { git(main, 'remote', 'set-url', 'origin', `${home}/origin.git`); }
});
test('no shared install, or a renewal that stopped half-way: nothing is made', () => {
  fs.mkdirSync(`${shared}.old`);
  try { refused(1, /renewal .*slipway packages/, 'ws', 'fix/shared'); } finally { fs.rmdirSync(`${shared}.old`); }
  put(`${home}/team.env`, 'TEAM_SHARED_INSTALL_WORKTREE="wNone"\nTEAM_INTEGRATION_BRANCH="staging"\n');
  try { refused(1, /no shared install at .*wNone/, 'ws', 'fix/shared'); } finally { put(`${home}/team.env`, 'TEAM_SHARED_INSTALL_WORKTREE="wShared"\nTEAM_INTEGRATION_BRANCH="staging"\n'); }
});
test('a link that cannot be made is named, exit 1, and the worktree stays', () => {
  const missing = `${shared}/client/node_modules`; fs.renameSync(missing, `${home}/away`);
  let r;
  try { r = make('wi', 'fix/links'); } finally { fs.renameSync(`${home}/away`, missing); }
  assert.strictEqual(r.rc, 1, r.out);
  assert.match(r.out, /INCOMPLETE: .*\/wi on fix\/links/); assert.match(r.last, /client\/node_modules.*shared install has none/);
  assert.ok(linked('wi', 'server')); assert.ok(fs.existsSync(`${root}/wi/client/package-lock.json`));
  put(`${home}/ps/powershell.exe`, '#!/usr/bin/env bash\nexit 0\n');
  r = bash('new-worktree.sh', ['wj', 'fix/nolinks'], main, { PATH: `${home}/ps;${process.env.PATH}` });
  assert.strictEqual(r.rc, 1, r.out);
  for (const p of ['server', 'client']) assert.match(r.out, new RegExp(`\\n  ${p}/node_modules: New-Item -ItemType Junction -Path '.*wj.${p}.node_modules' -Target '.*wShared.${p}.node_modules'`));
});
test('git that fails after it made the folder: said, and nothing is deleted', () => {
  shim(`case " $* " in *" worktree add "*) "${GIT}" "$@"; exit 1 ;; esac`);
  const r = bash('new-worktree.sh', ['wh', 'fix/hook'], main, { PATH: `${home}/bin;${process.env.PATH}` });
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.last, /INCOMPLETE: .*\/wh .*no node_modules link/);
  assert.ok(fs.existsSync(`${root}/wh/server/package-lock.json`));
});
test('a branch that changes the schema gets its own client at once, and the shared one stays', () => {
  pushed('fix/schema', 'server/prisma/schema.prisma', `${SCHEMA}model B { id Int @id }\n`);
  let r = slipway(['wp', 'fix/schema']);
  assert.strictEqual(r.rc, 0, r.out);
  assert.strictEqual(r.last, `READY: ${root}/wp on fix/schema (base origin/fix/schema)`);
  assert.match(fs.readFileSync(`${root}/wp/server/node_modules/.prisma/client/schema.prisma`, 'utf8'), /model B/);
  assert.strictEqual(fs.readFileSync(`${nm}/.prisma/client/schema.prisma`, 'utf8'), SCHEMA);
  put(`${root}/wp/server/prisma/schema.prisma`, `${SCHEMA}model C { id Int @id }\n`);
  r = slipway(['--own-client', '--check'], `${root}/wp/client`);
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.last, /STALE.*slipway worktree --own-client/);
  assert.strictEqual(slipway(['--own-client'], `${root}/wp/client`).rc, 0);
  assert.strictEqual(slipway(['--own-client', '--check'], `${root}/wp`).rc, 0);
  assert.strictEqual(slipway(['--own-client'], main).rc, 2);
});
test('an own client that fails: exit 1, and the command to repeat', () => {
  pushed('fix/schema2', 'server/prisma/schema.prisma', `${SCHEMA}model D { id Int @id }\n`);
  const cli = fs.readFileSync(`${nm}/prisma/cli.js`); fs.writeFileSync(`${nm}/prisma/cli.js`, 'process.exit(1)');
  let r;
  try { r = slipway(['wq', 'fix/schema2']); } finally { fs.writeFileSync(`${nm}/prisma/cli.js`, cli); }
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.last, /INCOMPLETE: .*\/wq on fix\/schema2 .*slipway worktree --own-client/);
});
test('nothing removes a worktree', () => {
  for (const args of [['remove', 'w1'], ['--remove', 'w1'], ['w1', '--remove'], ['remove']]) {
    const r = slipway(args);
    assert.strictEqual(r.rc, 2, r.out); assert.strictEqual(r.out.trim().split('\n').length, 1); assert.match(r.out, /Slipway removes .*git worktree lock <path>/);
  }
  assert.ok(fs.existsSync(`${root}/w1/server/package-lock.json`));
  for (const args of [[], ['--own-client', '--chekc'], ['--force', 'w9', 'fix/z']]) assert.strictEqual(slipway(args).rc, 2, args.join(' '));
  assert.strictEqual(slipway(['--help']).rc, 0);
});
test('the shared install is whole after all of this', () => {
  for (const f of ['server/node_modules/prisma/cli.js', 'server/node_modules/@prisma/client/index.js', 'client/node_modules/c/index.js']) assert.ok(fs.existsSync(`${shared}/${f}`), f);
});

// Links first, then the folders. Everything lies in the own temp folder.
const unlink = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = `${dir}/${e.name}`; if (fs.lstatSync(f).isSymbolicLink()) fs.unlinkSync(f); else if (e.isDirectory()) unlink(f); } };
unlink(home); fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
console.log(`slipway-worktree.selftest: ${bad ? `FAIL (${bad} of ${names.length})` : `PASS (${names.length})`}`);
process.exit(bad ? 1 : 0);
