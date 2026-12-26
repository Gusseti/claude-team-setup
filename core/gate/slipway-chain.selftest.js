// The steps a command tells the app: `slipway chain` runs its steps in order and says how each one went, and `gate.sh all`
// says its four. A fake app takes the calls; without an app both run as before.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-'));
const fwd = (p) => p.replace(/\\/g, '/');
const slipway = fwd(path.join(__dirname, 'slipway.sh'));
const run = (script, args, env) => new Promise((done) => {
  const p = spawn('bash', [script, ...args], { cwd: dir, env: { ...process.env, TMPDIR: fwd(dir), JT_SLOT_HELD: '', GATE_EXCL_HELD: '', TD_TICKET: '', ...env }, windowsHide: true });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (rc) => done({ rc, out }));
});

(async () => {
  const said = [];
  const app = http.createServer((q, r) => {
    let body = ''; q.on('data', (d) => { body += d; });
    q.on('end', () => {
      if (q.url === '/plan') said.push(JSON.parse(body));
      r.end(q.url === '/acquire' ? '{"status":"granted","ticket":1,"workers":4}' : '{"status":"ok","app":"testdeck"}');
    });
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const port = String(app.address().port);
  const env = { TESTDECK_PORT: port, TESTDECK_TEAM: 'team-1' };
  const chain = (args, more) => run(slipway, ['chain', ...args], { ...env, ...more });
  // The steps of the last list and how each one was last said to be.
  const marks = () => said.filter((b) => b.step !== undefined).map((b) => `${b.step} ${b.state}`);

  // In order, two side by side, stops at the first failure.
  let r = await chain(['echo one >>order', 'Core set :: echo two >>order; exit 3', 'echo never >>order']);
  assert.strictEqual(r.rc, 3, r.out);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'order'), 'utf8'), 'one\ntwo\n');
  assert.match(r.out, /step 2 failed with exit code 3/);
  assert.match(r.out, /FAIL\. Failed: step 2 \(Core set\)\./);
  assert.match(r.out, /not run:\n {2}step 3: echo never/);
  const [list] = said;
  assert.deepStrictEqual(list.steps, [
    { name: '', command: 'echo one >>order', with: false },
    { name: 'Core set', command: 'echo two >>order; exit 3', with: false },
    { name: '', command: 'echo never >>order', with: false },
  ]);
  assert.strictEqual(list.title, 'Chain of 3 steps');
  assert.strictEqual(list.team, 'team-1');
  assert.ok(list.win_pid > 0 && said.every((b) => b.win_pid === list.win_pid), 'one process');
  assert.deepStrictEqual(marks(), ['0 run', '0 passed', '1 run', '1 failed']);

  said.length = 0;
  r = await chain(['--title', 'After the gate', '--go-on', 'echo "quo\\"ted"; false', 'sleep 1; echo left', '+', 'echo right; exit 4']);
  assert.strictEqual(r.rc, 1, r.out);
  assert.strictEqual(said[0].title, 'After the gate');
  assert.deepStrictEqual(said[0].steps.map((s) => s.with), [false, false, true]);
  // The two side by side both start before either ends; the quick one ends first.
  assert.deepStrictEqual(marks(), ['0 run', '0 failed', '1 run', '2 run', '2 failed', '1 passed']);
  // Their output comes step by step, not as it was made.
  assert.match(r.out, /output of step 2: sleep 1; echo left\nleft\nslipway chain: step 2 passed\nslipway chain: output of step 3: echo right; exit 4\nright\n/);
  assert.match(r.out, /Failed: step 1 \(.*\), 3 \(echo right; exit 4\)\./);
  assert.doesNotMatch(r.out, /not run/);
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.startsWith('slipway-chain-')), [], 'no file left');

  r = await chain(['true']);
  assert.strictEqual(r.rc, 0, r.out);
  assert.match(r.out, /PASS, 1 of 1 steps/);
  said.length = 0;
  for (const wrong of [[], ['+', 'true'], ['true', '+'], ['true', '+', '+', 'true'], ['--no', 'true'], ['true', '--go-on'], ['Name :: ']]) {
    assert.strictEqual((await chain(wrong)).rc, 2, wrong.join(' '));
  }
  assert.deepStrictEqual(said, [], 'nothing runs and nothing is said on wrong use');
  assert.match((await chain(['--help'])).out, /slipway chain .*\n[\s\S]*A `\+` between two steps/);
  assert.match((await run(slipway, ['help'], env)).out, /^ {2}slipway chain /m);

  // A raw heavy command waits for its turn, as when it is typed alone.
  fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"build":"echo built"}}');
  fs.mkdirSync(path.join(dir, 'home', '.claude', 'gate'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'home', '.claude', 'gate', 'heavy.sh'), 'echo "IN heavy.sh: $*"\n');
  r = await chain(['npm run build'], { HOME: fwd(path.join(dir, 'home')) });
  assert.match(r.out, /IN heavy\.sh: bash -c npm run build/);

  // The release gate says its steps; its lanes are a stub here, and the browser one fails.
  const gate = path.join(dir, 'gate');
  fs.mkdirSync(gate);
  for (const f of fs.readdirSync(__dirname)) if (f.endsWith('.sh') && f !== 'gate.sh') fs.copyFileSync(path.join(__dirname, f), path.join(gate, f));
  const stub = fwd(path.join(dir, 'stub.sh'));
  fs.writeFileSync(stub, `case "$1" in browser) [ ! -f "${fwd(path.join(dir, 'trees', 'gate', 'scripts', 'browser-check.mjs'))}" ] || exit 1 ;; esac\necho "PASS: $1"\n`);
  const source = fs.readFileSync(path.join(__dirname, 'gate.sh'), 'utf8');
  const at = source.indexOf('\n  all)');
  fs.writeFileSync(path.join(gate, 'gate.sh'), source.slice(0, at) + source.slice(at).replace(/bash "\$0" /g, `bash "${stub}" `));
  const tree = path.join(dir, 'trees', 'gate');
  fs.mkdirSync(path.join(tree, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'scripts'));
  fs.writeFileSync(path.join(tree, 'scripts', 'browser-check.mjs'), '');
  fs.writeFileSync(path.join(dir, 'machine.env'), `TEAM_REPO="${fwd(dir)}"\nTEAM_WORKTREES_DIR="${fwd(path.join(dir, 'trees'))}"\nTEAM_GATE_WORKTREE="gate"\nTEAM_RDB_LANES="1:2"\nTEAM_TMP_DIR="${fwd(dir)}"\n`);
  const gateEnv = { ...env, TEAM_SETUP_ENV: fwd(path.join(dir, 'machine.env')), TEAM_GATE_WIDE_CMD: 'true', TEAM_PROJECT_ENV: fwd(path.join(dir, 'none')) };
  said.length = 0;
  r = await run(fwd(path.join(gate, 'gate.sh')), ['all'], gateEnv);
  assert.strictEqual(r.rc, 1, r.out);
  assert.match(r.out, /GATE FAIL/);
  assert.strictEqual(said[0].title, 'Release gate');
  assert.deepStrictEqual(said[0].steps.map((s) => [s.name, s.with]), [['Build', false], ['Tests', true], ['Browser checks', false], ['Wide tests', false]]);
  const gateMarks = marks();
  // Build and tests run side by side, so which of the two ends first is not fixed.
  assert.deepStrictEqual(gateMarks.slice(0, 2), ['0 run', '1 run']);
  assert.deepStrictEqual(gateMarks.slice(2, 4).sort(), ['0 passed', '1 passed']);
  assert.deepStrictEqual(gateMarks.slice(4), ['2 run', '2 failed', '3 run', '3 passed']);
  // A project without the browser script and the wide suites lists two steps.
  fs.rmSync(path.join(tree, 'scripts', 'browser-check.mjs'));
  said.length = 0;
  await run(fwd(path.join(gate, 'gate.sh')), ['all'], { ...gateEnv, TEAM_GATE_WIDE_CMD: '' });
  assert.deepStrictEqual(said[0].steps.map((s) => s.name), ['Build', 'Tests']);
  assert.strictEqual(marks().length, 4, marks().join(', '));

  // No app: the chain and the gate run as before.
  await new Promise((done) => { app.closeAllConnections(); app.close(done); });
  r = await chain(['echo alone']);
  assert.strictEqual(r.rc, 0, r.out);
  assert.match(r.out, /alone\n/);
  r = await run(fwd(path.join(gate, 'gate.sh')), ['all'], { ...gateEnv, TEAM_GATE_WIDE_CMD: '', JT_SLOTS: '2' });
  assert.match(r.out, /GATE PASS/);
  console.log('slipway-chain.selftest: PASS');
})().catch((e) => { console.log(e.message); process.exitCode = 1; }).finally(() => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(process.exitCode || 0); });
