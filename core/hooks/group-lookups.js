#!/usr/bin/env node
// PreToolUse(Bash, through run-checks.js) and PostToolUse(Read|Grep|Glob): after two single look-ups in a row, one note that the next independent ones go
// in one call (owner 2026-12-11, token cost: every call re-reads the whole history). Fails open.
const fs = require('fs');
const path = require('path');

const LOOK = /^(?:grep|rg|cat|sed -n|head|tail|ls|find|wc|git (?:-C \S+ )?(?:diff|show|log|grep|status|ls-files)|gh (?:pr|issue) (?:view|list|diff))\b/;

// One plain look-up. A command that already joins several (; && || or a newline) is grouped, so it does not count.
function isLook(name, input) {
  if (name === 'Read' || name === 'Grep' || name === 'Glob') return true;
  if (name !== 'Bash' || typeof input?.command !== 'string') return false;
  const cmd = input.command.trim().replace(/^cd [^;&\n]+(?:&&|;)\s*/, '');
  return LOOK.test(cmd) && !/;|&&|\|\||\n/.test(cmd.replace(/"[^"]*"|'[^']*'/g, ''));
}

// Model answers at the end of the transcript that were exactly one look-up each.
function streak(lines, self) {
  const byId = new Map();
  for (const line of lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; } // the first line of a tail is cut
    if (d.type === 'user' && typeof d.message?.content === 'string') byId.clear(); // a new prompt starts over
    if (d.type !== 'assistant' || !d.message?.id) continue;
    const uses = byId.get(d.message.id) || [];
    for (const b of Array.isArray(d.message.content) ? d.message.content : []) if (b.type === 'tool_use') uses.push(b);
    byId.set(d.message.id, uses);
  }
  let n = 0;
  // Before the call its own answer can be in the transcript or not: it never counts there.
  if (self) for (const [id, uses] of byId) if (uses.some((u) => u.id === self)) byId.delete(id);
  for (const uses of [...byId.values()].reverse()) {
    if (uses.length !== 1 || !isLook(uses[0].name, uses[0].input)) break;
    n++;
  }
  return n;
}

// At the second one, then every sixth.
const due = (n) => n % 6 === 2;

function tail(file, bytes = 200000) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, bytes));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    return buf.toString('utf8').split('\n');
  } finally { fs.closeSync(fd); }
}

/** The note as a hook answer, or null (also called by run-checks.js). */
function hook(p) {
  if (!isLook(p.tool_name, p.tool_input) || !p.transcript_path) return null;
  const file = p.agent_id
    ? p.agent_transcript_path || path.join(p.transcript_path.replace(/\.jsonl$/, ''), 'subagents', `agent-${p.agent_id}.jsonl`)
    : p.transcript_path;
  if (!fs.existsSync(file)) return null;
  const event = p.hook_event_name === 'PreToolUse' ? 'PreToolUse' : 'PostToolUse';
  if (!due(streak(tail(file), event === 'PreToolUse' ? p.tool_use_id : null))) return null;
  return { hookSpecificOutput: { hookEventName: event, additionalContext:
    'Two or more single look-ups in a row. List what you still need to see; the look-ups that do not depend on an earlier answer go together now: several tool calls in one message, or one Bash command.' } };
}

if (require.main === module) {
  try { const out = hook(JSON.parse(fs.readFileSync(0, 'utf8'))); if (out) process.stdout.write(JSON.stringify(out)); } catch {}
  process.exitCode = 0;
}
module.exports = { hook, isLook, streak, due };
