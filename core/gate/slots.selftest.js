// Self-check for the file queue of slots.sh, without Testdeck: node slots.selftest.js
// Two runs wait for RAM beside a held slot. When it is free, each run starts with a slot of its own, never without one.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slots-'));
const slot = path.join(dir, 'jt-slots', '1');
const heavy = path.join(__dirname, 'heavy.sh').replace(/\\/g, '/');
const env = { ...process.env, TMPDIR: dir.replace(/\\/g, '/'), TESTDECK_PORT: '1', TEAM_FAKE_FREE_MB: '1500', TEAM_HEAVY_MIN_FREE_GB: '4', FREEZE_OK: '1', JT_SLOTS: '2', JT_SLOT_HELD: '', GATE_EXCL_HELD: '', TD_TICKET: '' };
const start = (cmd) => { const p = spawn('bash', cmd, { env }); let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d)); return { p, out: () => out, end: new Promise((r) => p.on('close', r)) }; };

(async () => {
  // The holder is a shell of our own, so its pid is one that bash knows.
  const holder = start(['-c', 'mkdir -p "$TMPDIR/jt-slots/1"; echo $$ > "$TMPDIR/jt-slots/1/pid"; echo held; read -r _; rm -rf "$TMPDIR/jt-slots/1"']);
  try {
    while (!holder.out().includes('held')) await new Promise((r) => setTimeout(r, 50));
    const runs = [1, 2].map(() => start([heavy, 'bash', '-c', 'echo "RAN slot=[${MYSLOT##*/}]"; sleep 1']));
    const wait = Date.now();
    while (!runs.every((r) => r.out().includes('waiting for RAM')) && Date.now() - wait < 60000) await new Promise((r) => setTimeout(r, 50));
    assert.ok(runs.every((r) => !r.out().includes('RAN')), 'nothing starts beside the held slot');
    holder.p.stdin.end('\n');
    await Promise.all(runs.map((r) => r.end));
    for (const r of runs) assert.match(r.out(), /RAN slot=\[[12]\]/);
    assert.ok(!fs.existsSync(slot), 'the slots are free again');
    console.log('slots selftest: ok');
  } finally { holder.p.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { console.log(e.message); process.exit(1); });
