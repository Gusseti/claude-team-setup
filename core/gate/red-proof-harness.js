// The throwaway project of the red-proof selftests: the real slipway test, jt.sh, queue and check-receipt.sh. The only
// stand-ins are jest (a few lines that write jest's result file), gh, and a node_modules that is a link to a shared folder.
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

// jest, as far as jt.sh reads it: test(name, fn), test.skip, -t, --json --outputFile.
const JEST = `const fs = require('fs'), path = require('path');
const a = process.argv.slice(2), files = []; let out, only;
for (let i = 0; i < a.length; i++) {
  if (a[i].startsWith('--outputFile=')) out = a[i].slice(13);
  else if (a[i] === '-t') only = new RegExp(a[++i]);
  else if (!a[i].startsWith('-')) files.push(a[i]);
}
const results = [];
for (const f of files) {
  const file = path.resolve(f), tests = [];
  fs.appendFileSync(process.env.RP_LOG, (only ? 'names ' : 'run ') + f + ' slot=' + (process.env.JT_SLOT_HELD || '') + ' pid=' + process.pid + ' in=' + process.cwd().replace(/\\\\/g, '/') + '\\n');
  // As vitest keeps its results: under the node_modules of the project it runs in.
  if (process.env.RP_VITE) { const at = path.resolve('..', 'node_modules', '.vite', 'vitest'); fs.mkdirSync(at, { recursive: true }); fs.writeFileSync(path.join(at, 'results.json'), f); }
  global.test = (name, fn) => tests.push([name, fn]);
  global.test.skip = (name) => tests.push([name, null]);
  let message = '';
  try { require(file); } catch (e) { message = String(e.message); }
  const done = message ? [] : tests.map(([fullName, fn]) => {
    if (!fn || (only && !only.test(fullName))) return { fullName, status: 'pending', failureMessages: [] };
    try { fn(); return { fullName, status: 'passed', failureMessages: [] }; } catch (e) { return { fullName, status: 'failed', failureMessages: [String(e.message)] }; }
  });
  results.push({ name: file, message, status: message || done.some((t) => t.status === 'failed') ? 'failed' : 'passed', assertionResults: done });
}
for (let i = 0; process.env.RP_HANG && !only && i < 600; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
const all = results.flatMap((r) => r.assertionResults), n = (s) => all.filter((t) => t.status === s).length;
fs.writeFileSync(out, JSON.stringify({ success: results.every((r) => r.status === 'passed'), numTotalTests: all.length, numPassedTests: n('passed'), numFailedTests: n('failed'), numPendingTests: n('pending'),
  numTotalTestSuites: results.length, numPassedTestSuites: results.filter((r) => r.status === 'passed').length, numFailedTestSuites: results.filter((r) => r.status === 'failed').length, numPendingTestSuites: 0, testResults: results }));
process.exit(results.every((r) => r.status === 'passed') ? 0 : 1);
`;

/** Every file and link of a folder with its content, without .git: what "byte for byte as it was" compares. */
function print(folder) {
  const out = [];
  const walk = (p, rel) => {
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink()) out.push(`${rel} -> ${fs.readlinkSync(p)}`);
    else if (s.isDirectory()) for (const e of fs.readdirSync(p).sort()) { if (e !== '.git') walk(path.join(p, e), `${rel}/${e}`); }
    else out.push(`${rel} ${crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')}`);
  };
  walk(folder, '');
  return out.join('\n');
}

/** The project on branch staging, with `more` files in its first commit. */
function project(more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-'));
  const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
  const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };

  fs.mkdirSync(fwd('gate'));
  for (const f of fs.readdirSync(__dirname)) if (!f.includes('selftest') && /\.(sh|mjs|js)$/.test(f)) fs.copyFileSync(path.join(__dirname, f), fwd('gate', f));
  write('gate/heavy.sh', '#!/usr/bin/env bash\nexec "$@"\n');
  write('bin/gh', '#!/usr/bin/env bash\ncase "$*" in *body*) cat "$RP_BODY" 2>/dev/null ;; *) git rev-parse HEAD ;; esac\n');
  fs.chmodSync(fwd('bin/gh'), 0o755);
  write('shared/node_modules/jest/bin/jest.js', JEST);
  write('shared/node_modules/jest/package.json', '{"name":"jest","version":"30.0.0"}');
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');
  for (const d of ['tmp', 'slots']) fs.mkdirSync(fwd(d));

  const env = { ...process.env, GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (/^(TEAM_|JT_|TD_|GATE_)/.test(k)) delete env[k];
  Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TEAM_GH_REPO: 'o/r', TEAM_INTEGRATION_BRANCH: 'staging', TEAM_TMP_DIR: fwd('tmp'), TMPDIR: fwd('slots'), TESTDECK_PORT: '0', TEAM_RECEIPT_RESUME: '0', RP_LOG: fwd('log'), RP_BODY: fwd('body') });
  const git = (...a) => execFileSync('git', a, { cwd: fwd('repo'), encoding: 'utf8', env }).trim();
  write('repo/.gitignore', 'node_modules\n');
  write('repo/tests/jest.config.js', 'module.exports = {};\n');
  write('repo/src/sum.js', 'module.exports = (a, b) => a - b;\n');
  write('repo/tests/old.test.js', "const sum = require('../src/sum');\ntest('zero', () => { if (sum(0, 0) !== 0) throw new Error('no'); });\n");
  write('repo/tests/untouched.test.js', "test('other', () => {});\n");
  for (const [f, text] of Object.entries(more)) write(`repo/${f}`, text);
  git('init', '-q', '-b', 'staging'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  fs.symlinkSync(fwd('shared/node_modules'), fwd('repo/node_modules'), 'junction');

  /** A branch off staging with these files; a file with null is deleted, first. */
  const branch = (name, files, ...force) => {
    git('checkout', '-q', '-f', '-B', name, 'staging');
    for (const [f, text] of Object.entries(files)) if (text === null) git('rm', '-q', f);
    for (const [f, text] of Object.entries(files)) if (text !== null) write(`repo/${f}`, text);
    git('add', '-A'); if (force.length) git('add', '-f', ...force); git('commit', '-q', '-m', name);
  };
  const PATHVAR = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const start = (extra, script, args) => {
    fs.rmSync(fwd('log'), { force: true });
    // The path is set inside bash: Git Bash puts its own folders in front of the one it gets.
    return spawn('bash', ['-c', 'export PATH="$(cd "$0" && pwd):$PATH"; exec "$@"', fwd('bin'), ...script, ...args], { cwd: fwd('repo'), env: { ...env, [PATHVAR]: env[PATHVAR], ...extra }, windowsHide: true });
  };
  const done = (p) => new Promise((ok) => {
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (rc) => ok({ rc, out, ran: fs.existsSync(fwd('log')) ? fs.readFileSync(fwd('log'), 'utf8').trim().split('\n') : [] }));
  });
  const proof = (body = '', extra = {}, ...args) => { write('body', body); return done(start(extra, ['node', fwd('gate/red-proof.mjs'), '--body-file', fwd('body')], args)); };
  const copies = () => (fs.existsSync(fwd('tmp/red-proof')) ? fs.readdirSync(fwd('tmp/red-proof')) : []);
  const end = () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* a killed run may still hold a file */ } };
  return { assert, fwd, write, env, git, branch, start, done, proof, copies, end };
}

const add = "const sum = require('../src/sum');\ntest('adds', () => { if (sum(1, 2) !== 3) throw new Error('wrong sum'); });\n";
const fix = { 'src/sum.js': 'module.exports = (a, b) => a + b;\n' };

module.exports = { project, print, add, fix };
