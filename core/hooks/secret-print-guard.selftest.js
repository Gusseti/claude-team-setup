// Self-check for secret-print-guard.js: node secret-print-guard.selftest.js (no files read, no commands run).
const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');
const { judgeCommand } = require('./secret-print-guard');

const S = '~/.claude/secrets/staging-key.txt';
const refused = [
  `cat ${S}`,
  `cat "$HOME/.claude/secrets/staging-key.txt"`,
  `grep api_key ${S}`,
  `sed -n 2p ${S} | sed 's/=.*/=***/'`,
  `head -c 40 ${S}`,
  `echo "key: $(cat ${S})"`,
  `Get-Content D:\\agent\\.claude\\secrets\\staging-key.txt`,
  `cd /tmp && cat ${S}`,
  `slipway chain 'cat ${S}'`,
  `slipway chain 'echo $(cat ${S})'`,
  `slipway chain 'ls -l' 'Show :: head -c 40 ${S}'`,
  `bash ~/.claude/gate/slipway.sh chain 'true' + 'grep k ${S}'`,
  `bash -c 'cat ${S}'`,
  `bash -c 'echo $(cat ${S})'`,
  `bash -c "echo $(cat ${S})"`,
  `/bin/sh -lc "printf %s $(cat ${S})"`,
  `slipway chain "curl -s -H 'x-api-key: $(cat ${S})' https://api.example.test/"`,
  `slipway chain --go-on "curl -H \\"k: \`cat ${S}\`\\" u"`,
];
const allowed = [
  `curl -s -H "x-api-key: $(cat ${S})" https://api.example.test/api/version`,
  `curl -s -H "x-api-key: \`cat ${S}\`" https://api.example.test/`,
  `sudo -S -p '' whoami < ${S}`,
  `test -f ${S} && echo present`,
  `ls -l ~/.claude/secrets/`,
  `cat README.md`,
  `echo "key file: ${S}"`,
  `test -r ${S} || echo "missing: ${S}"`,
  `grep -rn secrets docs/`,
  `slipway chain 'curl -s -H "x-api-key: $(cat ${S})" https://api.example.test/'`,
  `slipway chain 'sudo -S -p x whoami < ${S}' 'test -f ${S}'`,
  `slipway chain 'ls -l' && curl -s -H "x-api-key: $(cat ${S})" https://api.example.test/`,
  `bash -c 'curl -s -H "x-api-key: $(cat ${S})" https://api.example.test/'`,
  `bash -c "curl -s -H 'k: $(cat ${S})' https://api.example.test/"`,
  `bash -c "echo ${S}"`,
];
for (const c of refused) assert.ok(judgeCommand(c), `should refuse: ${c}`);
for (const c of allowed) assert.strictEqual(judgeCommand(c), '', `should allow: ${c}`);
// "echo ... $(cat key)" prints the key through echo: the substitution is removed, but the reader stays outside.
// A folder from TEAM_SECRETS_DIRS counts too.
assert.ok(judgeCommand('cat /srv/vault/token', '/srv/vault/'));
assert.strictEqual(judgeCommand('cat /srv/vault/token'), '');

// The hook itself: block by default, warn and off by the mode key.
const run = (cmd, env) => execFileSync(process.execPath, [path.join(__dirname, 'secret-print-guard.js')], {
  input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: cmd } }), encoding: 'utf8',
  env: { ...process.env, TEAM_SETUP_ENV: path.join(__dirname, 'no-such.env'), ...env },
});
assert.match(run(`cat ${S}`, {}), /"permissionDecision":"deny"/);
assert.match(run(`cat ${S}`, { TEAM_SECRET_PRINT_GUARD: 'warn' }), /"additionalContext":"secret-print-guard \(warning/);
assert.strictEqual(run(`cat ${S}`, { TEAM_SECRET_PRINT_GUARD: 'off' }), '');
assert.strictEqual(run('cat README.md', {}), '');
console.log('secret-print-guard selftest: ok');
