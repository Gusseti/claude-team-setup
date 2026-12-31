const assert = require('node:assert');
const { run } = require('./diff-guard-fixture.js');

const old = [
  'const one = (x) => x as unknown as number;',
  '// shortcut: the old reason stays here',
  'try { one(1); } catch {}',
  'const keep = 1;',
  'const two = 2;',
  '',
].join('\n');

run('diff-guard-shortcut.selftest', { 'src/a.ts': old, 'src/b.ts': 'export const b = 1;\n' }, ({ pr, red, green }) => {
  const cast = 'export const c = 1 as unknown as string;\n';
  const found = (p) => new RegExp(`^SHORTCUT ${p.replace(/[.[\]]/g, '\\$&')}:\\d+:`, 'm');
  pr({ 'src/a.ts': old + cast, 'src/data.ts': cast, 'src/one/index.ts': cast, 'src/two/index.ts': cast, 'web/[id]/page.tsx': cast });
  const some = red([found('src/a.ts'), found('src/two/index.ts')], { body: 'Shortcuts:\n- src/data.ts: the types come with the next release\n- `src/one/index.ts`: the types come with the next release\n- web/[id]/page.tsx: the types come with the next release\n' });
  for (const p of ['src/data.ts', 'src/one/index.ts', 'web/[id]/page.tsx']) assert.match(some, new RegExp(`^NAMED SHORTCUT ${p.replace(/[.[\]]/g, '\\$&')}:`, 'm'), p);
  red([found('src/one/index.ts'), found('src/two/index.ts')], { body: 'Shortcuts:\n- index.ts: the types come with the next release\n' });
  red([found('src/data.ts')], { body: 'Shortcuts:\n- data.ts like lib/data.ts: the types come with the next release\n' });
  red([found('src/a.ts')], { body: 'Shortcuts:\n- src/a.tsx: the types come with the next release\n' });
  const bare = green({ body: 'Shortcuts:\n- a.ts: the types come with the next release\n- data.ts: the types come with the next release\n- ./src/one/index.ts: the types come with the next release\n- src/two/index.ts: the types come with the next release.\n- page.tsx: the types come with the next release\n' });
  assert.strictEqual(bare.match(/^NAMED SHORTCUT/gm).length, 5, bare);

  const fresh = 'export const b = 1;\n// shortcut: the types come later\nconst c = b as unknown as string;\n';
  pr({ 'src/b.ts': fresh });
  red([/^SHORTCUT src\/b\.ts:3: `as unknown as`; a new shortcut passes only when the PR body names the file/m]);
  red([/^SHORTCUT src\/b\.ts:3:/m], { body: 'Shortcuts:\n- src/b.ts later\n' });
  red([/^SHORTCUT src\/b\.ts:3:/m], { body: 'Test changes:\n- src/b.ts: the types come with the next release\n' });
  const out = green({ body: '## Shortcuts\n- `src/b.ts`: the types come with the next release\n' });
  assert.match(out, /^NAMED SHORTCUT src\/b\.ts:3:/m);
  assert.strictEqual(out.match(/SHORTCUT/g).length, 1, 'the comment beside the shortcut is no second finding');

  pr({ 'src/b.ts': 'export const b = 1;\n// shortcut: we poll because there are no events\nexport const c = 2;\n' });
  red([/^SHORTCUT src\/b\.ts:2: an added shortcut: comment/m]);
  pr({ 'src/b.ts': 'export const b = 1;\ntry { b(); } catch {\n  // the file may be gone\n}\n' });
  red([/^SHORTCUT src\/b\.ts:2: an empty catch/m]);
  pr({ 'src/b.ts': 'export const b = 1;\n// eslint-disable-next-line no-console\nconsole.log(b);\n' });
  red([/^SHORTCUT src\/b\.ts:2: an eslint-disable comment/m]);
  pr({ 'src/b.ts': 'export const b = "catch {} as unknown as eslint-disable";\n' });
  green();

  pr({ 'src/a.ts': old.replace('const two = 2;', 'const two = 3;') });
  green();
  pr({ 'src/a.ts': old.replace('x as unknown as number', 'x as unknown as bigint') });
  green();
  pr({ 'src/a.ts': 'const keep = 1;\nconst two = 2;\n', 'src/b.ts': `export const b = 1;\n${old.split('\n').slice(0, 3).join('\n')}\n` });
  green();
});
