// Self-check of checks.mjs: node checks.selftest.js
const assert = require('assert');
import('./checks.mjs').then(({ parse, plan, plain, faults }) => {
  const list = parse(JSON.stringify({
    checks: [
      { name: 'guards', quick: true, cmd: 'cd tests && bash ~/.claude/gate/jt.sh tests/meta/', covers: 'cd tests && bash \\S*jt\\.sh (tests/)?meta/?' },
      { name: 'client types', quick: true, when: ['^client/'], cmd: 'cd client && npm run typecheck' },
      { name: 'browser', when: ['^(client|admin)/'], cmd: 'cd client && node b.mjs' },
    ],
    repair: { 'max-lines': 'split the file' },
  }));
  const typed = ['cd tests && bash ~/.claude/gate/jt.sh meta/', 'cd client && bash ~/.claude/gate/heavy.sh npm run typecheck', 'cd tests && bash ~/.claude/gate/jt.sh meta/ other/', 'cd client && npm run typecheck && node x'];
  const names = (p) => p.need.map((c) => c.name);
  const client = plan(list, ['client/src/a.ts'], typed);
  assert.deepStrictEqual(names(client), ['guards', 'client types', 'browser']);
  assert.deepStrictEqual(client.drop, [[0, 'guards'], [1, 'client types']]);
  // A check the diff does not need drops nothing: the caller typed it for a reason.
  const docs = plan(list, ['docs/a.md'], typed);
  assert.deepStrictEqual([names(docs), docs.drop], [['guards'], [[0, 'guards']]]);
  assert.strictEqual(plain('cd a && bash /c/x/heavy.sh  npm test'), 'cd a && npm test');
  assert.strictEqual(plain('bash /c/x/heavy.sh --gpu npm test'), 'npm test');
  assert.throws(() => parse('{"checks":[{"name":"a"}]}'));

  const message = 'Error: expect(received).toEqual(expected)\n\n- Expected  - 1\n+ Received  + 3\n\n- Object {}\n+ Object {\n+   "client/src/big.ts": 812,\n+ }\n\n  70 |  x\n    at Object.<anonymous> (a.ts:1:1)';
  const result = { testResults: [
    { name: 'D:\\w\\tests\\meta\\max-lines-ratchet.test.ts', status: 'failed', message: '', assertionResults: [{ status: 'failed', fullName: 'no file is over', failureMessages: [message] }, { status: 'passed' }] },
    { name: 'D:\\w\\tests\\meta\\b.test.ts', status: 'failed', message: 'Test suite failed to run\n\n  Cannot find module x', assertionResults: [] },
  ] };
  assert.deepStrictEqual(faults('', list, [result]), ['tests/meta/max-lines-ratchet.test.ts: no file is over', '  Object {', '  "client/src/big.ts": 812,', 'tests/meta/b.test.ts', '  Test suite failed to run', '  Cannot find module x', 'repair: split the file']);
  assert.deepStrictEqual(faults('queue: waiting\n\x1b[31ma.ts(1,2): error TS1\x1b[0m\n', null), ['a.ts(1,2): error TS1']);
  // Lint output: the errors with the file they stand under, not the last lines.
  assert.deepStrictEqual(faults(`src/a.tsx\n  12:5  error  no unused  x\n  13:1  warning  y  z\n${'\u2716 1 problem\n'}`, null), ['src/a.tsx', '  12:5  error  no unused  x', '\u2716 1 problem']);
  assert.deepStrictEqual(faults('one\ntwo\n', null), ['one', 'two']);
  console.log('checks selftest: PASS');
}).catch((e) => { console.error(e); process.exit(1); });
