// check and land in another project than the machine's (config.sh, TEAM_OTHER_PROJECT): that project's repository, branch and
// checks, none of the machine's commands or deploy, and its default branch only with its own word. The real scripts and the
// real merge guard, two throwaway repositories, stand-ins for gh and curl; no network.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'other-project-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };
const read = (name) => (fs.existsSync(fwd(name)) ? fs.readFileSync(fwd(name), 'utf8') : '');

// gh as far as check, land and the merge guard ask it. The PR is #5 of o/other; its state is pr.json and what origin holds.
const GH = `const fs = require('fs'), { execFileSync } = require('child_process');
const T = process.env.T, args = process.argv.slice(2), line = args.join(' ');
fs.appendFileSync(T + '/gh.log', line + '\\n');
const git = (...a) => execFileSync('git', ['-C', T + '/origin.git', ...a], { encoding: 'utf8' }).trim();
const state = JSON.parse(fs.readFileSync(T + '/pr.json', 'utf8'));
const head = () => git('rev-parse', 'refs/heads/pr');
const arg = (flag) => args[args.indexOf(flag) + 1];
if (args[0] === 'pr' && args[1] === 'view') {
  const at = head(); git('update-ref', 'refs/pull/5/head', at);
  const pr = { number: 5, url: 'https://github.com/o/other/pull/5', state: state.merged ? 'MERGED' : 'OPEN', isDraft: false,
    baseRefName: state.base, headRefOid: at, headRefName: 'pr', isCrossRepository: false, title: 't', body: 'Refs #7',
    comments: state.comments, reviews: [], author: { login: 'o' }, mergeCommit: state.merged ? { oid: state.merged } : null };
  const want = arg('--json').split(',');
  if (args.includes('-q')) console.log(pr[want[0]]);
  else console.log(JSON.stringify(Object.fromEntries(want.map((k) => [k, pr[k]]))));
} else if (args[0] === 'pr' && args[1] === 'comment') {
  state.comments.push({ body: fs.readFileSync(0, 'utf8'), author: { login: 'o' }, createdAt: '2000-01-01T00:00:00Z' });
  fs.writeFileSync(T + '/pr.json', JSON.stringify(state));
} else if (line.startsWith('api --paginate')) console.log('a.txt');
else if (line.startsWith('api -X PUT')) { state.merged = head(); fs.writeFileSync(T + '/pr.json', JSON.stringify(state)); console.log(state.merged); }
else if (line.startsWith('api repos/o/other/contents/')) {
  const ref = line.split('?ref=')[1].split(' ')[0];
  console.log(Buffer.from(git('show', ref + ':.claude/team-setup.env')).toString('base64'));
} else if (line.startsWith('api repos/o/other ')) console.log(state.base);
else if (args[0] !== 'issue') { console.error('gh stand-in: ' + line); process.exit(1); }
`;

