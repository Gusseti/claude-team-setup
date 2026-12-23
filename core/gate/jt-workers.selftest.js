// Self-check for the worker count of jt.sh: node jt-workers.selftest.js. Slipway decides it; a caller's number only lowers
// what it grants. Only the two parts that read the count run, so nothing enters the queue.
const assert = require('assert');
const fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');

const text = fs.readFileSync(path.join(__dirname, 'jt.sh'), 'utf8');
const part = (from, to) => { const a = text.indexOf(from), b = text.indexOf(to, a); assert.ok(a > 0 && b > a, from); return text.slice(a, b); };
const asked = part('_jt_own_workers() {', '# Slipway 1.0 job facts') + part('  _jt_own_workers "$@"; TD_MAX', '  # Without a number of the caller');
const used = part('_jt_wcaller=""', "# learn R196: with the caller's own flag");
const run = (args, env) => spawnSync('bash', ['-c', `${asked}${used}echo "asks [$TD_MAX_WORKERS] jest $*"`, 'jt', ...args], {
  encoding: 'utf8', env: { ...process.env, GATE_EXCL_HELD: '', TD_TICKET: '7', TD_WORKERS: '3', JT_WORKERS: '3', ...env },
}).stdout.trim();

for (const [args, want] of [
  [['a.test.ts'], 'asks [] jest --maxWorkers=3 a.test.ts'],
  [['--maxWorkers=30', 'a.test.ts'], 'asks [30] jest --maxWorkers=3 a.test.ts'],
  [['a.test.ts', '--maxWorkers', '30'], 'asks [30] jest --maxWorkers=3 a.test.ts'],
  [['-w', '30', 'a.test.ts'], 'asks [30] jest --maxWorkers=3 a.test.ts'],
  [['--maxWorkers=2', 'a.test.ts'], 'asks [2] jest --maxWorkers=2 a.test.ts'],
  [['-w', '1%', 'a.test.ts'], 'asks [1] jest -w 1% a.test.ts'],
  [['--maxWorkers=nonsense', 'a.test.ts'], 'asks [nonsense] jest --maxWorkers=3 a.test.ts'],
  [['--runInBand', 'a.test.ts'], 'asks [1] jest --runInBand a.test.ts'],
]) assert.strictEqual(run(args), want);
assert.match(run(['--maxWorkers=100%', 'a.test.ts'], { TD_WORKERS: '1' }), /^asks \[\d+\] jest --maxWorkers=1 a/);
assert.strictEqual(run(['--maxWorkers=9', 'a.test.ts'], { GATE_EXCL_HELD: '1' }), 'asks [9] jest --maxWorkers=9 a.test.ts', 'a gate divides its own workers');
console.log('jt-workers selftest: ok');
