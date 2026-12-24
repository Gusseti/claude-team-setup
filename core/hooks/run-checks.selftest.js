// Self-check for run-checks.js: node run-checks.selftest.js (runs hooks on command texts; no command is run).
const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');
const { runAll } = require('./run-checks');

const CHECKS = ['secret-print-guard.js', 'git-undo-guard.js', 'worktree-guard.js', 'role-guard.js', 'old-commands.js', 'test-queue-wrap.js', 'merge-guard.js', 'group-lookups.js'];
const env = { ...process.env, TEAM_SETUP_ENV: path.join(__dirname, 'no-such.env'), TESTDECK_PORT: '1', MERGE_GUARD_REPOS: 'acme/app', TEAM_SECRET_PRINT_GUARD: '', TEAM_WORKTREE_GUARD: '' };
const run = (args, input) => {
  const r = spawnSync(process.execPath, args.map((a, i) => (i ? a : path.join(__dirname, a))), { input, encoding: 'utf8', env });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stderr, '');
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
};
const call = (command, tool_name = 'Bash') => JSON.stringify({ tool_name, tool_input: { command, description: 'x' } });

// One program gives the answer that the check gives on its own.
for (const [cmd, owner] of [
  ['git status', null],
  ['cat ~/.claude/secrets/a.txt', 'secret-print-guard.js'],
  ['git worktree remove .claude/worktrees/b1', 'worktree-guard.js'],
  ['git reset --hard', 'git-undo-guard.js'],
  ['gh api repos/acme/app/git/refs/heads/main -X PATCH -f sha=1', 'role-guard.js'],
  ['bash ~/.claude/gate/land.sh 5', 'old-commands.js'],
  ['npx tsc', 'test-queue-wrap.js'],
  ['gh pr merge $PR --repo acme/app', 'merge-guard.js'],
]) {
  const alone = owner ? run([owner], call(cmd)) : null;
  if (owner) assert.ok(alone, `${owner} must answer: ${cmd}`);
  assert.deepStrictEqual(run(['run-checks.js', ...CHECKS], call(cmd)), alone, cmd);
}
// A refusal wins over a changed command, and input that is no JSON refuses nothing.
assert.strictEqual(run(['run-checks.js', ...CHECKS], call('npx tsc && rm -rf .claude/worktrees/b1')).permissionDecision, 'deny');
assert.strictEqual(run(['run-checks.js', ...CHECKS], 'no json'), null);

(async () => {
  const out = (o) => () => ({ hook: async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...o } }) });
  const crash = () => { throw new Error('broken'); };
  const quiet = console.error;
  const said = [];
  console.error = (s) => said.push(s);
  // A crash is named and stops no other check; notes are joined; a refusal ends the run.
  const r = await runAll([['a', crash], ['b', out({ additionalContext: 'one' })], ['c', out({ additionalContext: 'two', updatedInput: { command: 'x' } })]], {});
  const d = await runAll([['a', crash], ['b', out({ permissionDecision: 'deny' })], ['c', () => said.push('ran after a refusal')]], {});
  console.error = quiet;
  assert.deepStrictEqual(r.hookSpecificOutput, { hookEventName: 'PreToolUse', additionalContext: 'one\ntwo', updatedInput: { command: 'x' } });
  assert.strictEqual(d.hookSpecificOutput.permissionDecision, 'deny');
  assert.deepStrictEqual(said, ['run-checks: a failed: broken', 'run-checks: a failed: broken']);
  console.log('run-checks selftest: ok');
})().catch((err) => { console.log(err); process.exit(1); });
