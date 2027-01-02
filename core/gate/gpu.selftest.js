// Self-check for the graphics card turn of gpu-turn.sh (issue #32): node gpu.selftest.js
// The card is a fake nvidia-smi, the queue is the file queue in a temp folder; one run asks a fake Slipway.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, spawnSync } = require('child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-'));
const fwd = (p) => p.replace(/\\/g, '/');
const here = fwd(__dirname);
const until = async (what, ok, ms = 30000) => {
  const from = Date.now();
  while (!ok()) { assert.ok(Date.now() - from < ms, `timed out: ${what}`); await new Promise((r) => setTimeout(r, 50)); }
};
// Every run and every file a job waits for, so that a red case leaves no job behind.
const runs = [], gos = [];
// A PC of its own for each case, so the cases run side by side: a temp folder (the queue) and a card.
function pc(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const smi = path.join(dir, 'nvidia-smi');
  fs.writeFileSync(smi, '#!/usr/bin/env bash\ncat "$(dirname "$0")/card"\n', { mode: 0o755 });
  const card = (load, used) => fs.writeFileSync(path.join(dir, 'card'), `${load}, ${used}, 10240\n`);
  card(3, 800);
  const env = { ...process.env, TMPDIR: fwd(dir), TESTDECK_PORT: '1', FREEZE_OK: '1', JT_SLOTS: '4', TEAM_HEAVY_MIN_FREE_GB: '0', JT_SLOT_HELD: '', GATE_EXCL_HELD: '', TD_TICKET: '', TD_GPU: '', TEAM_GPU_JOBS: '', TEAM_GPU_WAIT_SECS: '', TEAM_TEST_GPU: '', TEAM_NVIDIA_SMI: fwd(smi) };
  const start = (args, more = {}, cwd = dir) => {
    const p = spawn('bash', args, { env: { ...env, ...more }, cwd });
    let out = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    const run = { p, out: () => out, end: new Promise((r) => p.on('close', (code) => r(code))) };
    runs.push(run);
    return run;
  };
  const order = () => { try { return fs.readFileSync(path.join(dir, 'order'), 'utf8').trim().split('\n'); } catch { return []; } };
  const go = (n) => fs.writeFileSync(path.join(dir, `go-${n}`), '');
  const turns = path.join(dir, 'jt-slots', 'gpu');
  const turnsHeld = () => { try { return fs.readdirSync(turns).length; } catch { return 0; } };
  // Last the marks of the card, so that a job of a red case that waits for one goes on.
  gos.push(() => {
    ['a', 'b', 'c', 'check', 'test', 'build'].forEach(go);
    try { fs.readdirSync(turns).forEach((t) => fs.rmSync(path.join(turns, t), { recursive: true, force: true })); } catch {}
  });
  return { dir, env, card, start, order, go, turnsHeld };
}

const heavy = `${here}/heavy.sh`;
// A job that notes its start, waits for a file of its name and notes its end. It gives up by itself after a minute or
// two, so a run that was cut off leaves no shell looping.
const job = (name, ...flags) => [heavy, ...flags, 'bash', '-c', `echo ${name}+ >> "$TMPDIR/order"; for ((i = 0; i < 600; i++)); do [ ! -e "$TMPDIR/go-${name}" ] || break; sleep 0.1; done; echo ${name}- >> "$TMPDIR/order"`];

