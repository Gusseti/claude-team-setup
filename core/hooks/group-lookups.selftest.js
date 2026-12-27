const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const { isLook, streak, due } = require('./group-lookups.js');
const a = (id, name, input) => JSON.stringify({ type: 'assistant', message: { id, content: [{ type: 'tool_use', name, input }] } });
const b = (command) => ['Bash', { command }];
assert(isLook(...b('cd /x && grep -n "a;b" f | head'))); assert(isLook('Read', {}));
assert(!isLook(...b('grep a f; grep b f'))); assert(!isLook(...b('bash jt.sh x'))); assert(!isLook('Edit', {}));
assert.strictEqual(streak([a('1', 'Read'), a('2', ...b('cat f'))]), 2);
assert.strictEqual(streak([a('1', 'Read'), a('2', 'Read'), a('2', 'Grep')]), 0); // two calls in one answer
assert.strictEqual(streak([a('1', 'Read'), a('2', 'Edit'), a('3', 'Read')]), 1);
assert.strictEqual(streak([a('1', 'Read'), '{"type":"user","message":{"content":"next"}}', a('2', 'Read')]), 1);
assert.strictEqual(streak([a('1', 'Read'), a('2', 'Read'), a('3', 'Read').replace('"tool_use"', '"tool_use","id":"me"')], 'me'), 2); // the call itself, before it runs
assert(due(2) && !due(1) && !due(3) && !due(4) && due(5));
// the real hook: the main transcript, a subagent's own transcript, and no transcript at all (fails open, silent)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-'));
try {
  const t = path.join(dir, 's.jsonl'); const two = [a('1', 'Read'), a('2', 'Read')].join('\n') + '\n';
  const run = (p) => spawnSync(process.execPath, [path.join(__dirname, 'group-lookups.js')], { input: JSON.stringify({ tool_name: 'Read', tool_input: {}, transcript_path: t, ...p }), encoding: 'utf8' });
  let r = run(); assert.strictEqual(r.status, 0); assert.strictEqual(r.stdout, '');
  fs.writeFileSync(t, two); r = run(); assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /go together now/);
  assert.strictEqual(JSON.parse(run({ hook_event_name: 'PreToolUse', tool_use_id: 'me' }).stdout).hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.strictEqual(run({ agent_id: 'x' }).stdout, '');
  fs.mkdirSync(path.join(dir, 's', 'subagents'), { recursive: true }); fs.writeFileSync(path.join(dir, 's', 'subagents', 'agent-x.jsonl'), two);
  assert.notStrictEqual(run({ agent_id: 'x' }).stdout, '');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('group-lookups self-check ok');
