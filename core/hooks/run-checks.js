#!/usr/bin/env node
// PreToolUse hook for Bash and PowerShell (owner 2026-12-21): runs several checks in one program, so a command starts one
// node process instead of one per check. On Windows the start of a process costs more than the checks themselves.
//
//   node run-checks.js <check.js> [<check.js> ...]      each a file of this folder that exports `hook(input)`
//
// `hook(input)` gives the hook answer (an object) or null. The checks run in the given order; the first refusal is the
// answer and ends the run, so the slow check (merge-guard.js, which asks GitHub) goes last. Otherwise the notes are joined
// and a changed command is passed on. A check that crashes refuses nothing and stops no other check, as when each had its
// own process. Self-check: node run-checks.selftest.js
'use strict';
const fs = require('fs');
const path = require('path');

/** One answer out of several that refuse nothing, or null. */
function join(outs) {
  const all = outs.map((o) => o && o.hookSpecificOutput).filter(Boolean);
  if (!all.length) return null;
  const notes = all.map((h) => h.additionalContext).filter(Boolean);
  return { hookSpecificOutput: { ...Object.assign({}, ...all), ...(notes.length ? { additionalContext: notes.join('\n') } : {}) } };
}

async function runAll(checks, input) {
  const outs = [];
  for (const [name, load] of checks) {
    try {
      const out = await load().hook(input);
      if (out && out.hookSpecificOutput && out.hookSpecificOutput.permissionDecision === 'deny') return out;
      outs.push(out);
    } catch (err) { console.error(`run-checks: ${name} failed: ${String((err && err.message) || err)}`); }
  }
  return join(outs);
}

async function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
  const out = await runAll(process.argv.slice(2).map((f) => [f, () => require(path.join(__dirname, path.basename(f)))]), input);
  if (out) process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

if (require.main === module) main();
module.exports = { join, runAll };
