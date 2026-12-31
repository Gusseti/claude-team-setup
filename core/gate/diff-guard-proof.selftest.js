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

  const at = (kind, file, line) => new RegExp(`^${kind} ${file.replace(/\./g, '\\.')}:${line}:`, 'm');
  const each = (kind, file, out, cases) => cases.forEach((c, i) => assert.match(out, at(kind, file, i + 1), c));

  const skips = [
    'test.concurrent.only(\'a\', () => { expect(run()).toBe(1); });',
    'it.concurrent.skip(\'a\', () => { expect(run()).toBe(1); });',
    'test.describe.serial.only(\'a\', () => {});',
    'context.skip(\'a\', () => {});',
    'suite.only(\'a\', () => {});',
    'test(\'a\', { only: true }, () => { assert.ok(run()); });',
    'test(\'a\', { timeout: 5, skip: true }, () => { assert.ok(run()); });',
    'describe(\'a\', { skip: \'not on this system\' }, () => {});',
  ];
  pr({ 'tests/s.test.js': lines(...skips, 'it', '  .only(\'a\', () => { expect(run()).toBe(1); });') });
  const skipped = red([at('TEST-SKIP', 'tests/s.test.js', 10)]);
  each('TEST-SKIP', 'tests/s.test.js', skipped, skips);
  pr({ 'tests/s.test.js': lines(
    'it(\'it.only and test.skip( stay in a title\', () => { expect(run()).toBe(\'describe.only\'); });',
    'test(\'a\', { skip: false }, () => { const page = { skip: 10, only: true }; assert.ok(run(page)); });',
    'test(\'b\', () => ({ skip: 1 }) && expect(run()).toBe(1));',
    'it.skipIf(process.env.CI)(\'c\', () => { expect(run()).toBe(1); });',
  ) });
  assert.doesNotMatch(green(), /^TEST-SKIP/m);

  const hollow = [
    'it(\'checks the stock\', async () => { await checkStock(1); });',
    'it(\'a\', () => { verifyToken(\'a\'); });',
    'it(\'a\', () => { checkout(cart); });',
    'it(\'a\', () => { checkbox.click(); });',
    'it(\'a\', () => { expect(run()); });',
    'it(\'a\', () => { expect.assertions(0); run(); });',
    'test.each<[string, number]>([[\'a\', 1]])(\'%s\', (a, b) => { run(a, b); });',
    'it.each<Array<(n: number) => void>>([])(\'%s\', (a) => { a(1); });',
    'it(\'a\', () => { checkStock(1); });',
  ];
  pr({ 'src/stock.ts': 'export const checkStock = (n) => n;\n', 'tests/h.test.ts': lines(...hollow.slice(0, 8)), 'tests/i.test.ts': lines('import { checkStock } from \'../src/stock\';', hollow[8]) });
  const empty = red([at('ASSERT-NONE', 'tests/i.test.ts', 2)]);
  each('ASSERT-NONE', 'tests/h.test.ts', empty, hollow.slice(0, 8));

  pr({
    'tests/support/cjs.js': lines('module.exports = {', '  runCase(a) { expect(a).toBe(1); },', '};'),
    'tests/support/named.js': lines('exports.runOne = (a) => { expect(a).toBe(1); };'),
    'tests/support/whole.js': lines('module.exports = function (a) { expect(a).toBe(1); };'),
    'tests/support/def.ts': lines('export default function (a) { expect(a).toBe(1); }'),
    'tests/support/run.ts': lines('export const viaStar = (a) => { expect(a).toBe(1); };'),
    'tests/support/index.ts': lines('export * from \'./run\';', 'export { viaStar as renamed } from \'./run\';'),
    'tests/support/page.ts': lines('export class Page {', '  async verifyTotals(n: number): Promise<void> { expect(n).toBe(1); }', '}', 'export const steps = {', '  lands: async (a) => { expect(a).toBe(1); },', '};'),
    'tests/d.test.ts': lines(
      'import { strictEqual, deepStrictEqual, equal, ok as holds } from \'node:assert\';',
      'const { match } = require(\'node:assert/strict\');',
      'import { runCase } from \'./support/cjs\';',
      'import { runOne } from \'./support/named\';',
      'const whole = require(\'./support/whole\');',
      'import check from \'./support/def\';',
      'import { viaStar, renamed } from \'./support\';',
      'import { Page, steps } from \'./support/page\';',
      'import { run } from \'@/helpers/run\';',
      'import { LoginPage } from \'~/pages/login\';',
      'let login;',
      'beforeEach(() => { login = new LoginPage(); });',
      'const local = (a) => { strictEqual(a, 1); };',
      'it(\'a\', () => { strictEqual(one(), 1); });',
      'it(\'a\', () => { deepStrictEqual(one(), []); });',
      'it(\'a\', () => { equal(one(), 1); });',
      'it(\'a\', () => { holds(one()); });',
      'it(\'a\', () => { match(one(), /a/); });',
      'it(\'a\', () => { local(one()); });',
      'it(\'a\', () => { runCase(one()); });',
      'it(\'a\', () => { runOne(one()); });',
      'it(\'a\', () => { whole(one()); });',
      'it(\'a\', () => { check(one()); });',
      'it(\'a\', () => { viaStar(one()); });',
      'it(\'a\', () => { renamed(one()); });',
      'it(\'a\', async () => { await new Page().verifyTotals(1); });',
      'it(\'a\', async () => { await steps.lands(1); });',
      'it(\'a\', () => { run(one()); });',
      'it(\'a\', async () => { await login.submits(); });',
      'it(\'a\', async () => { const h = await import(\'./h\'); await h.go(); });',
      'it(\'a\', async () => { await cases[kind](); });',
      'it(\'a\', async () => { await RESULTS[kind]!(1); });',
      'it(\'a\', async ({ checkoutPage }) => { await checkoutPage.totals(); });',
      'it(\'a\', () => { const mock = build(); mock.verify(); });',
    ),
  });
  assert.doesNotMatch(green(), /^ASSERT-/m);

  pr({
    'tests/support/page.ts': lines('export class Page {', '  open() { return 1; }', '}'),
    'tests/e.test.ts': lines(
      'import { Page } from \'./support/page\';',
      'import { LIMITS } from \'@/limits\';',
      'it(\'a\', () => { new Page().open(); });',
      'it(\'a\', async ({ page }) => { await page.goto(\'/\'); });',
      'it(\'a\', () => { const seen = new Map(); seen.set(1, 2); });',
      'it(\'a\', () => { run(LIMITS.max, LIMITS < 2); });',
    ),
  });
  red([3, 4, 5, 6].map((line) => at('ASSERT-NONE', 'tests/e.test.ts', line)));
  const excused = green({ body: 'Test changes:\n- tests/e.test.ts: these only prove that nothing throws\n' });
  assert.strictEqual(excused.match(/^NAMED ASSERT-NONE/gm).length, 4, excused);

  const checked = [
    'it(\'creates\', async () => { await createOrder(1); });',
    'it(\'a\', () => { verifyToken(\'a\'); });',
    'it(\'a\', () => { guarded(1); });',
    'it(\'a\', () => { const s = new Set(); s.add(1); });',
    'it(\'a\', () => { lookup(repo); });',
    'it(\'a\', () => { totals(order); });',
  ];
  pr({
    'src/order.ts': lines(
      'export async function createOrder(x) { if (!x) throw new Error(\'no order\'); return x; }',
      'export function verifyToken(t) { if (!t) throw new Error(\'bad token\'); }',
      'function assertOwner(x) { if (!x) throw new Error(\'not yours\'); }',
      'export function guarded(x) { assertOwner(x); return x; }',
      'export class Cart { add(x) { if (!x) throw new Error(\'nothing\'); } }',
      'export const lookup = (repo) => repo.findById(1);',
      'export const totals = (order) => order.expected.reduce(sum, order.shouldCount());',
    ),
    'tests/o.test.ts': lines('import { createOrder, verifyToken, guarded, Cart, lookup, totals } from \'../src/order\';', ...checked),
  });
  const unproven = red([]);
  checked.forEach((c, i) => assert.match(unproven, at('ASSERT-NONE', 'tests/o.test.ts', i + 2), c));

  pr({
    'tests/support/rules.ts': lines(
      'import { assertSucceeds } from \'@firebase/rules-unit-testing\';',
      'export const canRead = (doc) => assertSucceeds(doc.get());',
    ),
    'tests/l.test.ts': lines(
      'import { canRead } from \'./support/rules\';',
      'const must = (a) => { if (!a) throw new Error(\'missing\'); };',
      'it(\'a\', async () => { await canRead(doc()); });',
      'it(\'a\', () => { must(load()); });',
      'it(\'a\', () => { const e = expect(load()); e.toBe(1); });',
      'it(\'a\', () => { let soft; soft = expect.soft(load()); soft.toBe(1); });',
    ),
  });
  assert.doesNotMatch(green(), /^ASSERT-/m);

  const constant = [
    'expect(5).toBeGreaterThan(3);',
    'expect(\'abc\').toContain(\'a\');',
    'assert(1 === 1);',
    'expect(a === a).toBe(true);',
    'expect(1 + 1).toBe(2);',
    'expect(!false).toBe(true);',
    'expect(true as boolean).toBe(true);',
    'expect(true, \'msg\').toBe(true);',
    'assert.notEqual(1, 2);',
    'assert.isTrue(true, \'msg\');',
    'expect(true).to.be.true;',
    'expect(true).to.equal(true);',
    'expect(row).toMatchObject(row);',
    'assert.notStrictEqual(\'a\', \'b\');',
    'assert(row.id == row.id, \'same\');',
    'expect({ a: 1 }).toMatchObject({ a: 1 });',
    'expect(2).to.not.equal(3);',
    'strictEqual(3, 3);',
  ];
  pr({ 'tests/k.test.ts': lines(...constant, 'import { strictEqual } from \'node:assert\';') });
  each('ASSERT-CONSTANT', 'tests/k.test.ts', red([]), constant);
  pr({ 'tests/k.test.ts': lines(
    'expect(false).toBe(true);',
    'expect(true).toBe(false);',
    'assert(false, \'never here\');',
    'assert.fail(\'never here\');',
    'assert.plan(2);',
    'expect(5).toBeGreaterThan(min);',
    'expect(n + 1).toBe(2);',
    'expect(now()).toBe(now());',
    'expect(new Date(0)).toEqual(new Date(0));',
    'expect(x === y).toBe(true);',
    'expect(\'abc\').toContain(part);',
    'expect(`a${b}`).toBe(\'ab\');',
    'expect(true).to.equal(flag);',
    'expect(() => 1).not.toThrow();',
    'expect([row.id]).toEqual([1]);',
    'expect({ id }).toEqual({ id: 1 });',
  ) });
  assert.doesNotMatch(green(), /^ASSERT-/m);
});
