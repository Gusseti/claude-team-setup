// red-proof.mjs with the real slipway test, jt.sh, queue and check-receipt.sh. The only stand-ins are jest (a few lines that
// write jest's result file), gh, and one throwaway repository whose node_modules is a link to a shared folder. No network.
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };

// jest, as far as jt.sh reads it: test(name, fn), test.skip, -t, --json --outputFile.
const JEST = `const fs = require('fs'), path = require('path');
const a = process.argv.slice(2), files = []; let out, only;
for (let i = 0; i < a.length; i++) {
  if (a[i].startsWith('--outputFile=')) out = a[i].slice(13);
  else if (a[i] === '-t') only = new RegExp(a[++i]);
  else if (!a[i].startsWith('-')) files.push(a[i]);
}
const results = [];
for (const f of files) {
  const file = path.resolve(f), tests = [];
  fs.appendFileSync(process.env.RP_LOG, (only ? 'names ' : 'run ') + f + ' slot=' + (process.env.JT_SLOT_HELD || '') + ' pid=' + process.pid + ' in=' + process.cwd().replace(/\\\\/g, '/') + '\\n');
  global.test = (name, fn) => tests.push([name, fn]);
  global.test.skip = (name) => tests.push([name, null]);
  let message = '';
  try { require(file); } catch (e) { message = String(e.message); }
  const done = message ? [] : tests.map(([fullName, fn]) => {
    if (!fn || (only && !only.test(fullName))) return { fullName, status: 'pending', failureMessages: [] };
    try { fn(); return { fullName, status: 'passed', failureMessages: [] }; } catch (e) { return { fullName, status: 'failed', failureMessages: [String(e.message)] }; }
  });
  results.push({ name: file, message, status: message || done.some((t) => t.status === 'failed') ? 'failed' : 'passed', assertionResults: done });
}
for (let i = 0; process.env.RP_HANG && !only && i < 600; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
const all = results.flatMap((r) => r.assertionResults), n = (s) => all.filter((t) => t.status === s).length;
fs.writeFileSync(out, JSON.stringify({ success: results.every((r) => r.status === 'passed'), numTotalTests: all.length, numPassedTests: n('passed'), numFailedTests: n('failed'), numPendingTests: n('pending'),
  numTotalTestSuites: results.length, numPassedTestSuites: results.filter((r) => r.status === 'passed').length, numFailedTestSuites: results.filter((r) => r.status === 'failed').length, numPendingTestSuites: 0, testResults: results }));
process.exit(results.every((r) => r.status === 'passed') ? 0 : 1);
`;

/** Every file and link of a folder with its content, without .git: what "byte for byte as it was" compares. */
function print(folder) {
  const out = [];
  const walk = (p, rel) => {
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink()) out.push(`${rel} -> ${fs.readlinkSync(p)}`);
    else if (s.isDirectory()) for (const e of fs.readdirSync(p).sort()) { if (e !== '.git') walk(path.join(p, e), `${rel}/${e}`); }
    else out.push(`${rel} ${crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')}`);
  };
  walk(folder, '');
  return out.join('\n');
}

