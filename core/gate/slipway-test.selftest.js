// slipway test and slipway check: what they hand to jt.sh and check-receipt.sh. Stand-ins for both, for gh and for the
// project's list command; one throwaway repository; no network.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slipway-test-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };
(async () => { try {
  fs.mkdirSync(fwd('gate'));
  for (const f of ['slipway.sh', 'slipway-test.sh', 'slipway-check.sh', 'config.sh', 'nap.sh']) if (fs.existsSync(path.join(__dirname, f))) fs.copyFileSync(path.join(__dirname, f), fwd('gate', f));
  // Logs the folder, then every argument in < >; the text of a list instead of its path. Red when an argument is F_RED.
  write('gate/jt.sh', `#!/usr/bin/env bash
line="\${PWD##*/}:"; rc=0
while [ $# -gt 0 ]; do
  [ "$1" != "\${F_RED:-}" ] || rc=3
  if [ "$1" = --files-from ]; then line="$line list<$(tr '\\n' ' ' < "$2")>"; shift; else line="$line <$1>"; fi; shift
done
echo "$line" >> "$SLIPWAY_T_LOG"; echo "Tests: 1 passed, 1 total"; exit $rc
`);
  write('gate/check-receipt.sh', '#!/usr/bin/env bash\nl="receipt:"; for a; do l="$l <$a>"; done; echo "$l" >> "$SLIPWAY_T_LOG"; exit ${F_RC:-0}\n');
  write('bin/gh', '#!/usr/bin/env bash\n[ -z "${F_GH_FAILS:-}" ] || exit 1\necho "gh: $*" >> "$SLIPWAY_T_LOG.gh"\nprintf "%s" "${F_PRS:-}" | tr " " "\\n"\n');
  fs.chmodSync(fwd('bin/gh'), 0o755);
  // The project's list: with --files it knows the files named there, unless F_NO_FILES; without, only those of F_branch.
  write('list.js', `const fs = require('fs'), a = process.argv, i = a.indexOf('--files');
fs.appendFileSync(process.env.SLIPWAY_T_LOG + '.list', 'x');
if (process.env.F_DURING) fs.writeFileSync(process.env.F_DURING, 'changed during the search\\n');
if (process.env.F_LIST_FAILS) process.exit(1);
const files = i < 0 ? (process.env.F_branch || '').split(' ').filter(Boolean) : process.env.F_NO_FILES ? [] : a.slice(i + 1);
for (const [k, want] of [['rdb', true], ['plain', false]]) fs.writeFileSync(a[a.indexOf('--split') + 1] + '/' + k + '.txt', files.filter((f) => /db/.test(f) === want).map((f) => f.replace(/^tests\\//, '') + '\\n').join(''));
`);
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');

  const env = { ...process.env, GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (k.startsWith('TEAM_')) delete env[k];
  Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TEAM_GH_REPO: 'o/r', TEAM_INTEGRATION_BRANCH: 'staging', TEAM_TMP_DIR: fwd('tmp'), TEAM_RELATED_RUN_DIR: 'tests', TEAM_RELATED_TESTS_CMD: `node ${fwd('list.js')} --base origin/staging` });
  const git = (...a) => execFileSync('git', a, { cwd: fwd('repo'), encoding: 'utf8', env }).trim();
  write('repo/tests/jest.config.js', '\n'); write('repo/server/src/a.ts', '1\n');
  for (const t of ['units/a', 'units/b', 'db/x', 'app/[id]/page', 'gone']) write(`repo/tests/${t}.test.ts`, '1\n');
  write('repo/server/src/near.test.ts', '1\n');
  git('init', '-q', '-b', 'staging'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); git('checkout', '-q', '-b', 'feat/x');

  const PATHVAR = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  let n = 0;
  const slipway = (cwd, more, ...args) => new Promise((done) => {
    const log = fwd(`log${++n}`); let out = '';
    // The path is set inside bash: Git Bash puts its own folders in front of the one it gets.
    const p = spawn('bash', ['-c', 'export PATH="$(cd "$0" && pwd):$PATH"; exec bash "$@"', fwd('bin'), fwd('gate/slipway.sh'), ...args], { cwd: fwd(cwd), windowsHide: true, env: { ...env, [PATHVAR]: env[PATHVAR], SLIPWAY_T_LOG: log, ...more } });
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (rc) => done({ rc, out, log, ran: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] }));
  });
  // The cases wait in a row until settle() runs them, 6 at a time: one after the other they took 100 s.
  let cases = [];
  const ran = (cwd, more, args, want, why, rc = 0, say = /(?:)/) => cases.push(async () => {
    const r = await slipway(cwd, more, ...args);
    assert.deepStrictEqual([r.rc, r.ran], [rc, want], `${why}: ${r.out}`); assert.match(r.out, say, why);
  });
  const refused = (cwd, more, args, say, why) => ran(cwd, more, args, [], why, 2, say);
  const settle = async () => {
    const all = cases, red = []; cases = [];
    await Promise.all(Array.from({ length: 6 }, async () => { while (all.length) await all.shift()().catch((e) => red.push(e)); }));
    for (const e of red.slice(1)) console.error(`also red: ${e.message}`);
    if (red.length) throw red[0]; // only now: a run still going holds the temp folder
  };

  // T1: a path from the current folder, the top, the jest folder, absolute, with backslashes.
  const A = ['tests: <units/a.test.ts>'];
  for (const [cwd, file] of [['repo/tests/units', 'a.test.ts'], ['repo', 'tests/units/a.test.ts'], ['repo/server/src', 'tests/units/a.test.ts'], ['repo/server', 'units/a.test.ts'], ['repo/tests', './units/a.test.ts'], ['repo', 'tests\\units\\a.test.ts'], ['repo/server', fwd('repo/tests/units/a.test.ts')]]) ran(cwd, {}, ['test', file], A, `${file} from ${cwd}`);
  ran('repo', {}, ['test', 'tests/units'], ['tests: <units/a.test.ts> <units/b.test.ts>'], 'a folder is its test files');
  ran('repo', {}, ['test', 'server/src/near.test.ts'], ['tests: <../server/src/near.test.ts>'], 'a test outside the jest folder');
  ran('repo', {}, ['test', 'tests/app/[id]/page.test.ts'], ['tests: list<app/[id]/page.test.ts >'], 'jt.sh reads a name as a pattern, so one with such signs goes in a list');
  refused('repo', {}, ['test', 'tests/units/a.test.ts', 'units/nope.test.ts'], /^slipway: no such test file: units\/nope\.test\.ts$/m, 'a path without a file');
  write('repo/docs/x.md', 'x\n');
  refused('repo', {}, ['test', 'docs'], /^slipway: no such test file: docs$/m, 'a folder without tests');
  // A folder with a jest config in it is the whole suite, which jt.sh refuses too.
  for (const [cwd, all] of [['repo', 'tests'], ['repo', '.'], ['repo/tests', '.'], ['repo/server', '..'], ['repo', fwd('repo/tests')]]) refused(cwd, {}, ['test', all], /^slipway: .* holds the whole test suite of tests: /m, `${all} from ${cwd}`);
  ran('repo', { JT_ALLOW_ALL: '1' }, ['test', '--rdb', 'tests'], ['tests: <--rdb> list<app/[id]/page.test.ts db/x.test.ts gone.test.ts units/a.test.ts units/b.test.ts >'], 'the whole suite on purpose');
  // T2: the project says which file needs the real database.
  const both = ['test', 'units/a.test.ts', 'db/x.test.ts'];
  ran('repo', {}, both, ['tests: <units/a.test.ts>', 'tests: <--rdb> <db/x.test.ts>'], 'two runs', 0, /\nslipway: two runs: without the real database PASS, with it PASS\n$/);
  ran('repo', { F_RED: 'units/a.test.ts' }, both, ['tests: <units/a.test.ts>', 'tests: <--rdb> <db/x.test.ts>'], 'the first is red', 3, /\nslipway: two runs: without the real database RED \(exit 3\), with it PASS\n$/);
  ran('repo', { F_RED: 'db/x.test.ts' }, both, ['tests: <units/a.test.ts>', 'tests: <--rdb> <db/x.test.ts>'], 'the second is red', 3, /\nslipway: two runs: without the real database PASS, with it RED \(exit 3\)\n$/);
  ran('repo', {}, ['test', 'units/a.test.ts', '--full', '--rdb'], ['tests: <--rdb> <--full> <units/a.test.ts>'], '--rdb forces it, in the order jt.sh wants');
  ran('repo', { TEAM_RELATED_TESTS_CMD: '' }, both, ['tests: <units/a.test.ts> <db/x.test.ts>'], 'a project without the command');
  // The branch's own list answers when the command does not take test files; a file nobody knows runs where every test can.
  ran('repo', { F_NO_FILES: '1', F_branch: 'tests/units/a.test.ts' }, ['test', 'units/a.test.ts', 'units/b.test.ts'], ['tests: <units/a.test.ts>', 'tests: <--rdb> <units/b.test.ts>'], 'the list of the branch', 0,
    /^slipway: .*1 test file\(s\).* --rdb/m);
  ran('repo', { F_LIST_FAILS: '1' }, ['test', 'units/a.test.ts'], ['tests: <--rdb> <units/a.test.ts>'], 'a list that breaks');
  // The generated client of another schema: one warning, and the run goes on. Spaces and line ends are no difference.
  await settle();
  write('repo/.gitignore', 'node_modules\n'); write('repo/server/prisma/schema.prisma', 'model A {\n  id Int\n}\n');
  const copy = 'repo/server/node_modules/.prisma/client/schema.prisma', db = ['test', 'db/x.test.ts'], dbRun = ['tests: <--rdb> <db/x.test.ts>'];
  const quiet = /^(?![\s\S]*--own-client)/;
  ran('repo', {}, db, dbRun, 'no generated client', 0, quiet); await settle();
  write(copy, 'model A {\r\n\tid   Int\r\n}\r\n'); ran('repo', {}, db, dbRun, 'the same schema', 0, quiet); await settle();
  write(copy, 'model B {\n}\n'); ran('repo', {}, db, dbRun, 'another schema', 0, /^slipway: .*slipway worktree --own-client/m);
  ran('repo', {}, ['test', 'units/a.test.ts'], A, 'another schema, no real database', 0, quiet);
  // T4: the options of jt.sh stay as they are, behind the names: jest takes the words behind some options as their values.
  ran('repo', {}, ['test', 'units/a.test.ts', '--selectProjects', 'db', 'two'], ['tests: <units/a.test.ts> <--selectProjects> <db> <two>'], 'an option with several values');
  ran('repo', {}, ['test', '--selectProjects', 'unit', 'units/a.test.ts'], ['tests: <units/a.test.ts> <--selectProjects> <unit>'], 'a test file is no project');
  ran('repo', {}, ['test', '--testPathIgnorePatterns=foo', 'tests/app/[id]/page.test.ts'], ['tests: list<app/[id]/page.test.ts > <--testPathIgnorePatterns=foo>'], 'the same with a list');
  ran('repo', {}, ['test', '-t', 'a (b) /api/x', 'units/a.test.ts', '--shard', '1/2', '--ci'], ['tests: <units/a.test.ts> <-t> <a (b) /api/x> <--shard> <1/2> <--ci>'], 'options');
  write('repo/server/l.txt', 'units/b.test.ts\n');
  ran('repo/server', {}, ['test', '--rdb', '--files-from', 'l.txt'], ['tests: <--rdb> list<units/b.test.ts >'], 'a list of the caller, found from the jest folder');
  ran('repo/server', {}, ['test', '--files-from=l.txt'], ['tests: list<units/b.test.ts >'], 'the same with =');
  // T3: no file named.
  refused('repo', {}, ['test'], /^slipway: .*no test file/m, 'nothing changed');
  await settle(); fs.rmSync(fwd('repo/server/l.txt')); fs.rmSync(fwd('repo/tests/units/b.test.ts'));
  ran('repo', {}, ['test', 'tests/units'], A, 'a deleted file is not in its folder'); await settle();
  fs.rmSync(fwd('repo/tests/gone.test.ts')); write('repo/tests/units/a.test.ts', '2\n'); write('repo/server/src/a.ts', '2\n');
  git('add', '-A'); git('commit', '-q', '-m', 'work');
  write('repo/tests/units/b.test.ts', '2\n'); write('repo/tests/db/new.test.ts', '1\n');
  ran('repo/server', {}, ['test', '-t', 'x'], ['tests: <units/a.test.ts> <units/b.test.ts> <-t> <x>', 'tests: <--rdb> <db/new.test.ts> <-t> <x>'], 'committed, changed and new files', 0, /^slipway: .*3 test file\(s\)/m);
  await settle();
  refused('.', {}, ['test'], /^slipway: not inside a git worktree$/m, 'outside a repository');
  write('repo/client/jest.config.ts', '\n'); write('repo/client/c.test.ts', '1\n');
  ran('repo', {}, ['test', 'client/c.test.ts'], ['client: <c.test.ts>'], 'the nearest jest folder');
  refused('repo', {}, ['test', 'client/c.test.ts', 'units/a.test.ts'], /^slipway: .*two jest folders, tests and client/m, 'two jest folders');

  // The project's answer is kept, and asked for again after any change that could turn it.
  const store = fwd('tmp/slipway-test/related');
  const stored = () => (fs.existsSync(store) ? fs.readdirSync(store).filter((f) => !f.includes('.')).length : 0);
  const ask = async (searched, why, more = {}, file = 'units/a.test.ts') => {
    const n = stored(), r = await slipway('repo', { F_KEPT: '1', ...more }, 'test', file);
    assert.deepStrictEqual([r.rc, r.ran, fs.existsSync(`${r.log}.list`)], [0, [`tests: ${file.startsWith('db/') ? '<--rdb> ' : ''}<${file}>`], searched], `${why}: ${r.out}`);
    // It is written after the call: wait for it, or long enough to know that none comes.
    if (searched) for (let i = 0; i < 30 && stored() === n; i++) await new Promise((done) => setTimeout(done, 100));
  };
  const changes = async (why, change) => { change(); await ask(true, why); await ask(false, `${why}, asked twice`); };
  await changes('the first question', () => {});
  await ask(true, 'another file', {}, 'db/new.test.ts'); await ask(false, 'its list is kept too', {}, 'db/new.test.ts');
  await changes('a tracked file changed', () => write('repo/server/src/a.ts', '3\n'));
  await changes('a new untracked file', () => write('repo/server/src/n.ts', '1\n'));
  await changes('an untracked file changed', () => write('repo/server/src/n.ts', '2\n'));
  await changes('a staged change', () => { write('repo/server/src/a.ts', '4\n'); git('add', 'server/src/a.ts'); });
  await changes('a deleted file', () => fs.rmSync(fwd('repo/server/src/a.ts')));
  await changes('a new commit', () => { git('add', '-A'); git('commit', '-q', '-m', 'more'); });
  await changes('the remote branch moved', () => git('update-ref', 'refs/remotes/origin/staging', 'HEAD'));
  git('update-ref', 'refs/remotes/origin/feat/other', 'HEAD'); await ask(false, 'a push of another branch keeps the list');
  await changes('another branch', () => git('checkout', '-q', '-b', 'feat/y'));
  await changes('the list script outside the worktree changed', () => fs.appendFileSync(fwd('list.js'), '// more\n'));
  await ask(true, 'another environment', { F_OTHER: '1' });
  await ask(true, 'a list that fails', { F_NOTHING: '1' }, 'units/a.test.ts');
  write('repo/server/src/n.ts', '5\n');
  await ask(true, 'a file written during the search', { F_DURING: fwd('repo/server/src/n.ts') });
  write('repo/server/src/n.ts', '5\n');
  await ask(true, 'and put back: nothing of that search was kept', { F_DURING: fwd('repo/server/src/n.ts') });
  write('repo/server/src/n.ts', '2\n'); git('checkout', '-q', 'feat/x');

  // slipway check
  const PR = 'gh: pr list -R o/r --head feat/x --state open';
  const own = await slipway('repo', { F_PRS: '7' }, 'check');
  assert.deepStrictEqual([own.rc, own.ran], [0, ['receipt: <--quick> <7>']], own.out);
  assert.ok(fs.readFileSync(`${own.log}.gh`, 'utf8').startsWith(PR), 'asks for the open PRs of this branch');
  ran('repo', { F_GH_FAILS: '1' }, ['check', '9'], ['receipt: <--quick> <9>'], 'a number needs no question');
  ran('repo/server', { F_PRS: '7' }, ['check', '--full', '--check', "cd tests && x 'y z'", '--check', 'b'], ["receipt: <--all> <7> <cd tests && x 'y z'> <b>"], 'the full check');
  for (const rc of [1, 2]) ran('repo', { F_RC: String(rc) }, ['check', '9'], ['receipt: <--quick> <9>'], 'the exit code stays', rc);
  refused('repo', {}, ['check'], /^slipway: .*no open PR.*feat\/x/m, 'no PR');
  refused('repo', { F_PRS: '7 8' }, ['check'], /^slipway: .*more than one.*7 8/m, 'two PRs');
  refused('repo', { F_GH_FAILS: '1' }, ['check'], /^slipway: .*GitHub/m, 'no answer');
  for (const wrong of [['--quick'], ['--delta', '9'], ['x'], ['9', '8'], ['9', '--check', 'b'], ['--full', '9', '--check'], ['--full', '9', '--', 'b']]) refused('repo', { F_PRS: '7' }, ['check', ...wrong], /^slipway: /m, wrong.join(' '));
  await settle(); git('checkout', '-q', '--detach');
  refused('repo', { F_PRS: '7' }, ['check'], /^slipway: .*branch/m, 'no branch');
  await settle();
  const help = (await slipway('repo', {})).out;
  assert.match(help, /^ {2}slipway test /m); assert.match(help, /^ {2}slipway check /m);
  assert.doesNotMatch((await slipway('repo', {}, 'test', '--help')).out, /shard/, 'jt.sh is red for a part of several files');
  for (const c of ['test', 'check']) assert.match((await slipway('repo', {}, c, '--help')).out, new RegExp(`^slipway ${c} `), `${c} --help`);
  console.log('slipway-test.selftest: PASS');
} finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } })();
