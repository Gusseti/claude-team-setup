#!/usr/bin/env node
// PostToolUse hook — detects git push in Bash calls and spawns a detached
// background process that checks Railway for crashed containers 5 min later.

process.on('uncaughtException', () => process.exit(0));
process.on('unhandledRejection', () => process.exit(0));

const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

function readPayload() {
  try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); }
  catch { return {}; }
}

function isGitPush(command) {
  if (typeof command !== 'string') return false;
  return /\bgit\b.*\bpush\b/.test(command);
}

function alreadyScheduled(cwd) {
  const flagFile = path.join(os.tmpdir(), `railway-watch-${Buffer.from(cwd).toString('hex').slice(0, 16)}.flag`);
  if (fs.existsSync(flagFile)) {
    try {
      const age = Date.now() - fs.statSync(flagFile).mtimeMs;
      if (age < 10 * 60 * 1000) return true; // debounce: skip if scheduled within last 10 min
    } catch {}
  }
  return false;
}

function markScheduled(cwd) {
  const flagFile = path.join(os.tmpdir(), `railway-watch-${Buffer.from(cwd).toString('hex').slice(0, 16)}.flag`);
  try { fs.writeFileSync(flagFile, '1'); } catch {}
}

function main() {
  const payload = readPayload();
  if (payload.tool_name !== 'Bash') process.exit(0);

  const command = payload.tool_input?.command || '';
  if (!isGitPush(command)) process.exit(0);

  const cwd = payload.cwd || process.cwd();
  if (alreadyScheduled(cwd)) process.exit(0);

  const bgScript = path.join(os.homedir(), '.claude', 'hooks', 'railway-watch-bg.ps1');
  if (!fs.existsSync(bgScript)) process.exit(0);

  // Spawn detached PowerShell process — exits immediately, bg script runs independently
  const child = cp.spawn(
    'powershell.exe',
    ['-NonInteractive', '-WindowStyle', 'Hidden', '-File', bgScript, '-Cwd', cwd],
    { detached: true, stdio: 'ignore', windowsHide: true }
  );
  child.unref();

  markScheduled(cwd);

  process.stdout.write(
    '[railway-watch] Push detected — container health check scheduled in 5 min.\n' +
    `  Results will appear as a notification and in ${path.join(cwd, '.railway-watch.log')}`
  );
  process.exit(0); // allow tool result to pass through (exit 2 would block it)
}

main();
