const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-guard-fixture-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
Object.assign(env, { GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
try {
  fs.writeFileSync(path.join(dir, 'gitconfig'), '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'kept.txt'), 'kept\n');
  git('add', 'kept.txt');
  git('commit', '-q', '-m', 'mine');
  fs.writeFileSync(path.join(dir, 'staged.txt'), 'staged\n');
  git('add', 'staged.txt');
  const state = () => [git('branch', '--show-current'), git('for-each-ref'), git('status', '--porcelain', '--untracked-files=no')].join('\n');
  const before = state();
  const inHook = { GIT_DIR: path.join(dir, '.git'), GIT_WORK_TREE: dir, GIT_INDEX_FILE: path.join(dir, '.git', 'index') };
  const r = spawnSync('node', [path.join(__dirname, 'diff-guard-why-limit.selftest.js')], { encoding: 'utf8', env: { ...process.env, ...inHook } });
  assert.strictEqual(state(), before, 'a fixture run inside a git hook leaves the repository of the hook alone');
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  console.log('diff-guard-fixture.selftest: PASS');
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
