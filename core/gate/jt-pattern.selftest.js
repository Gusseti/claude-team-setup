// Self-check for the pattern guard of jt.sh: node jt-pattern.selftest.js. Only the guard runs, so nothing enters the queue.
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
  console.log('jt-pattern selftest: ok');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
