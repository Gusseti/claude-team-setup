// Self-check for clean-worktrees.ps1: node clean-worktrees.selftest.js (Windows only; no network).
// A worktree git reports as locked, or whose folder a live process holds (a session with its cwd there), is skipped and
// left whole; tracked edits to CLAUDE.md and .claude/settings.json do not make a worktree dirty; the shared install
// survives. Everything runs on a throwaway repository under the temp folder (GATE_REPO), never on a real one.
const assert = require('assert');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (process.platform !== 'win32') { console.log('clean-worktrees selftest: skipped (the script and its folder-held check are Windows only)'); process.exit(0); }

const SCRIPT = path.join(__dirname, 'clean-worktrees.ps1');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanwt-'));
const origin = path.join(root, 'origin.git');
const repo = path.join(root, 'repo');
const wt = (name) => path.join(repo, '.claude', 'worktrees', name);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', ...args], { cwd, stdio: 'pipe' }).toString();
const run = (apply, from, extra = []) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...(apply ? ['-Apply'] : []), ...extra], {
  cwd: from || repo,
  stdio: 'pipe',
  // No machine file: the keys come from the environment. A stand-in gh keeps the run offline.
  env: { ...process.env, GATE_REPO: from ? '' : repo, TEAM_SETUP_ENV: path.join(root, 'none.env'), TEAM_SHARED_INSTALL_WORKTREE: 'wshared', TEAM_GATE_WORKTREE: '', TEAM_WORKTREES_DIR: '', TEAM_INTEGRATION_BRANCH: 'staging', PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}` },
}).toString();

let held;
try {
  fs.mkdirSync(origin);
  git(origin, 'init', '--bare', '-b', 'staging');
  fs.mkdirSync(repo);
  git(repo, 'init', '-b', 'staging');
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'a\n');
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), '{}\n');
  fs.writeFileSync(path.join(repo, 'code.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  // The script derives owner/repo from a github.com origin; a url rewrite keeps the real remote local.
  git(repo, 'remote', 'add', 'origin', 'https://github.com/scratch-owner/scratch.git');
  git(repo, 'config', `url.${origin}.insteadOf`, 'https://github.com/scratch-owner/scratch.git');
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'bin', 'gh.cmd'), '@exit /b 1\r\n');
  git(repo, 'push', '-u', 'origin', 'staging');
  for (const n of ['wshared', 'wfree', 'wlocked', 'wheld', 'wclaude', 'wcode', 'wmergeonly', 'wresolved', 'wownclient', 'wunm']) git(repo, 'worktree', 'add', '-b', `b-${n}`, wt(n));
  const sharedInstall = path.join(wt('wshared'), 'tests', 'node_modules', 'typescript'); // the shared install the script checks
  fs.mkdirSync(sharedInstall, { recursive: true });
  fs.writeFileSync(path.join(sharedInstall, 'keep.txt'), 'x');
  git(repo, 'worktree', 'lock', wt('wlocked'));
  fs.writeFileSync(path.join(wt('wclaude'), 'CLAUDE.md'), 'edited\n');
  fs.writeFileSync(path.join(wt('wclaude'), '.claude', 'settings.json'), '{"x":1}\n');
  fs.writeFileSync(path.join(wt('wcode'), 'code.txt'), 'edited\n');
  // A node_modules junction in the held worktree: it must survive (an older order unlinked it before failing to delete).
  const shared = path.join(root, 'shared-nm');
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, 'pkg.txt'), 'x');
  fs.symlinkSync(shared, path.join(wt('wheld'), 'node_modules'), 'junction');
  // learn R189: an own Prisma client is a real server/node_modules (marker file) with junctions into the shared install,
  // at the top level and inside @prisma, and a copied @prisma/client: the links are unlinked, the shared files survive.
  const own = path.join(wt('wownclient'), 'server', 'node_modules');
  fs.mkdirSync(path.join(own, '@prisma', 'client'), { recursive: true });
  fs.writeFileSync(path.join(own, '.own-prisma-client'), 'shared=x\n');
  fs.writeFileSync(path.join(own, '@prisma', 'client', 'index.js'), 'x');
  const sharedEngines = path.join(root, 'shared-engines');
  fs.mkdirSync(sharedEngines);
  fs.writeFileSync(path.join(sharedEngines, 'engine.txt'), 'x');
  fs.symlinkSync(shared, path.join(own, 'pkg'), 'junction');
  fs.symlinkSync(sharedEngines, path.join(own, '@prisma', 'engines'), 'junction');
  // learn R188: a branch whose only own commit is a clean merge of commits already in origin/staging counts as merged;
  // the same merge with a hand edit in it does not.
  for (const n of ['wmergeonly', 'wresolved']) { fs.writeFileSync(path.join(wt(n), `${n}.txt`), 'y\n'); git(wt(n), 'add', '.'); git(wt(n), 'commit', '-m', n); }
  git(wt('wmergeonly'), 'push', 'origin', 'b-wmergeonly'); // origin/b-wmergeonly then lags the local sync merge (local-ahead path)
  git(repo, 'merge', '--no-ff', '-m', 'm1', 'b-wmergeonly');
  git(repo, 'merge', '--no-ff', '-m', 'm2', 'b-wresolved');
  fs.writeFileSync(path.join(repo, 'later.txt'), 'z\n'); git(repo, 'add', 'later.txt'); git(repo, 'commit', '-m', 'later');
  git(repo, 'push', 'origin', 'staging');
  git(repo, 'fetch', 'origin');
  git(wt('wmergeonly'), 'merge', '--no-ff', '-m', 'sync', 'origin/staging');
  git(wt('wresolved'), 'merge', '--no-ff', '--no-commit', 'origin/staging');
  fs.writeFileSync(path.join(wt('wresolved'), 'later.txt'), 'hand\n'); git(wt('wresolved'), 'add', 'later.txt'); git(wt('wresolved'), 'commit', '-m', 'sync with a hand edit');
  // Owner decision 223: an unmerged worktree with a tracked change and a node_modules junction, for -Unmerged.
  fs.writeFileSync(path.join(wt('wunm'), 'unm.txt'), 'u\n'); git(wt('wunm'), 'add', '.'); git(wt('wunm'), 'commit', '-m', 'unmerged work');
  fs.writeFileSync(path.join(wt('wunm'), 'code.txt'), 'dirty\n');
  const sharedUnm = path.join(root, 'shared-unm');
  fs.mkdirSync(sharedUnm);
  fs.writeFileSync(path.join(sharedUnm, 'pkg.txt'), 'x');
  fs.symlinkSync(sharedUnm, path.join(wt('wunm'), 'node_modules'), 'junction');
  held = spawn('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 300'], { cwd: wt('wheld'), stdio: 'ignore' });

  // Dry run: free and CLAUDE.md-only worktrees would go; locked, held and code-dirty ones are skipped.
  let out = run(false);
  assert.match(out, /WOULD REMOVE wfree /);
  assert.match(out, /WOULD REMOVE wclaude .*ignoring tracked edits: .*CLAUDE\.md/);
  assert.match(out, /WOULD REMOVE wclaude .*ignoring tracked edits: .*\.claude\/settings\.json/);
  assert.match(out, /wlocked SKIPPED \(locked\)/);
  assert.match(out, /wheld SKIPPED \(held: a live session cwd or an open handle/);
  assert.match(out, /wcode tracked-changes/);
  assert.match(out, /WOULD REMOVE wmergeonly /, 'a merge-only branch whose merge is git\'s own counts as merged');
  assert.match(out, /wresolved unmerged/, 'a merge with a hand edit is unique work');
  assert.match(out, /WOULD REMOVE wownclient /);
  assert.ok(!/wshared/.test(out.replace(/shared install[^\n]*/g, '')), 'the shared-install worktree is never a candidate');
  assert.ok(fs.existsSync(wt('wfree')), 'a dry run leaves every folder (the probe renames back)');
  assert.ok(!fs.existsSync(`${wt('wfree')}.probe`));

  // Started inside a linked worktree and without GATE_REPO, the script finds the main checkout through git's common dir.
  out = run(false, wt('wcode'));
  assert.match(out, /WOULD REMOVE wfree /, 'a run from inside a worktree resolves the main repository');
  assert.match(out, /wlocked SKIPPED \(locked\)/);

  // learn R247: a named worktree outside the cleaner's folder is said, not silently counted as nothing.
  out = run(false, null, ['-Names', 'wnosuch']);
  assert.match(out, /wnosuch not-found \(no worktree of that name under /, 'a name the cleaner cannot see is reported');

  // Apply: removed ones are gone whole; skipped ones keep every file and the junction.
  out = run(true);
  assert.match(out, /^REMOVED wfree \(local branch b-wfree deleted, was [0-9a-f]+\)\s*$/m, 'a removal deletes the local branch and says so');
  assert.strictEqual(git(repo, 'branch', '--list', 'b-wfree').trim(), '');
  assert.match(out, /wunm tracked-changes/, 'without -Unmerged a dirty unmerged worktree stays');
  assert.match(out, /^REMOVED wclaude /m);
  assert.ok(!fs.existsSync(wt('wfree')));
  assert.ok(!fs.existsSync(`${wt('wfree')}.deleting`));
  assert.ok(!fs.existsSync(wt('wclaude')));
  assert.ok(!fs.existsSync(wt('wmergeonly')), 'the merge-only worktree is removed');
  assert.ok(!fs.existsSync(wt('wownclient')), 'a worktree with an own Prisma client is removed (learn R189)');
  assert.ok(fs.existsSync(path.join(root, 'shared-nm', 'pkg.txt')) && fs.existsSync(path.join(root, 'shared-engines', 'engine.txt')), 'the shared folders its junctions pointed at are intact');
  for (const kept of ['wlocked', 'wheld', 'wcode', 'wshared', 'wresolved']) assert.ok(fs.existsSync(path.join(wt(kept), 'code.txt')), `${kept} is left whole`);
  assert.ok(fs.existsSync(path.join(wt('wheld'), 'node_modules', 'pkg.txt')), 'the junction of the held worktree is still linked');
  assert.ok(fs.existsSync(path.join(sharedInstall, 'keep.txt')), 'the shared install is intact');
  assert.match(out, /wlocked SKIPPED \(locked\)/);
  assert.match(out, /wheld SKIPPED \(held: a live session cwd or an open handle/);
  // Owner decision 223: -Unmerged needs names, never takes the shared-install worktree, removes a named unmerged and dirty
  // worktree junction-safe (the junction target survives) with its local branch, and still skips a held one.
  assert.throws(() => run(true, null, ['-Unmerged']), /refused: -Unmerged removes only named worktrees/);
  assert.throws(() => run(true, null, ['-Unmerged', '-Names', 'wshared']), /refused: -Unmerged never removes the shared-install or gate worktree: wshared/);
  out = run(false, null, ['-Unmerged', '-Names', 'wunm']);
  assert.match(out, /WOULD REMOVE wunm \(b-wunm\) \[unmerged mode: 1 tracked change\(s\) discarded, head [0-9a-f]+\]/);
  assert.ok(fs.existsSync(path.join(wt('wunm'), 'code.txt')), 'the dry run leaves it');
  out = run(true, null, ['-Unmerged', '-Names', 'wunm,wheld']);
  assert.match(out, /^REMOVED wunm \(local branch b-wunm deleted, was [0-9a-f]+\) \[unmerged mode/m);
  assert.ok(!fs.existsSync(wt('wunm')), 'the unmerged worktree is gone');
  assert.ok(fs.existsSync(path.join(sharedUnm, 'pkg.txt')), 'the folder its node_modules junction pointed at is intact');
  assert.strictEqual(git(repo, 'branch', '--list', 'b-wunm').trim(), '', 'its local branch is deleted');
  assert.match(out, /wheld SKIPPED \(held: a live session cwd or an open handle/);
  assert.ok(fs.existsSync(path.join(wt('wheld'), 'node_modules', 'pkg.txt')), 'the held worktree keeps its junction');
  console.log('clean-worktrees selftest: ok');
} finally {
  if (held) held.kill();
  // Unlink the junction before the recursive delete: never let a recursive delete walk into a linked folder.
  try { fs.unlinkSync(path.join(wt('wheld'), 'node_modules')); } catch { /* already gone */ }
  try { fs.unlinkSync(path.join(wt('wunm'), 'node_modules')); } catch { /* already gone */ }
  try { git(repo, 'worktree', 'unlock', wt('wlocked')); } catch { /* not created */ }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
