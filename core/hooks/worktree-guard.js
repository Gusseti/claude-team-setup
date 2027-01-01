#!/usr/bin/env node
// PreToolUse hook for Bash and PowerShell (learn S49-3, 2026-12-12): refuses a command that removes a worktree by hand, and one of a
// subagent that makes a worktree or a Prisma client (`slipway worktree` and the two scripts behind it): the lead does that.
//
// Why: a `node_modules` folder in a worktree is a junction to the shared install, so `git worktree remove` or a
// recursive delete follows it and wipes the install of every thread. The written rule did not stop it. Nobody
// removes a worktree by hand: Slipway does it when the work is merged (it unlinks the junctions first).
//
// A command is refused when one of its parts (split at `;`, `&&`, `||`, `|` and new lines) is
//   - `git ... worktree remove`, from any folder, or
//   - a recursive delete (rm -r/-rf/-R/--recursive, Remove-Item -Recurse and its aliases, rmdir or rd /s) that names a
//     path in the worktrees folder (`.claude/worktrees` by default; TEAM_WORKTREES_DIR of the config adds its folder).
// The words inside a search or an echo (`grep "git worktree remove" docs/`) are not a command and pass.
// Mode: TEAM_WORKTREE_GUARD (environment or machine file): `block` (the default: a wiped install cannot be taken
// back), `warn` (one line of context, the command runs) or `off`.
// It is a text check, not a proof: a path in a variable or a delete inside a script is not seen. Self-check: node worktree-guard.selftest.js

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const HOW = 'Leave the worktree: Slipway removes it by itself when its work is merged, and its Cleanup page has a Remove button for the owner. It unlinks the node_modules junctions first, so the shared install stays (learn S49-3).';
const LEAD = /^\s*(?:[({]\s*|(?:then|do|else|sudo|time|command)\s+|[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/;
const GIT_REMOVE = /^(?:\S*[\\/])?git(?:\.exe)?\s+(?:(?:-[Cc]\s+)?\S+\s+)*?worktree\s+remove\b/i;
const DELETE = /^(?:\S*[\\/])?(rm|rmdir|rd|del|erase|ri|remove-item)(?:\.exe)?(?=\s|$)/i;
const RECURSIVE = /(^|\s)(-[a-qs-z]*r[a-z]*|--recursive|-recurse|\/s)(?=\s|$)/i;

// A script counts after a shell (not `bash -n`, which only reads it) or `./`: a bare path is as often the argument of a reading command.
const SCRIPT = /(?:(?:\S*[\\/"'])?(?:ba|z|da)?sh(?:\.exe)?["']?\s+(?:(?:-o\s+(?!noexec)\w+|--[\w-]+|-[a-mo-z]+)\s+)*\S*?|["']?\.[\\/]\S*?)(?:new-worktree|own-prisma-client|slipway-worktree)\.sh/;
const COMMAND = /(?:(?:\S*[\\/"'])?(?:ba|z|da)?sh(?:\.exe)?["']?\s+)?["']?[^\s"'=]*?slipway(?:\.sh|\.ps1)?["']?\s+worktree/;
const MAKES = new RegExp(`^(?:(?:\\w+=\\S*|timeout\\s+\\S+|nohup|env|time|command|exec|if|then|do|else|!)\\s+)*(?:${SCRIPT.source}|${COMMAND.source})(?=["'\\s]|$)(?!.*\\s(?:--check|--help|-h|remove|--remove)(?:\\s|$))`, 'i');

/** The worktrees folder parts to look for, lower case with forward slashes and no trailing slash. */
function worktreeParts(extra) {
  return ['.claude/worktrees'].concat(String(extra || '').split(',').map((p) => p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()).filter(Boolean));
}

/** A short reason when the command removes a worktree by hand, else ''. */
function judgeCommand(cmd, extra) {
  const parts = worktreeParts(extra);
  // The parts of the line, and the commands it hands to a shell or to `slipway chain`.
  for (const raw of [...String(cmd || '').split(/;|&&|\|\||\||\r?\n/), ...require('./role-guard.js').segments(cmd)]) {
    const seg = raw.replace(LEAD, '');
    if (GIT_REMOVE.test(seg)) return `the command runs \`git worktree remove\`. ${HOW}`;
    const del = DELETE.exec(seg);
    if (!del || !RECURSIVE.test(seg)) continue;
    const flat = seg.replace(/\\/g, '/').toLowerCase();
    const p = parts.find((x) => flat.includes(x));
    if (p) return `the command deletes a folder under ${p} with a recursive \`${del[1]}\`. ${HOW}`;
  }
  return '';
}

async function setup(cwd) {
  let m = process.env.TEAM_WORKTREE_GUARD || '';
  let extra = '';
  try {
    const { teamConfig } = await import(pathToFileURL(path.join(__dirname, '..', 'gate', 'config.mjs')).href);
    const team = teamConfig(cwd || process.cwd());
    m = m || team('TEAM_WORKTREE_GUARD') || '';
    // In another project the machine's folder stays protected too: it can hold the shared install.
    extra = [team('TEAM_WORKTREES_DIR'), team.other ? team.own('TEAM_WORKTREES_DIR') : ''].filter(Boolean).join(',');
  } catch { /* no config: block, default folder */ }
  return { mode: ['warn', 'off'].includes(m) ? m : 'block', extra };
}

/** The hook answer for a tool call, or null (also called by run-checks.js). */
async function hook(input) {
  const cmd = input && input.tool_input && input.tool_input.command;
  // The config is read only for a command that holds one of these words at all.
  if (!cmd || !/worktree|own-prisma-client|\brm\b|rmdir|\brd\b|\bdel\b|erase|\bri\b|remove-item/i.test(cmd)) return null;
  const { mode, extra } = await setup(input.cwd);
  if (mode === 'off') return null;
  const reason = judgeCommand(cmd, extra) || (input.agent_id && require('./role-guard.js').segments(cmd).some((seg) => MAKES.test(seg))
    ? 'a subagent makes no worktree and no Prisma client: the lead does. Work in the folder your brief names, and report `REGENERATE: needed` when tests need the new schema.' : '');
  if (!reason) return null;
  return mode === 'block'
    ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `worktree-guard: ${reason}` } }
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `worktree-guard (warning, command not refused): ${reason}` } };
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
module.exports = { judgeCommand, hook };
