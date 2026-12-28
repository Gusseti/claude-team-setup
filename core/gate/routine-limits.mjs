// routine-limits.mjs: did an account reach its weekly limit? Read from the session files of Claude Code.
// Only the account folder name and the reset text ever leave this file.
import fs from 'node:fs';
import path from 'node:path';

const TAIL = 256 * 1024;

function tail(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(size, TAIL));
    return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, size - buf.length)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function hit(line) {
  if (!line.includes('"isApiErrorMessage":true') || !/weekly limit/i.test(line)) return null;
  let entry;
  try { entry = JSON.parse(line); } catch { return null; }
  if (entry.isApiErrorMessage !== true) return null;
  const content = entry.message?.content ?? '';
  const text = Array.isArray(content) ? content.map((c) => c?.text ?? '').join(' ') : String(content);
  if (!/weekly limit/i.test(text)) return null;
  const reset = /resets\s+([A-Za-z0-9 ,.:()/_+-]{1,60})/.exec(text)?.[1].trim().replace(/\.$/, '');
  return { reset: reset || 'at an unknown time', at: Date.parse(entry.timestamp) };
}

/** `accounts` are config folders; only files changed after `since` are read. Returns [{ account, reset, seen }]. */
export function weeklyLimits(accounts, since) {
  const found = new Map();
  for (const home of accounts) {
    const root = path.join(home, 'projects');
    let entries;
    try { entries = fs.readdirSync(root, { recursive: true, withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      const file = path.join(e.parentPath, e.name);
      let lines;
      let stat;
      try {
        stat = fs.statSync(file);
        if (stat.mtimeMs < since) continue;
        lines = tail(file, stat.size).split('\n');
      } catch { continue; /* removed or locked while we looked */ }
      for (const line of lines) {
        const h = hit(line);
        if (!h) continue;
        const account = path.basename(home);
        const key = `limit:${account}:${h.reset}`;
        const seen = h.at || stat.mtimeMs;
        if (seen > (found.get(key)?.seen ?? 0)) found.set(key, { account, reset: h.reset, seen });
      }
    }
  }
  return found;
}
