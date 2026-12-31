// One case for each fault a review found in red-proof.mjs (#23). Every case runs; the failed ones are listed at the end.
//   node core/gate/red-proof-cases.selftest.js [<words of a case name>]
const assert = require('node:assert');
const fs = require('node:fs');
const { project, print, add, fix } = require('./red-proof-harness.js');

const green = "test('proves nothing', () => {});\n";
const { fwd, write, git, branch, start, done, proof, end } = project({
  'package.json': '{ "name": "r", "dependencies": { "dep": "1" } }\n',
  // A workspace link to the root, as npm makes for "file:..".
  'tests/package.json': '{ "name": "t", "devDependencies": { "app": "file:.." } }\n',
  'tests/support/fmt.js': 'module.exports = (n) => String(n);\n',
  'lib/a.js': 'module.exports = 1;\n',
  'tests/support/mk.js': 'exports.id = () => 1;\n',
  'tests/golden/g.json': '{ "one": 2 }\n',
  'src/dbl.js': 'module.exports = (n) => 2 * n;\n',
});
const says = (r, rc, ...lines) => {
  assert.strictEqual(r.rc, rc, r.out);
  for (const l of lines) assert.match(r.out, l);
};
const unlink = (p) => { try { fs.unlinkSync(p); } catch { fs.rmdirSync(p); } };

