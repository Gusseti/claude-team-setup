// Self-check for helper-only.js: node helper-only.selftest.js (nothing is run)
const assert = require('assert');
const { judgeHelper } = require('./helper-only');
const S = 'railway-read.sh';
const G = 'bash ~/.claude/gate/railway-read.sh';
for (const c of [
  `${G} logs -e staging -s api`,
  `${G} logs -e staging -s api --filter '@level:error; $(x) | rm' 2>&1 | grep -i timeout | head -20`,
  `bash "$HOME/.claude/gate/railway-read.sh" logs`.replace(/"/g, ''),
  `bash D:/cfg/.claude/gate/railway-read.sh services -e staging`,
]) assert.strictEqual(judgeHelper(c, S), '', `should allow: ${c}`);
for (const c of [
  '', 'railway logs -e staging', 'railway variables', `${G} logs; railway down`, `${G} logs && rm -rf x`, `${G} logs | xargs rm`,
  `${G} logs > out.txt`, `${G} logs "$(railway variables)"`, `${G} logs \`id\``, `${G} logs\nrailway down`, `${G} logs & railway up`,
  `${G} logs || railway up`, `${G}x logs`, `echo bash ~/.claude/gate/railway-read.sh`, `${G} logs | sort -o x`, `${G} logs 'open`,
  'bash ~/.claude/gate/sentry-read.sh x', 'PATH=/x bash ~/.claude/gate/railway-read.sh logs',
]) assert.ok(judgeHelper(c, S), `should refuse: ${c}`);
console.log('helper-only selftest: ok');
