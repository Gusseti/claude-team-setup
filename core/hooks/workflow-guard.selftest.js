#!/usr/bin/env node
// Self-check of workflow-guard.js, through run-checks.js as the hook is wired: node workflow-guard.selftest.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const script = (name, extra = '', body = '') =>
  `export const meta = {\n  name: '${name}',\n  description: 'x${extra}',\n  phases: [{ title: 'Build' }],\n}\n${body}`;
const ask = (tool_input, tool_name = 'Workflow') => {
  const out = execFileSync('node', [path.join(__dirname, 'run-checks.js'), 'workflow-guard.js'], { input: JSON.stringify({ tool_name, tool_input }) }).toString();
  return out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : '';
};

assert.strictEqual(ask({ script: script('issue-12-fix-labels') }), '');
assert.match(ask({ script: script('delete-epic-second-wave') }), /one workflow per issue/);
assert.strictEqual(ask({ script: script('audit', ', no issue: a one-off audit') }), '');
assert.match(ask({ script: "export const meta = { name: 'issue-12-x', description: 'x' }\nawait agent('a')" }), /meta\.phases is missing/);
assert.match(ask({ script: script('issue-12-x', '', "return await workflow({ scriptPath: 'C:/r.js' }, args)") }), /one group/);
assert.match(ask({ script: script('issue-12-x', '', "return await workflow('saved', args)") }), /one group/);
assert.strictEqual(ask({ script: script('issue-12-x', '', "await agent('read how the workflow (build, review) runs')") }), '');

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wfg-')), 'w.js');
fs.writeFileSync(file, script('issue-runner'));
assert.match(ask({ scriptPath: file }), /meta\.name is 'issue-runner'/);
assert.strictEqual(ask({ scriptPath: file, resumeFromRunId: 'wf_abc123' }), '');
assert.strictEqual(ask({ name: 'deep-research' }), '');
assert.strictEqual(ask({ script: script('nothing') }, 'Bash'), '');
fs.rmSync(path.dirname(file), { recursive: true, force: true });
console.log('workflow-guard: ok');
