// Self-check of what heavy.sh asks Slipway for: node heavy-jobs.selftest.js
// A number of cargo jobs that the user set stays, so Slipway must not be left to give more threads than its usual 8.
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-jobs-'));
const fwd = dir.replace(/\\/g, '/');
const heavy = path.join(__dirname, 'heavy.sh').replace(/\\/g, '/');
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^(TD_|JT_|CARGO_BUILD_JOBS$|GATE_EXCL_HELD$)/.test(k)) delete env[k];
Object.assign(env, { TMPDIR: fwd, TEMP: fwd, TMP: fwd, FREEZE_FILE: `${fwd}/none` });

(async () => {
  let asked;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url === '/health') return res.end('{"app":"testdeck"}');
      if (req.url === '/acquire') asked = JSON.parse(body);
      res.end(req.url === '/acquire' ? '{"status":"granted","ticket":1,"workers":8}' : '{}');
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  env.TESTDECK_PORT = String(server.address().port);
  const run = async (line, more) => {
    asked = undefined;
    const p = spawn('bash', [heavy, 'bash', '-c', line], { cwd: dir, env: { ...env, ...more } });
    let out = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    assert.strictEqual(await new Promise((done) => p.on('close', done)), 0, out);
    assert.ok(asked, `Slipway was not asked\n${out}`);
    return asked.max_workers;
  };
  try {
    assert.strictEqual(await run('echo cargo build', {}), undefined, 'a cargo job names no number of its own');
    assert.strictEqual(await run('echo cargo build', { CARGO_BUILD_JOBS: '4' }), 8, 'a set number of cargo jobs');
    assert.strictEqual(await run('echo npm run build', { CARGO_BUILD_JOBS: '4' }), undefined, 'no cargo job');
    console.log('heavy-jobs selftest: ok');
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { console.log(e.message); process.exit(1); });
