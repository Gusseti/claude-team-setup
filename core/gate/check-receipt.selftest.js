// Which tests a full check of check-receipt.sh runs: the project's related tests, the PR's own ones and the typed ones, each
// once. Stand-ins for gh, jt.sh and heavy.sh; one throwaway repository; no network.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-receipt-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };
try {
  fs.mkdirSync(fwd('gate'));
  for (const f of ['check-receipt.sh', 'config.sh', 'nap.sh', 'kill-tree.sh', 'checks.mjs', 'jt-filter.js', 'jt-proven.js', 'jt-projects.js']) fs.copyFileSync(path.join(__dirname, f), fwd('gate', f));
  write('gate/jt.sh', '#!/usr/bin/env bash\nrdb=plain; [ "$1" != --rdb ] || { rdb=rdb; shift; }\n[ "$1" = --files-from ] && set -- $(cat "$2")\necho "$rdb: $*${TD_GPU:+ gpu}" >> "$LOG"\necho "Tests: 1 passed, 1 total"\n');
  write('gate/heavy.sh', '#!/usr/bin/env bash\nexec "$@"\n');
  write('bin/gh', '#!/usr/bin/env bash\ngit rev-parse HEAD\n');
  fs.chmodSync(fwd('bin/gh'), 0o755);
  // The project's list command: writes the two files as its environment says.
  write('list.js', 'const fs = require("fs"); const i = process.argv.indexOf("--split");\nif (!process.argv.includes("--list") || process.env.F_LIST_FAILS) { console.error("the list broke"); process.exit(1); }\nfor (const k of ["rdb", "plain"]) fs.writeFileSync(process.argv[i + 1] + "/" + k + ".txt", (process.env["F_" + k] || "").split(" ").filter(Boolean).map((l) => l + "\\n").join(""));\n');
  // A stand-in for `jest --listTests`: every test file on disk that the filter keeps, without the wide-* ones unless WIDE=1.
  write('repo/tests/node_modules/jest/package.json', '{"version":"30.0.0"}');
  write('repo/tests/node_modules/jest/bin/jest.js', `const fs = require('fs'), path = require('path');
if (process.env.F_JEST_FAILS) { console.error('the config broke'); process.exit(1); }
const filter = process.argv.find((a) => a.startsWith('--filter=')).slice(9);
const all = fs.readdirSync('.', { recursive: true }).filter((f) => /\\.test\\.ts$/.test(f) && (process.env.WIDE || !/wide-/.test(f))).map((f) => path.resolve(f));
require(filter)(all).then((r) => console.log(r.filtered.join('\\n')));
`);
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');

  const env = { ...process.env, GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1', TESTDECK_PORT: '0', LOG: fwd('log') };
  for (const k of Object.keys(env)) if (k.startsWith('TEAM_') || k === 'TD_GPU') delete env[k];
  Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TEAM_GH_REPO: 'o/r', TEAM_INTEGRATION_BRANCH: 'staging', TEAM_TMP_DIR: fwd('tmp'), TEAM_DIFF_GUARDS: 'off', TEAM_RED_PROOF: 'off', TEAM_SYMBOL_TESTS_MODE: 'off', TEAM_RED_FIRST_MODE: 'off', TEAM_RELATED_RUN_DIR: 'tests', TEAM_RELATED_TESTS_CMD: `node ${fwd('list.js')} --base origin/staging` });
  const git = (...a) => execFileSync('git', a, { cwd: fwd('repo'), encoding: 'utf8', env }).trim();
  write('repo/a.ts', '1\n');
  write('repo/.claude/team/checks.json', JSON.stringify({ checks: [{ name: 'guards', quick: true, when: ['ts$'], cmd: `cd tests && bash ${fwd('gate/jt.sh')} meta/` }] }));
  for (const t of ['db/x', 'db/wide-race', 'two', 'three', 'proof', 'old', 'gone']) write(`repo/tests/${t}.test.ts`, '1\n');
  write('repo/.gitignore', 'node_modules\n');
  git('init', '-q', '-b', 'staging'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); git('checkout', '-q', '-b', 'pr');
  write('repo/a.ts', '2\n');
  for (const t of ['meta/guard', 'listed', 'own']) write(`repo/tests/${t}.test.ts`, '1\n');
  git('add', '-A'); git('commit', '-q', '-m', 'pr');

  const PATHVAR = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const check = (more, ...args) => {
    fs.rmSync(fwd('log'), { force: true });
    // The path is set inside bash: Git Bash puts its own folders in front of the one it gets.
    const r = spawnSync('bash', ['-c', 'export PATH="$(cd "$0" && pwd):$PATH"; exec bash "$@"', fwd('bin'), fwd('gate/check-receipt.sh'), '--dry-run', ...args], { cwd: fwd('repo'), encoding: 'utf8', env: { ...env, [PATHVAR]: env[PATHVAR], ...more } });
    return { rc: r.status, out: r.stdout + r.stderr, ran: fs.existsSync(fwd('log')) ? fs.readFileSync(fwd('log'), 'utf8').trim().split('\n').sort() : [] };
  };
  const lists = { F_rdb: 'db/x.test.ts', F_plain: 'listed.test.ts two.test.ts' };

  write('typed.txt', 'two.test.ts\nproof.test.ts\n');
  const typed = `cd tests && bash ${fwd('gate/jt.sh')} --files-from ${fwd('typed.txt')}`;
  let r = check(lists, '5', typed);
  assert.strictEqual(r.rc, 0, r.out);
  assert.deepStrictEqual(r.ran, ['plain: listed.test.ts', 'plain: meta/', 'plain: two.test.ts proof.test.ts', 'rdb: db/x.test.ts own.test.ts'],
    'the two lists, the own test that no list and no folder has, and the typed list; a file of a typed list runs once');
  assert.match(r.out, /^- INFO: this check runs the 3 related test file\(s\) the project lists and 1 more that the PR adds or changes$/m);
  r = check({ ...lists, F_plain: 'listed.test.ts three.test.ts' }, '5', typed);
  assert.deepStrictEqual([r.rc, r.ran], [0, ['plain: listed.test.ts three.test.ts']], 'a second call on this head runs only the list that changed');
  r = check(lists, '--fresh', '--delta', '5', `cd tests && bash ${fwd('gate/jt.sh')} two.test.ts`);
  assert.deepStrictEqual(r.ran, ['plain: two.test.ts'], 'a delta check runs what is typed');

  // A project whose tests use the graphics card: its test runs of a check say so, as in `slipway test` (gpu-turn.sh).
  r = check({ ...lists, TEAM_TEST_GPU: '1' }, '--fresh', '--delta', '5', `cd tests && bash ${fwd('gate/jt.sh')} two.test.ts`);
  assert.deepStrictEqual(r.ran, ['plain: two.test.ts gpu'], r.out);

  // The project's core paths command reads the lines of this receipt and may add one WARN line. It never blocks.
  write('core.js', 'if (!process.env.RECEIPT_LINES.includes("echo core-run")) console.log("WARN: no core run\\nWARN: second");\nconsole.log("core: none");\n');
  const core = { ...lists, TEAM_CORE_PATHS_CMD: `node ${fwd('core.js')}` };
  r = check(core, '--fresh', '5');
  assert.strictEqual(r.rc, 0, r.out);
  assert.match(r.out, /^- INFO: core paths: core: none\n- WARN: no core run$/m); assert.doesNotMatch(r.out, /^- WARN: second/m);
  r = check(core, '5', 'echo core-run');
  assert.strictEqual(r.rc, 0, r.out); assert.doesNotMatch(r.out, /^- WARN/m, 'the run is in the receipt');
  r = check(core, '5', 'echo core-run');
  assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, /\[\d\] kept, not run [^\n]*echo core-run/); assert.doesNotMatch(r.out, /^- WARN/m, 'a kept pass counts');
  r = check(core, '--fresh', '--delta', '5', `cd tests && bash ${fwd('gate/jt.sh')} two.test.ts`);
  assert.strictEqual(r.rc, 0, r.out); assert.doesNotMatch(r.out, /^- WARN/m, 'a delta check runs only a part');

  // A typed `slipway test` counts as the jt.sh run it starts: not put inside heavy.sh, and red without totals.
  write('bin/slipway', '#!/usr/bin/env bash\nshift; exec bash "$(dirname "$0")/../gate/jt.sh" "$@"\n'); fs.chmodSync(fwd('bin/slipway'), 0o755);
  write('gate/heavy.sh', '#!/usr/bin/env bash\necho "heavy: $*" >> "$LOG"\nexec "$@"\n');
  r = check(lists, '--fresh', '--delta', '5', 'slipway test tests/two.test.ts');
  assert.deepStrictEqual([r.rc, r.ran], [0, ['plain: tests/two.test.ts']], r.out);
  write('bin/slipway', '#!/usr/bin/env bash\necho nothing ran\n');
  r = check(lists, '--fresh', '--delta', '5', 'slipway test tests/two.test.ts');
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.out, /no jest totals/);

  // A file that jest leaves out unless a switch is set (2026-12-23: a list with a wide-* file made a right PR red).
  const wide = { F_rdb: 'db/x.test.ts db/wide-race.test.ts', F_plain: 'listed.test.ts' };
  const all4 = ['plain: listed.test.ts', 'plain: meta/', 'rdb: db/x.test.ts own.test.ts'];
  r = check(wide, '--fresh', '5');
  assert.deepStrictEqual([r.rc, r.ran], [0, all4], r.out);
  assert.match(r.out, /^- INFO: this check runs the 2 related test file\(s\) the project lists and 1 more that the PR adds or changes$/m);
  assert.match(r.out, /^- INFO: 1 related test file\(s\) not run, because the jest config leaves them out without a switch: db\/wide-race\.test\.ts$/m);
  r = check({ F_rdb: 'db/wide-race.test.ts', F_plain: 'listed.test.ts' }, '--fresh', '5');
  assert.deepStrictEqual([r.rc, r.ran], [0, ['plain: listed.test.ts', 'plain: meta/', 'rdb: own.test.ts']], 'a list with nothing left starts nothing');
  const switched = `cd tests && WIDE=1 bash ${fwd('gate/jt.sh')} --rdb db/wide-race.test.ts`;
  r = check(wide, '--fresh', '5', switched);
  assert.deepStrictEqual([r.rc, r.ran], [0, [...all4, 'rdb: db/wide-race.test.ts'].sort()], r.out);
  assert.doesNotMatch(r.out, /leaves them out/, 'a file typed with its switch is run, so it is not named');
  r = check(wide, '--fresh', '5', 'echo db/wide-race.test.ts');
  assert.match(r.out, /leaves them out without a switch: db\/wide-race\.test\.ts$/m, 'a command that only names the file does not run it');
  r = check({ ...wide, WIDE: '1' }, '--fresh', '5');
  assert.deepStrictEqual([r.rc, r.ran], [0, ['plain: listed.test.ts', 'plain: meta/', 'rdb: db/x.test.ts db/wide-race.test.ts own.test.ts']], 'the switch in the environment of the check');
  r = check({ ...wide, F_JEST_FAILS: '1' }, '--fresh', '5');
  assert.strictEqual(r.rc, 2, r.out); assert.match(r.out, /the config broke[\s\S]*could not ask jest/); assert.deepStrictEqual(r.ran, []);

  // The PR's own files: a renamed one runs under its new name, a deleted one is gone, one that needs a switch must be typed.
  git('checkout', '-q', '-b', 'moved', 'staging'); git('mv', 'tests/old.test.ts', 'tests/new.test.ts'); git('rm', '-q', 'tests/gone.test.ts'); git('commit', '-q', '-m', 'moved');
  r = check({}, '5');
  assert.deepStrictEqual([r.rc, r.ran], [0, ['plain: meta/', 'rdb: new.test.ts']], r.out);
  git('checkout', '-q', '-b', 'wide', 'staging'); write('repo/tests/db/wide-race.test.ts', '2\n'); git('add', '-A'); git('commit', '-q', '-m', 'wide');
  for (const args of [['5'], ['5', `cd tests && bash ${fwd('gate/jt.sh')} --rdb db/`], ['5', 'echo db/wide-race.test.ts']]) {
    r = check(wide, ...args);
    assert.strictEqual(r.rc, 2, r.out); assert.match(r.out, /refused: this PR adds or changes db\/wide-race\.test\.ts, which the jest config leaves out without a switch/); assert.deepStrictEqual(r.ran, []);
  }
  r = check({ ...wide, F_plain: 'two.test.ts' }, '5', switched);
  assert.deepStrictEqual([r.rc, r.ran], [0, ['plain: meta/', 'plain: two.test.ts', 'rdb: db/wide-race.test.ts', 'rdb: db/x.test.ts']], r.out);

  git('checkout', '-q', 'pr');
  for (const [why, more, args, say] of [
    ['a list that breaks', { F_LIST_FAILS: '1' }, ['5'], /the list broke[\s\S]*could not list the related tests/],
    ['the removed option', lists, ['--with-related', '5'], /--with-related is gone: a full check runs the related tests by itself/],
    ['no command and no list', { TEAM_RELATED_TESTS_CMD: '' }, ['5'], /no test command/],
    ['a delta check without a command', lists, ['--delta', '5'], /usage/],
  ]) {
    r = check(more, '--fresh', ...args);
    assert.strictEqual(r.rc, 2, `${why}: ${r.out}`); assert.match(r.out, say, why); assert.deepStrictEqual(r.ran, [], `${why} runs nothing`);
  }
  git('checkout', '-q', '-b', 'docs', 'staging'); write('repo/notes.md', 'x\n'); git('add', '-A'); git('commit', '-q', '-m', 'docs');
  r = check({}, '5');
  assert.strictEqual(r.rc, 2, r.out); assert.match(r.out, /nothing to run\. .*No-check \(head [0-9a-f]{9}\)/);
  // Without kill-tree.sh a stopped check could leave its commands running: it does not start at all.
  fs.rmSync(fwd('gate', 'kill-tree.sh'));
  r = check({}, '5');
  assert.strictEqual(r.rc, 1, r.out); assert.match(r.out, /kill-tree\.sh/); assert.deepStrictEqual(r.ran, []);
  console.log('check-receipt.selftest: PASS');
} finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
