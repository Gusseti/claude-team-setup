// Self-check for role-guard.js: node role-guard.selftest.js (no network; throwaway repositories that are never pushed).
'use strict';
const assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { markerIn, judgeMain, judgeRefs, pushesIn, apiWrites, developerOnly, repoOf } = require('./role-guard.js');

const prod = (r) => /^(main|master|prod|production)$/.test(r);
const dev = { role: 'developer', integration: 'staging', prod, agent: true };
const own = { ...dev, role: 'owner' };
const OK = 'yes, release 1.4';

// The marker holds the owner's words, 10 characters or more, in bash and in PowerShell.
assert.strictEqual(markerIn('OWNER_OK_MAIN="yes, release 1.4" git push origin abc:main'), OK);
assert.strictEqual(markerIn("$env:OWNER_OK_MAIN = 'yes, release 1.4'; git push origin abc:main"), OK);
assert.strictEqual(markerIn('OWNER_OK_MAIN="yes" git push'), '', 'too short to be an answer');
assert.strictEqual(markerIn('OWNER_OK_MAIN=1 git push'), '');
assert.strictEqual(markerIn('OWNER_OK_MAIN="<what the owner said and when>" git push'), '', 'the placeholder of the refusal is no answer');

// Production: a developer never, the owner's agent with the marker, the owner at a terminal freely.
assert.match(judgeMain(dev, OK, 'x'), /role developer/);
assert.match(judgeMain(own, '', 'x'), /OWNER_OK_MAIN/);
assert.strictEqual(judgeMain(own, OK, 'x'), '');
assert.strictEqual(judgeMain({ ...own, agent: false }, '', 'x'), '');
assert.match(judgeRefs(own, ['refs/heads/main'], ''), /pushes to the branch main/);
assert.strictEqual(judgeRefs(own, ['staging', 'v1.4.0'], ''), '', 'the owner pushes the integration branch and tags');
assert.match(judgeRefs(dev, ['staging'], ''), /straight to staging/);
assert.match(judgeRefs(dev, ['refs/tags/v1.4.0'], ''), /version tag/);
assert.strictEqual(judgeRefs(dev, ['batch/kim-12', 'main-menu'], ''), '', 'an own branch is free');

