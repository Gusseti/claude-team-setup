#!/usr/bin/env node
// Token, time and waste metrics for one batch thread, read from Claude Code transcripts.
// Usage: node ~/.claude/gate/learn-metrics.mjs B177   (or S5)
// Finds the session whose first user message is the batch brief, else the one whose
// thread title names the batch, then sums the main session and its subagents. Delegated tasks (delegate_task, Terra) run in
// other sessions and are not counted.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { team } from './config.mjs';

const id = process.argv[2];
if (!/^[BSR]\d+$/.test(id || '')) { console.error('usage: learn-metrics.mjs B<n>|S<n>|R<n>'); process.exit(2); }
const repo = team('TEAM_REPO');
if (!repo) { console.error('TEAM_REPO is not set in team-setup.env'); process.exit(2); }
// Claude Code names a project's session folder after its path: every character that is not a letter or digit becomes '-'.
const dir = path.join(os.homedir(), '.claude/projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
// The id ends at any character that cannot continue it: "Master batch B480. The" matched no session with a trailing
// space (learn B480-1), and B48 must not match B480.
const kind = { B: 'batch', S: 'sweep', R: 'reproduce batch' }[id[0]];
const needle = new RegExp(`Master ${kind} ${id}(?![0-9A-Za-z])`);
// A brief launched as a pointer to its file names no batch; the thread title does (learn B656-2). Quoted title lines
// inside a message are escaped JSON, so only a real title line matches.
const titled = new RegExp(`"customTitle":"${kind} ${id}(?![0-9A-Za-z])`, 'i');

function lines(f) {
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function head(f) {
  const fd = fs.openSync(f, 'r'); const buf = Buffer.alloc(200000); const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
  return buf.toString('utf8', 0, n);
}
function firstUserText(f) {
  for (const l of head(f).split('\n')) {
    try { const e = JSON.parse(l); if (e.type === 'user') { const c = e.message?.content; return typeof c === 'string' ? c : (c || []).map(x => x.text || '').join(' '); } } catch { /* partial line */ }
  }
  return '';
}

const sessions = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => path.join(dir, f));
const main = sessions.find(f => needle.test(firstUserText(f))) || sessions.find(f => titled.test(head(f)));
if (!main) { console.log(JSON.stringify({ id, error: 'session not found' })); process.exit(0); }
const subDir = path.join(main.replace(/\.jsonl$/, ''), 'subagents');
const files = [main, ...(fs.existsSync(subDir) ? fs.readdirSync(subDir).filter(f => f.endsWith('.jsonl')).map(f => path.join(subDir, f)) : [])];

const byModel = {}; const tools = {}; let first = null, last = null, jestRuns = 0, reads = 0, turns = 0;
const readPaths = {};
// Active time (learn R173): wall time without the gaps of over 30 minutes between two transcript lines (an owner pause).
const stamps = [];
// Wait time: test commands include their queue wait (jt.sh, rdb-lock, heavy.sh); wait tools are thread or background waits.
const pending = {}; const wait = { testMin: 0, queueWaits: 0, waitToolMin: 0 };
// Ratchet lane (owner rule 2026-11-24): jest runs that name the meta or scripts folder or a golden, error-mapping or
// characterization file. A run that mixes proof suites and the lane counts whole, so this is an upper bound of its cost.
const RATCHET = /jt\.sh[^\n|;&]*?(?:\s|\/)(?:meta|scripts)(?:\/|\s|$)|jt\.sh[^\n|;&]*(?:golden|error-mapping|[Cc]haracterization)/;
const ratchet = { runs: 0, min: 0 };
const TEST = /jt\.sh|rdb-lock\.sh|heavy\.sh|gate\.sh|typecheck|next build/;
const WAITTOOL = /background_wait|thread_wait|Monitor/;
for (const f of files) {
  for (const e of lines(f)) {
    const t = e.timestamp && Date.parse(e.timestamp);
    if (t) { first = first === null ? t : Math.min(first, t); last = last === null ? t : Math.max(last, t); stamps.push(t); }
    if (e.type === 'user' && Array.isArray(e.message?.content)) {
      for (const c of e.message.content) {
        if (c.type !== 'tool_result' || !pending[c.tool_use_id]) continue;
        const p = pending[c.tool_use_id]; delete pending[c.tool_use_id];
        const mins = t ? (t - p.t) / 60000 : 0;
        if (p.kind === 'test') wait.testMin += mins; else wait.waitToolMin += mins;
        if (p.ratchet) ratchet.min += mins;
        const txt = typeof c.content === 'string' ? c.content : (c.content || []).map(x => x.text || '').join(' ');
        wait.queueWaits += (txt.match(/queue: waiting|waiting for (?:the )?lock|lock held/gi) || []).length;
      }
    }
    if (e.type !== 'assistant') continue;
    turns++;
    const m = e.message?.model || 'unknown'; const u = e.message?.usage || {};
    const s = (byModel[m] ||= { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 });
    s.in += u.input_tokens || 0; s.out += u.output_tokens || 0;
    s.cacheRead += u.cache_read_input_tokens || 0; s.cacheWrite += u.cache_creation_input_tokens || 0;
    for (const c of e.message?.content || []) {
      if (c.type !== 'tool_use') continue;
      tools[c.name] = (tools[c.name] || 0) + 1;
      const cmd = c.input?.command || '';
      if (/jt\.sh|jest/.test(cmd)) jestRuns++;
      const isRatchet = RATCHET.test(cmd); if (isRatchet) ratchet.runs++;
      if (t && TEST.test(cmd)) pending[c.id] = { t, kind: 'test', ratchet: isRatchet };
      else if (t && WAITTOOL.test(c.name)) pending[c.id] = { t, kind: 'wait' };
      if (c.name === 'Read') { reads++; const p = c.input?.file_path; if (p) readPaths[p] = (readPaths[p] || 0) + 1; }
    }
  }
}
stamps.sort((a, b) => a - b);
let activeMs = 0;
for (let i = 1; i < stamps.length; i++) { const g = stamps[i] - stamps[i - 1]; if (g <= 30 * 60000) activeMs += g; }
const rereads = Object.entries(readPaths).filter(([, n]) => n > 2).map(([p, n]) => `${path.basename(p)}x${n}`);
const total = Object.values(byModel).reduce((a, s) => a + s.in + s.out + s.cacheWrite, 0);
console.log(JSON.stringify({
  id, session: path.basename(main), agents: files.length - 1, turns,
  minutes: first && last ? Math.round((last - first) / 60000) : null, activeMin: first && last ? Math.round(activeMs / 60000) : null,
  tokensNoCacheRead: total, byModel, jestRuns, ratchetLaneRuns: ratchet.runs, ratchetLaneMin: Math.round(ratchet.min),
  testAndQueueMin: Math.round(wait.testMin), queueWaits: wait.queueWaits, waitToolMin: Math.round(wait.waitToolMin), reads, rereads: rereads.slice(0, 8),
  topTools: Object.entries(tools).sort((a, b) => b[1] - a[1]).slice(0, 8),
}));