// Which command lines start a program that uses the card.
function names() {
  const { env } = pc('names');
  const yes = ['blender -b a.blend -a', 'cd art && blender.exe scene.blend', 'X=1 timeout 60 /opt/blender/blender -b', '"C:/Program Files/Blender Foundation/Blender 4.2/blender.exe" -b', 'godot --path game', 'godot4 -e', './tools/Godot_v4.3-stable_win64.exe --export-release web x', 'echo a; godot-mono', 'C:\\tools\\Blender\\BLENDER.EXE'];
  const no = ['blender-tool x', 'grep -rn blender .', 'cd blender && npm test', 'git commit -m "blender: fix"', 'ls blender/build.sh', 'godot --headless --script t.gd', 'cargo build', 'echo godot', 'cat godot.md'];
  const r = spawnSync('bash', ['-c', `. "${here}/gpu-turn.sh"; while IFS= read -r l; do TD_GPU=; gpu_mark "$l"; echo "\${TD_GPU:-0}"; done`], { input: [...yes, ...no, ''].join('\n'), encoding: 'utf8', env });
  const got = r.stdout.trim().split('\n');
  assert.deepStrictEqual([...yes, ...no].filter((c, i) => (got[i] === '1') !== i < yes.length), [], 'recognised by name');
}

// Two card jobs take turns; a job without the card runs beside the first. The app-less status names the holder.
async function turns() {
  const { dir, start, order, go } = pc('turns');
  const a = start(job('a', '--gpu'));
  await until('a runs', () => order().includes('a+'));
  const b = start(job('b', '--gpu'));
  await until('b says why it waits', () => /waiting for the graphics card: another job holds it: .*a\+/.test(b.out()));
  const c = start(job('c'));
  await until('a job without the card runs beside', () => order().includes('c+'));
  assert.ok(!order().includes('b+'), 'b waits while a holds the card');
  const status = start([`${here}/slipway-status.sh`]);
  await status.end;
  assert.match(status.out(), /Graphics card: 3 % busy, 0\.8 of 10\.0 GB of its memory used\. Held by: .*a\+/);
  go('a'); go('b'); go('c');
  await Promise.all([a.end, b.end, c.end]);
  assert.ok(order().indexOf('a-') < order().indexOf('b+'), `one after the other: ${order()}`);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'jt-slots', 'gpu')), [], 'the card is free again');
}

// TEAM_GPU_JOBS=2 lets two run; with no readable card nothing waits and no turn is taken.
async function together(name, more, turnsTaken) {
  const { start, order, go, turnsHeld } = pc(name);
  const both = ['a', 'b'].map((n) => start(job(n, '--gpu'), more));
  await until('both run', () => order().includes('a+') && order().includes('b+'));
  assert.strictEqual(turnsHeld(), turnsTaken);
  go('a'); go('b');
  await Promise.all(both.map((r) => r.end));
  assert.ok(both.every((r) => !r.out().includes('graphics card')), 'no word about the card');
}

// A full card holds the job back with the reason, for a bounded time; a free card lets it start at once.
async function full() {
  const { card, start, order, go } = pc('full');
  card(97, 9300);
  go('a');
  const a = start(job('a', '--gpu'), { TEAM_GPU_WAIT_SECS: '6' });
  await until('a says why', () => /other programs fill it \(97 % busy, 9\.1 of 10\.0 GB of its memory used\); it starts anyway in \d+ s/.test(a.out()));
  assert.ok(!order().includes('a+'), 'a full card is waited for');
  assert.strictEqual(await a.end, 0);
  assert.match(a.out(), /still full .*starts anyway after 6 s/);
  assert.ok(order().includes('a+'), 'never for ever');
  go('b');
  const b = start(job('b', '--gpu'));
  await until('b waits', () => b.out().includes('other programs fill it'));
  card(3, 800);
  assert.strictEqual(await b.end, 0);
  assert.ok(!b.out().includes('starts anyway after'), 'a card that got free ends the wait');
}

