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
];
const allowed = [
  `bash ~/.claude/gate/clean-worktrees.sh --apply b12-fix`,
  `bash ~/.claude/gate/clean-worktrees.sh --unmerged b12-fix`,
  `bash "$HOME/.claude/gate/clean-worktrees.sh"`,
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
assert.match(run(`rm -rf ${W}`, {}), /clean-worktrees\.sh/);
assert.match(run(`Remove-Item -Recurse ${W}`, {}, 'PowerShell'), /"permissionDecision":"deny"/);
assert.match(run(`rm -rf ${W}`, { TEAM_WORKTREE_GUARD: 'warn' }), /"additionalContext":"worktree-guard \(warning/);
assert.strictEqual(run(`rm -rf ${W}`, { TEAM_WORKTREE_GUARD: 'off' }), '');
assert.strictEqual(run('bash ~/.claude/gate/clean-worktrees.sh --apply b12-fix', {}), '');
assert.strictEqual(run('git status', {}), '');
console.log('worktree-guard selftest: ok');