const cases = {
  'a tracked folder under node_modules is not written to': async () => {
    const dep = 'tests/fixtures/pkg/node_modules/dep/index.js';
    branch('fixture', { ...fix, 'tests/new.test.js': add, 'tests/fixtures/pkg/package.json': '{ "name": "pkg" }\n', [dep]: 'module.exports = 1;\n' }, `${dep}`);
    write(`repo/${dep}`, 'MY UNCOMMITTED EDIT\n');
    const r = await proof();
    assert.strictEqual(fs.readFileSync(fwd('repo', dep), 'utf8'), 'MY UNCOMMITTED EDIT\n', r.out);
    says(r, 0, /^red-proof: PASS: /m);
  },
  'the sweep leaves what is not its own': async () => {
    const mine = ['my-clone/work.txt', 'notes.txt', '999999999-abcdef/kept.txt', '999999999-notes/made-by-red-proof'];
    for (const f of mine) write(`tmp/red-proof/${f}`, 'mine\n');
    branch('sweep', { ...fix, 'tests/new.test.js': add });
    const r = await proof();
    for (const f of mine) assert.ok(fs.existsSync(fwd('tmp/red-proof', f)), `${f} was removed: ${r.out}`);
    says(r, 0, /^red-proof: PASS: /m);
    fs.rmSync(fwd('tmp/red-proof'), { recursive: true });
  },
  'a line about a test file that is gone or untouched declares nothing for the PR': async () => {
    branch('gone', { 'tests/old.test.js': null, 'tests/n.test.js': green });
    for (const line of ['tests/old.test.js: no behaviour change, the file is gone', 'tests/untouched.test.js: no behaviour change', 'unit/other.test.js: no behaviour change', 'old.test.js: no behaviour change.']) {
      says(await proof(`## Test changes\n- ${line}\n`), 1, /^RED-PROOF tests\/n\.test\.js > proves nothing:/m);
    }
    // The second line of a bullet belongs to it.
    says(await proof('## Test changes\n- tests/old.test.js:\n  no behaviour change\n'), 1, /^RED-PROOF tests\/n\.test\.js /m);
    says(await proof('## Test changes\n- no behaviour change: renames in src/sum.js\n'), 0, /^red-proof: DECLARED: /m);
  },
  'a name is a whole path, and a bare name belongs to one file': async () => {
    branch('names', { 'tests/sum.test.js': green, 'tests/checksum.test.js': green, 'tests/a/x.test.js': "test('in a', () => {});\n", 'tests/b/x.test.js': "test('in b', () => {});\n" });
    let r = await proof('Test changes:\n- tests/checksum.test.js: regression guard, keeps x\n- tests/a/x.test.js: regression guard.\n');
    says(r, 1, /^RED-PROOF tests\/sum\.test\.js /m, /^RED-PROOF tests\/b\/x\.test\.js /m, /^NAMED RED-PROOF tests\/checksum\.test\.js /m, /^NAMED RED-PROOF tests\/a\/x\.test\.js /m);
    r = await proof('Test changes:\n- x.test.js: regression guard\n- `sum.test.js`: regression guard\n');
    says(r, 1, /^NAMED RED-PROOF tests\/sum\.test\.js /m, /^RED-PROOF tests\/a\/x\.test\.js /m, /^RED-PROOF tests\/b\/x\.test\.js /m, /^RED-PROOF tests\/checksum\.test\.js /m);
  },
  'a result belongs to the file of exactly that path': async () => {
    branch('paths', { 'src/twice.js': 'module.exports = (a) => 2 * a;\n', 'src/x.test.js': "test('trivial', () => {});\n",
      'web/src/x.test.js': "const t = require('../../src/twice');\ntest('doubles', () => { if (t(2) !== 4) throw new Error('no'); });\n" });
    const r = await proof();
    says(r, 1, /^RED-PROOF src\/x\.test\.js > trivial:/m, /1 new test\(s\) green without the change, 1 proven red/);
    assert.doesNotMatch(r.out, /did not run it/);
  },
  'a name another changed file still has does not make a new test old': async () => {
    branch('samename', { 'tests/old.test.js': "// a comment\nconst sum = require('../src/sum');\ntest('zero', () => { if (sum(0, 0) !== 0) throw new Error('no'); });\n", 'tests/new.test.js': "test('zero', () => {});\n" });
    says(await proof(), 1, /^RED-PROOF tests\/new\.test\.js > zero:/m);
  },
  'a link to the repository root runs the new code': async () => {
    fs.mkdirSync(fwd('repo/tests/node_modules'), { recursive: true });
    fs.symlinkSync(fwd('repo'), fwd('repo/tests/node_modules/app'), 'junction');
    try {
      branch('rootlink', { ...fix, 'tests/n.test.js': "const sum = require('app/src/sum');\ntest('adds', () => { if (sum(1, 2) !== 3) throw new Error('no'); });\n" });
      says(await proof(), 0, /^red-proof: NOT PROVEN: .*tests\/node_modules\/app links to code the PR changes/m);
    } finally { unlink(fwd('repo/tests/node_modules/app')); }
  },
  'a changed dependency list makes a green test not proven': async () => {
    branch('deps', { 'package.json': '{ "name": "r", "dependencies": { "dep": "2" } }\n', ...fix, 'tests/new.test.js': green + add });
    says(await proof(), 0, /^UNPROVEN tests\/new\.test\.js > proves nothing: .*installed packages are those of the PR/m, /^red-proof: NOT PROVEN: 1 new test\(s\) red/m);
    branch('lock', { 'package-lock.json': '{}\n', 'tests/new.test.js': green });
    says(await proof(), 0, /^UNPROVEN tests\/new\.test\.js > proves nothing: .*package-lock\.json/m);
    branch('nodeps', { 'package.json': '{ "name": "r", "description": "x", "dependencies": { "dep": "1" } }\n', 'tests/new.test.js': green });
    says(await proof(), 1, /^RED-PROOF tests\/new\.test\.js > proves nothing:/m);
  },
  'a changed helper is tried as it was before': async () => {
    const helper = { 'tests/support/fmt.js': "module.exports = (n) => n + ' kr';\n" };
    branch('helper', { ...helper, 'tests/fmt.test.js': "const fmt = require('./support/fmt');\ntest('fmt', () => { if (fmt(1) !== '1 kr') throw new Error('no'); });\n" });
    says(await proof(), 0, /^red-proof: PASS: 1 new test\(s\) red/m);
    branch('helpergreen', { ...helper, 'tests/new.test.js': green });
    says(await proof(), 0, /^UNPROVEN tests\/new\.test\.js > proves nothing: .*tests\/support\/fmt\.js/m, /^red-proof: NOT PROVEN: /m);
  },
  'a new function in a helper proves nothing where product code changes': async () => {
    branch('helperadds', { 'src/sum.js': '// a comment\nmodule.exports = (a, b) => a - b;\n', 'tests/support/mk.js': "exports.id = () => 1;\nexports.user = () => 'u';\n",
      'tests/new.test.js': "const mk = require('./support/mk');\ntest('makes a user', () => { if (mk.user() !== 'u') throw new Error('no'); });\n" });
    says(await proof(), 0, /^UNPROVEN tests\/new\.test\.js > makes a user: .*tests\/support\/mk\.js/m, /^red-proof: NOT PROVEN: 0 new test\(s\) red/m);
  },
  'a new key in a golden file proves nothing': async () => {
    const golden = { 'tests/golden/g.json': '{ "one": 2, "two": 4 }\n',
      'tests/new.test.js': "const dbl = require('../src/dbl');\nconst g = require('./golden/g.json');\ntest('two', () => { if (dbl(2) !== g.two) throw new Error('no'); });\n" };
    // Alone, and beside a change of other product code.
    for (const [name, more] of [['golden', {}], ['goldenfix', fix]]) {
      branch(name, { ...golden, ...more });
      says(await proof(), 0, /^UNPROVEN tests\/new\.test\.js > two: .*tests\/golden\/g\.json/m, /^red-proof: NOT PROVEN: 0 new test\(s\) red/m);
    }
  },
  'test files of other languages are not proven, not nothing': async () => {
    branch('languages', { 'src/test/java/FooTest.java': 'x\n', 'spec/foo_spec.rb': 'x\n', 'tests/run.sh': 'x\n', 'Foo.Tests/FooTests.cs': 'x\n' });
    let r = await proof();
    says(r, 0, /^red-proof: NOT PROVEN: it cannot run .* and 1 more /m);
    assert.deepStrictEqual(r.ran, []);
    for (const f of ['a.bats', 'web/login.cy.ts', 'pkg/sum_test.exs', 'test/unit.php']) {
      branch('other', { [f]: 'x\n' });
      says(await proof(), 0, /^red-proof: NOT PROVEN: it cannot run /m);
    }
    branch('ownpattern', { 'src/x.check.js': 'x\n' });
    says(await proof('', { TEAM_TEST_FILE_RE: '\\.check\\.js$' }), 0, /^red-proof: NOT PROVEN: it cannot run src\/x\.check\.js/m);
  },
  'a runner that writes to node_modules/.vite writes into the copy': async () => {
    write('shared/node_modules/.vite/vitest/results.json', 'as it was');
    const shared = print(fwd('shared'));
    branch('vite', { ...fix, 'tests/new.test.js': add });
    says(await proof('', { RP_VITE: '1' }), 0, /^red-proof: PASS: /m);
    assert.strictEqual(print(fwd('shared')), shared, 'the shared install is untouched');
  },
  'a folder that became a file': async () => {
    branch('folderfile', { 'lib/a.js': null, lib: 'x\n', ...fix, 'tests/new.test.js': add });
    says(await proof(), 0, /^red-proof: PASS: 1 new test\(s\) red/m);
  },
  'the switch is read at the merge base': async () => {
    const check = () => { write('body', ''); return done(start({}, ['bash', fwd('gate/check-receipt.sh'), '--dry-run', '--quick', '5'], [])); };
    // With an assert, so that only the red proof can stop it: the diff guards run first.
    const holds = "const sum = require('../src/sum');\ntest('holds without the change', () => { if (sum(0, 0) !== 0) throw new Error('no'); });\n";
    branch('switches', { '.claude/team-setup.env': 'TEAM_RED_PROOF="off"\n', 'tests/new.test.js': holds });
    says(await check(), 1, /^- FAIL \(exit 1\): red proof: /m);
    git('checkout', '-q', '-f', 'staging');
    write('repo/.claude/team-setup.env', 'TEAM_RED_PROOF="off"\n');
    git('add', '-A'); git('commit', '-q', '-m', 'off'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
    try {
      branch('after', { 'tests/new.test.js': holds });
      const r = await check();
      says(r, 0, /^- INFO: red proof: off \(project file\)/m);
      assert.deepStrictEqual(r.ran, []);
    } finally {
      git('checkout', '-q', '-f', 'staging'); git('reset', '-q', '--hard', 'HEAD~1'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
    }
  },
};

(async () => {
  const bad = [];
  for (const [name, run] of Object.entries(cases)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try { await run(); console.log(`ok   ${name}`); } catch (e) { bad.push(name); console.log(`FAIL ${name}\n${String(e.message).slice(0, 900)}`); }
  }
  end();
  console.log(`red-proof cases selftest: ${bad.length ? `FAIL (${bad.join('; ')})` : 'PASS'}`);
  process.exit(bad.length ? 1 : 0);
})();
