// The slipway command: the help lists each command, a wrong one is refused, and `status` prints what the app says.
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
  const app = http.createServer((q, r) => { r.statusCode = q.url === '/summary' ? 200 : 404; r.end('Slipway: 1 running\n'); });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const { port } = app.address();
  const help = await slipway(port);
  assert.strictEqual(help.rc, 0);
  assert.match(help.out, /^ {2}slipway status: /m);
  for (const wrong of ['nothing', '../slots', 'STATUS']) assert.strictEqual((await slipway(port, wrong)).rc, 2, wrong);
  assert.deepStrictEqual(await slipway(port, 'status'), { rc: 0, out: 'Slipway: 1 running\n' });
  await new Promise((r) => app.close(r));
  const old = http.createServer((q, r) => { r.statusCode = q.url === '/health' ? 200 : 404; r.end(); });
  await new Promise((r) => old.listen(port, '127.0.0.1', r));
  const older = await slipway(port, 'status');
  assert.strictEqual(older.rc, 5);
  assert.match(older.out, /older than this command/);
  await new Promise((r) => old.close(r));
  const gone = await slipway(port, 'status');
  assert.strictEqual(gone.rc, 5);
  assert.match(gone.out, /does not answer/);
  console.log('slipway.selftest: PASS');
})();
