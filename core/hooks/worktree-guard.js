#!/usr/bin/env node
// PreToolUse hook for Bash and PowerShell (learn S49-3, 2026-12-12): refuses a command that removes a worktree by hand.
//
// Why: a `node_modules` folder in a worktree is a junction to the shared install, so `git worktree remove` or a
// recursive delete follows it and wipes the install of every thread. The written rule did not stop it. The one way to
// remove a worktree is `bash ~/.claude/gate/clean-worktrees.sh` (it unlinks the junctions first); a command that only
// runs that script holds neither form below and passes.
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

const HOW = 'Remove a worktree only with `bash ~/.claude/gate/clean-worktrees.sh --apply <name>` (dry run without --apply): it unlinks the node_modules junctions first, so the shared install stays (learn S49-3).';
const LEAD = /^\s*(?:[({]\s*|(?:then|do|else|sudo|time|command)\s+|[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/;
const GIT_REMOVE = /^(?:\S*[\\/])?git(?:\.exe)?\s+(?:(?:-[Cc]\s+)?\S+\s+)*?worktree\s+remove\b/i;
const DELETE = /^(?:\S*[\\/])?(rm|rmdir|rd|del|erase|ri|remove-item)(?:\.exe)?(?=\s|$)/i;
const RECURSIVE = /(^|\s)(-[a-qs-z]*r[a-z]*|--recursive|-recurse|\/s)(?=\s|$)/i;

/** The worktrees folder parts to look for, lower case with forward slashes and no trailing slash. */
function worktreeParts(extra) {
  return ['.claude/worktrees'].concat(String(extra || '').split(',').map((p) => p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()).filter(Boolean));
}

/** A short reason when the command removes a worktree by hand, else ''. */
function judgeCommand(cmd, extra) {
  const parts = worktreeParts(extra);
  for (const raw of String(cmd || '').split(/;|&&|\|\||\||\r?\n/)) {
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
    extra = team('TEAM_WORKTREES_DIR') || '';
  } catch { /* no config: block, default folder */ }
  return { mode: ['warn', 'off'].includes(m) ? m : 'block', extra };
}

/** The hook answer for a tool call, or null (also called by run-checks.js). */
async function hook(input) {
  const cmd = input && input.tool_input && input.tool_input.command;
  // The config is read only for a command that holds a removal word at all.
  if (!cmd || !/worktree|\brm\b|rmdir|\brd\b|\bdel\b|erase|\bri\b|remove-item/i.test(cmd)) return null;
  const { mode, extra } = await setup(input.cwd);
  if (mode === 'off') return null;
  const reason = judgeCommand(cmd, extra);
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
