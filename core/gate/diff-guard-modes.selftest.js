const assert = require('node:assert');
const { run } = require('./diff-guard-fixture.js');

const base = { 'a.test.js': 'const a = 1;\n' };
const change = { 'a.js': '// a note\nconst b = 1;\ntry { b(); } catch {}\n', 'a.test.js': 'const a = 1;\nit(\'works\', () => { run(); });\n' };
const guards = { TEAM_COMMENT_GUARD: 'COMMENT', TEAM_SHORTCUT_GUARD: 'SHORTCUT', TEAM_ASSERT_GUARD: 'ASSERT-NONE' };

run('diff-guard-modes.selftest', base, ({ pr, red, green, git, commit, env }) => {
  pr(change);
  red(Object.values(guards).map((kind) => new RegExp(`^${kind} `, 'm')));
  for (const [key, kind] of Object.entries(guards)) {
    const warned = red([new RegExp(`^WARN ${kind} `, 'm')], { more: { [key]: 'warn' } });
    assert.match(warned, /FAIL, 2 findings.*1 warning\)/);
    assert.doesNotMatch(red([], { more: { [key]: 'off' } }), new RegExp(`${kind} `));
    assert.match(red([], { more: { [key]: 'nonsense' } }), new RegExp(`^${kind} `, 'm'));
  }
  const all = (value) => Object.fromEntries(Object.keys(guards).map((key) => [key, value]));
  green({ more: all('warn') });
  assert.match(green({ more: all('off') }), /diff-guard: PASS/);

  const file = Object.keys(guards).map((key) => `${key}="off"`).join('\n');
  pr({ ...change, '.claude/team-setup.env': `${file}\n` });
  red(Object.values(guards).map((kind) => new RegExp(`^${kind} `, 'm')));

  git('checkout', '-q', 'main');
  commit({ '.claude/team-setup.env': `${file}\n` });
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  pr(change);
  green();
  green({ more: all('block') });
  assert.ok(env);
});
