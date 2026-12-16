// PreToolUse hook for the front matter of a read-only helper agent (railway, sentry; owner 2026-12-16):
//   node "$HOME/.claude/hooks/helper-only.js" <script name>
// Its Bash may run `bash ~/.claude/gate/<script name> ...` and nothing else, with the output piped to plain text filters
// (grep, head, tail, wc, sort, uniq, cut). The rule in the agent's prompt is thus also a lock: no other program, no
// command substitution, no redirect to a file, no second command. Exit code 2 blocks the call and shows why.
'use strict';

/** The reason to refuse this command, or ''. Quoted text is data; what is outside the quotes is judged. */
function judgeHelper(command, script) {
  const cmd = String(command || '').trim();
  if (/[`\n\r]|\$\(|\$\{|<\(|>\(/.test(cmd.replace(/'[^']*'/g, "''"))) return 'no command substitution and no second line';
  const outer = cmd.replace(/'[^']*'/g, 'Q').replace(/"(?:[^"\\]|\\.)*"/g, 'Q');
  if (/['"]/.test(outer)) return 'a quote is not closed';
  const bare = outer.replace(/\s2>&1(?=\s|$)/g, ' ');
  if (/[<>;&]|\|\|/.test(bare)) return 'one command only, without a redirect';
  const [head, ...filters] = bare.split('|').map((s) => s.trim());
  const name = script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`^bash\\s+(?:~|\\$HOME|[A-Za-z]:/[\\w./-]+|/[\\w./-]+)/\\.claude/gate/${name}(?:\\s|$)`).test(head)) return `only \`bash ~/.claude/gate/${script} ...\` is allowed`;
  const bad = filters.find((f) => !/^(grep|head|tail|wc|sort|uniq|cut)(\s|$)/.test(f) || /\s(-o|--output)\b/.test(f) && /^sort/.test(f));
  return bad === undefined ? '' : `the filter '${bad.slice(0, 40)}' is not one of grep, head, tail, wc, sort, uniq, cut`;
}

if (require.main === module) {
  const script = process.argv[2] || '';
  let raw = '';
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    let input = {};
    try { input = JSON.parse(raw); } catch { /* judged as an empty command: refused */ }
    const why = judgeHelper((input.tool_input || {}).command, script);
    if (!why) process.exit(0);
    process.stderr.write(`helper-only: ${why}. Ask your caller when you need something else.\n`);
    process.exit(2);
  });
}
module.exports = { judgeHelper };
