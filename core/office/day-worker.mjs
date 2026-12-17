// Runs the database reader off the main thread, so that a slow day build never blocks the web server.
// The server starts two of these: one "builder" for old days and /api/info, one "live" for today.
// Messages in: {id, op:'info'|'day'|'poll'|'today', day?}. Messages out: {id, json} or {id, event, json}.
import { parentPort, workerData } from 'node:worker_threads';
import { openDb, createReader, createLive, loadSettings, localDay, validDay } from './reader.mjs';

const settings = loadSettings(workerData.claudeHome);
const { db, error } = await openDb(workerData.dbPath);
const reader = db ? createReader({ db, settings, homes: workerData.homes }) : null;
const live = reader && workerData.role === 'live' ? createLive(reader) : null;
const past = new Map(); // days before yesterday: day -> JSON text (kept for the last 14 days asked for)

function info() {
  if (!reader) return { ok: false, error, company: settings.company, today: localDay(Date.now()), days: [], now: Date.now() };
  return { ok: true, error: '', company: settings.company, today: reader.today(), days: reader.days(), now: Date.now() };
}

function dayJson(day) {
  if (day === reader.today()) return JSON.stringify(live ? live.current() : reader.readDay(day));
  // work that crossed midnight can still be going on: yesterday is read again every time
  if (day >= localDay(Date.now() - 36 * 3600e3)) return JSON.stringify(reader.readDay(day));
  if (!past.has(day)) {
    if (past.size >= 14) past.delete(past.keys().next().value);
    past.set(day, JSON.stringify(reader.readDay(day)));
  }
  return past.get(day);
}

parentPort.on('message', ({ id, op, day }) => {
  try {
    if (op === 'info') return parentPort.postMessage({ id, json: JSON.stringify(info()) });
    if (!reader) return parentPort.postMessage({ id, error });
    if (op === 'day') {
      if (!validDay(day) || day > reader.today()) return parentPort.postMessage({ id, error: 'bad date' });
      return parentPort.postMessage({ id, json: dayJson(day) });
    }
    if (op === 'today') return parentPort.postMessage({ id, json: dayJson(reader.today()) });
    if (op === 'poll') {
      const r = live.poll();
      if (r.type === 'day') return parentPort.postMessage({ id, event: 'day', json: JSON.stringify(r.day) });
      return parentPort.postMessage({ id, event: r.patch ? 'patch' : 'idle', json: JSON.stringify(r.patch ?? { now: r.now }) });
    }
    parentPort.postMessage({ id, error: 'unknown op' });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e && e.message).slice(0, 200) });
  }
});
parentPort.postMessage({ ready: true });
