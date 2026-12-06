#!/usr/bin/env node
// learn-ledger.mjs: the learn step's row in learning-ledger.md, and the check that every finished batch has one
// (weekly review 2026-11-30, BIG 1: rows B399 to B479 were missing, so the weekly numbers were a sample).
//
//   node learn-ledger.mjs row <id> --closed "<c>/<n> (...)" --prs "<text>" --escapes "<text>" --mistakes "<text>"
//        [--model "<text>"] [--fixed <n>]
//     Runs learn-metrics.mjs <id>, fills the minutes, test+queue, owner wait (from the OWNER-ASK / OWNER-ANSWER lines of
//     dispatch-ledger.md), tokens, tokens per closed issue (per item fixed for a sweep: --fixed) and test-run cells, and
//     appends ONE 13-cell row. A `|` inside a value becomes `/`. Refuses (exit 1) when the id already has a row, and exits 2
//     when the metrics cannot be read. Prints the row.
//   node learn-ledger.mjs gap [--days <n>]
//     Lists the ids of batches, sweeps and reproduce batches that dispatch-ledger.md marks done, blocked, REPORT or SETTLED in the last
//     n days (default 7) and that have no row yet, one per line. Exit 1 when one is missing, 0 when none is.
// Both files are in TEAM_REPORTS_DIR (default <TEAM_REPO>/.claude/reports); LEARN_REPORTS_DIR overrides it.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { team } from './config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reports = () => process.env.LEARN_REPORTS_DIR || team('TEAM_REPORTS_DIR') || path.join(team('TEAM_REPO') || '.', '.claude', 'reports');
const ledger = () => path.join(reports(), 'learning-ledger.md');
const dispatch = () => path.join(reports(), 'dispatch-ledger.md');
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim() || '-';
export const hasRow = (text, id) => new RegExp(`^\\|[^|]*\\|\\s*${id}\\s*\\|`, 'm').test(text);

/** Minutes between each OWNER-ASK <id> line and the next OWNER-ANSWER <id> line; [minutes, count]. */
export function ownerWait(text, id) {
  const at = (l) => { const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d)/.exec(l); return m ? Date.parse(`${m[1]}T${m[2]}:00Z`) : NaN; };
  let open = null; let min = 0; let n = 0;
  for (const l of text.split('\n')) {
    if (new RegExp(`OWNER-ASK ${id}(?![0-9])`).test(l)) open = at(l);
    else if (open !== null && new RegExp(`OWNER-ANSWER ${id}(?![0-9])`).test(l)) { const t = at(l); if (!Number.isNaN(t) && !Number.isNaN(open)) { min += Math.round((t - open) / 60000); n++; } open = null; }
  }
  return [min, n];
}

/** The ids marked done or blocked (`B<n> done`, `REPORT B<n>`, `SETTLED B<n>`) in dispatch-ledger text since `since` (ms) that have no row in the ledger text. */
export function gap(dispatchText, ledgerText, since) {
  const out = [];
  for (const l of dispatchText.split('\n')) {
    const m = /^(\d{4}-\d\d-\d\d)[T ]\S*\s+(?:(?:REPORT|SETTLED)\s+([BSR]\d+)\b|([BSR]\d+)\s+(?:done|blocked)\b)/i.exec(l);
    const id = m && (m[2] || m[3]);
    if (!m || Date.parse(`${m[1]}T00:00:00Z`) < since || out.includes(id)) continue;
    if (!hasRow(ledgerText, id)) out.push(id);
  }
  return out;
}

export function buildRow(id, metrics, o, wait) {
  const tokens = Math.round((metrics.tokensNoCacheRead || 0) / 1000);
  const closed = Number((/^\s*(\d+)\s*\//.exec(o.closed || '') || [])[1] || 0);
  const per = id[0] === 'S' ? Number(o.fixed || 0) : closed;
  const perCell = per > 0 ? `${Math.round(tokens / per)} per ${id[0] === 'S' ? 'item fixed' : 'closed issue'} (${tokens} / ${per})` : `${tokens} (nothing ${id[0] === 'S' ? 'fixed' : 'closed'})`;
  const top = Object.entries(metrics.byModel || {}).sort((a, b) => (b[1].out + b[1].in) - (a[1].out + a[1].in))[0];
  const cells = [
    new Date().toISOString().slice(0, 10), id, o.model || (top ? top[0] : 'unknown'), o.closed, o.prs,
    `${metrics.activeMin} (metrics, wall ${metrics.minutes})`,
    `${metrics.testAndQueueMin} (metrics, ${metrics.queueWaits} queue waits)`,
    wait[1] ? `${wait[0]} (${wait[1]} OWNER-ASK ${id})` : `0 (no OWNER-ASK ${id} line)`,
    `${tokens} (metrics, no cache reads)`, perCell,
    `${metrics.jestRuns} jest + ${metrics.ratchetLaneRuns} ratchet lane (metrics)`, o.escapes, o.mistakes,
  ];
  return `| ${cells.map(cell).join(' | ')} |`;
}

function args(list) {
  const o = {};
  for (let i = 0; i < list.length; i++) if (list[i].startsWith('--')) o[list[i].slice(2)] = list[++i];
  return o;
}

if (path.basename(process.argv[1] || '') === 'learn-ledger.mjs') {
  const [mode, id, ...rest] = process.argv.slice(2);
  if (mode === 'gap') {
    const o = args([id, ...rest].filter((x) => x !== undefined));
    const days = Number(o.days || 7);
    const missing = gap(read(dispatch()), read(ledger()), Date.now() - days * 86400000);
    for (const m of missing) console.log(m);
    process.exit(missing.length ? 1 : 0);
  }
  if (mode === 'row' && /^[BSR]\d+$/.test(id || '')) {
    const o = args(rest);
    for (const k of ['closed', 'prs', 'escapes', 'mistakes']) if (!o[k]) { console.error(`learn-ledger: --${k} is required`); process.exit(2); }
    if (hasRow(read(ledger()), id)) { console.error(`learn-ledger: ${id} already has a row in ${ledger()}: one line per batch`); process.exit(1); }
    let metrics;
    try { metrics = JSON.parse(execFileSync(process.execPath, [path.join(here, 'learn-metrics.mjs'), id], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })); } catch { metrics = null; }
    if (!metrics || metrics.error) { console.error(`learn-ledger: no metrics for ${id} (${metrics?.error || 'learn-metrics failed'})`); process.exit(2); }
    const row = buildRow(id, metrics, o, ownerWait(read(dispatch()), id));
    fs.appendFileSync(ledger(), (read(ledger()).endsWith('\n') || !read(ledger()) ? '' : '\n') + row + '\n');
    console.log(row);
    process.exit(0);
  }
  console.error('usage: learn-ledger.mjs row <B|S|R><n> --closed ... --prs ... --escapes ... --mistakes ... [--model ...] [--fixed <n>] | gap [--days <n>]');
  process.exit(2);
}