// A project says once that its tests use the card: its `slipway test` run holds it.
async function project() {
  const { dir, start } = pc('project');
  const repo = path.join(dir, 'proj');
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  spawnSync('git', ['init', '-q', repo]);
  const file = path.join(repo, '.claude', 'team-setup.env');
  fs.writeFileSync(path.join(dir, 'machine.env'), '');
  for (const [gpu, want] of [['1', 'held=[1]'], ['0', 'held=[]']]) {
    fs.writeFileSync(file, `TEAM_TEST_GPU="${gpu}"\nTEAM_TEST_CMD='echo "held=[$(ls "$TMPDIR/jt-slots/gpu" 2>/dev/null)]"'\n`);
    const r = start([`${here}/slipway-test.sh`], { TEAM_SETUP_ENV: fwd(path.join(dir, 'machine.env')), TEAM_GH_REPO: '', TEAM_PROJECT_ENV: '', TEAM_REPO: '', TEAM_TEST_CMD: '' }, repo);
    await r.end;
    assert.ok(r.out().includes(want), `TEAM_TEST_GPU=${gpu}: ${r.out()}`);
  }
}

// A fake Slipway: it grants at once, or says "waiting" while `hold` says so.
async function fakeApp(hold = () => false) {
  const asked = [], released = [], tickets = new Map();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url === '/health') return res.end('{"app":"testdeck"}');
      const got = JSON.parse(body || '{}');
      if (req.url === '/release') released.push(got);
      if (req.url !== '/acquire') return res.end('{}');
      let t = got.ticket;
      if (t === undefined) {
        asked.push(got);
        t = asked.length;
        tickets.set(t, got);
      }
      if (hold(tickets.get(t))) return setTimeout(() => res.end(`{"status":"waiting","ticket":${t},"position":1}`), 100);
      res.end(`{"status":"granted","ticket":${t},"workers":1}`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  const close = () => { server.closeAllConnections(); server.close(); };
  return { port: String(server.address().port), asked, released, close };
}

// With Slipway the request says that the job uses the card, and only then.
async function app() {
  const { start } = pc('app');
  const { port, asked, close } = await fakeApp();
  for (const flags of [['--gpu'], []]) await start([heavy, ...flags, 'true'], { TESTDECK_PORT: port }).end;
  await start([heavy, 'bash', '-c', 'exit 0; blender -b x.blend'], { TESTDECK_PORT: port }).end;
  close();
  assert.deepStrictEqual(asked.map((a) => a.gpu), [true, undefined, true]);
}

// A card job that Slipway granted leaves the mark of the file queue, so the card stays its own when Slipway goes away.
async function appGone() {
  const { start, order, go, turnsHeld } = pc('gone');
  const { port, close } = await fakeApp();
  const a = start(job('a', '--gpu'), { TESTDECK_PORT: port });
  await until('a runs', () => order().includes('a+'));
  close();
  const b = start(job('b', '--gpu'), { TESTDECK_PORT: port });
  await until('b waits for the card of a', () => /waiting for the graphics card: another job holds it: .*a\+/.test(b.out()));
  assert.ok(!order().includes('b+'), 'one card job at a time');
  go('a'); go('b');
  await Promise.all([a.end, b.end]);
  assert.ok(order().indexOf('a-') < order().indexOf('b+'), `one after the other: ${order()}`);
  assert.strictEqual(turnsHeld(), 0, 'the card is free again');
}

// A cargo of its own for a PC: one target folder, and each command waits for the file of its name.
function cargoPc(name) {
  const it = pc(name);
  const bin = path.join(it.dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'cargo'), `#!/usr/bin/env bash
[ "$1" != metadata ] || { echo "{\\"target_directory\\":\\"$TMPDIR/target\\"}"; exit; }
echo "$1+" >> "$TMPDIR/order"
for ((i = 0; i < 600; i++)); do [ ! -e "$TMPDIR/go-$1" ] || break; sleep 0.1; done
echo "$1-" >> "$TMPDIR/order"
`, { mode: 0o755 });
  const key = Object.keys(it.env).find((k) => k.toUpperCase() === 'PATH');
  const real = it.env[key].split(path.delimiter).filter((d) => !['cargo-nextest', 'cargo-nextest.exe'].some((n) => fs.existsSync(path.join(d, n))));
  it.env[key] = [bin, ...real].join(path.delimiter);
  return it;
}