try {
  for (const f of ['check-receipt.sh', 'land.sh', 'config.sh', 'config.mjs', 'nap.sh', 'kill-tree.sh', 'checks.mjs', 'testdeck-client.sh', 'freeze.sh']) {
    write(`setup/gate/${f}`, fs.readFileSync(path.join(__dirname, f)));
  }
  for (const f of ['merge-guard.js', 'role-guard.js', 'worktree-guard.js']) write(`setup/hooks/${f}`, fs.readFileSync(path.join(__dirname, '..', 'hooks', f)));
  write('setup/gate/heavy.sh', '#!/usr/bin/env bash\nexec "$@"\n');
  write('gh.js', GH);
  // Node on Windows starts gh.exe only, so the guard's calls are sent to the stand-in from inside node.
  write('shim.js', `const cp = require('child_process'); const real = cp.execFileSync;
cp.execFileSync = (file, args, o) => (file === 'gh' ? real(process.execPath, [process.env.T + '/gh.js', ...args], o) : real(file, args, o));
`);
  write('bin/gh', '#!/usr/bin/env bash\nexec node "$T/gh.js" "$@"\n');
  write('bin/curl', `#!/usr/bin/env bash
echo "curl $*" >> "$T/gh.log"
case "$*" in *'"done":true'*/landing|*/landing/step) echo '{"status":"ok"}' ;; */landing) echo '{"status":"yours","turn":1}' ;; *) exit 7 ;; esac
`);
  for (const f of ['bin/gh', 'bin/curl']) fs.chmodSync(fwd(f), 0o755);
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');

  // The machine's settings are all about its own project o/mine. Any of them in the other project would show.
  const machine = {
    TEAM_REPO: fwd('mine'), TEAM_GH_REPO: 'o/mine', TEAM_INTEGRATION_BRANCH: 'staging', TEAM_ROLE: 'owner',
    TEAM_WORKTREES_DIR: fwd('mine/trees'), TEAM_RELATED_TESTS_CMD: 'echo mine; exit 9', TEAM_TEST_CMD: 'exit 9',
    TEAM_VERSION_URL: 'https://mine.invalid/version', TEAM_LAND_RAILWAY: 'p staging api', TEAM_LAND_HOLD_RE: '.',
    TEAM_CORE_PATHS_CMD: 'exit 9', TEAM_UNTESTED_CHANGES_CMD: 'exit 9', TEAM_DIFF_GUARDS: 'off', TEAM_RED_PROOF: 'off', TEAM_SYMBOL_TESTS_MODE: 'off',
    TEAM_RED_FIRST_MODE: 'off', TEAM_MERGE_GUARD_BODY: 'off', TEAM_TMP_DIR: fwd('tmp'),
  };
  write('machine.env', Object.entries(machine).map(([k, v]) => `${k}="${v}"\n`).join(''));

  const env = { ...process.env, T: fwd(''), GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1', TESTDECK_PORT: '0', CLAUDECODE: '1', FREEZE_FILE: fwd('no-freeze') };
  for (const k of Object.keys(env)) if (k.startsWith('TEAM_') || k === 'OWNER_OK_MAIN') delete env[k];
  delete env.GITHUB_TOKEN;
  // The real gh can sign in to nothing from here.
  Object.assign(env, { TEAM_SETUP_ENV: fwd('machine.env'), NODE_OPTIONS: `--require "${fwd('shim.js')}"`, GH_CONFIG_DIR: fwd('no-gh'), GH_TOKEN: 'none' });
  const git = (cwd, ...a) => execFileSync('git', a, { cwd: fwd(cwd), encoding: 'utf8', env }).trim();
  // The path is set inside bash: Git Bash puts its own folders in front of the one it gets.
  const bash = (cwd, script, args, more = {}) => {
    const r = spawnSync('bash', ['-c', 'export PATH="$(cd "$0" && pwd):$PATH"; exec bash "$@"', fwd('bin'), ...script, ...args], { cwd: fwd(cwd), encoding: 'utf8', env: { ...env, ...more } });
    return { rc: r.status, out: r.stdout + r.stderr };
  };
  const settings = (more = '') => `TEAM_GH_REPO="o/other"\nTEAM_INTEGRATION_BRANCH="main"\nTEAM_TEST_CMD="echo tested >> '${fwd('tests.log')}'"\n${more}`;

  // The other project: main is its default and integration branch, the PR branch "pr" has one commit, in its own worktree.
  fs.mkdirSync(fwd('mine'));
  git('mine', 'init', '-q', '-b', 'staging');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', fwd('origin.git')], { env });
  execFileSync('git', ['clone', '-q', fwd('origin.git'), fwd('other')], { env, stdio: 'pipe' });
  /** A fresh PR on a main whose settings file is `text`. */
  const fresh = (text, base = 'main') => {
    fs.rmSync(fwd('tree'), { recursive: true, force: true });
    git('other', 'worktree', 'prune');
    git('other', 'checkout', '-q', '-B', base);
    write('other/.claude/team-setup.env', text);
    write('other/a.txt', `${Math.random()}\n`);
    git('other', 'add', '-A'); git('other', 'commit', '-q', '-m', 'base');
    git('other', 'push', '-q', '-f', 'origin', base);
    git('other', 'branch', '-q', '-f', 'pr');
    git('other', 'worktree', 'add', '-q', fwd('tree'), 'pr');
    write('tree/a.txt', 'changed\n');
    git('tree', 'commit', '-q', '-am', 'pr');
    git('tree', 'push', '-q', '-f', 'origin', 'pr');
    const head = git('tree', 'rev-parse', 'HEAD');
    write('pr.json', JSON.stringify({ base, comments: [{ body: `Review: opus, reviewed head ${head}. Verdict: APPROVE.`, author: { login: 'o' }, createdAt: '2000-01-01T00:00:00Z' }] }));
    for (const f of ['gh.log', 'tests.log']) fs.rmSync(fwd(f), { force: true });
  };
  const land = (cwd = 'other', more, ...args) => bash(cwd, [fwd('setup/gate/land.sh')], ['5', '--full-check', ...args], more);
  const merged = () => /^api -X PUT/m.test(read('gh.log'));

  // What the scripts read there: nothing of the machine's project, and its own tree.
  fresh(settings());
  const say = 'for k in TEAM_OTHER_PROJECT TEAM_REPO TEAM_GH_REPO TEAM_INTEGRATION_BRANCH TEAM_WORKTREES_DIR TEAM_RELATED_TESTS_CMD TEAM_VERSION_URL TEAM_LAND_RAILWAY TEAM_LAND_HOLD_RE; do echo "$k=${!k:-}"; done';
  const keys = (cwd, more) => Object.fromEntries(bash(cwd, ['-c', `. '${fwd('setup/gate/config.sh')}'; ${say}`], [], more).out.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const same = (p) => fs.realpathSync.native(p).toLowerCase();
  for (const cwd of ['other', 'tree']) {
    const k = keys(cwd);
    assert.deepStrictEqual([k.TEAM_OTHER_PROJECT, k.TEAM_GH_REPO, k.TEAM_INTEGRATION_BRANCH, k.TEAM_RELATED_TESTS_CMD, k.TEAM_VERSION_URL, k.TEAM_LAND_RAILWAY, k.TEAM_LAND_HOLD_RE], ['1', 'o/other', 'main', '', '', '', ''], cwd);
    assert.strictEqual(same(k.TEAM_REPO), same(fwd('other')), cwd);
    assert.strictEqual(k.TEAM_WORKTREES_DIR, `${k.TEAM_REPO}/.claude/worktrees`, cwd);
  }
  // In the machine's project all of them stand.
  write('mine/.claude/team-setup.env', 'TEAM_GH_REPO="o/mine"\n');
  let k = keys('mine');
  assert.deepStrictEqual([k.TEAM_OTHER_PROJECT, k.TEAM_GH_REPO, k.TEAM_RELATED_TESTS_CMD, k.TEAM_VERSION_URL], ['', 'o/mine', machine.TEAM_RELATED_TESTS_CMD, machine.TEAM_VERSION_URL]);
  // config.mjs says the same as config.sh.
  const node = (cwd, more) => JSON.parse(execFileSync('node', ['--input-type=module', '-e', `const { team } = await import(${JSON.stringify(`file:///${fwd('setup/gate/config.mjs').replace(/^\//, '')}`)}); console.log(JSON.stringify([team.other, team('TEAM_GH_REPO'), team('TEAM_INTEGRATION_BRANCH'), team('TEAM_RELATED_TESTS_CMD'), team('TEAM_REPO')]))`], { cwd: fwd(cwd), encoding: 'utf8', env: { ...env, ...more } }));
  let n = node('tree');
  assert.deepStrictEqual(n.slice(0, 4), [true, 'o/other', 'main', '']);
  assert.strictEqual(same(n[4]), same(fwd('other')));
  assert.deepStrictEqual(node('mine').slice(0, 2), [false, 'o/mine']);
  // A second checkout of the machine's project is no other project, also without TEAM_GH_REPO in the machine file.
  fs.mkdirSync(fwd('mine2'));
  git('mine2', 'init', '-q', '-b', 'staging');
  write('mine2/.claude/team-setup.env', 'TEAM_GH_REPO="o/mine"\n');
  const without = (key) => { write(`no-${key}.env`, read('machine.env').replace(new RegExp(`^${key}=.*\n`, 'm'), '')); return { TEAM_SETUP_ENV: fwd(`no-${key}.env`) }; };
  assert.strictEqual(keys('mine2', without('TEAM_GH_REPO')).TEAM_OTHER_PROJECT, '');
  assert.strictEqual(node('mine2', without('TEAM_GH_REPO'))[0], false);
  // A recursive delete in the machine's own worktrees folder is refused from the other project too.
  const del = spawnSync('node', [fwd('setup/hooks/worktree-guard.js')], { cwd: fwd('other'), encoding: 'utf8', env, input: JSON.stringify({ cwd: fwd('other'), tool_input: { command: `rm -rf ${fwd('mine/trees/shared')}` } }) });
  assert.match(del.stdout, /"deny"/);
  // The lists of the two readers are one.
  const list = (file, re) => re.exec(fs.readFileSync(path.join(__dirname, file), 'utf8'))[1];
  assert.strictEqual(list('config.mjs', /const OWN = new Set\('([^']*)'/), list('config.sh', /_ts_own="([^"]*)"/));

  // Its default branch without its own word: refused before anything runs.
  let r = land();
  assert.strictEqual(r.rc, 1, r.out);
  assert.match(r.out, /LAND: STOPPED at base: PR #5 goes to main, the default branch of o\/other: .*TEAM_LAND_ON_DEFAULT_BRANCH="main"/);
  assert.ok(!merged() && !read('tests.log'), r.out);
  // The PR cannot give itself the word, and neither can the environment.
  write('tree/.claude/team-setup.env', settings('TEAM_LAND_ON_DEFAULT_BRANCH="main"\n'));
  git('tree', 'commit', '-q', '-am', 'grant'); git('tree', 'push', '-q', 'origin', 'pr');
  r = land('tree', { TEAM_LAND_DEFAULT_OK: 'main', TEAM_LAND_ON_DEFAULT_BRANCH: 'main' });
  assert.ok(r.rc === 1 && /refused until/.test(r.out) && !merged(), r.out);

  // With the word on main: its checks run, it merges, and it waits for no deploy.
  fresh(settings('TEAM_LAND_ON_DEFAULT_BRANCH="main"\n'));
  r = land('other', {}, '--close', '7');
  assert.strictEqual(r.rc, 0, r.out);
  assert.match(r.out, /LAND: DONE PR #5 merged as \w+; not waited for the deploy; closed: #7/);
  assert.strictEqual(read('tests.log').trim(), 'tested', r.out);
  assert.ok(merged() && !/mine/.test(read('gh.log')), read('gh.log'));

  // A developer's computer never lands on it, whatever the file says.
  fresh(settings('TEAM_LAND_ON_DEFAULT_BRANCH="main"\n'));
  write('developer.env', read('machine.env').replace('TEAM_ROLE="owner"', 'TEAM_ROLE="developer"'));
  r = land('other', { TEAM_SETUP_ENV: fwd('developer.env') });
  assert.ok(r.rc === 1 && /role developer/.test(r.out) && !merged(), r.out);
  // The merge guard by itself keeps asking for the owner's words; the word counts only with land's own.
  const guard = (more) => spawnSync('node', [fwd('setup/hooks/merge-guard.js'), '--check', '5', 'o/other'], { cwd: fwd('tree'), encoding: 'utf8', env: { ...env, ...more } });
  assert.match(guard({}).stdout, /REFUSE #5 release:/);
  assert.match(guard({ TEAM_LAND_DEFAULT_OK: 'main' }).stdout, /^PASS #5/);

  // Also not on a default branch of another name, or with main as the machine's own integration branch.
  fresh(settings('TEAM_LAND_ON_DEFAULT_BRANCH="trunk"\n').replace('BRANCH="main"', 'BRANCH="trunk"'), 'trunk');
  r = land('other', { TEAM_SETUP_ENV: fwd('developer.env') });
  assert.ok(r.rc === 1 && /role developer/.test(r.out) && !merged(), r.out);
  fresh(settings('TEAM_LAND_ON_DEFAULT_BRANCH="main"\n'));
  write('developer-main.env', read('developer.env').replace('TEAM_INTEGRATION_BRANCH="staging"', 'TEAM_INTEGRATION_BRANCH="main"'));
  r = land('other', { TEAM_SETUP_ENV: fwd('developer-main.env') });
  assert.ok(r.rc === 1 && /role developer/.test(r.out) && !merged(), r.out);
  // The push and merge hooks read the same: main stays production there.
  const prod = execFileSync('node', ['-e', `require('${fwd('setup/hooks/role-guard.js')}').roleSetup('${fwd('other')}').then((s) => console.log(s.prod('main')))`], { cwd: fwd('other'), encoding: 'utf8', env: { ...env, TEAM_SETUP_ENV: fwd('developer-main.env') } });
  assert.strictEqual(prod.trim(), 'true');

  // A machine file that names only one of TEAM_REPO and TEAM_GH_REPO: the scripts that land starts read the same.
  for (const key of ['TEAM_REPO', 'TEAM_GH_REPO']) {
    fresh(settings('TEAM_LAND_ON_DEFAULT_BRANCH="main"\n').replace(/^TEAM_TEST_CMD=.*$/m, 'TEAM_TEST_CMD="exit 1"'));
    r = land('other', without(key), '--', 'echo typed');
    assert.ok(r.rc === 1 && /STOPPED at check/.test(r.out) && !merged(), `without ${key}: ${r.out}`);
    fresh(settings('TEAM_LAND_ON_DEFAULT_BRANCH="main"\n'));
    r = land('other', without(key));
    assert.ok(r.rc === 0 && read('tests.log').trim() === 'tested', `without ${key}: ${r.out}`);
  }

  // A machine file that uses $TEAM_REPO before the line that sets it, read by a script with `set -u` that got TEAM_REPO
  // from the script which started it: still the other project's settings.
  write('early.env', `TEAM_REPORTS_DIR="$TEAM_REPO/reports"\n${read('machine.env')}`);
  fresh(settings());
  const strict = (more) => bash('tree', ['-c', `set -u; . '${fwd('setup/gate/config.sh')}'; ${say}`], [], { TEAM_SETUP_ENV: fwd('early.env'), ...more }).out;
  assert.match(strict({ TEAM_REPO: fwd('mine') }), /^TEAM_OTHER_PROJECT=1\n(.*\n)?TEAM_GH_REPO=o\/other$/m);
  // With nobody to give it one, bash names the file and the variable.
  assert.match(strict({}), /early\.env: line 1: TEAM_REPO: unbound variable/);

  const spelled = `echo $HOME \${USERPROFILE} $TEAM_REPO >> '${fwd('tests.log')}'`;
  fresh(settings().replace(/^TEAM_TEST_CMD=.*$/m, () => `TEAM_TEST_CMD="${spelled}"`));
  write('tree/.claude/team/checks.json', JSON.stringify({ checks: [{ name: 'tests', quick: false, cmd: spelled }] }));
  git('tree', 'add', '-f', '.claude/team/checks.json'); git('tree', 'commit', '-q', '-m', 'list');
  git('tree', 'push', '-q', '-f', 'origin', 'pr');
  fs.rmSync(fwd('tests.log'), { force: true });
  r = bash('tree', [fwd('setup/gate/check-receipt.sh')], ['--dry-run', '5']);
  assert.strictEqual(r.rc, 0, r.out);
  assert.strictEqual(read('tests.log').trim().split('\n').length, 1, r.out);

  // A missing setting is said before anything runs: the branch, then any check at all.
  fresh('TEAM_GH_REPO="o/other"\n');
  r = land();
  assert.ok(r.rc === 1 && /STOPPED at config: .*TEAM_INTEGRATION_BRANCH.*team-setup\.env/.test(r.out) && !read('gh.log').includes('pr view'), r.out);
  r = bash('tree', [fwd('setup/gate/check-receipt.sh')], ['5']);
  assert.ok(r.rc === 2 && /TEAM_INTEGRATION_BRANCH/.test(r.out), r.out);
  fresh('TEAM_GH_REPO="o/other"\nTEAM_INTEGRATION_BRANCH="main"\nTEAM_LAND_ON_DEFAULT_BRANCH="main"\n');
  r = land();
  assert.ok(r.rc === 1 && /this project has no check: write TEAM_TEST_CMD=/.test(r.out) && !merged(), r.out);
  r = bash('tree', [fwd('setup/gate/check-receipt.sh')], ['5']);
  assert.ok(r.rc === 2 && /this project has no check/.test(r.out), r.out);

  // Remotes of another repository than the one that would be landed in.
  fresh(settings('TEAM_LAND_ON_DEFAULT_BRANCH="main"\n'));
  git('other', 'remote', 'add', 'hub', 'https://github.com/o/else.git');
  r = bash('tree', [fwd('setup/gate/check-receipt.sh')], ['5']);
  assert.ok(r.rc === 2 && /belongs to o\/else/.test(r.out), r.out);
  // land pushes to origin: that one must be the repository, whatever the other remotes are.
  git('other', 'remote', 'set-url', 'hub', 'github.com:o/Other.git');
  git('other', 'remote', 'set-url', '--push', 'origin', 'https://github.com/o/else.git');
  r = land();
  assert.ok(r.rc === 1 && /STOPPED at repository: .* belongs to o\/else, not to o\/other/.test(r.out) && !merged(), r.out);
  git('other', 'config', '--unset', 'remote.origin.pushurl');
  assert.strictEqual(land().rc, 0);
  git('other', 'remote', 'remove', 'hub');
  // A checkout without its own file, of another repository than the machine's.
  git('mine', 'remote', 'add', 'origin', 'https://github.com/o/else.git');
  fs.rmSync(fwd('mine/.claude'), { recursive: true });
  r = land('mine');
  assert.ok(r.rc === 1 && /belongs to o\/else, not to o\/mine/.test(r.out), r.out);

  console.log('other-project selftest: PASS');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
