#!/usr/bin/env node
// graphify PreToolUse hook — injects GRAPH_REPORT.md before file-exploration tools.
// MUST always exit 0 on any error path (fail open) so it never blocks Claude.

process.on('uncaughtException', () => process.exit(0));
process.on('unhandledRejection', () => process.exit(0));

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const EXPLORATION_TOOLS = new Set(['Grep', 'Glob', 'Read', 'Bash']);

function main() {
  // Read payload from stdin (Claude Code sends JSON here)
  let payload = {};
  try {
    const raw = fs.readFileSync(0, 'utf8');
    if (raw) payload = JSON.parse(raw);
  } catch { process.exit(0); }

  const toolName = payload.tool_name || payload.tool || '';
  if (!EXPLORATION_TOOLS.has(toolName)) process.exit(0);

  const cwd = payload.cwd || '';
  if (!cwd) process.exit(0);

  const reportPath = path.join(cwd, 'graphify-out', 'GRAPH_REPORT.md');
  if (!fs.existsSync(reportPath)) process.exit(0);

  // Temp-file dedup: once per session+project, expires after 4 hours
  const key = crypto.createHash('sha1')
    .update((payload.session_id || 'nosession') + '::' + cwd)
    .digest('hex').slice(0, 16);
  const flagFile = path.join(os.tmpdir(), `graphify-nav-${key}.flag`);

  if (fs.existsSync(flagFile)) {
    try {
      const age = Date.now() - fs.statSync(flagFile).mtimeMs;
      if (age < 4 * 60 * 60 * 1000) process.exit(0);
    } catch { process.exit(0); }
  }

  let report = '';
  try { report = fs.readFileSync(reportPath, 'utf8'); } catch { process.exit(0); }

  // Cap at 200 lines
  const lines = report.split('\n');
  const MAX = 200;
  const trimmed = lines.length > MAX
    ? lines.slice(0, MAX).join('\n') + `\n\n… (${lines.length - MAX} more lines — read graphify-out/GRAPH_REPORT.md for the full map)`
    : report;

  const msg = [
    '[graphify-nav] Graph map loaded. Navigate by structure — target files directly instead of broad scans:',
    '',
    trimmed,
    '',
    `Full report: ${reportPath}`,
  ].join('\n');

  try { fs.writeFileSync(flagFile, '1'); } catch {}

  process.stdout.write(msg);
  process.exit(0); // inject context and allow the tool to proceed (exit 2 would block)
}

main();
