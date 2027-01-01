#!/usr/bin/env node
// PreToolUse hook for Bash and PowerShell (owner 2026-12-23): refuses the old way to run a job that has a `slipway` command, and names that command.
//
// Why: the written rule left some calls of the scripts behind `slipway`. They skip what the command adds (which tests need the
// real database, the turn of a landing), and two ways to do one thing drift apart.
//
// Refused, as a command an agent types itself:
//   - an installed script (a path with .claude/gate/): jt.sh, land.sh, new-worktree.sh, own-prisma-client.sh, and check-receipt.sh
//     without an option `slipway check` lacks (--delta, --dry-run, --fresh, --serial);
//   - a raw `npx jest` that runs tests, in a project with a .claude/team-setup.env. In another folder test-queue-wrap.js queues it.
// Not refused: the scripts as slipway, a landing or a project script calls them; the text of a file, a message, a search or a
// `--check '<command>'`; `--help`, `--listTests`, `bash -n`; a script in the setup repository itself.
// Mode: TEAM_OLD_COMMANDS (environment or machine file): `block` (default), `warn` (a note, the command runs) or `off`.
// It is a text check: a path in a variable is not seen. Self-check: node old-commands.selftest.js
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { segments } = require('./role-guard.js');

const BEFORE = String.raw`^(?:(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"']*)|timeout(?:\s+-\S+)*\s+\S+|nohup|env|time|command|exec|if|then|do|else|!|&)\s+)*`;
const SCRIPT = new RegExp(`${BEFORE}(?:(?:\\S*/)?(?:ba|z|da)?sh(?:\\.exe)?["']?\\s+(?:-(?!\\w*n)\\w+\\s+)*)?["']?[^\\s"']*\\.claude/gate/(jt|land|check-receipt|new-worktree|own-prisma-client)\\.sh["']?(?=\\s|$)(.*)$`, 's');
const HEAVY = /^(.*?\.claude\/gate\/heavy\.sh["']?\s+(?:--gpu\s+)?)/s;
const JEST = new RegExp(`${BEFORE}npx\\s+(?:--no-install\\s+)?jest(?=\\s|$)(.*)$`, 's');
const NEW = {
  jt: '`slipway test [<files>]`: from any folder of the worktree, with the same options. It takes paths of files or folders, not a part of a name, and finds out by itself which files need the real database',
  land: "`slipway land <pr> --close <issue> --note '<text>'`, with `--check '<command>'` for a test command of your own",
  'check-receipt': "`slipway check` before the review; `slipway check --full [<pr>] [--check '<command>']` for the full check",
  'new-worktree': '`slipway worktree <name> <branch> [<base>]`',
  'own-prisma-client': '`slipway worktree --own-client [--check]`',
};

/** The old commands in a command: [{ old, use }]. `project`: the folder belongs to a project of this setup. */
function find(cmd, project) {
  const out = [];
  // The text of a --check is the caller's own test command: a landing runs it as it stands.
  const own = cmd.replace(/(\s--check[=\s]+)(?:'[^']*'|"(?:\\.|[^"\\])*")/gs, '$1own');
  for (const raw of segments(own)) {
    const seg = raw.replace(/\\(?=[\w.])/g, '/').replace(HEAVY, '');
    const s = SCRIPT.exec(seg);
    if (s) {
      if (/(?:^|\s)(?:--help|-h)(?=\s|$)/.test(s[2])) continue;
      if (s[1] === 'check-receipt' && /(?:^|\s)--(?:delta|dry-run|fresh|serial)(?=\s|$)/.test(s[2])) continue;
      out.push({ old: `${s[1]}.sh`, use: NEW[s[1]] });
      continue;
    }
    const j = project && JEST.exec(seg);
    if (j && !/--(?:listTests|version|help|showConfig|clearCache)\b/.test(j[1])) out.push({ old: 'npx jest', use: NEW.jt });
  }
  return out;
}

function inProject(cwd) {
  for (let d = path.resolve(cwd || process.cwd()); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.claude', 'team-setup.env'))) return true;
    if (d === path.dirname(d)) return false;
  }
}

async function modeOf(cwd) {
  let m = process.env.TEAM_OLD_COMMANDS || '';
  try {
    const { teamConfig } = await import(pathToFileURL(path.join(__dirname, '..', 'gate', 'config.mjs')).href);
    m = m || teamConfig(cwd || process.cwd())('TEAM_OLD_COMMANDS') || '';
  } catch { /* no config: block */ }
  return ['warn', 'off'].includes(m) ? m : 'block';
}

/** The hook answer for a tool call, or null (also called by run-checks.js). */
async function hook(input) {
  const cmd = input && input.tool_input && input.tool_input.command;
  // Most commands hold none of these words and cost nothing more.
  if (!cmd || !/\b(?:jt|land|check-receipt|new-worktree|own-prisma-client)\.sh\b|\bnpx\s+(?:--no-install\s+)?jest\b/.test(cmd)) return null;
  const found = find(cmd, inProject(input.cwd));
  if (!found.length) return null;
  const mode = await modeOf(input.cwd);
  if (mode === 'off') return null;
  const seen = new Map(found.map((f) => [f.old, f.use]));
  const text = `${[...seen].map(([old, use]) => `\`${old}\` is the old way. Use ${use}.`).join(' ')} \`slipway\` alone lists its commands.`;
  return mode === 'block'
    ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `old-commands: nothing ran. ${text}` } }
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `old-commands (warning, the command runs): ${text}` } };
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
module.exports = { find, hook };
