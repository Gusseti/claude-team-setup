// Self-check for worktree-guard.js: node worktree-guard.selftest.js (no files touched, no commands run).
const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');
const { judgeCommand } = require('./worktree-guard');

const W = '.claude/worktrees/b12-fix';
const refused = [
  `git worktree remove ${W}`,
  `git worktree remove --force ${W}`,
  `git -C /d/repo worktree remove ${W}`,
  `cd /d/repo && git worktree remove ../other`,
  `rm -rf ${W}`,
  `rm -fr "/d/repo/${W}/node_modules"`,
  `rm -r -f ${W}/client`,
  `rm --recursive ${W}`,
  `sudo rm -rf ${W}`,
  `FOO=1 rm -rf ${W}`,
  `ls && (rm -rf ${W})`,
  `Remove-Item -Recurse -Force D:\\repo\\.claude\\worktrees\\b12-fix`,
  `rmdir /s /q D:\\repo\\.claude\\worktrees\\b12-fix`,
  `rm -rf .claude/worktrees`,
  `slipway chain 'git worktree remove ${W}'`,
  `slipway chain 'ls -l' 'Clean up :: rm -rf ${W}'`,
  `bash ~/.claude/gate/slipway.sh chain 'rm -rf ${W}' + 'ls -l'`,
  `slipway.ps1 chain 'Remove-Item -Recurse -Force ${W}'`,
  `bash -c 'git worktree remove ${W}'`,
  `bash -c "rm -rf ${W}"`,
];
const allowed = [
  `git worktree list`,
  `git worktree add ${W} -b batch/b12`,
  `git worktree prune`,
  `grep -rn "git worktree remove" core/`,
  `echo "never run git worktree remove"`,
  `rm ${W}/notes.tmp`,
  `rm -f ${W}/jt-runs.log`,
  `rm -rf /tmp/scratch/build`,
  `ls ${W}`,
  `cp -r ${W}/reports /tmp/keep`,
  `slipway chain 'ls ${W}' 'git worktree list'`,
  `slipway chain 'grep -rn "git worktree remove" core/'`,
];
for (const c of refused) assert.ok(judgeCommand(c), `should refuse: ${c}`);
for (const c of allowed) assert.strictEqual(judgeCommand(c), '', `should allow: ${c}`);
// A folder from TEAM_WORKTREES_DIR counts too, and only then.
assert.ok(judgeCommand('rm -rf /srv/trees/b12', '/srv/trees/'));
assert.strictEqual(judgeCommand('rm -rf /srv/trees/b12'), '');

// The hook itself: block by default, warn and off by the mode key, for Bash and PowerShell alike.
const run = (cmd, env, tool = 'Bash') => execFileSync(process.execPath, [path.join(__dirname, 'worktree-guard.js')], {
  input: JSON.stringify({ tool_name: tool, tool_input: { command: cmd } }), encoding: 'utf8',
  env: { ...process.env, TEAM_SETUP_ENV: path.join(__dirname, 'no-such.env'), TEAM_WORKTREE_GUARD: '', ...env },
});
assert.match(run(`git worktree remove ${W}`, {}), /"permissionDecision":"deny"/);
assert.match(run(`rm -rf ${W}`, {}), /Slipway removes it/);
assert.match(run(`Remove-Item -Recurse ${W}`, {}, 'PowerShell'), /"permissionDecision":"deny"/);
assert.match(run(`rm -rf ${W}`, { TEAM_WORKTREE_GUARD: 'warn' }), /"additionalContext":"worktree-guard \(warning/);
assert.strictEqual(run(`rm -rf ${W}`, { TEAM_WORKTREE_GUARD: 'off' }), '');
assert.strictEqual(run('git status', {}), '');

// A subagent makes no worktree and no Prisma client, by the scripts or by the command; the lead does, and everybody may look.
const by = (cmd, agent_id) => execFileSync(process.execPath, [path.join(__dirname, 'worktree-guard.js')], {
  input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: cmd }, agent_id }), encoding: 'utf8',
  env: { ...process.env, TEAM_SETUP_ENV: path.join(__dirname, 'no-such.env'), TEAM_WORKTREE_GUARD: '' },
});
for (const c of ['slipway worktree w1 fix/a', 'cd x && bash ~/.claude/gate/slipway.sh worktree w1 fix/a', 'bash ~/.claude/gate/slipway-worktree.sh w1 fix/a', 'bash ~/.claude/gate/new-worktree.sh w1 fix/a origin/staging', 'slipway worktree --own-client', 'timeout 60 bash "$HOME/.claude/gate/own-prisma-client.sh"',
  'bash -x core/gate/new-worktree.sh w1 fix/a', 'sh core/gate/new-worktree.sh w1 fix/a', './core/gate/new-worktree.sh w1 fix/a', 'nohup bash core/gate/new-worktree.sh w1 fix/a &', 'nohup slipway worktree w1 fix/a', '"$HOME/.local/bin/slipway" worktree w1 fix/a', "bash -c 'bash core/gate/new-worktree.sh w1 fix/a'"]) {
  assert.match(by(c, 'a1'), /"permissionDecision":"deny".*the lead/, c);
  assert.strictEqual(by(c), '', c);
}
for (const c of ['diff <(git show HEAD~1:core/gate/new-worktree.sh) core/gate/new-worktree.sh', 'f=core/gate/new-worktree.sh; sed -n 1,20p $f', 'files=(core/gate/new-worktree.sh core/gate/a.sh); wc -l "${files[@]}"', 'f=core/bin/slipway worktree', 'bash -n core/gate/new-worktree.sh', 'bash core/gate/a.sh core/gate/new-worktree.sh', 'slipway worktree --own-client --check', 'bash ~/.claude/gate/own-prisma-client.sh --check', 'slipway worktree remove w1', 'slipway worktree --help', 'slipway status', 'cat core/gate/new-worktree.sh', 'git add core/gate/new-worktree.sh', 'git worktree list', 'node core/gate/slipway-worktree.selftest.js', 'git commit -m "x\nslipway worktree w1 fix/a\n"']) assert.strictEqual(by(c, 'a1'), '', c);
console.log('worktree-guard selftest: ok');