// Pushes in a command text.
const refs = (cmd) => pushesIn(cmd).flatMap((p) => p.refs);
assert.deepStrictEqual(refs('git push origin abc123:main'), ['main']);
assert.deepStrictEqual(refs('git push origin +x:refs/heads/main 2>&1 | tail -3'), ['refs/heads/main']);
assert.deepStrictEqual(refs('git push origin :main'), ['main'], 'a delete');
assert.deepStrictEqual(refs('FOO="a;b" git -c x.y=z push -u origin HEAD:main'), ['main'], 'a separator inside quotes');
assert.deepStrictEqual(refs('git status && git push --force-with-lease origin batch/b1'), ['batch/b1']);
assert.deepStrictEqual(refs('git commit -m "x; git push origin main"'), [], 'text in quotes is not a push');
assert.deepStrictEqual(refs("cat > a.md <<'EOF'\ngit push origin main\nEOF\necho x"), [], 'text written to a file is not a push');
assert.deepStrictEqual(refs("bash <<'EOF'\ngit push origin main\nEOF"), ['main'], 'a script fed to a shell is');
assert.strictEqual(pushesIn('cd /x/y && git push')[0].dir, '/x/y');
assert.strictEqual(pushesIn('git -C ../z push')[0].dir, '../z');
assert.strictEqual(pushesIn('git push --all origin')[0].all, true);
assert.strictEqual(pushesIn('git push --no-verify origin b')[0].noVerify, true);
assert.strictEqual(pushesIn('git -c core.hooksPath=/dev/null push origin b')[0].noVerify, true);
assert.strictEqual(pushesIn('SKIP_PREPUSH=1 git push origin b')[0].noVerify, true);
assert.deepStrictEqual(pushesIn('git log --grep push'), []);
// The chain's words behind a shell command do not hide what that shell runs.
for (const c of ["bash -c 'git push origin main' slipway chain", "sh -c 'git push origin main' x slipway.sh chain", "bash -c 'git push origin main' core/gate/slipway-chain.sh"]) assert.deepStrictEqual(pushesIn(c).flatMap((p) => p.refs), ['main'], c);
assert.deepStrictEqual(pushesIn("bash ~/.claude/gate/slipway.sh chain 'git push origin main'").flatMap((p) => p.refs), ['main'], 'read once, by the chain');
// Each step of `slipway chain` has its own shell: its `cd` ends with it, the chain's own counts for every step.
const dirs = (c) => pushesIn(c).map((p) => p.dir);
assert.deepStrictEqual(dirs("slipway chain 'cd /c/other' 'git push origin main'"), ['']);
assert.deepStrictEqual(dirs("cd /x/y && slipway chain 'cd /c/other' 'git push origin main' + 'git -C ../z push'"), ['/x/y', '../z']);
assert.deepStrictEqual(dirs("bash core/gate/slipway-chain.sh 'cd /x/y && git push' 'git push'"), ['/x/y', '']);
assert.deepStrictEqual(pushesIn("slipway chain 'git switch feature' 'git push'").map((p) => p.moved), [true]);
assert.strictEqual(pushesIn("SKIP_PREPUSH=1 slipway chain 'git push origin b'")[0].noVerify, true);
for (const c of ['slipway', 'slipway.sh', 'slipway.ps1', 'Slipway', 'SLIPWAY.PS1', 'D:\\tools\\bin\\slipway.ps1']) assert.deepStrictEqual(pushesIn(`${c} chain 'git push origin main'`).flatMap((p) => p.refs), ['main'], c);
// The forms in which an agent really writes a push (review of 2026-12-16): each one pushes to main.
const FORMS = [
  '(cd sub && git push origin HEAD:main)', '(git push origin HEAD:main)', 'out=$(git push origin HEAD:main 2>&1); echo "$out"',
  'out="$(git push origin HEAD:main 2>&1)"', 'x=`git push origin HEAD:main`', 'timeout 270 git push origin HEAD:main', 'if git push origin HEAD:main; then echo ok; fi',
  'until git push origin HEAD:main; do sleep 5; done', '! git push origin HEAD:main', 'nohup git push origin HEAD:main &', 'bash -c "git push origin HEAD:main"',
  'bash ~/.claude/gate/heavy.sh git push origin HEAD:main', 'git --git-dir .git push origin HEAD:main', 'git push \\\n  origin HEAD:main', 'git push origin HEAD:heads/main',
  '$r = git push origin HEAD:main 2>&1', 'try { git push origin HEAD:main } catch {}', 'git push `\n  origin HEAD:main', '& "C:\\Program Files\\Git\\cmd\\git.exe" push origin HEAD:main',
  "# it's a release\ngit push origin HEAD:main\n# that's all", 'git push origin $(git rev-parse HEAD):main', 'git push origin "HEAD:main"', 'git push origin HEAD:"main"',
  "cat <<'EOF' | bash\ngit push origin HEAD:main\nEOF", "git commit -m \"$(cat <<'EOF'\nit's done\nEOF\n)\" && git push origin HEAD:main", 'git fetch; { git push origin HEAD:main; }',
];
for (const f of FORMS) assert.notStrictEqual(judgeRefs(dev, refs(f), ''), '', f);
// Text about a push is not a push, and an own branch stays free in the same forms.
for (const f of ['echo git push origin main', 'grep -rn "git push origin main" docs', 'git commit -m "docs: git push origin main"', "cat > run.sh <<'EOF'\ngit push origin main\nEOF", '# git push origin main\nls', "$b = @'\ngit push origin main\n'@\nls"]) assert.deepStrictEqual(refs(f), [], f);
for (const f of FORMS) assert.strictEqual(judgeRefs(dev, refs(f.replace(/(HEAD|\)):("?)(heads\/)?main/g, '$1:$2batch/kim-1')), ''), '', f);
assert.deepStrictEqual(refs('git push --tags origin'), ['refs/tags/*']);
assert.match(judgeRefs(dev, ['refs/tags/*'], ''), /version tag/);
assert.strictEqual(judgeRefs(dev, ['v1.2-menu'], ''), '', 'a branch whose name starts like a version');

// gh api writes to the production branch.
assert.deepStrictEqual(apiWrites('gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc'), [{ repo: 'o/r', ref: 'main' }]);
assert.deepStrictEqual(apiWrites('gh api repos/o/r/merges -f base=main -f head=staging'), [{ repo: 'o/r', ref: 'main' }]);
assert.deepStrictEqual(apiWrites('gh api --method PUT repos/o/r/contents/a.txt -f message=x'), [{ repo: 'o/r', ref: 'main' }]);
assert.deepStrictEqual(apiWrites('gh api --method PUT repos/o/r/contents/a.txt -f branch=batch/x'), [{ repo: 'o/r', ref: 'batch/x' }]);
assert.deepStrictEqual(apiWrites('gh api repos/o/r/git/refs/heads/main'), [], 'a read');

// What only the owner runs.
assert.match(developerOnly('gh release create v1'), /GitHub release/);
assert.match(developerOnly('railway up -e production'), /names production/);
assert.match(developerOnly('timeout 60 gh release create v1'), /GitHub release/);
assert.match(developerOnly('npx railway up --environment=production'), /names production/);
assert.match(developerOnly('bash ~/.claude/gate/railway-read.sh logs production web'), /names production/);
assert.strictEqual(developerOnly('railway logs -e staging'), '');
assert.strictEqual(developerOnly('grep -rn railway docs/production.md'), '');
assert.strictEqual(repoOf('git@' + 'github.com:O/R.git'), 'o/r');
assert.strictEqual(repoOf('https://github.com/o/r'), 'o/r');

// The whole hook and the pre-push mode, on throwaway repositories and a machine file.
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'role-guard-'));
try {
  const gitcfg = path.join(d, 'gitconfig');
  fs.writeFileSync(gitcfg, '');
  const base = { ...process.env, GIT_CONFIG_GLOBAL: gitcfg, GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(base)) if (/^(TEAM_|MERGE_GUARD_|OWNER_OK_MAIN|CLAUDECODE)/.test(k)) delete base[k];
  const repo = (name, url) => {
    const r = path.join(d, name);
    fs.mkdirSync(r);
    for (const a of [['init', '-q', '-b', 'main'], ['remote', 'add', 'origin', url]]) execFileSync('git', a, { cwd: r, env: base });
    return r;
  };
  const app = repo('app', 'https://github.com/acme/app.git');
  const other = repo('other', 'https://github.com/kim/app.git');
  const machine = (role) => {
    const f = path.join(d, `${role || 'unset'}.env`);
    fs.writeFileSync(f, `TEAM_GH_REPO="acme/app"\nTEAM_REPORTS_DIR="${path.join(d, 'reports').replace(/\\/g, '/')}"\n${role ? `TEAM_ROLE="${role}"\n` : ''}`);
    return f;
  };
  const run = (role, args, input, env = {}) => spawnSync(process.execPath, [path.join(__dirname, 'role-guard.js'), ...args], { cwd: app, input, encoding: 'utf8', env: { ...base, TEAM_SETUP_ENV: machine(role), ...env } });
  const hook = (role, tool, ti, cwd = app, env = {}) => (/"deny"/.test(run(role, [], JSON.stringify({ tool_name: tool, tool_input: ti, cwd }), env).stdout) ? 'deny' : 'pass');
  const bash = (role, command, cwd, env) => hook(role, 'Bash', { command }, cwd, env);
  assert.strictEqual(bash('developer', 'git push origin abc:main'), 'deny');
  assert.strictEqual(bash('', 'git push origin abc:main'), 'deny', 'no role counts as developer');
  assert.strictEqual(bash('developer', `OWNER_OK_MAIN="${OK}" git push origin abc:main`), 'deny', 'the marker does not help a developer');
  // The `cd` of one chain step does not move the next: the push is judged in the folder where the chain starts.
  assert.strictEqual(bash('developer', "slipway chain 'cd ../other' 'git push origin main'"), 'deny');
  assert.strictEqual(bash('developer', "slipway chain 'cd ../other && git push origin main'"), 'pass', 'a step that moves to another repository');
  assert.strictEqual(bash('developer', 'git push'), 'deny', 'a bare push on main');
  assert.strictEqual(bash('developer', 'git push origin HEAD'), 'deny', 'HEAD is the current branch');
  assert.strictEqual(bash('developer', 'git push origin HEAD:staging'), 'deny');
  assert.strictEqual(bash('developer', 'git push --all'), 'deny');
  assert.strictEqual(bash('developer', 'git push --no-verify origin batch/kim-1'), 'deny');
  assert.strictEqual(bash('developer', 'git push -u origin batch/kim-1'), 'pass');
  assert.strictEqual(bash('developer', 'cd "$WT" && git push -u origin HEAD'), 'pass', 'the branch of an unknown folder is not guessed; pre-push sees it');
  assert.strictEqual(bash('developer', 'cd "$WT" && git push origin HEAD:main'), 'deny', 'a named branch is judged anyway');
  // Every write of a command is judged, not only the first (delta review of 2026-12-16).
  for (const role of ['owner', 'developer']) assert.strictEqual(bash(role, 'gh api -X DELETE repos/acme/app/git/refs/heads/old && gh api -X PATCH repos/acme/app/git/refs/heads/main -f sha=a'), 'deny');
  // The branch after a switch in the same command is not the one this folder is on now.
  const was = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim();
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: app });
  assert.strictEqual(bash('developer', 'git push -u origin HEAD'), 'deny');
  assert.strictEqual(bash('developer', 'git switch -c batch/y && git push -u origin HEAD'), 'pass');
  assert.strictEqual(bash('developer', 'git switch -c batch/y && git push -u origin HEAD:main'), 'deny');
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/' + was], { cwd: app });
  assert.strictEqual(bash('developer', 'git commit -m "docs: SKIP_PREPUSH=1 skips" && git push origin batch/x'), 'pass');
  assert.strictEqual(bash('developer', 'SKIP_PREPUSH=1 git push origin batch/x'), 'deny');
  assert.strictEqual(bash('developer', 'export SKIP_PREPUSH=1; git push origin batch/x'), 'deny');
  assert.strictEqual(bash('', 'git push origin abc:main', app, { TEAM_ROLE: 'owner' }), 'deny', 'the environment gives no role');
  assert.strictEqual(bash('developer', 'gh api -X PATCH repos/acme/app/git/refs/heads/staging -f sha=a'), 'deny');
  assert.strictEqual(bash('developer', 'gh api --method PUT repos/acme/app/contents/a.txt -f branch=batch/x'), 'pass');
  assert.strictEqual(bash('developer', 'git push origin main', other), 'pass', 'a fork or another repository is free');
  assert.strictEqual(bash('developer', `git -C "${app.replace(/\\/g, '/')}" push origin main`, other), 'deny', 'the address counts, not the folder of the session');
  assert.strictEqual(bash('developer', 'git push https://github.com/acme/app.git x:main', other), 'deny');
  assert.strictEqual(hook('developer', 'PowerShell', { command: 'git push origin abc:main' }), 'deny');
  assert.strictEqual(bash('owner', 'git push origin abc:main'), 'deny', 'the agent of the owner needs the words');
  assert.strictEqual(bash('owner', `OWNER_OK_MAIN="${OK}" git push origin abc:main`), 'pass');
  assert.match(fs.readFileSync(path.join(d, 'reports', 'main-push.log'), 'utf8'), /push to main: yes, release 1\.4/);
  assert.strictEqual(bash('owner', 'git push origin HEAD:staging'), 'pass');
  assert.strictEqual(bash('developer', 'gh api -X PATCH repos/acme/app/git/refs/heads/main -f sha=a'), 'deny');
  assert.strictEqual(hook('developer', 'Skill', { skill: 'master-dispatch' }), 'deny');
  assert.strictEqual(hook('developer', 'Skill', { skill: 'orchestrate' }), 'pass');
  assert.strictEqual(hook('owner', 'Skill', { skill: 'master-dispatch' }), 'pass');
  assert.strictEqual(hook('developer', 'mcp__t3-code__t3_thread_launch', { title: 'Batch B12: login' }), 'deny');
  assert.strictEqual(hook('developer', 'mcp__t3-code__t3_thread_launch', { title: 'Fix login' }), 'pass');
  // git's own pre-push: the refs decide, whatever program pushes.
  const line = (ref) => `refs/heads/x ${'a'.repeat(40)} ${ref} ${'b'.repeat(40)}\n`;
  const pre = (role, ref, env, url = 'https://github.com/acme/app.git') => run(role, ['--pre-push', 'origin', url], line(ref), env).status;
  assert.strictEqual(pre('developer', 'refs/heads/main', { OWNER_OK_MAIN: OK }), 1);
  assert.strictEqual(pre('developer', 'refs/heads/staging'), 1);
  assert.strictEqual(pre('developer', 'refs/heads/batch/kim-1'), 0);
  assert.strictEqual(pre('developer', 'refs/heads/main', {}, 'https://github.com/kim/app.git'), 0);
  assert.strictEqual(pre('owner', 'refs/heads/main'), 0, 'the owner at a terminal');
  assert.strictEqual(pre('owner', 'refs/heads/main', { CLAUDECODE: '1' }), 1, 'an agent on the computer of the owner');
  assert.strictEqual(pre('owner', 'refs/heads/main', { CLAUDECODE: '1', OWNER_OK_MAIN: OK }), 0);
  // A setup without its settings module refuses the production branch and nothing else.
  fs.mkdirSync(path.join(d, 'half', 'hooks'), { recursive: true });
  for (const f of ['role-guard.js', 'merge-guard.js']) fs.copyFileSync(path.join(__dirname, f), path.join(d, 'half', 'hooks', f));
  const half = (ref) => spawnSync(process.execPath, [path.join(d, 'half', 'hooks', 'role-guard.js'), '--pre-push', 'origin', 'https://github.com/acme/app.git'], { cwd: app, input: line(ref), encoding: 'utf8', env: base }).status;
  assert.deepStrictEqual([half('refs/heads/main'), half('refs/heads/batch/x')], [1, 0]);
  const halfCall = (guard, command) => /"deny"/.test(spawnSync(process.execPath, [path.join(d, 'half', 'hooks', guard)], { cwd: app, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: app }), encoding: 'utf8', env: base }).stdout);
  assert.strictEqual(halfCall('role-guard.js', 'gh api -X PATCH repos/acme/app/git/refs/heads/main -f sha=a'), true);
  assert.strictEqual(halfCall('merge-guard.js', 'gh pr ' + 'merge 12'), true);
  // The machine-wide git hook, on a real push to a local folder: git runs it and hands it the refs.
  const bare = path.join(d, 'acme', 'app.git');
  execFileSync('git', ['init', '-q', '--bare', bare], { env: base });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: app, env: base });
  const hooks = path.join(__dirname, '..', 'git-hooks').replace(/\\/g, '/');
  const push = (role, ref) => spawnSync('git', ['-c', `core.hooksPath=${hooks}`, 'push', '-q', bare.replace(/\\/g, '/'), `HEAD:refs/heads/${ref}`], { cwd: app, encoding: 'utf8', env: { ...base, TEAM_SETUP_ENV: machine(role), CLAUDECODE: '1' } });
  const refused = push('owner', 'main');
  assert.ok(refused.status !== 0 && /role-guard: push refused/.test(refused.stderr), refused.stderr);
  assert.strictEqual(push('owner', 'batch/x').status, 0);
  // A project whose integration branch is main: the machine file says so, a project file alone does not.
  fs.mkdirSync(path.join(app, '.claude'));
  fs.writeFileSync(path.join(app, '.claude', 'team-setup.env'), 'TEAM_INTEGRATION_BRANCH="main"\nTEAM_ROLE="owner"\n');
  assert.strictEqual(pre('developer', 'refs/heads/main', { CLAUDECODE: '1' }), 1, 'a project file opens nothing');
} finally {
  fs.rmSync(d, { recursive: true, force: true });
}
console.log('role-guard selftest: ok');
