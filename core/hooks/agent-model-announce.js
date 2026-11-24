#!/usr/bin/env node
// PreToolUse hook — announces which model a subagent will use when the orchestrator spawns one.
// Reads model from the agent's frontmatter so it stays in sync when agent defs change.

process.on('uncaughtException', () => process.exit(0));
process.on('unhandledRejection', () => process.exit(0));

const fs = require('fs');
const path = require('path');
const os = require('os');

// Only used when an agent file has no readable "model:" line. Keep in step with agents/*.md.
const FALLBACK_MODELS = {
  explorer:   'claude-haiku-5-5',
  frontend:   'claude-sonnet-5-5',
  backend:    'claude-sonnet-5-5',
  migration:  'claude-sonnet-5-5',
  tester:     'claude-sonnet-5-5',
  reviewer:   'claude-opus-5-5',
  documenter: 'claude-haiku-5-5',
  quick:      'claude-haiku-5-5',
  check:      'claude-haiku-5-5',
};

function readPayload() {
  try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); }
  catch { return {}; }
}

function getFrontmatterModel(agentType) {
  try {
    const file = path.join(os.homedir(), '.claude', 'agents', `${agentType}.md`);
    const content = fs.readFileSync(file, 'utf8');
    const match = content.match(/^---[\s\S]*?^model:\s*(.+?)$/m);
    if (match) return match[1].trim();
  } catch {}
  return null;
}

// The "## Model" line inside the agent's Output template is static text. If someone
// edits frontmatter `model:` without updating it, the agent reports a model it isn't
// running on — that is how `reviewer` drifted to "opus" while pinned to claude-fable-5.
function getTemplateModel(agentType) {
  try {
    const file = path.join(os.homedir(), '.claude', 'agents', `${agentType}.md`);
    const content = fs.readFileSync(file, 'utf8');
    const match = content.match(/^## Model\s*\n+\s*(\S.*?)\s*$/m);
    if (match) return match[1].trim();
  } catch {}
  return null;
}

function modelLabel(model) {
  if (!model) return 'default';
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
  const modelOverride = input.model || null;

  const definedModel = getFrontmatterModel(agentType) || FALLBACK_MODELS[agentType] || null;
  const activeModel = modelOverride || definedModel;

  const lines = [
    `[orchestrator] Spawning agent: ${agentType}`,
    `  model : ${modelLabel(activeModel)}${modelOverride ? ' (override)' : ''}`,
  ];

  if (input.description) {
    lines.push(`  task  : ${input.description}`);
  }

  // Fail loud on drift: the agent is about to report a model it is not running on.
  const templateModel = getTemplateModel(agentType);
  // A placeholder line ("<the model you are actually running as ...>") makes the agent
  // report its real model, so there is nothing to drift; only check hardcoded names.
  const isPlaceholder = templateModel && templateModel.startsWith('<');
  if (definedModel && templateModel && !isPlaceholder && templateModel !== definedModel) {
    lines.push(
      `  WARNING drift: frontmatter model is "${definedModel}" but the Output template reports "${templateModel}".`,
      `  Fix ~/.claude/agents/${agentType}.md so both agree.`
    );
  }

  process.stdout.write(lines.join('\n'));
  process.exit(0); // allow the tool to proceed (exit 2 would block it)
}

main();
