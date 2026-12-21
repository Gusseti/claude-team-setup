#!/usr/bin/env node
// PreToolUse hook for Bash and PowerShell (learn G60, R154, 2026-11-25): refuses a command that would print a file of
// the secrets folder into the tool output, where it stays in the session log.
//
// Why: a live-check subagent printed a staging API key once into tool output. It read the key file with a plain reader
// and tried to hide the key with a redaction pattern that did not match the key's format.
//
// A command is refused when, outside every command substitution `$( ... )` or backticks and outside an input redirect
// `< <file>`, it names a path under a secrets folder (`.claude/secrets/` by default; TEAM_SECRETS_DIRS adds more,
// comma-separated path parts) AND it uses a reader that prints (cat, head, tail, sed, awk, grep, less, more, type, nl,
// cut, od, xxd, strings, Get-Content, gc, Select-String, sls), or echo or printf a value read from such a file through a
// substitution. Echoing the path itself prints no secret and is allowed. Allowed: `curl -H "x: $(cat <file>)"`,
// `sudo -S cmd < <file>`, a path in an argument of a command that does not print it (`cp`, `ls`, `test -f`).
// Mode: TEAM_SECRET_PRINT_GUARD (environment or machine file): `block` (the default: a leak cannot be taken back, so
// a warning before the run would not help), `warn` (one line of context, the command runs) or `off`.
// It is a text check, not a proof: a reader through an alias or a script is not seen. Self-check: node secret-print-guard.selftest.js

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const READERS = /(^|[\s;|&(!{])(cat|head|tail|sed|awk|gawk|grep|egrep|rg|less|more|type|nl|cut|od|xxd|hexdump|strings|tac|get-content|gc|select-string|sls)(\.exe)?(?=\s|$)/i;

/** The command text with substitutions and input redirects taken out (nested `$( )` are removed from the inside out). */
function outerText(cmd) {
  let s = String(cmd || '');
  let prev;
  do { prev = s; s = s.replace(/\$\([^()]*\)/g, ' '); } while (s !== prev);
  s = s.replace(/`[^`]*`/g, ' ');
  s = s.replace(/(^|[^<0-9])<\s*("[^"]*"|'[^']*'|[^\s;|&]+)/g, '$1 ');
  return s;
}

/** The secrets folder parts to look for, lower case with forward slashes. */
function secretParts(extra) {
  return ['.claude/secrets/'].concat(String(extra || '').split(',').map((p) => p.trim().replace(/\\/g, '/').toLowerCase()).filter(Boolean));
}

/** A short reason when the command prints a secrets file, else ''. */
function judgeCommand(cmd, extra) {
  const parts = secretParts(extra);
  // An echo or printf whose own arguments hold the secret (also through a substitution) prints it.
  for (const seg of String(cmd || '').replace(/\\/g, '/').toLowerCase().split(/;|&&|\|\||\||\n/)) {
    const p = parts.find((x) => seg.includes(x));
    if (p && /^\s*(echo|printf|write-output|write-host)\b/.test(seg) && !outerText(seg).includes(p)) return `the command prints a value read from a file under ${p} with \`${seg.trim().split(/\s+/)[0]}\`. Pass the file only into the command that uses it, never into echo or printf (learn R154).`;
  }
  // A reader and a secrets path in one pipeline, outside substitutions and input redirects. A pipe joins: `cat <file> | sed` prints.
  let part = '';
  let reader = '';
  for (const seg of outerText(cmd).replace(/\\/g, '/').toLowerCase().split(/;|&&|\|\||\n/)) {
    const p = parts.find((x) => seg.includes(x));
    const r = p && (READERS.exec(seg) || [])[2];
    if (r) { part = p; reader = r; break; }
  }
  if (!reader) return '';
  return `the command names a file under ${part} and runs \`${reader}\`, which would print it into the tool output. Read the file inside the command that uses it ("$(cat <file>)" as an argument, or "< <file>" as input), never on its own; test a redaction pattern on a dummy value, never on the key (learn R154).`;
}

async function mode() {
  let m = process.env.TEAM_SECRET_PRINT_GUARD || '';
  let extra = process.env.TEAM_SECRETS_DIRS || '';
  try {
    const { teamConfig } = await import(pathToFileURL(path.join(__dirname, '..', 'gate', 'config.mjs')).href);
    const team = teamConfig(process.cwd());
    m = m || team('TEAM_SECRET_PRINT_GUARD') || '';
    extra = extra || team('TEAM_SECRETS_DIRS') || '';
  } catch { /* no config: block, default folder */ }
  return { mode: ['warn', 'off'].includes(m) ? m : 'block', extra };
}

/** The hook answer for a tool call, or null (also called by run-checks.js). */
async function hook(input) {
  const cmd = input && input.tool_input && input.tool_input.command;
  if (!cmd) return null;
  // The default folder is checked first without the config; the config is read only for a hit or when extra folders are set in the environment.
  if (!judgeCommand(cmd, process.env.TEAM_SECRETS_DIRS) && !/secret|vault|token|key/i.test(cmd)) return null;
  const { mode: m, extra } = await mode();
  if (m === 'off') return null;
  const reason = judgeCommand(cmd, extra);
  if (!reason) return null;
  return m === 'block'
    ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `secret-print-guard: ${reason}` } }
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `secret-print-guard (warning, command not refused): ${reason}` } };
}

async function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
  const out = await hook(input);
  if (out) process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

if (require.main === module) {
  process.on('uncaughtException', () => process.exit(0));
  main();
}
module.exports = { judgeCommand, outerText, hook };
