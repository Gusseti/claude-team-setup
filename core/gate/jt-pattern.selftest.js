// Self-check for the pattern guard and the summary lines of jt.sh: node jt-pattern.selftest.js. Only those parts run, so nothing
// enters the queue.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const text = fs.readFileSync(path.join(__dirname, 'jt.sh'), 'utf8');
const guard = text.slice(text.indexOf('# A pattern is a case-insensitive regex'), text.indexOf('# Machine-wide queue'));
assert.ok(guard.includes('nocasematch'), 'the guard is found');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jtp-'));
const cwd = path.join(root, 'b1107-writeoff', 'tests');
fs.mkdirSync(cwd, { recursive: true });
const run = (patterns, env = {}) => spawnSync('bash', ['-c', guard + '\necho went on'], {
  cwd, encoding: 'utf8', env: { ...process.env, JT_ALLOW_ALL: '', GATE_EXCL_HELD: '', JT_PATTERNS: patterns.map((p) => p + '\n').join(''), ...env },
});
try {
  for (const bad of [['writeOff.test'], ['5477', 'writeoff'], ['tests/']]) {
    const r = run(bad);
    assert.strictEqual(r.status, 2, bad.join(' ')); assert.match(r.stderr, /would run every test file/);
  }
  for (const good of [[], ['page-level/writeOff.test.tsx'], ['tests/meta/'], ['5477', 'a[b'], ['CorrectQuantityModal']]) {
    const r = run(good);
    assert.strictEqual(r.status, 0, good.join(' ') + r.stderr); assert.strictEqual(r.stdout, 'went on\n');
  }
  assert.strictEqual(run(['writeoff'], { JT_ALLOW_ALL: '1' }).status, 0, 'a whole run on purpose');
  // The summary: what it says about a file that did not run, and about one that ran nothing.
  const part = (from) => text.slice(text.indexOf("node -e '", text.indexOf(from)) + 9).split("'")[0];
  const json = path.join(root, 'result.json');
  const say = (from, results, env = {}) => {
    fs.writeFileSync(json, JSON.stringify({ numFailedTests: 0, numPendingTests: 2, numPassedTests: 1, numTotalTests: 3, numPassedTestSuites: 2, numTotalTestSuites: 2, testResults: results }));
    const r = spawnSync(process.execPath, ['-e', part(from)], { cwd, encoding: 'utf8', env: { ...process.env, JT_JSON: json, JT_PROVEN_OUT: '', ...env } });
    assert.strictEqual(r.stderr, ''); return r.stdout;
  };
  const file = (name, ...states) => ({ name: path.join(cwd, name), status: 'passed', assertionResults: states.map((status) => ({ status })) });
  fs.writeFileSync(path.join(cwd, 'wide-a.test.ts'), '');
  const unmatched = (results, patterns) => say('UNMATCHED=""', results, { JT_PATTERNS: patterns });
  assert.match(unmatched([file('b.test.ts', 'passed')], 'wide-a.test.ts\nb.test.ts\nnone.test.ts\n'), /^jt: the pattern "wide-a\.test\.ts" [^\n]*the jest config leaves it out[^\n]*\njt: the pattern "none\.test\.ts" matched no test file, so the run counts as failed\n$/);
  assert.match(unmatched([], 'wide-a.test.ts\nnone.test.ts\n'), /^jt: the pattern "wide-a\.test\.ts" [^\n]*\n$/, 'with no file at all jest itself speaks, but not of a file that is there');
  const totals = [file('b.test.ts', 'passed', 'pending'), file('off.test.ts', 'pending', 'todo'), file('red.test.ts')];
  assert.match(say("JT_JSON=\"$JSONP\" node -e '\nconst fs = require(\"fs\"), path", totals), /^Tests: .* 3 total \(all skipped in off\.test\.ts\)$/m);
  assert.match(say("JT_JSON=\"$JSONP\" node -e '\nconst fs = require(\"fs\"), path", totals.slice(0, 1)), /^Tests: .* 3 total$/m);
  console.log('jt-pattern selftest: ok');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
