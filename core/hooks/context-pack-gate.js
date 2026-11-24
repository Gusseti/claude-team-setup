// PreToolUse hook for the Agent tool: an Opus or Fable builder (backend, frontend, migration, tester)
// may only start once its Haiku context pack exists on disk (owner rule 2026-11-13).
// The brief must name the pack (a path ending in -context.md) and the file must exist and be non-empty.
// Opt out for a task that needs no pack by writing "NO-PACK: <reason>" in the brief.
// Exit code 2 blocks the call and shows stderr to the caller.
const fs = require('fs');
const path = require('path');

let raw = '';
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let input;
  try { input = JSON.parse(raw); } catch { process.exit(0); }
  const ti = (input && input.tool_input) || {};
  const role = String(ti.subagent_type || '');
  const model = String(ti.model || '').toLowerCase();
  const prompt = String(ti.prompt || '');
  const builders = ['backend', 'frontend', 'migration', 'tester'];
  if (!builders.includes(role)) process.exit(0);
  if (!/opus|fable/.test(model)) process.exit(0);
  if (/NO-PACK:\s*\S/.test(prompt)) process.exit(0);

  const re = /([A-Za-z]:[\\/][^\s"'`)]*?-context\.md|(?:\.claude[\\/])?reports[\\/][^\s"'`)]*?-context\.md)/g;
  const found = prompt.match(re) || [];
  const cwd = input.cwd || process.cwd();
  const exists = (p) => {
    const candidates = path.isAbsolute(p) ? [p] : [path.resolve(cwd, p), path.resolve(cwd, '.claude', p)];
    return candidates.some((c) => { try { return fs.statSync(c).size > 0; } catch { return false; } });
  };

  if (found.length === 0) {
    process.stderr.write(
      'context-pack-gate: an ' + model + ' ' + role + ' builder needs a Haiku context pack first. ' +
      'Run the explorer in the FOREGROUND (run_in_background: false) or wait for its completion notification, ' +
      'then name the pack path (…-context.md) in this brief. If no pack is needed, add "NO-PACK: <reason>" to the brief.\n');
    process.exit(2);
  }
  const missing = found.filter((p) => !exists(p));
  if (missing.length) {
    process.stderr.write(
      'context-pack-gate: the context pack does not exist yet: ' + missing.join(', ') +
      '. Wait for the Haiku explorer to finish (do not start the builder in parallel with it), then retry.\n');
    process.exit(2);
  }
  process.exit(0);
});
