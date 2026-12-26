// Self-check for git-undo-guard.js: node git-undo-guard.selftest.js (no files touched, no commands run).
const assert = require('assert');
const { judgeCommand, hook } = require('./git-undo-guard');

for (const c of ['git reset --hard', 'git reset -q --hard origin/staging', 'git -C /d/repo reset --hard HEAD~1', 'cd x && git reset --hard', 'git reset --har', 'git reset --keep a1',
  'git clean -fd', 'git clean -xdf .', 'git restore a.ts', 'git restore .', 'git restore --staged --worktree a.ts', 'git restore -SW a.ts', 'git restore -s HEAD a.ts',
  'git checkout -- a.ts', 'git checkout -q -- a.ts b.ts', 'git checkout origin/staging -- a.ts', 'git checkout .', 'git checkout -q -f staging', 'git checkout -qf staging', 'git switch --discard-changes a', 'git switch -f a',
  'git stash', 'git stash push -u -m x', 'git stash pop', 'git stash drop stash@{1}', 'git stash clear', 'git stash -u',
  'git push --force', 'git push -f origin a', 'git push -uf origin a', 'git push origin a --force-with-lease', 'git push --force-with-lease=a:b origin a', 'git push origin +a', 'git push --mirror x',
  "bash -c 'git reset --hard'", 'echo "$(git stash pop)"', 'x=1 git.exe reset --hard', 'if true; then git clean -fd; fi',
  "slipway chain 'git status' 'git reset --hard'", "bash ~/.claude/gate/slipway.sh chain 'Tidy :: git clean -fd'", "slipway chain --title x 'a' + 'cd y && git stash pop'"]) assert.ok(judgeCommand(c), `should refuse: ${c}`);

for (const c of ['git reset -q', 'git reset -q -- a.ts', 'git reset HEAD~1', 'git reset --soft HEAD~1', 'git clean -n', 'git clean -nfd', 'git clean --dry-run -d', 'git restore --staged a.ts', 'git restore -S a.ts',
  'git checkout staging', 'git checkout -q -b fix/a origin/staging', 'git checkout -q --detach origin/staging', 'git checkout --ours -- a.ts', 'git checkout --theirs a.ts', 'git checkout --help', 'git checkout -h', 'git checkout -q -B a origin/a', 'git switch -c fix/a', 'git switch staging',
  'git stash list', 'git stash show -p stash@{0}', 'git push', 'git push -u origin fix/a', 'git push --follow-tags origin a', 'git push origin --delete a', 'git push origin HEAD:refs/heads/fix-f',
  'git commit -m "never git reset --hard"', 'git commit -m "x" -- a.ts', 'git log --grep "git stash pop"', 'grep -rn "git reset --hard" docs', 'echo "git clean -fd"', "git commit -F - <<'E'\ngit reset --hard\nE", 'git status', 'ls']) assert.strictEqual(judgeCommand(c), '', `should allow: ${c}`);

const answer = (command) => hook({ tool_input: { command } });
assert.strictEqual(answer('git stash pop').hookSpecificOutput.permissionDecision, 'deny');
assert.match(answer('git push -f').hookSpecificOutput.permissionDecisionReason, /push normally/);
assert.strictEqual(answer('git status'), null);
assert.strictEqual(hook({}), null);
console.log('git-undo-guard selftest: ok');
