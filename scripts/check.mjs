#!/usr/bin/env node
// check.mjs: the one check of this repository before a commit, in seconds (owner 2026-12-18: the selftest of 315 checks took 10 to
// 15 minutes and held up every change; it is gone, git history has it).
//
//   node scripts/check.mjs
//
// All at once: the syntax of every shell and JavaScript file of core/, scripts/, settings/ and install.sh; the test that a hook or
// gate script brings itself (*.selftest.js, and --self-test of test-queue-wrap.js); no secrets, no project names, the split map,
// the rule-text phrases and size budgets (check-docs.sh --text); the installer of the Testdeck app with a fake cargo
// (check-testdeck.sh; the app itself is checked by cargo, in apps/testdeck); and one real install into a temporary folder, which must then
// report 0 differences. Prints one line per failure and one summary line; exit 0 when everything passes, else 1.
// It does not run the gate scripts for real. Try a changed script once by hand on the case you changed, and say so in the commit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const started = Date.now();
const files = ['core', 'scripts', 'settings'].flatMap((d) => fs.readdirSync(path.join(root, d), { recursive: true }).map((f) => `${d}/${String(f).replace(/\\/g, '/')}`))
  .filter((f) => !f.includes('node_modules/') && fs.statSync(path.join(root, f)).isFile());
const sh = [...files.filter((f) => f.endsWith('.sh')), 'install.sh'];
const js = files.filter((f) => /\.(js|mjs|cjs)$/.test(f));
const own = files.filter((f) => f.startsWith('core/') && f.endsWith('.selftest.js'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-check-'));
const fwd = (p) => p.replace(/\\/g, '/');

const env = { ...process.env, CLAUDE_HOME: fwd(path.join(home, 'home')), TESTDECK_DISABLE: '1', FREEZE_FILE: fwd(path.join(home, 'none')) };
for (const k of Object.keys(env)) if (k.startsWith('TEAM_')) delete env[k];
const run = (name, cmd, args) => new Promise((done) => {
  const p = spawn(cmd, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('error', (e) => done({ name, rc: 1, out: String(e.message) }));
  p.on('close', (rc) => done({ name, rc, out }));
});
// At most 8 at a time, so the check never takes the whole computer.
async function all(jobs) {
  const res = []; let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (i < jobs.length) { const j = jobs[i++]; res.push(await j()); } }));
  return res;
}
// The installed copy must equal the source: apply, then --check says 0. The forced apply skips the queue guard, which protects ~/.claude only.
const install = async () => {
  const a = await run('install into a temporary folder', 'bash', ['install.sh', '--apply', '--force']);
  return a.rc ? a : run('install --check after the install', 'bash', ['install.sh', '--check']);
};
const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const jobs = [
  install,
  () => run('no secrets', 'bash', ['scripts/check-no-secrets.sh']),
  () => run('no project names', 'bash', ['scripts/check-generic.sh']),
  () => run('split map', 'bash', ['scripts/check-split-map.sh']),
  () => run('rule text', 'bash', ['scripts/check-docs.sh', '--text']),
  () => run('installer of the Testdeck app (never builds it)', 'bash', ['scripts/check-testdeck.sh']),
  () => run('core/hooks/test-queue-wrap.js --self-test', 'node', ['core/hooks/test-queue-wrap.js', '--self-test']),
  ...own.map((f) => () => run(f, 'node', [f])),
  // One shell reads a group of files: starting one shell per file is what made the old selftest slow on Windows.
  ...chunk(sh, 12).map((g) => () => run('shell syntax', 'bash', ['-c', 'r=0; for f; do bash -n "$f" || r=1; done; exit $r', '_', ...g])),
  ...js.map((f) => () => run(`syntax of ${f}`, 'node', ['--check', f])),
];
const res = await all(jobs);
fs.rmSync(home, { recursive: true, force: true });
const bad = res.filter((r) => r.rc !== 0);
for (const r of bad) console.log(`FAIL: ${r.name}\n${r.out.trim().split('\n').slice(-12).join('\n')}`);
console.log(`check: ${bad.length ? `FAIL (${bad.length} of ${res.length} failed)` : `PASS (${res.length} checks)`} in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(bad.length ? 1 : 0);
