// The office server: static files, /api/info, /api/day, /api/live (server-sent events). Local only, GET only.
// Usage: node server.mjs [--port n] [--no-open] [--detach | --stop]
// --detach starts it in the background, prints the address and ends. --stop ends a running office.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';
import { loadSettings, claudeHomeDir, defaultDbPath, openDb, validDay, localDay } from './reader.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.indexOf(name);
const settings = loadSettings();

const portArg = flag('--port') >= 0 ? Number(args[flag('--port') + 1]) : settings.port;
if (!Number.isInteger(portArg) || portArg < 1 || portArg > 65535) {
  console.error('--port needs a whole number from 1 to 65535.');
  process.exit(2);
}

// Printed here, and passed on to the --detach command that started this process.
function say(line) {
  console.log(line);
  if (process.connected) process.send(line);
}

// A process id means something only on its own system (an office in WSL answers on the same ports).
const SYSTEM = `${process.platform} ${os.hostname()}`;

// Who answers on this port? Served by the main thread, so it is quick also while a day is being built.
async function officeOn(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    return j.app === 'agent-office' && Number.isInteger(j.pid) && j.pid > 0 ? j : null;
  } catch { return null; }
}

if (args.includes('--stop')) {
  let found = 0;
  const ports = Array.from({ length: 21 }, (_, i) => portArg + i).filter((p) => p <= 65535);
  for (const o of await Promise.all(ports.map(officeOn))) {
    if (!o || o.system !== SYSTEM) continue;
    try { process.kill(o.pid); found += 1; } catch (e) { console.error(`Could not close the office with process id ${o.pid}: ${e.message}`); }
  }
  console.log(found ? 'The office is closed.' : 'No office is running.');
  process.exit(0);
}
if (args.includes('--detach')) {
  let started = false;
  // in the home folder: a process keeps the folder it runs in from being deleted on Windows
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args.filter((a) => a !== '--detach')], { cwd: os.homedir(), detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  child.on('message', (line) => { console.log(line); started ||= line.includes('http://127.0.0.1:'); });
  const code = await new Promise((resolve) => {
    child.on('disconnect', () => resolve(started ? 0 : 1));
    child.on('exit', () => resolve(started ? 0 : 1));
    child.on('error', (e) => { console.error(e.message); resolve(1); });
  });
  process.exit(code);
}
if (settings.warning) say(settings.warning);

// A clear message before anything else when T3 Code's database cannot be used.
const check = await openDb();
if (check.error) say(check.error);
check.db?.close();

// ---- workers: "builder" for old days and info, "live" for today ----
function startWorker(role) {
  const waiting = new Map();
  let nextId = 1, worker = null;
  function boot() {
    worker = new Worker(path.join(here, 'day-worker.mjs'), { workerData: { role, claudeHome: claudeHomeDir(), dbPath: defaultDbPath() } });
    worker.on('message', (m) => {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error)); else w.resolve(m);
    });
    // a crashed worker fails what was asked; the next question starts a new one
    worker.on('error', (e) => { worker = null; for (const w of waiting.values()) w.reject(e); waiting.clear(); console.error(`${role} worker stopped: ${e.message}`); });
  }
  boot();
  return { ask: (msg) => new Promise((resolve, reject) => { if (!worker) boot(); const id = nextId++; waiting.set(id, { resolve, reject }); worker.postMessage({ id, ...msg }); }), stop: () => worker?.terminate() };
}
const builder = startWorker('builder');
const liveWorker = startWorker('live');

// ---- static files: a fixed list, read from disk on every request ----
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/state.js': ['state.js', 'text/javascript; charset=utf-8'],
  '/demo.js': ['demo.js', 'text/javascript; charset=utf-8'],
  '/paper.js': ['paper.js', 'text/javascript; charset=utf-8'],
  '/sprites.js': ['sprites.js', 'text/javascript; charset=utf-8'],
  '/map.js': ['map.js', 'text/javascript; charset=utf-8'],
  '/world.js': ['world.js', 'text/javascript; charset=utf-8'],
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

function send(res, status, type, body) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': type });
  res.end(body);
}
// A day is several MB of JSON; gzip makes it about ten times smaller on the wire.
function sendJson(res, status, json, req) {
  if (json.length > 20000 && /\bgzip\b/.test(String(req?.headers['accept-encoding']))) {
    res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    return zlib.gzip(json, (err, buf) => res.end(err ? json : buf));
  }
  send(res, status, 'application/json; charset=utf-8', json);
}

// ---- live feed: one poll shared by all pages, only while a page is connected ----
const clients = new Set();
let pollTimer = null;
let lastSent = Date.now();
let polling = false;

const write = (res, event, json) => res.write(`event: ${event}\ndata: ${json}\n\n`);
function broadcast(event, json) {
  lastSent = Date.now();
  for (const res of clients) write(res, event, json);
}

