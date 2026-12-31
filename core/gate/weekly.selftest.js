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
  const [from, to] = args[args.indexOf('--search') + 1].replace('merged:', '').split('..');
  const all = JSON.parse(fs.readFileSync(process.env.T + 'gh.json', 'utf8'));
  return JSON.stringify(all.filter((p) => p.mergedAt.slice(0, 10) >= from && (!to || p.mergedAt.slice(0, 10) <= to)).slice(0, Number(args[args.indexOf('--limit') + 1])));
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
  const asked = fs.readFileSync(fwd('gh.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(asked, ['2026-12-21..2026-12-27', '2026-12-28..2027-01-03', '2027-01-04..2027-01-10']
    .map((range) => ['pr', 'list', '-R', 'o/r', '--state', 'merged', '--base', 'dev', '--search', `merged:${range}`, '--limit', '1000', '--json', 'body']));

  const eight = rows(run().out);
  assert.strictEqual(eight.length, 8);
  assert.deepStrictEqual(eight[0], ['2026-W47', '2026-11-16', '0', '0', '-', '0']);

  const many = (count, mergedAt) => Array.from({ length: count }, () => pr(mergedAt, ''));
  write('gh.json', JSON.stringify([...many(600, '2026-12-29T00:00:00Z'), ...many(551, '2027-01-05T00:00:00Z')]));
  const large = run('2');
  assert.strictEqual(large.rc, 0, large.err);
  assert.deepStrictEqual(rows(large.out).map((r) => r[2]), ['600', '551']);

  write('gh.json', JSON.stringify(many(1000, '2027-01-05T00:00:00Z')));
  const full = run('2');
  assert.strictEqual(full.rc, 1);
  assert.strictEqual(full.out, '');
  assert.match(full.err, /1000 PRs for the week 2027-W01/);

  write('gh.json', JSON.stringify([
    pr('2027-01-05T00:00:00Z', '## Findings\n### Round 2\n- a -> check: tests/a.test.js\n#### more\n- b → one-off: no check sees it\n## Limits\n- c -> check: x\n'),
    pr('2027-01-05T00:00:00Z', 'The guard skips `<!--` blocks.\n\n## Findings\n- an open `<!--` eats the rest -> check: tests/b.test.js\n<!--\n## Findings\n- d -> check: x\n-->\n'),
    pr('2027-01-05T00:00:00Z', '### Findings\n- e -> one-off: a matter of taste\n### Next\n- f -> check: x\nFindings:\n## Other\n- g -> check: x\n'),
  ]));
  assert.deepStrictEqual(rows(run('1').out)[0].slice(2), ['3', '4', '1.33', '2']);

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
