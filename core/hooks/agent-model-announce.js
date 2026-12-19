#!/usr/bin/env node
// PreToolUse hook — announces which model a subagent will use when the orchestrator spawns one.
// There are no predefined agents (owner 2026-12-19), so the model comes from the call; a call that names none runs on the
// model of the caller, and the line says so.

process.on('uncaughtException', () => process.exit(0));
process.on('unhandledRejection', () => process.exit(0));

const fs = require('fs');

function readPayload() {
  try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); }
  catch { return {}; }
}

function modelLabel(model) {
  if (!model) return 'not named: the agent runs on your own model. Name it: haiku, sonnet or opus';
  const m = model.toLowerCase();
  if (m.includes('opus'))   return `opus   (${model})`;
  if (m.includes('sonnet')) return `sonnet (${model})`;
  if (m.includes('haiku'))  return `haiku  (${model})`;
  if (m.includes('fable'))  return `fable  (${model})`;
  return model;
}

function main() {
  const payload = readPayload();
  if (payload.tool_name !== 'Agent') process.exit(0);

  const input = payload.tool_input || {};
  const agentType = input.subagent_type || 'general-purpose';

  const lines = [
    `[orchestrator] Spawning agent: ${agentType}`,
    `  model : ${modelLabel(input.model)}`,
  ];

  if (input.description) {
    lines.push(`  task  : ${input.description}`);
  }

  process.stdout.write(lines.join('\n'));
  process.exit(0); // allow the tool to proceed (exit 2 would block it)
}

main();
