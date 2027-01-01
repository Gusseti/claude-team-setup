// Self-check for old-commands.js: node old-commands.selftest.js (no command is run).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { find } = require('./old-commands');

const G = '~/.claude/gate';
const refused = [
  [`bash ${G}/jt.sh a.test.ts`, 'jt.sh'],
  [`cd tests && bash ${G}/jt.sh --rdb a.test.ts 2>&1 | tail -5`, 'jt.sh'],
  [`cd tests && WORDS_RECORD=1 bash ${G}/jt.sh a`, 'jt.sh'],
  [`X="a b" timeout 120 bash "$HOME/.claude/gate/jt.sh" --files-from "$(cygpath -m "$TEMP")/t.txt"`, 'jt.sh'],
  [`(cd tests && ${G}/jt.sh a)`, 'jt.sh'],
  [`for f in a b; do bash ${G}/jt.sh $f; done`, 'jt.sh'],
  [`bash ${G}/heavy.sh bash ${G}/jt.sh a`, 'jt.sh'],
  [`bash -c 'cd tests && bash ${G}/jt.sh a'`, 'jt.sh'],
  ['bash D:\\a\\.claude\\gate\\jt.sh a', 'jt.sh'],
  [`cat > a.txt <<'E'\nx\nE\nbash ${G}/jt.sh a`, 'jt.sh'],
  [`bash ${G}/land.sh 5 --close 7 -- 'cd tests && x'`, 'land.sh'],
  [`bash ${G}/check-receipt.sh --quick 5`, 'check-receipt.sh'],
  [`bash ${G}/new-worktree.sh b1 batch/b1`, 'new-worktree.sh'],
  [`bash ${G}/own-prisma-client.sh`, 'own-prisma-client.sh'],
  ['npx jest a', 'npx jest'],
  [`bash ${G}/heavy.sh --gpu npx jest a`, 'npx jest'],
  ['cd tests && CI=1 npx jest --maxWorkers=2 a', 'npx jest'],
];
const allowed = [
  'slipway test a.test.ts', `slipway land 5 --check 'cd tests && bash ${G}/jt.sh a'`, `slipway check --full 5 --check "cd tests && bash ${G}/jt.sh a"`,
  `bash ${G}/slipway.sh land 5 --note "a b" --check 'cd tests && bash ${G}/jt.sh --rdb a b'`,
  `bash ${G}/heavy.sh npm run typecheck`, `bash ${G}/rdb-lock.sh node a.js`, `bash ${G}/gate.sh all`, `bash ${G}/await.sh a.output`,
  `bash ${G}/jt.sh --help`, `bash -n ${G}/jt.sh`, `bash ${G}/check-receipt.sh --dry-run 5`, `bash ${G}/check-receipt.sh --delta 5 'x'`,
  `grep -n "jt.sh" ${G}/README.md`, `grep -rn 'bash ${G}/jt.sh' docs | head`, `cat ${G}/jt.sh`, `sed -n 1,9p ${G}/land.sh`, `cp ${G}/jt.sh /tmp/a`, `diff core/gate/jt.sh ${G}/jt.sh`,
  `echo "run bash ${G}/jt.sh a"`, `git commit -m "no more bash ${G}/jt.sh; bash ${G}/land.sh"`, `cat > a.ts <<'E'\n// cd tests && X=1 bash ${G}/jt.sh a\nbash ${G}/jt.sh a\nE`,
  `# bash ${G}/jt.sh a`, 'bash core/gate/jt.sh a', 'npx jest --listTests a', 'npx jest --showConfig', 'grep "npx jest" a.md', 'node scripts/core-set.mjs',
];
for (const [c, old] of refused) assert.deepStrictEqual(find(c, true).map((f) => f.old), [old], c);
for (const c of allowed) assert.deepStrictEqual(find(c, true), [], c);
assert.deepStrictEqual(find('npx jest a', false), []);

// The hook itself: block by default, warn and off by the mode key; a raw jest only inside a project of this setup.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-commands-'));
try {
  fs.mkdirSync(path.join(dir, 'p', '.claude'), { recursive: true }); fs.mkdirSync(path.join(dir, 'p', 'tests')); fs.mkdirSync(path.join(dir, 'q'));
  fs.writeFileSync(path.join(dir, 'p', '.claude', 'team-setup.env'), '');
  const run = (command, mode = '', cwd = 'p/tests', tool_name = 'Bash') => execFileSync(process.execPath, [path.join(__dirname, 'old-commands.js')], {
    input: JSON.stringify({ tool_name, cwd: path.join(dir, cwd), tool_input: { command } }), encoding: 'utf8',
    env: { ...process.env, TEAM_SETUP_ENV: path.join(__dirname, 'no-such.env'), TEAM_OLD_COMMANDS: mode },
  });
  assert.match(run(`bash ${G}/jt.sh a`), /"permissionDecision":"deny".*nothing ran.*slipway test/);
  assert.match(run(`bash ${G}/jt.sh a`, '', 'q', 'PowerShell'), /"permissionDecision":"deny"/);
  assert.match(run('npx jest a'), /"permissionDecision":"deny"/);
  assert.strictEqual(run('npx jest a', '', 'q'), '');
  assert.match(run(`bash ${G}/land.sh 5`, 'warn'), /"additionalContext":"old-commands \(warning/);
  assert.strictEqual(run(`bash ${G}/land.sh 5`, 'off'), '');
  assert.strictEqual(run('git status'), '');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('old-commands selftest: ok');
