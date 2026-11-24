#!/usr/bin/env node
/**
 * Agent-team auto-checks hook (Stop event).
 *
 * Runs typecheck + lint when the working tree has changes, and feeds any
 * failures back to Claude (exit 2 + stderr) so it self-corrects before finishing.
 *
 * Design goals:
 *  - Fail OPEN: any internal error => exit 0 (never block the user on a broken hook).
 *  - Cheap: skip entirely when there are no git changes, or when no toolchain is detected.
 *  - No loops: respects stop_hook_active.
 *  - Opt-out: set env CLAUDE_TEAM_CHECKS=0 to disable.
 */
const fs = require('fs');
const cp = require('child_process');

function readPayload() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

function run(cmd, cwd) {
  try {
    const out = cp.execSync(cmd, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 120000,
      windowsHide: true,
    });
    return { ok: true, out };
  } catch (e) {
    const out = `${e.stdout || ''}\n${e.stderr || ''}`.trim();
    return { ok: false, out, timedOut: e.signal === 'SIGTERM' };
  }
}

function exists(cwd, file) {
  try { return fs.existsSync(require('path').join(cwd, file)); } catch { return false; }
}

function detectPM(cwd) {
  if (exists(cwd, 'pnpm-lock.yaml')) return 'pnpm';
  if (exists(cwd, 'yarn.lock')) return 'yarn';
  if (exists(cwd, 'bun.lockb')) return 'bun';
  return 'npm';
}

function main() {
  if (process.env.CLAUDE_TEAM_CHECKS === '0') process.exit(0);

  const payload = readPayload();
  if (payload.stop_hook_active) process.exit(0); // avoid re-trigger loop

  const cwd = payload.cwd || process.cwd();

  // Only run when there are actual working-tree changes (cheap no-op on Q&A turns).
  const isRepo = run('git rev-parse --is-inside-work-tree', cwd).ok;
  if (isRepo) {
    const dirty =
      !run('git diff --quiet', cwd).ok || !run('git diff --staged --quiet', cwd).ok;
    if (!dirty) process.exit(0);
  }

  const failures = [];

  // --- JS/TS projects ---
  if (exists(cwd, 'package.json')) {
    let pkg = {};
    try { pkg = JSON.parse(fs.readFileSync(require('path').join(cwd, 'package.json'), 'utf8')); } catch {}
    const scripts = pkg.scripts || {};
    const pm = detectPM(cwd);
    const runScript = (s) => (pm === 'npm' ? `npm run ${s} --silent` : `${pm} run ${s}`);

    // typecheck
    if (scripts.typecheck) {
      const r = run(runScript('typecheck'), cwd);
      if (!r.ok) failures.push(['typecheck', r.out]);
    } else if (scripts['type-check']) {
      const r = run(runScript('type-check'), cwd);
      if (!r.ok) failures.push(['typecheck', r.out]);
    } else if (exists(cwd, 'tsconfig.json')) {
      const r = run('npx --no-install tsc --noEmit', cwd);
      if (!r.ok && !/not found|could not determine/i.test(r.out)) failures.push(['tsc --noEmit', r.out]);
    }

    // lint
    if (scripts.lint) {
      const r = run(runScript('lint'), cwd);
      if (!r.ok) failures.push(['lint', r.out]);
    }
  }

  if (failures.length === 0) process.exit(0);

  // Trim noisy output so we don't blow up Claude's context.
  const trim = (s) => {
    const lines = (s || '').split('\n').filter(Boolean);
    return lines.slice(0, 40).join('\n') + (lines.length > 40 ? `\n… (${lines.length - 40} more lines)` : '');
  };

  let msg = 'Automated checks failed on the changes you just made. Fix these before finishing:\n';
  for (const [name, out] of failures) {
    msg += `\n### ${name}\n${trim(out)}\n`;
  }
  process.stderr.write(msg);
  process.exit(2); // exit code 2 => message is fed back to Claude to act on
}

try { main(); } catch { process.exit(0); }
