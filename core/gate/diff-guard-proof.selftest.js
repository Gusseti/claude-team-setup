const assert = require('node:assert');
const { run } = require('./diff-guard-fixture.js');

const lines = (...l) => `${l.join('\n')}\n`;
const old = lines('it(\'old one without a proof\', () => {', '  start();', '});', 'it(\'old constant\', () => {', '  expect(1).toBe(1);', '});');

run('diff-guard-proof.selftest', { 'tests/a.test.ts': old }, ({ pr, red, green }) => {
  pr({
    'tests/b.test.ts': lines(
      'it(\'constants\', () => {',
      '  expect(true).toBe(true);',
      '  expect(\'a\').toEqual("a");',
      '  expect(row.id).toBe(row.id);',
      '  expect(1).toBeTruthy();',
      '  expect(null).not.toBeDefined;',
      '  assert(true);',
      '  assert.strictEqual(2, 2);',
      '  expect(2)',
      '    .not.toBe(3);',
      '});',
      'it(\'no assert\', async () => {',
      '  await save({ note: \'expect(x).toBe(1)\' });',
      '});',
      'test.each([1, 2])(\'no assert %s\', (n) => { run(n); });',
      'it.only(\'only\', () => { expect(run()).toBe(1); });',
      'it.skip(\'skipped\', () => { expect(run()).toBe(1); });',
    ),
  });
  const out = red([
    /^ASSERT-NONE tests\/b\.test\.ts:12: a test without any assert$/m, /^ASSERT-NONE tests\/b\.test\.ts:15:/m,
    /^TEST-SKIP tests\/b\.test\.ts:16: added it\.only$/m, /^TEST-SKIP tests\/b\.test\.ts:17: added it\.skip$/m,
  ]);
  for (const line of [2, 3, 4, 5, 7, 8, 9]) assert.match(out, new RegExp(`^ASSERT-CONSTANT tests/b\\.test\\.ts:${line}: an assert that is true whatever the code does$`, 'm'), `line ${line}`);
  assert.strictEqual(out.match(/^ASSERT-/gm).length, 9, out);

  pr({
    'tests/support/harness.ts': lines('export async function says(text) { await screen.findByText(text); }', 'export const open = () => 1;'),
    'tests/c.test.ts': lines('import { says, open } from \'./support/harness\';', 'it(\'imported helper\', async () => { await says(\'x\'); });', 'it(\'fails by throwing\', () => { if (bad()) throw new Error(\'bad\'); });'),
    'tests/b.test.ts': lines(
      'const same = (a) => { expect(a).toEqual({}); };',
      'async function twice(a) { await same(a); }',
      'it(\'through helpers\', async () => { await twice(load()); });',
      'it(\'real\', () => {',
      '  expect(load()).toBe(load());',
      '  expect(a).toBe(b);',
      '  expect(false).toBe(true);',
      '  expect({}).toBe({});',
      '});',
      'it(\'finds it\', () => { screen.getByText(\'x\'); });',
      'it(\'http\', () => request(app).get(\'/\').expect(200));',
      'it.todo(\'later\');',
      'test.describe(\'group\', () => {});',
      'const ok = /it(\'x\', () => {})/.test(name);',
    ),
  });
  assert.doesNotMatch(green(), /^ASSERT-/m);

  pr({
    'tests/support/harness.ts': 'export const open = () => 1;\n',
    'tests/c.test.ts': lines('import { open } from \'./support/harness\';', 'it(\'opens\', () => { open(); });'),
  });
  red([/^ASSERT-NONE tests\/c\.test\.ts:2:/m]);

  pr({ 'tests/a.test.ts': lines('const more = 1;') + old.replace('start();', 'start(2);') });
  green();
  pr({ 'tests/a.test.ts': old.replace('old one without a proof', 'old one, renamed') });
  green();
});
