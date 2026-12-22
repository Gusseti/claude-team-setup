// Self-check for await.sh: node await.selftest.js
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'await-'));
const file = (name, text) => { const f = path.join(dir, name).replace(/\\/g, '/'); if (text !== undefined) fs.writeFileSync(f, text); return f; };
const sh = path.join(__dirname, 'await.sh').replace(/\\/g, '/');
const run = (...args) => { const r = spawnSync('bash', [sh, ...args], { encoding: 'utf8' }); return [r.status, r.stdout]; };
const END = 'red\nblue\n\n[exited with code 0]'; // the harness writes no line end after it

(async () => {
  try {
    const done = file('done', END), open = file('open', 'red\n'), log = file('log', 'a\nTests: 3 passed\nb');
    assert.deepStrictEqual(run(done), [0, END]);
    assert.deepStrictEqual(run('-q', done, done), [0, '']);
    assert.deepStrictEqual(run('-t', 'Tests:', log), [0, 'a\nTests: 3 passed\nb']);
    const [code, said] = run('-s', '1', done, open);
    assert.strictEqual(code, 124); assert.match(said, /not ended after 1 s/);
    assert.deepStrictEqual(run('-q', '-s', '1', file('missing')), [124, '']);
    assert.strictEqual(run()[0], 2);
    // The file comes later, and the line it waits for is written in two pieces.
    const late = file('late');
    const p = spawn('bash', [sh, '-s', '30', late]);
    let out = ''; p.stdout.on('data', (d) => (out += d));
    const ended = new Promise((resolve) => p.on('close', resolve));
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(500); fs.writeFileSync(late, 'x\n[exited wi'); await wait(2500); fs.appendFileSync(late, 'th code 1]');
    assert.strictEqual(await ended, 0); assert.strictEqual(out, 'x\n[exited with code 1]');
    // A log of 20 MB is looked through at once, and one that is cut and written again is seen.
    const big = file('big', 'line of a log\n'.repeat(1500000) + END);
    const t = Date.now(); assert.deepStrictEqual(run('-q', big), [0, '']); assert.ok(Date.now() - t < 15000, `${Date.now() - t} ms`);
    const cut = file('cut', 'long old text\n'.repeat(50));
    const q = spawn('bash', [sh, '-q', '-s', '60', cut]); const cutEnded = new Promise((resolve) => q.on('close', resolve));
    await wait(1500); fs.writeFileSync(cut, END); assert.strictEqual(await cutEnded, 0);
    console.log('await selftest: ok');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { console.log(e); process.exit(1); });
