// Self-check for batch-size-guard.js: node batch-size-guard.selftest.js
const assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const path = require('path');
const { judgeLaunch } = require('./batch-size-guard');

assert.ok(judgeLaunch('Batch B940 N: #12', '/orchestrate Master batch B940'));
assert.ok(judgeLaunch('Batch B940 N: #12 and #12 again', 'x'));
assert.ok(judgeLaunch('Sweep S50: #1 #2', 'x'));
assert.strictEqual(judgeLaunch('Batch B940 N: #12 #13', 'x'), '');
assert.strictEqual(judgeLaunch('Batch B940 C: #12', 'x\nALONE: risk: migration\ny'), '');
assert.ok(judgeLaunch('Batch B940 C: #12', 'x\nALONE:\n'));
assert.strictEqual(judgeLaunch('Master Thread', 'x'), '');
assert.strictEqual(judgeLaunch('Batch notes', 'x'), '');

const hook = path.join(__dirname, 'batch-size-guard.js');
const run = (title, message) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: 'mcp__t3-code__t3_thread_launch', tool_input: { title, message } }), encoding: 'utf8' });
const no = run('Batch B940 N: #12', 'x');
assert.strictEqual(no.status, 2);
assert.match(no.stderr, /^batch-size-guard: .*ALONE: <reason>/);
assert.strictEqual(run('Batch B940 N: #12 #13', 'x').status, 0);
assert.strictEqual(execFileSync(process.execPath, [hook], { input: 'not json', encoding: 'utf8' }), '');
console.log('batch-size-guard selftest: ok');
