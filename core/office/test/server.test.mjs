import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../server.mjs', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-test-'));
const startedIn = fs.mkdtempSync(path.join(os.tmpdir(), 'office-start-'));
const PORT = 20000 + Math.floor(Math.random() * 20000);

// runs the real server file with an empty home folder; resolves when the command ends
function run(...args) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [SERVER, '--no-open', '--port', String(PORT), ...args], { cwd: fs.existsSync(startedIn) ? startedIn : home, env: { ...process.env, CLAUDE_HOME: home, HOME: home, USERPROFILE: home } });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('exit', (code) => resolve({ code, out }));
  });
}
const get = (url, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: url, headers }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  }).on('error', reject);
});

test('the server runs in the background, answers only this computer, and stops', async () => {
  const started = await run('--detach');
  try {
    assert.equal(started.code, 0, started.out);
    assert.match(started.out, new RegExp(`Agent office: http://127\\.0\\.0\\.1:${PORT}`));
    assert.equal((await get('/')).status, 200); // it outlives the command that started it
    fs.rmdirSync(startedIn); // and does not hold the folder it was started from

    assert.equal((await get('/', { Host: 'evil.test' })).status, 403);
    const cross = { 'Sec-Fetch-Site': 'cross-site' };
    assert.equal((await get('/api/info', { ...cross, 'Sec-Fetch-Dest': 'document' })).status, 403);
    assert.equal((await get('/', { ...cross, 'Sec-Fetch-Dest': 'iframe' })).status, 403);
    assert.equal((await get('/', { ...cross, 'Sec-Fetch-Dest': 'document' })).status, 200); // a clicked link
    assert.equal((await get('/../server.mjs')).status, 404);

    const second = await run('--detach');
    assert.match(second.out, /already running/);
  } finally {
    const stopped = await run('--stop');
    assert.match(stopped.out, /closed/);
  }
  await assert.rejects(get('/'));
  assert.match((await run('--stop')).out, /No office is running/);
  fs.rmSync(home, { recursive: true, force: true });
});