(async () => { try {
  fs.mkdirSync(fwd('gate'));
  for (const f of fs.readdirSync(__dirname)) if (!f.includes('selftest') && /\.(sh|mjs|js)$/.test(f)) fs.copyFileSync(path.join(__dirname, f), fwd('gate', f));
  write('gate/heavy.sh', '#!/usr/bin/env bash\nexec "$@"\n');
  write('bin/gh', '#!/usr/bin/env bash\ncase "$*" in *body*) cat "$RP_BODY" 2>/dev/null ;; *) git rev-parse HEAD ;; esac\n');
  fs.chmodSync(fwd('bin/gh'), 0o755);
  write('shared/node_modules/jest/bin/jest.js', JEST);
  write('shared/node_modules/jest/package.json', '{"name":"jest","version":"30.0.0"}');
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');
  for (const d of ['tmp', 'slots']) fs.mkdirSync(fwd(d));

  const env = { ...process.env, GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (/^(TEAM_|JT_|TD_|GATE_)/.test(k)) delete env[k];
  Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TEAM_GH_REPO: 'o/r', TEAM_INTEGRATION_BRANCH: 'staging', TEAM_TMP_DIR: fwd('tmp'), TMPDIR: fwd('slots'), TESTDECK_PORT: '0', TEAM_RECEIPT_RESUME: '0', RP_LOG: fwd('log'), RP_BODY: fwd('body') });
  const git = (...a) => execFileSync('git', a, { cwd: fwd('repo'), encoding: 'utf8', env }).trim();
  write('repo/.gitignore', 'node_modules\n');
  write('repo/tests/jest.config.js', 'module.exports = {};\n');
  write('repo/src/sum.js', 'module.exports = (a, b) => a - b;\n');
  write('repo/tests/old.test.js', "const sum = require('../src/sum');\ntest('zero', () => { if (sum(0, 0) !== 0) throw new Error('no'); });\n");
  write('repo/tests/untouched.test.js', "test('other', () => {});\n");
  git('init', '-q', '-b', 'staging'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  fs.symlinkSync(fwd('shared/node_modules'), fwd('repo/node_modules'), 'junction');
  const shared = print(fwd('shared'));

  /** A branch off staging with these files. */
  const branch = (name, files) => {
    git('checkout', '-q', '-f', '-B', name, 'staging');
    for (const [f, text] of Object.entries(files)) write(`repo/${f}`, text);
    git('add', '-A'); git('commit', '-q', '-m', name);
  };
  const add = "const sum = require('../src/sum');\ntest('adds', () => { if (sum(1, 2) !== 3) throw new Error('wrong sum'); });\n";
  const fix = { 'src/sum.js': 'module.exports = (a, b) => a + b;\n' };
  const PATHVAR = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const start = (more, script, args) => {
    fs.rmSync(fwd('log'), { force: true });
    // The path is set inside bash: Git Bash puts its own folders in front of the one it gets.
    return spawn('bash', ['-c', 'export PATH="$(cd "$0" && pwd):$PATH"; exec "$@"', fwd('bin'), ...script, ...args], { cwd: fwd('repo'), env: { ...env, [PATHVAR]: env[PATHVAR], ...more }, windowsHide: true });
  };
  const done = (p) => new Promise((ok) => {
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (rc) => ok({ rc, out, ran: fs.existsSync(fwd('log')) ? fs.readFileSync(fwd('log'), 'utf8').trim().split('\n') : [] }));
  });
  const proof = (body = '', more = {}, ...args) => { write('body', body); return done(start(more, ['node', fwd('gate/red-proof.mjs'), '--body-file', fwd('body')], args)); };
  const copies = () => (fs.existsSync(fwd('tmp/red-proof')) ? fs.readdirSync(fwd('tmp/red-proof')) : []);
  /** The worktree and the shared install are as before, and no copy is left. */
  const intact = (before) => {
    assert.strictEqual(print(fwd('repo')), before, 'the worktree is byte for byte as it was');
    assert.strictEqual(print(fwd('shared')), shared, 'the shared install is untouched');
    assert.strictEqual(git('status', '--porcelain'), '');
  };

  // E14 red: a new test that is green on the code before the PR too.
  branch('green', { ...fix, 'tests/new.test.js': "test('proves nothing', () => {});\n" + add });
  let before = print(fwd('repo'));
  let r = await proof();
  assert.strictEqual(r.rc, 1, r.out);
  assert.match(r.out, /^RED-PROOF tests\/new\.test\.js > proves nothing: green on the code before the PR too/m);
  assert.doesNotMatch(r.out, /^RED-PROOF .* > adds:/m, 'the test that needs the change is proven');
  assert.match(r.out, /^red-proof: FAIL: 1 new test\(s\) green without the change, 1 proven red; ran 1 test file\(s\) \(1 added, 0 changed\) against [0-9a-f]{9}, 1 again with the PR's code, in \d+ s/m);
  // R2: only the PR's own file, in a place of the queue.
  assert.deepStrictEqual(r.ran.map((l) => l.replace(/ pid=.*/, '')), ['run new.test.js slot=1', 'run new.test.js slot=1'], 'on the old code, then with the PR\'s code; no other file');
  assert.ok(r.ran.every((l) => !l.includes(`in=${fwd('repo')}`)), 'never in the worktree');
  intact(before);
  assert.deepStrictEqual(copies(), [], r.out);

  // E14 green: the new test fails without the change.
  branch('proven', { ...fix, 'tests/new.test.js': add });
  r = await proof();
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^red-proof: PASS: 1 new test\(s\) red without the change/m);
  // A module the PR adds: the old code cannot load the test file, and with the PR's code it is green.
  branch('newmodule', { 'src/twice.js': 'module.exports = (a) => 2 * a;\n', 'tests/twice.test.js': "const t = require('../src/twice');\ntest('doubles', () => { if (t(2) !== 4) throw new Error('no'); });\n" });
  r = await proof();
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^red-proof: PASS: 1 new test\(s\) red/m);
  // A changed file: only its new tests count, and a test that was moved in from another file is not new.
  branch('changed', { ...fix, 'tests/old.test.js': "test('other', () => {});\n" + add, 'tests/untouched.test.js': "test('still here', () => {});\n" });
  r = await proof();
  assert.strictEqual(r.rc, 1, r.out);
  assert.match(r.out, /^RED-PROOF tests\/untouched\.test\.js > still here:/m);
  assert.doesNotMatch(r.out, /^RED-PROOF .* > (other|zero):/m, 'a test that was there before is not new');
  assert.match(r.out, /1 new test\(s\) green without the change, 1 proven red; ran 2 test file\(s\) \(0 added, 2 changed\)/);

  // R3: never a pass it did not prove.
  branch('broken', { 'tests/new.test.js': "require('../src/nowhere');\ntest('x', () => {});\n" });
  r = await proof();
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^UNPROVEN tests\/new\.test\.js: /m); assert.match(r.out, /^red-proof: NOT PROVEN: /m); assert.doesNotMatch(r.out, /PASS/);
  branch('skipped', { ...fix, 'tests/new.test.js': "test.skip('later', () => {});\n" });
  r = await proof();
  assert.match(r.out, /^UNPROVEN tests\/new\.test\.js > later: skipped/m); assert.match(r.out, /^red-proof: NOT PROVEN: /m);
  branch('selftest', { ...fix, 'gate/x.selftest.js': '\n' });
  r = await proof();
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^red-proof: NOT PROVEN: it cannot run gate\/x\.selftest\.js/m); assert.deepStrictEqual(r.ran, []);
  git('checkout', '-q', '-f', '-B', 'nojest', 'staging'); git('rm', '-q', 'tests/jest.config.js'); write('repo/tests/new.test.js', add); git('add', '-A'); git('commit', '-q', '-m', 'nojest');
  r = await proof();
  assert.match(r.out, /^red-proof: NOT PROVEN: .*no jest config and no vitest/m); assert.deepStrictEqual(r.ran, []);
  branch('docs', { 'docs/a.md': 'x\n' });
  r = await proof();
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^red-proof: NOTHING: the PR adds or changes no test file/m);

  // The PR says it changes no behaviour, or names a regression guard: it passes, and visibly.
  branch('declared', { 'tests/new.test.js': "test('pins it', () => {});\n" });
  r = await proof('## Test changes\n- no behaviour change: tests for what is there\n');
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^red-proof: DECLARED: .*no behaviour change.*1 test file\(s\) not run/m); assert.deepStrictEqual(r.ran, []);
  r = await proof('<!-- Test changes: no behaviour change -->\n');
  assert.strictEqual(r.rc, 1, r.out, 'the hint of a template says nothing');
  r = await proof('Test changes:\n- tests/new.test.js: regression guard, the total stays\n');
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^NAMED RED-PROOF tests\/new\.test\.js > pins it:/m); assert.match(r.out, /^red-proof: DECLARED: 1 green test\(s\) named under Test changes/m);
  r = await proof('Test changes:\n- tests/new.test.js: covers the total\n');
  assert.strictEqual(r.rc, 1, r.out, 'naming a file without saying why it may be green is not enough');

  // R1: killed half way, the worktree and the shared install stay; the next run removes the copy that was left.
  branch('killed', { ...fix, 'tests/new.test.js': add });
  before = print(fwd('repo'));
  // A hard kill of red-proof itself, so that nothing of it can clean up; then of the test run it left.
  const hung = start({ RP_HANG: '1' }, ['node', fwd('gate/red-proof.mjs')], []);
  const over = done(hung);
  const seen = () => (fs.existsSync(fwd('log')) ? /^run new.* pid=(\d+)/m.exec(fs.readFileSync(fwd('log'), 'utf8')) : null);
  for (let i = 0; i < 600 && !seen(); i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.ok(seen(), 'the run did not start');
  const [left] = copies();
  process.kill(Number(left.split('-')[0]));
  process.kill(Number(seen()[1]));
  await over;
  assert.deepStrictEqual(copies(), [left], 'the killed run left its copy');
  assert.ok(fs.lstatSync(fwd('tmp/red-proof', left, 'node_modules')).isSymbolicLink(), 'with its link to the shared install');
  intact(before);
  fs.rmSync(fwd('slots/jt-slots'), { recursive: true, force: true });
  r = await proof();
  assert.strictEqual(r.rc, 0, r.out); assert.deepStrictEqual(copies(), []);
  intact(before);
  // The kill check-receipt.sh uses (kill-tree.sh), of everything the run started.
  const killed = 'export PATH="$(cd "$0" && pwd):$PATH"; . "$1"; node "$2" & p=$!; for ((i = 0; i < 600; i++)); do grep -q "^run new" "$RP_LOG" 2>/dev/null && break; sleep 0.1; done; kill_tree "$p"; wait "$p"; grep -q "^run new" "$RP_LOG"';
  fs.rmSync(fwd('log'), { force: true });
  r = await done(spawn('bash', ['-c', killed, fwd('bin'), fwd('gate/kill-tree.sh'), fwd('gate/red-proof.mjs')], { cwd: fwd('repo'), env: { ...env, RP_HANG: '1' }, windowsHide: true }));
  assert.ok(r.ran.some((l) => l.startsWith('run new')), `the run did not start: ${r.out}`);
  intact(before);
  // Git Bash loses the parent link from node to the bash it starts, so the fake jest can live on; it is ended here.
  try { process.kill(Number(seen()[1])); } catch { /* the kill already ended it */ }
  fs.rmSync(fwd('slots/jt-slots'), { recursive: true, force: true });
  r = await proof();
  assert.strictEqual(r.rc, 0, r.out); assert.deepStrictEqual(copies(), [], r.out);
  intact(before);

  // A second run on the same head takes what the first one saw.
  fs.mkdirSync(fwd('kept'));
  await proof('', {}, '--cache', fwd('kept'));
  r = await proof('', {}, '--cache', fwd('kept'));
  assert.strictEqual(r.rc, 0, r.out); assert.deepStrictEqual(r.ran, []); assert.match(r.out, /^red-proof: PASS: .*kept from an earlier call on this head/m);

  // E14 and R4 in slipway check (check-receipt.sh): block is the default; the project file sets warn or off.
  const check = async (mode, ...args) => {
    write('repo/.claude/team-setup.env', mode ? `TEAM_RED_PROOF="${mode}"\n` : '# none\n');
    write('body', '');
    return done(start({}, ['bash', fwd('gate/check-receipt.sh'), '--dry-run'], args));
  };
  branch('receipt', { 'tests/new.test.js': "test('proves nothing', () => {});\n", '.claude/team-setup.env': '\n' });
  git('update-index', '--assume-unchanged', '.claude/team-setup.env');
  r = await check('', '--quick', '5');
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.out, /^Quick checks: FAIL /m); assert.match(r.out, /^- FAIL \(exit 1\): red proof: /m); assert.match(r.out, /^  - RED-PROOF tests\/new\.test\.js > proves nothing:/m);
  r = await check('', '5', 'echo ran');
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.out, /^Check: FAIL /m, 'the full check of slipway land'); assert.match(r.out, /RED-PROOF tests\/new\.test\.js > proves nothing/);
  r = await check('warn', '--quick', '5');
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^- WARN \(exit 1\): red proof: /m); assert.match(r.out, /RED-PROOF tests\/new\.test\.js/);
  r = await check('off', '--quick', '5');
  assert.strictEqual(r.rc, 0, r.out); assert.doesNotMatch(r.out, /red.proof/i); assert.deepStrictEqual(r.ran, []);
  r = await check('nonsense', '--quick', '5');
  assert.strictEqual(r.rc, 1, r.out, 'an unknown value is not off');
  git('update-index', '--no-assume-unchanged', '.claude/team-setup.env');

  console.log('red-proof selftest: PASS');
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* a killed run may still hold a file */ }
} })().catch((e) => { console.error(e); process.exit(1); });
