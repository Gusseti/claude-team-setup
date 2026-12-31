#!/usr/bin/env node
// How a new workflow is written (owner 2026-12-31): one workflow per issue with the number in its name, and its steps shown as
// groups (Build, Review, Fix, ...) in the workflow list. A script that only calls another script with `workflow(...)` puts every
// agent in one group. PreToolUse hook of the Workflow tool, run by run-checks.js. A saved workflow (`name`) and a resumed run
// pass: neither is being written now. Self-check: node workflow-guard.selftest.js
'use strict';
const fs = require('fs');

/** What is wrong with a workflow script, as sentences; [] when nothing is. */
function faults(script) {
  const meta = (/export\s+const\s+meta\s*=\s*\{[\s\S]*?\n\}|export\s+const\s+meta\s*=\s*\{.*\}/.exec(script) || [])[0] || '';
  if (!meta) return []; // the tool itself refuses a script without meta
  const name = (/\bname\s*:\s*(["'`])(.*?)\1/.exec(meta) || [])[2] || '';
  const out = [];
  if (!/(^|-)issue-\d+(-|$)/.test(name) && !/no issue:/i.test(meta)) {
    out.push(`meta.name is '${name}': one workflow per issue, named 'issue-<number>-<what>' (for work that has no issue, write 'no issue: <why>' in meta.description)`);
  }
  if (!/\bphases\s*:\s*\[\s*\{/.test(meta)) out.push('meta.phases is missing: name the steps (Build, Review, Fix, Delta review) and give every agent() its phase');
  if (/\bworkflow\s*\(\s*(\{\s*scriptPath|["'`])/.test(script)) {
    out.push('it calls another workflow with workflow(...): the list then shows all agents in one group, without the steps. Put the steps in this script (copy the shared one and give the copy its own meta)');
  }
  return out;
}

function hook(input) {
  const t = (input && input.tool_input) || {};
  if (input.tool_name !== 'Workflow' || t.resumeFromRunId) return null;
  let script = t.script || '';
  if (t.scriptPath) { try { script = fs.readFileSync(t.scriptPath, 'utf8'); } catch { return null; } }
  const bad = faults(script);
  if (!bad.length) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `workflow-guard: ${bad.join('; ')}.` } };
}

module.exports = { faults, hook };