async function pollOnce() {
  if (polling || !clients.size) return;
  polling = true;
  try {
    const m = await liveWorker.ask({ op: 'poll' });
    if (!clients.size) return;
    if (m.event === 'idle') {
      if (Date.now() - lastSent >= 9000) broadcast('ping', m.json);
    } else broadcast(m.event, m.json);
  } catch (e) {
    console.error('live poll failed:', e.message);
  } finally {
    polling = false;
  }
}

async function addClient(req, res) {
  res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
  // the page can close while the first day is still being read
  let closed = false;
  res.on('close', () => {
    closed = true;
    clients.delete(res);
    if (!clients.size && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  });
  try {
    // nobody was polling: catch the state up first, then send it
    if (!clients.size) { polling = true; try { await liveWorker.ask({ op: 'poll' }); } finally { polling = false; } }
    const m = await liveWorker.ask({ op: 'today' });
    if (closed) return;
    write(res, 'day', m.json);
  } catch (e) {
    if (closed) return;
    write(res, 'error', JSON.stringify({ error: String(e.message) }));
    return res.end();
  }
  clients.add(res);
  if (!pollTimer) pollTimer = setInterval(pollOnce, 2000);
}

// ---- requests ----
const hostOk = (req, port) => ['localhost:' + port, '127.0.0.1:' + port].includes(String(req.headers.host).toLowerCase());

async function handle(req, res, port) {
  if (!hostOk(req, port)) return send(res, 403, 'text/plain', 'Forbidden host');
  // another website may link to the office, but not load anything from it
  const openedByLink = req.headers['sec-fetch-dest'] === 'document' && (req.url === '/' || req.url.startsWith('/?'));
  if (req.headers['sec-fetch-site'] === 'cross-site' && !openedByLink) return send(res, 403, 'text/plain', 'Cross-site requests are refused');
  if (req.method !== 'GET') return send(res, 405, 'text/plain', 'GET only');
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/ping') return sendJson(res, 200, JSON.stringify({ app: 'agent-office', pid: process.pid, system: SYSTEM }));
  if (url.pathname === '/api/info') return sendJson(res, 200, (await builder.ask({ op: 'info' })).json, req);
  if (url.pathname === '/api/live') return addClient(req, res);
  if (url.pathname === '/api/day') {
    const day = url.searchParams.get('d') ?? '';
    if (!validDay(day)) return sendJson(res, 400, JSON.stringify({ error: 'd must be a date like 2026-01-31' }));
    try {
      if (day === localDay(Date.now())) {
        if (!clients.size) await liveWorker.ask({ op: 'poll' });
        return sendJson(res, 200, (await liveWorker.ask({ op: 'today' })).json, req);
      }
      return sendJson(res, 200, (await builder.ask({ op: 'day', day })).json, req);
    } catch (e) {
      return sendJson(res, 500, JSON.stringify({ error: String(e.message) }));
    }
  }
  const file = FILES[url.pathname];
  if (!file) return send(res, 404, 'text/plain', 'Not found');
  try {
    return send(res, 200, file[1], fs.readFileSync(path.join(here, 'public', file[0])));
  } catch {
    return send(res, 404, 'text/plain', 'Not found');
  }
}

// ---- start: the wanted port, or the next free one; if this same office already answers there, say so ----
function listen(port, tries) {
  const server = http.createServer((req, res) => {
    handle(req, res, port).catch((e) => { try { send(res, 500, 'text/plain', 'Server error'); } catch { /* closed */ } console.error(e.message); });
  });
  server.once('error', async (e) => {
    if (e.code !== 'EADDRINUSE') { say(e.message); process.exit(1); }
    if (await officeOn(port)) {
      say(`The office is already running: http://127.0.0.1:${port}`);
      if (!args.includes('--no-open')) openBrowser(`http://127.0.0.1:${port}`);
      process.exit(0);
    }
    if (tries <= 0 || port >= 65535) { say(`No free port from ${portArg} to ${port}. Choose another one with --port.`); process.exit(1); }
    listen(port + 1, tries - 1);
  });
  server.listen(port, '127.0.0.1', () => {
    const address = `http://127.0.0.1:${port}`;
    say(`Agent office: ${address} (${process.connected ? 'runs in the background; stop it with --stop' : 'stop with Ctrl+C'})`);
    if (process.connected) process.disconnect();
    if (!args.includes('--no-open')) openBrowser(address);
  });
}

function openBrowser(address) {
  const [cmd, cmdArgs] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', address]] : process.platform === 'darwin' ? ['open', [address]] : ['xdg-open', [address]];
  try { spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* the address is printed */ }
}

process.on('SIGINT', () => { builder.stop(); liveWorker.stop(); process.exit(0); });
listen(portArg, 20);