// A card job keeps no cargo run waiting while it waits for the card, and gives the card and its place back where
// another cargo run has its target folder by then.
async function cargo() {
  const { dir, start, order, go, turnsHeld } = cargoPc('cargo');
  const a = start(job('a', '--gpu'));
  await until('a runs', () => order().includes('a+'));
  const b = start([heavy, '--gpu', 'cargo', 'test']);
  await until('b waits for the card', () => b.out().includes('waiting for the graphics card'));
  const c = start([heavy, 'cargo', 'check']);
  await until('a plain cargo run does not wait for b', () => order().includes('check+'), 20000);
  go('check');
  await c.end;
  const d = start([heavy, 'cargo', 'build']);
  await until('a second one runs', () => order().includes('build+'));
  go('a');
  await until('b waits for the folder', () => b.out().includes('waiting for the cargo run that uses this target folder'));
  assert.strictEqual(turnsHeld(), 0, 'b gave the card back');
  assert.strictEqual(fs.readdirSync(path.join(dir, 'jt-slots')).filter((n) => /^\d+$/.test(n)).length, 1, 'and its place');
  go('build'); go('test');
  await Promise.all([a.end, b.end, d.end]);
  assert.ok(order().indexOf('build-') < order().indexOf('test+'), `one cargo run at a time: ${order()}`);
}

// The same with Slipway: the grant goes back as one to line up for again.
async function cargoApp() {
  const { start, order, go } = cargoPc('cargo-app');
  let free = false;
  const { port, asked, released, close } = await fakeApp((r) => !free && r.gpu === true);
  const b = start([heavy, '--gpu', 'cargo', 'test'], { TESTDECK_PORT: port });
  await until('b waits in Slipway', () => asked.length === 1);
  const c = start([heavy, 'cargo', 'check'], { TESTDECK_PORT: port });
  await until('a plain cargo run does not wait for b', () => order().includes('check+'), 20000);
  free = true;
  await until('b gives its grant back', () => released.length === 1);
  assert.deepStrictEqual(released[0], { ticket: 1, exit_code: null, requeue: true });
  go('check'); go('test');
  await Promise.all([b.end, c.end]);
  close();
  assert.strictEqual(asked.at(-1).requeue_of, 1, 'it lines up at its old place');
  assert.ok(order().indexOf('check-') < order().indexOf('test+'), `one cargo run at a time: ${order()}`);
}

// A holder that is killed gives the card back: never for ever.
async function killed() {
  const { dir, env, start, order } = pc('killed');
  start([heavy, '--gpu', 'bash', '-c', 'echo $PPID > "$TMPDIR/holder"; echo a+ >> "$TMPDIR/order"; for ((i = 0; i < 600; i++)); do [ ! -e "$TMPDIR/go-a" ] || break; sleep 0.1; done']);
  await until('a runs', () => order().includes('a+'));
  const b = start(job('b', '--gpu'));
  await until('b says why it waits', () => b.out().includes('another job holds it'));
  spawnSync('bash', ['-c', 'kill -9 "$(cat "$TMPDIR/holder")"'], { env, cwd: dir });
  await until('b gets the card of the killed job', () => order().includes('b+'));
}

(async () => {
  try {
    names();
    await Promise.all([turns(), together('two', { TEAM_GPU_JOBS: '2' }, 2), together('none', { TEAM_NVIDIA_SMI: fwd(path.join(root, 'no-nvidia-smi')) }, 0), full(), project(), app(), appGone(), cargo(), cargoApp(), killed()]);
    console.log('gpu selftest: ok');
  } catch (e) {
    console.log(e.message);
    process.exitCode = 1;
  } finally {
    gos.forEach((release) => release());
    await Promise.all(runs.map((r) => r.end));
    // A queue's heartbeat shell can hold its folder for some seconds after its run; a folder left in temp is no red.
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 }); } catch {}
  }
})().catch((e) => { console.log(e.message); process.exit(1); });
