// red-proof.mjs on the throwaway project of red-proof-harness.js. red-proof-cases.selftest.js has the faults a review found.
const assert = require('node:assert');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { project, print, add, fix } = require('./red-proof-harness.js');

const { fwd, write, env, git, branch, start, done, proof, copies, end } = project();

(async () => { try {
  const shared = print(fwd('shared'));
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
  r = await proof('Test changes are listed below.\n\n## Test changes\n- tests/new.test.js: regression guard, the total stays\n');
  assert.strictEqual(r.rc, 0, r.out, 'a sentence that starts with the words is not the section, as diff-guard.mjs reads it');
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
  assert.ok(fs.lstatSync(fwd('tmp/red-proof', left, 'copy/node_modules/jest')).isSymbolicLink(), 'with its link to the shared install');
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

  // E14 and R4 in slipway check (check-receipt.sh): block is the default; the project file at the merge base sets warn or off.
  const check = async (mode, ...args) => {
    git('checkout', '-q', '-f', 'staging');
    write('repo/.claude/team-setup.env', mode ? `TEAM_RED_PROOF="${mode}"\n` : '# none\n');
    git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', `mode ${mode}`); git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
    // With an assert, so that only the red proof can stop it: the diff guards run first.
    branch('receipt', { 'tests/new.test.js': "const sum = require('../src/sum');\ntest('proves nothing', () => { if (sum(0, 0) !== 0) throw new Error('no'); });\n" });
    write('body', '');
    return done(start({}, ['bash', fwd('gate/check-receipt.sh'), '--dry-run'], args));
  };
  r = await check('', '--quick', '5');
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.out, /^Quick checks: FAIL /m); assert.match(r.out, /^- FAIL \(exit 1\): red proof: /m); assert.match(r.out, /^  - RED-PROOF tests\/new\.test\.js > proves nothing:/m);
  r = await check('', '5', 'echo ran');
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.out, /^Check: FAIL /m, 'the full check of slipway land'); assert.match(r.out, /RED-PROOF tests\/new\.test\.js > proves nothing/);
  r = await check('warn', '--quick', '5');
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /^- WARN \(exit 1\): red proof: /m); assert.match(r.out, /RED-PROOF tests\/new\.test\.js/);
  r = await check('off', '--quick', '5');
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /INFO: red proof: off \(project file\)/); assert.deepStrictEqual(r.ran, []);
  r = await check('nonsense', '--quick', '5');
  assert.strictEqual(r.rc, 1, r.out, 'an unknown value is not off');

  console.log('red-proof selftest: PASS');
} finally {
  end();
} })().catch((e) => { console.error(e); process.exit(1); });
