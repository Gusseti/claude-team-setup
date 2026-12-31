const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weekly-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => fs.writeFileSync(fwd(name), text);

const pr = (mergedAt, body) => ({ mergedAt, body });
const prs = [
  pr('2027-01-04T00:00:00Z', 'Refs #1\n\n## Findings\n- the total is off by one -> check: tests/total.test.js\n- a wrong word -> one-off: no check reads prose\n'),
  pr('2027-01-06T09:00:00Z', 'Findings:\n- a lost row -> check: `tests/rows.test.js`\n\n## Limits\n- moved a -> check: b\n'),
  pr('2027-01-05T09:00:00Z', 'Refs #2\nThe arrow a -> check: b outside the section counts for nothing.\n'),
  pr('2027-01-03T23:59:59Z', '## Findings\r\n\r\n<!--\r\n- <finding> -> check: <file>\r\n-->\r\n```\r\n- an example -> check: file\r\n```\r\n- none\r\n'),
  pr('2026-12-28T00:00:00Z', null),
  pr('2026-12-27T12:00:00Z', '**Findings**\n- x -> one-off: a matter of taste\n- y -> check:\n'),
];

write('gh.json', JSON.stringify(prs));
write('shim.js', `const cp = require('child_process'), fs = require('fs'); const real = cp.execFileSync;
cp.execFileSync = (file, args, o) => {
  if (file !== 'gh') return real(file, args, o);
  fs.appendFileSync(process.env.T + 'gh.log', JSON.stringify(args) + '\\n');
  return fs.readFileSync(process.env.T + 'gh.json', 'utf8');
};
require('module').syncBuiltinESMExports();
const Real = Date, at = Real.parse(process.env.NOW);
globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [at])); } static now() { return at; } };
`);
const env = { ...process.env, T: `${fwd()}/`, TEAM_SETUP_ENV: fwd('machine.env'), NOW: '2027-01-07T12:00:00Z', NODE_OPTIONS: `--require "${fwd('shim.js')}"` };
for (const k of Object.keys(env)) if (k.startsWith('TEAM_') && k !== 'TEAM_SETUP_ENV') delete env[k];
const settings = (text) => write('machine.env', text);
function run(...args) {
  const r = spawnSync('node', [path.join(__dirname, 'slipway-weekly.mjs'), ...args], { cwd: dir, encoding: 'utf8', env });
  return { rc: r.status, out: r.stdout.trimEnd(), err: r.stderr.trim() };
}
const rows = (out) => out.split('\n').slice(2).map((l) => l.trim().split(/\s+/));

try {
  settings('TEAM_GH_REPO="o/r"\nTEAM_INTEGRATION_BRANCH="dev"\n');
  const three = run('3');
  assert.strictEqual(three.rc, 0, three.err);
  assert.match(three.out.split('\n')[0], /^o\/r, PRs merged into dev, /);
  assert.deepStrictEqual(rows(three.out), [
    ['2026-W52', '2026-12-21', '1', '1', '1.00', '0'],
    ['2026-W53', '2026-12-28', '2', '0', '0.00', '0'],
    ['2027-W01', '2027-01-04', '3', '3', '1.00', '2'],
  ]);
  const asked = JSON.parse(fs.readFileSync(fwd('gh.log'), 'utf8').trim());
  assert.deepStrictEqual(asked, ['pr', 'list', '-R', 'o/r', '--state', 'merged', '--base', 'dev', '--search', 'merged:>=2026-12-21', '--limit', '1000', '--json', 'mergedAt,body']);

  const eight = rows(run().out);
  assert.strictEqual(eight.length, 8);
  assert.deepStrictEqual(eight[0], ['2026-W47', '2026-11-16', '0', '0', '-', '0']);

  write('gh.json', JSON.stringify(Array.from({ length: 1000 }, () => pr('2027-01-05T00:00:00Z', ''))));
  const full = run('2');
  assert.strictEqual(full.rc, 1);
  assert.strictEqual(full.out, '');
  assert.match(full.err, /1000 .*ask for fewer weeks/);

  fs.rmSync(fwd('gh.json'));
  const silent = run();
  assert.strictEqual(silent.rc, 1);
  assert.match(silent.err, /could not read the merged PRs of o\/r: /);
  for (const bad of [['0'], ['x'], ['1', '2'], ['53']]) assert.strictEqual(run(...bad).rc, 2, bad.join(' '));
  settings('');
  const nowhere = run();
  assert.strictEqual(nowhere.rc, 2);
  assert.match(nowhere.err, /TEAM_GH_REPO/);

  const help = spawnSync('bash', [path.join(__dirname, 'slipway.sh').replace(/\\/g, '/'), 'help'], { encoding: 'utf8' }).stdout;
  assert.match(help, /slipway weekly \[<weeks>\] +per week: merged PRs, blocking findings per PR/);
  console.log('weekly selftest: PASS');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
