// The slipway command: the help lists each command, a wrong one is refused, and `status` and `clean` print what the app says.
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const script = path.join(__dirname, 'slipway.sh').replace(/\\/g, '/');
const slipway = (port, ...args) => new Promise((done) => {
  const p = spawn('bash', [script, ...args], { env: { ...process.env, TESTDECK_PORT: String(port) }, windowsHide: true });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (rc) => done({ rc, out }));
});

(async () => {
  const asked = [];
  const says = { '/summary': [200, 'Slipway: 1 running\n'], '/clean': [200, 'Worktrees that go: 0\nWorktrees that stay:\n  w1\n'], '/health': [200, '{}'] };
  const app = http.createServer((q, r) => {
    asked.push(`${q.method} ${q.url}`);
    if (says[q.url] === 'silent') return;
    const [code, text] = says[q.url] || [404, ''];
    r.statusCode = code; r.end(text);
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const { port } = app.address();
  const help = await slipway(port);
  assert.strictEqual(help.rc, 0);
  assert.match(help.out, /^ {2}slipway status: /m);
  assert.match(help.out, /^ {2}slipway clean: /m);
  assert.doesNotMatch(help.out, /slipway (ask|show)/, 'the shared part is no command');
  for (const wrong of ['nothing', '../slots', 'STATUS']) assert.strictEqual((await slipway(port, wrong)).rc, 2, wrong);
  // clean only shows: there is no option for it, and it asks nothing then.
  for (const more of ['--force', '--remove', 'w1']) assert.strictEqual((await slipway(port, 'clean', more)).rc, 2, more);
  assert.strictEqual((await slipway(port, 'status', 'x')).rc, 2);
  assert.deepStrictEqual(asked, []);
  assert.deepStrictEqual(await slipway(port, 'status'), { rc: 0, out: says['/summary'][1] });
  assert.deepStrictEqual(await slipway(port, 'clean'), { rc: 0, out: says['/clean'][1] });
  assert.deepStrictEqual(asked, ['GET /summary', 'GET /clean']);
  says['/clean'] = [503, 'Ask again in a minute.\n'];
  assert.deepStrictEqual(await slipway(port, 'clean'), { rc: 1, out: 'Ask again in a minute.\n' });
  says['/summary'] = 'silent';
  const silent = await slipway(port, 'status');
  assert.strictEqual(silent.rc, 5);
  assert.match(silent.out, /no answer within 5 seconds/);
  app.closeAllConnections();
  await new Promise((r) => app.close(r));
  const old = http.createServer((q, r) => { r.statusCode = q.url === '/health' ? 200 : 404; r.end(); });
  await new Promise((r) => old.listen(port, '127.0.0.1', r));
  for (const name of ['status', 'clean']) {
    const older = await slipway(port, name);
    assert.strictEqual(older.rc, 5);
    assert.match(older.out, /older than this command/);
  }
  await new Promise((r) => old.close(r));
  for (const name of ['status', 'clean']) {
    const gone = await slipway(port, name);
    assert.strictEqual(gone.rc, 5);
    assert.match(gone.out, /does not answer on port \d+\./);
  }
  console.log('slipway.selftest: PASS');
})();
