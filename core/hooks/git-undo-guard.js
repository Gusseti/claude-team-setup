#!/usr/bin/env node
// PreToolUse check for Bash and PowerShell, run by run-checks.js (owner 2026-12-24): refuses a git command that throws away work
// which cannot be brought back, or overwrites commits on the server.
//
// Why: the written rule forbade these, and in three days they still ran about 25 times. Many threads work side by side, and a
// stash is shared by all worktrees, so one such command can take the work of somebody else.
//
// Refused: reset --hard/--merge/--keep, clean (not a dry run), restore of files in the worktree, checkout of files and
// checkout --force, switch --discard-changes/--force, every stash command except list, show and create, and a push that forces.
// Free: checkout and switch of a branch, checkout --ours/--theirs (a merge conflict), reset without --hard, restore --staged.
// The words inside a commit message, a search or an echo are not a command and pass (segments() of role-guard.js).
// It reads the command text, not what a script does. The owner can run such a command in their own terminal.
// Self-check: node git-undo-guard.selftest.js
'use strict';
const { segments, callOf } = require('./role-guard.js');

const GIT = /^(?:.*[\\/])?git(?:\.exe)?$/i;
const INSTEAD = {
  reset: 'To undo a commit, commit the opposite (`git revert`); to start clean, ask the lead for a fresh worktree.',
  clean: 'Look first (`git clean -n`), then delete the files that your own command made, by name.',
  restore: 'To undo your own edit, edit the file back, or save the difference first: `git diff -- <file> > <scratchpad>/x.patch`, then `git apply -R` it.',
  stash: 'The stash is shared by all worktrees. Set work aside with a commit on your own branch.',
  push: 'Merge the remote branch in and push normally.',
};
INSTEAD.checkout = INSTEAD.restore;
INSTEAD.switch = 'Commit your work first, then switch without that option.';

/** Is a long option (also shortened, as git allows) or a letter in a group of short options there? */
const has = (args, long, letter) => args.some((a) => (a.startsWith('--') ? a.length > 3 && long.some((l) => l.startsWith(a.split('=')[0])) : !!letter && new RegExp(`^-[a-zA-Z]*${letter}`).test(a)));

/** The name of the git command when the call is refused, else ''. `w`: the words after `git`. */
function judgeCall(w) {
  let i = 0;
  while (i < w.length && w[i].startsWith('-')) i += /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/.test(w[i]) ? 2 : 1;
  const name = w[i];
  const all = w.slice(i + 1);
  const dash = all.indexOf('--');
  const opts = (dash < 0 ? all : all.slice(0, dash)).filter((a) => a.startsWith('-'));
  if (has(opts, ['--help'], '') || opts.includes('-h')) return '';
  let bad = false;
  if (name === 'reset') bad = has(opts, ['--hard', '--merge', '--keep']);
  else if (name === 'clean') bad = !has(opts, ['--dry-run'], 'n');
  else if (name === 'restore') bad = !has(opts, ['--staged'], 'S') || has(opts, ['--worktree'], 'W');
  else if (name === 'checkout') bad = !has(opts, ['--ours', '--theirs']) && (has(opts, ['--force'], 'f') || dash >= 0 && dash < all.length - 1 || all.includes('.'));
  else if (name === 'switch') bad = has(opts, ['--force', '--discard-changes'], 'f');
  else if (name === 'stash') bad = !/^(list|show|create)$/.test(all[0] || '');
  else if (name === 'push') bad = has(opts, ['--force', '--force-with-lease', '--force-if-includes', '--mirror'], 'f') || all.some((a) => /^\+./.test(a));
  return bad ? name : '';
}

/** The reason to refuse a command, else ''. */
function judgeCommand(cmd) {
  for (const seg of segments(cmd)) {
    const w = callOf(seg, GIT);
    const name = w && judgeCall(w);
    if (name) return `\`git ${name}\` in this form throws away work that cannot be brought back, so it is blocked for everybody (owner). ${INSTEAD[name]}`;
  }
  return '';
}

/** The hook answer for a tool call, or null (called by run-checks.js). */
function hook(input) {
  const cmd = input && input.tool_input && input.tool_input.command;
  if (!cmd || !/\bgit\b/i.test(cmd)) return null;
  const reason = judgeCommand(cmd);
  return reason ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `git-undo-guard: ${reason}` } } : null;
}

if (require.main === module) {
  let input = {};
  try { input = JSON.parse(require('fs').readFileSync(0, 'utf8')); } catch { /* no input: nothing to judge */ }
  const out = hook(input);
  if (out) process.stdout.write(JSON.stringify(out));
}
module.exports = { judgeCommand, hook };
