#!/usr/bin/env node
/**
 * Agent-team global pre-commit gate.
 * Invoked by ~/.claude/git-hooks/pre-commit for every repo (via global core.hooksPath).
 *
 * Runs typecheck + lint + tests; a non-zero exit blocks the commit.
 * Fails OPEN for repos with no detected toolchain. Opt-out: CLAUDE_TEAM_PRECOMMIT=0.
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

function run(cmd, cwd) {
  try {
    cp.execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 900000, windowsHide: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, out: `${e.stdout || ''}\n${e.stderr || ''}`.trim() };
  }
}
const exists = (cwd, f) => { try { return fs.existsSync(path.join(cwd, f)); } catch { return false; } };
function detectPM(cwd) {
  if (exists(cwd, 'pnpm-lock.yaml')) return 'pnpm';
  if (exists(cwd, 'yarn.lock')) return 'yarn';
  if (exists(cwd, 'bun.lockb')) return 'bun';
  return 'npm';
}

function main() {
  if (process.env.CLAUDE_TEAM_PRECOMMIT === '0') process.exit(0);
  const cwd = process.cwd();
  if (!exists(cwd, 'package.json')) process.exit(0); // only gate JS/TS repos for now

  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')); } catch {}
  const scripts = pkg.scripts || {};
  const pm = detectPM(cwd);
  const runScript = (s) => (pm === 'npm' ? `npm run ${s} --silent` : `${pm} run ${s}`);

  const checks = [];
  if (scripts.typecheck) checks.push(['typecheck', runScript('typecheck')]);
  else if (scripts['type-check']) checks.push(['typecheck', runScript('type-check')]);
  else if (exists(cwd, 'tsconfig.json')) checks.push(['tsc', 'npx --no-install tsc --noEmit']);
  if (scripts.lint) checks.push(['lint', runScript('lint')]);
  if (scripts.test) checks.push(['test', runScript('test')]);

  if (checks.length === 0) process.exit(0);

  const failed = [];
  for (const [name, cmd] of checks) {
    process.stderr.write(`[pre-commit] ${name}…\n`);
    const r = run(cmd, cwd);
    if (!r.ok) failed.push([name, r.out]);
  }

  if (failed.length === 0) { process.stderr.write('[pre-commit] all checks passed.\n'); process.exit(0); }

  process.stderr.write('\n❌ Commit blocked by failing checks:\n');
  for (const [name, out] of failed) {
    const lines = (out || '').split('\n').filter(Boolean).slice(0, 30).join('\n');
    process.stderr.write(`\n--- ${name} ---\n${lines}\n`);
  }
  process.stderr.write('\nFix the above, or bypass with: git commit --no-verify  (or CLAUDE_TEAM_PRECOMMIT=0)\n');
  process.exit(1);
}

try { main(); } catch { process.exit(0); }
