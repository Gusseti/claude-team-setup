// What one jt.sh run keeps or leaves behind to be short: the run log written after the call, the Node version check, the
// environment names of the result-cache key. A real jt.sh with a stand-in jest, in a throwaway repository; its own slot
// folder, no Slipway, no network.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jt-run-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };
const read = (name) => (fs.existsSync(fwd(name)) ? fs.readFileSync(fwd(name), 'utf8') : '');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { try {
  fs.mkdirSync(fwd('gate'));
  for (const f of fs.readdirSync(__dirname)) if (/\.(sh|mjs|js)$/.test(f) && !f.includes('selftest')) fs.copyFileSync(path.join(__dirname, f), fwd('gate', f));
  // A slow run log: it says what it got, and that the timing file of its run is still there when it reads it.
  write('gate/jt-runlog.mjs', `import fs from 'node:fs';
await new Promise((r) => setTimeout(r, 6000));
fs.appendFileSync(${JSON.stringify(fwd('record.log'))}, process.argv.slice(2).join(' ') + ' | ' + fs.readFileSync(process.env.JT_TIMING_FILE, 'utf8').replace(/\\n/g, ' ') + '\\n');
`);
  write('gate/node-engines.mjs', `import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(fwd('engines.log'))}, 'x');
console.log('range ' + (fs.existsSync('package.json') ? JSON.parse(fs.readFileSync('package.json', 'utf8')).engines.node : 'none'));
`);
  write('repo/node_modules/jest/bin/jest.js', `const fs = require('fs'), path = require('path');
const out = process.argv.find((a) => a.startsWith('--outputFile=')).slice(13);
fs.writeFileSync(out, JSON.stringify({ success: true, numPassedTestSuites: 1, numTotalTestSuites: 1, numFailedTestSuites: 0, numPendingTestSuites: 0, numPassedTests: 1, numTotalTests: 1, numFailedTests: 0, numPendingTests: 0, testResults: [{ name: path.resolve('a.test.js'), status: 'passed', assertionResults: [{ status: 'passed' }] }] }));
`);
  write('repo/a.test.js', '1\n'); write('repo/.gitignore', 'node_modules\n'); write('repo/package.json', '{"engines":{"node":"1"}}\n');
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');
  fs.mkdirSync(fwd('tmp'));

  const env = { ...process.env, GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (/^(TEAM_|JT_|TD_|GATE_)/.test(k)) delete env[k];
  Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TEAM_TMP_DIR: fwd('tmp'), TMPDIR: fwd('tmp'), TESTDECK_PORT: '1', TESTDECK_NO_CACHE: '1', TEAM_HEAVY_MIN_FREE_GB: '0', FREEZE_FILE: fwd('none'), SLIPWAY_WHY_RUN: '1' });
  execFileSync('git', ['init', '-q'], { cwd: fwd('repo'), env });
  execFileSync('git', ['add', '-A'], { cwd: fwd('repo'), env });
  execFileSync('git', ['commit', '-q', '-m', 'base'], { cwd: fwd('repo'), env });

  const bash = (args, more = {}) => new Promise((done) => {
    let out = '';
    const p = spawn('bash', args, { cwd: fwd('repo'), windowsHide: true, env: { ...env, ...more } });
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (rc) => done({ rc, out }));   // the end of the process and of both pipes
  });
  const jt = () => bash([fwd('gate/jt.sh'), 'a.test.js']);
  const records = async (n) => {
    for (let i = 0; i < 100 && read('record.log').split('\n').length - 1 < n; i++) await pause(200);
    return read('record.log').trim().split('\n');
  };

  // The call ends, and its pipes close, before the run log is written; the line comes all the same, with the timing.
  const first = await jt();
  assert.strictEqual(first.rc, 0, first.out);
  assert.match(first.out, /^Tests: +1 passed, 1 total$/m);
  assert.strictEqual(read('record.log'), '', 'the call does not wait for the run log');
  assert.match((await records(1))[0], /^record 0 a\.test\.js \| .*total=\d+/);

  // The Node version check: once, the same line in every run, and again when a package.json changes, comes or goes.
  assert.match(first.out, /^jt: range 1$/m);
  const again = async (count, line, why) => {
    const r = await jt();
    assert.strictEqual(r.rc, 0, r.out); assert.match(r.out, line, why); assert.strictEqual(read('engines.log').length, count, why);
  };
  await again(1, /^jt: range 1$/m, 'nothing changed');
  write('repo/package.json', '{"engines":{"node":"2"}}\n'); await again(2, /^jt: range 2$/m, 'a changed package.json');
  write('repo/sub/package.json', '{}\n'); await again(3, /^jt: range 2$/m, 'a new package.json below the top');
  fs.rmSync(fwd('repo/package.json')); await again(4, /^jt: range none$/m, 'a package.json gone');
  await records(5);

  // The environment names of the cache key are searched once for one content of the tree.
  fs.rmSync(fwd('tmp/td-env-names'), { recursive: true, force: true });   // the runs above searched too
  const key = async (more) => (await bash(['-c', `. "${fwd('gate/testdeck-client.sh')}"; td_cache_key a.test.js`], more)).out.trim();
  const one = await key();
  assert.match(one, /^[0-9a-f]{40}/);
  assert.strictEqual(await key(), one);
  const kept = fs.readdirSync(fwd('tmp/td-env-names'));
  assert.strictEqual(kept.length, 1, 'one content, one kept search');
  // A name only the kept file holds counts: the answer is used, not searched again.
  write(`tmp/td-env-names/${kept[0]}`, 'ONLY_KEPT\nok\n');
  assert.notStrictEqual(await key({ ONLY_KEPT: '1' }), await key({ ONLY_KEPT: '2' }));
  // A file that reads a new name: searched again, and the name counts.
  write('repo/reads.js', 'process.env.NEW_SWITCH;\n');
  assert.notStrictEqual(await key({ NEW_SWITCH: '1' }), await key({ NEW_SWITCH: '2' }));
  const before = await key({ NEW_SWITCH: '1', OTHER_SWITCH: '1' });
  write('repo/reads.js', 'process.env.OTHER_SWITCH;\n');
  assert.notStrictEqual(await key({ OTHER_SWITCH: '1' }), await key({ OTHER_SWITCH: '2' }), 'a changed untracked file');
  assert.notStrictEqual(await key({ NEW_SWITCH: '1', OTHER_SWITCH: '1' }), before);
  console.log('jt-run.selftest: PASS');
} finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } })();
