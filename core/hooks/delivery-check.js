#!/usr/bin/env node
// PostToolUse hook for the Agent tool: the delivery check of orchestrate.md, run on every agent report.
//
// Why: the orchestrator had to run two git commands by hand after each builder report to see that the work was
// committed and pushed. Skipped once, a usage limit or a crash strands finished work in a worktree.
//
// A report that names `BRANCH: <name>` and `HEAD: <sha>` is checked against git:
//   - the branch exists and is at the commit the report names,
//   - that commit is pushed (origin/<branch> is the same commit; no fetch, a push from any worktree updates the ref),
//   - the worktree that has the branch checked out has no modified tracked file.
// A mismatch adds one line to the orchestrator's context. It never blocks and never changes anything.
// Skipped without a word: a report without both lines, `BRANCH: none`, a background dispatch (no report yet).
// Self-check: node delivery-check.selftest.js

const { execFileSync } = require('child_process');
const fs = require('fs');

process.on('uncaughtException', () => process.exit(0));

/** { branch, head } from a report text, or null when it names none. */
function parseReport(text) {
  const branch = (/^\s*BRANCH:\s*([A-Za-z0-9._\/-]+)/m.exec(text) || [])[1];
  const head = (/^\s*HEAD:\s*([0-9a-f]{7,40})\b/m.exec(text) || [])[1];
  return branch && head && branch !== 'none' ? { branch, head } : null;
}

/** The problems of one delivered branch, as short phrases (empty: delivered). */
function problems(cwd, { branch, head }) {
  const git = (args, dir = cwd) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const rev = (ref) => { try { return git(['rev-parse', '--verify', '-q', `${ref}^{commit}`]); } catch { return ''; } };
  const local = rev(`refs/heads/${branch}`);
  if (!local) return [`no local branch ${branch}`];
  const out = [];
  if (!local.startsWith(head)) out.push(`the report says HEAD ${head.slice(0, 9)} but the branch is at ${local.slice(0, 9)}`);
  const remote = rev(`refs/remotes/origin/${branch}`);
  if (!remote) out.push('not pushed (no origin branch)');
  else if (remote !== local) out.push(`not pushed (origin is at ${remote.slice(0, 9)}, the branch at ${local.slice(0, 9)})`);
  let worktree = '';
  for (const block of git(['worktree', 'list', '--porcelain']).split(/\r?\n\r?\n/)) {
    if (new RegExp(`^branch refs/heads/${branch.replace(/[.]/g, '\\.')}$`, 'm').test(block)) worktree = (/^worktree (.+)$/m.exec(block) || [])[1] || '';
  }
  if (worktree) {
    const dirty = git(['status', '--porcelain', '--untracked-files=no'], worktree).split(/\r?\n/).filter(Boolean).length;
    if (dirty) out.push(`${dirty} modified tracked file(s) not committed`);
  }
  return out;
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
  if (input.tool_name !== 'Agent') process.exit(0);
  const r = input.tool_response;
  const report = parseReport(typeof r === 'string' ? r : JSON.stringify(r || '').replace(/\\r/g, '').replace(/\\n/g, '\n'));
  if (!report) process.exit(0);
  let found;
  try { found = problems(input.cwd || process.cwd(), report); } catch { process.exit(0); }
  if (found.length) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `delivery-check: ${report.branch} is not delivered: ${found.join('; ')}. Have the builder commit and push before you check, review or merge.` } }));
  }
  process.exit(0);
}

if (require.main === module) main();
module.exports = { parseReport, problems };
