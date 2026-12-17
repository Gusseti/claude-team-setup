// Reads T3 Code's local database (read only) and builds a Day for the office.
// Table prefix orchestration_v2_projection_, schema version 2. Never writes, only short reads.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { oneLine } from './mask.mjs';

const P = 'orchestration_v2_projection_';
const STALE_MS = 10 * 60 * 1000; // a running row with no sign of life for this long is not running
const STEP_STALE_MS = 30 * 60 * 1000; // an open step nobody touched for this long is closed at its last update
const ROLE_INDEX_MS = 3 * 60 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const ROLES = new Set(['builder', 'frontend', 'backend', 'migration', 'tester', 'reviewer', 'explorer', 'checker', 'writer', 'helper']);

// ---------- settings, database, dates ----------

export function claudeHomeDir() {
  return process.env.CLAUDE_HOME || path.join(os.homedir(), '.claude');
}

// ~/.claude/office.json, optional. A bad file gives a warning and the defaults.
export function loadSettings(home = claudeHomeDir()) {
  const out = { company: 'Agent Office', port: 4777, ceoPattern: /master/i, names: [], warning: '' };
  const file = path.join(home, 'office.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return out; }
  try {
    const cfg = JSON.parse(raw);
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('the file must hold one JSON object');
    if (cfg.company !== undefined) out.company = String(cfg.company).slice(0, 60);
    if (cfg.port !== undefined) {
      if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw new Error('"port" must be a whole number from 1 to 65535');
      out.port = cfg.port;
    }
    if (cfg.ceoPattern !== undefined) out.ceoPattern = toRegExp(cfg.ceoPattern);
    if (cfg.names !== undefined) {
      if (!cfg.names || typeof cfg.names !== 'object') throw new Error('"names" must be an object');
      out.names = Object.entries(cfg.names).map(([re, name]) => [toRegExp(re), String(name).slice(0, 40)]);
    }
  } catch (e) {
    return { company: 'Agent Office', port: 4777, ceoPattern: /master/i, names: [], warning: `Ignoring ${file}: ${e.message}. Using the defaults.` };
  }
  return out;
}

// "/text/i" or plain text (case-insensitive)
function toRegExp(s) {
  const m = /^\/(.+)\/([a-z]*)$/.exec(String(s));
  return m ? new RegExp(m[1], m[2]) : new RegExp(String(s), 'i');
}

export function defaultDbPath() {
  return process.env.T3_DB || path.join(os.homedir(), '.t3', 'userdata', 'statev2.sqlite');
}

// -> {db} or {error: plain sentence}
export async function openDb(dbPath = defaultDbPath()) {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch {
    return { error: `This needs a newer Node.js: node:sqlite is missing (you run ${process.version}). Install Node 24 or newer.` };
  }
  if (!fs.existsSync(dbPath)) return { error: "T3 Code's database was not found. Start T3 Code once, or set T3_DB to its statev2.sqlite file." };
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 3000');
    const row = db.prepare(`select schema_version v from ${P}metadata where projection_name = 'thread-projections'`).get();
    if (!row || row.v !== 2) return { error: `T3 Code's database has schema version ${row ? row.v : 'unknown'}; this office reads version 2. Update the office.` };
    return { db };
  } catch (e) {
    return { error: `T3 Code's database could not be read: ${String(e.message).slice(0, 120)}` };
  }
}

const pad = (n) => String(n).padStart(2, '0');
export function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function dayRange(day) {
  const [y, m, d] = day.split('-').map(Number);
  return { from: new Date(y, m - 1, d).getTime(), to: new Date(y, m - 1, d + 1).getTime() };
}
export const validDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && localDay(dayRange(s).from) === s;

const iso = (ms) => new Date(ms).toISOString();
const ms = (s) => { const t = s ? Date.parse(s) : NaN; return Number.isNaN(t) ? null : t; };

// "Batch B937 C: #4733 Some text" -> {num:'B937', name:'Some text'}; other titles -> {num:'', name: shortened title}
export function shortTitle(title) {
  const t = oneLine(title, 120);
  const cut = (s) => (s.length > 28 ? s.slice(0, 27).replace(/\s+\S*$/, '') + '…' : s);
  const m = /^(?:Batch\s+)?([A-Z]{1,3}\d{2,5})\b[^:]{0,12}(?::\s*(.*))?$/.exec(t);
  if (!m) return { num: '', name: cut(t) };
  const name = (m[2] || '').replace(/^(?:#\d+[\s,]*)+/, '').trim();
  return { num: m[1], name: cut(name || m[1]) };
}

// ---------- roles of helpers ----------

const ROLE_OF_TYPE = { builder: 'builder', quick: 'builder', frontend: 'frontend', backend: 'backend', migration: 'migration', tester: 'tester', reviewer: 'reviewer', explorer: 'explorer', explore: 'explorer', check: 'checker', checker: 'checker', documenter: 'writer', writer: 'writer' };
const GUESS = [[/review/i, 'reviewer'], [/\btest|jest|e2e/i, 'tester'], [/migrat/i, 'migration'], [/explor|research|find|search|investigat/i, 'explorer'], [/\bdoc|readme|write|changelog/i, 'writer'], [/check|lint|verify|audit/i, 'checker'], [/frontend|\bui\b|css|page|component/i, 'frontend'], [/backend|\bapi\b|server|endpoint/i, 'backend'], [/build|implement|fix|add\b|create/i, 'builder']];

// The agent type is not in the database: it is in <claude home>/projects/*/*/subagents/agent-<id>.meta.json.
// One index of file names is built at most every few minutes; a file is read once per helper.
function createRoleIndex(homes) {
  let files = new Map();
  let builtAt = 0;
  const known = new Map();
  function refresh(nowMs) {
    if (nowMs - builtAt < ROLE_INDEX_MS) return;
    builtAt = nowMs;
    const next = new Map();
    const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
    for (const home of homes) {
      for (const proj of ls(path.join(home, 'projects'))) {
        if (!proj.isDirectory()) continue;
        for (const sess of ls(path.join(home, 'projects', proj.name))) {
          if (!sess.isDirectory()) continue;
          const dir = path.join(home, 'projects', proj.name, sess.name, 'subagents');
          for (const f of ls(dir)) {
            const m = /^agent-(.+)\.meta\.json$/.exec(f.name);
            if (m) next.set(m[1], path.join(dir, f.name));
          }
        }
      }
    }
    files = next;
  }
  function roleOf(nativeId, title, prompt) {
    if (nativeId && known.has(nativeId)) return known.get(nativeId);
    const file = nativeId && files.get(nativeId);
    if (file) {
      try {
        const type = String(JSON.parse(fs.readFileSync(file, 'utf8')).agentType || '').toLowerCase();
        const role = ROLE_OF_TYPE[type] || 'helper';
        known.set(nativeId, role);
        return role;
      } catch { /* unreadable: guess */ }
    }
    const text = `${title || ''} ${String(prompt || '').slice(0, 120)}`;
    for (const [re, role] of GUESS) if (re.test(text)) return role;
    return 'helper';
  }
  return { refresh, roleOf };
}

// ---------- step rows ----------

const STEP_TYPES = ['assistant_message', 'reasoning', 'user_message', 'command_execution', 'file_change', 'dynamic_tool', 'subagent', 'notification', 'web_search', 'user_input_request', 'approval_request', 'secret_request', 'error'];
const KIND_OF_TYPE = { assistant_message: 'say', reasoning: 'think', command_execution: 'run', file_change: 'edit', dynamic_tool: 'tool', subagent: 'tool', notification: 'tool', web_search: 'web', user_input_request: 'ask', approval_request: 'ask', secret_request: 'ask', error: 'err', user_message: 'owner' };
const J = (p) => `json_extract(payload_json,'$.${p}')`;
// Text is cut to 600 characters in SQL; oneLine masks that part and then cuts to 160.
const STEP_SELECT = `select ordinal, type, status, updated_at,
  ${J('startedAt')} st, ${J('completedAt')} ct,
  substr(case
    when type in ('assistant_message','reasoning','user_message') then ${J('text')}
    when type = 'command_execution' then coalesce(${J('input')}, ${J('title')})
    when type = 'file_change' then ${J('fileName')}
    when type = 'dynamic_tool' then ${J('toolName')}
    when type = 'notification' then ${J('summary')}
    when type = 'subagent' then ${J('title')}
    when type = 'web_search' then coalesce(${J('query')}, ${J('title')})
    else coalesce(${J('title')}, ${J('message')}, ${J('question')}, ${J('summary')}) end, 1, 600) txt,
  case when type = 'dynamic_tool' then substr(${J('title')}, 1, 200) end ttl,
  case when type = 'command_execution' then ${J('exitCode')} end exit_code,
  case when type = 'user_message' then ${J('createdBy')} end made_by
  from ${P}turn_items where thread_id = ? and type in (${STEP_TYPES.map((t) => `'${t}'`).join(',')})`;

function stepOf(r, isEmp) {
  let kind = KIND_OF_TYPE[r.type];
  let text = r.txt == null ? '' : String(r.txt);
  if (r.type === 'user_message' && r.made_by !== 'user') {
    kind = isEmp ? 'say' : 'tool'; // a helper gets its task from the manager
    text = (isEmp ? 'Task: ' : 'Message: ') + text;
  } else if (r.type === 'file_change') text = text.split(/[\\/]/).slice(-2).join('/');
  else if (r.type === 'dynamic_tool' && r.ttl && r.ttl !== text) text = `${text} ${r.ttl}`;
  else if (r.type === 'subagent') text = 'Delegates: ' + text;
  // the folder says nothing in a small bubble; the command after it does
  else if (kind === 'run') text = text.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;|\n)\s*/, '');
  if (kind === 'say' && !text) return null;
  const start = ms(r.st) ?? ms(r.updated_at);
  const open = ['running', 'pending', 'waiting'].includes(r.status);
  const end = ms(r.ct) ?? (open ? null : ms(r.updated_at));
  const ok = r.status !== 'failed' && r.type !== 'error' && (r.exit_code == null || Number(r.exit_code) === 0);
  return [start, end, kind, oneLine(text), ok, String(r.ordinal)];
}

// ---------- the reader ----------

export function createReader({ db, settings, homes, now = Date.now }) {
  const roles = createRoleIndex(homes ?? [claudeHomeDir(), ...siblingHomes()]);
  const stmts = new Map();
  const all = (sql, ...args) => {
    let s = stmts.get(sql);
    if (!s) stmts.set(sql, (s = db.prepare(sql)));
    return s.all(...args);
  };
  const subInfo = new Map(); // subagent_id -> static facts, read once
  let daysCache = { at: 0, list: [] };

  // days that have work, newest first (cached for 30 s)
  function days() {
    if (now() - daysCache.at < 30000) return daysCache.list;
    const set = new Set();
    for (const r of all(`select requested_at t from ${P}runs`)) { const t = ms(r.t); if (t) set.add(localDay(t)); }
    for (const r of all(`select started_at t from ${P}subagents`)) { const t = ms(r.t); if (t) set.add(localDay(t)); }
    daysCache = { at: now(), list: [...set].sort().reverse() };
    return daysCache.list;
  }

  const threadRow = (id, cache) => {
    if (!cache.has(id)) {
      cache.set(id, all(`select thread_id, project_id, title, created_at, updated_at,
        ${J('lineage.parentThreadId')} parent, ${J('lineage.relationshipToParent')} rel,
        ${J('modelSelection.model')} model, ${J('pullRequests')} prs
        from ${P}threads where thread_id = ?`, id)[0] ?? null);
    }
    return cache.get(id);
  };
  // the main thread above a (possibly nested) subagent thread
  function rootOf(id, cache) {
    for (let i = 0; i < 10; i++) {
      const t = threadRow(id, cache);
      if (!t || t.rel !== 'subagent' || !t.parent) return id;
      id = t.parent;
    }
    return id;
  }

  function subStatic(id) {
    if (!subInfo.has(id)) {
      const r = all(`select ${J('title')} title, substr(${J('prompt')}, 1, 300) prompt,
        coalesce(${J('modelSelection.model')}, ${J('model')}) model, ${J('nativeTaskRef.nativeId')} nid
        from ${P}subagents where subagent_id = ?`, id)[0] ?? {};
      subInfo.set(id, { title: oneLine(r.title || 'Helper', 80), prompt: r.prompt || '', model: r.model || '', nid: r.nid || '' });
    }
    return subInfo.get(id);
  }

  // roots: only these main threads (live poll). since: Map actorId -> first ordinal to read (live poll).
  function readDay(day, { roots = null, since = null } = {}) {
    const t = now();
    roles.refresh(t);
    const { from, to } = dayRange(day);
    const live = t < to; // only today can have anything open
    const fromIso = iso(from), toIso = iso(to);
    const cache = new Map();
    const alive = (lifeMs) => live && t - lifeMs < STALE_MS;

    // runs, by main thread
    const runsBy = new Map();
    for (const r of all(`select thread_id, requested_at, completed_at, status from ${P}runs where requested_at < ? and requested_at >= ?`, toIso, iso(from - 3 * DAY_MS))) {
      const s = ms(r.requested_at);
      const e = ms(r.completed_at);
      if (e !== null && e < from) continue;
      if (e === null && TERMINAL.has(r.status) && s < from) continue;
      if (roots && !roots.has(r.thread_id)) continue;
      if (!runsBy.has(r.thread_id)) runsBy.set(r.thread_id, []);
      runsBy.get(r.thread_id).push({ s, e, status: r.status });
    }
    // subagents, by main thread above them
    const subsBy = new Map();
    for (const r of all(`select subagent_id, thread_id, child_thread_id, status, started_at, completed_at, updated_at from ${P}subagents where started_at < ? and updated_at >= ?`, toIso, fromIso)) {
      const root = rootOf(r.thread_id, cache);
      if (roots && !roots.has(root)) continue;
      if (!subsBy.has(root)) subsBy.set(root, []);
      subsBy.get(root).push(r);
    }

    const deptIds = new Set([...runsBy.keys(), ...subsBy.keys()]);
    const depts = [], emps = [], steps = {};
        const projectIds = new Set();
    const deptBy = new Map();

    for (const id of deptIds) {
      const th = threadRow(id, cache);
      if (!th || th.rel === 'subagent') continue;
      const life = ms(th.updated_at) ?? 0;
      const runs = (runsBy.get(id) ?? []).sort((a, b) => a.s - b.s).map((r) => {
        let status = r.status;
        let end = r.e;
        if (end === null) {
          if (TERMINAL.has(status)) end = r.s;
          else if (alive(life)) end = null;
          else { end = Math.max(r.s, life); status = 'interrupted'; }
        }
        return [r.s, end, status];
      }).filter((r) => r[1] === null || r[1] >= from) // a run that ended before this day is not part of it
        .map((r) => [Math.max(r[0], from), r[1] === null ? null : Math.min(r[1], to), r[2]]);

      // helpers of this department
      const myEmps = [];
      for (const r of subsBy.get(id) ?? []) {
        const info = subStatic(r.subagent_id);
        const child = r.child_thread_id ? threadRow(r.child_thread_id, cache) : null;
        const life2 = Math.max(ms(r.updated_at) ?? 0, child ? ms(child.updated_at) ?? 0 : 0);
        const s = ms(r.started_at);
        let e = ms(r.completed_at);
        let status = r.status;
        if (e === null) {
          if (TERMINAL.has(status)) e = ms(r.updated_at);
          else if (alive(life2)) e = null;
          else { e = Math.max(s, life2); status = 'interrupted'; }
        }
        myEmps.push({
          row: { id: r.subagent_id, dept: id, title: info.title, role: roles.roleOf(info.nid, info.title, info.prompt), model: info.model, start: Math.max(s, from), end: e === null ? null : Math.min(e, to), status },
          child: r.child_thread_id,
        });
      }

      if (!runs.length && !myEmps.length) continue;
      const open = runs.some((r) => r[1] === null) || myEmps.some((x) => x.row.end === null);
      const starts = [...runs.map((r) => r[0]), ...myEmps.map((x) => x.row.start)];
      const ends = [...runs.map((r) => r[1] ?? 0), ...myEmps.map((x) => x.row.end ?? 0)];
      const { num, name } = shortTitle(th.title);
      const override = settings.names.find(([re]) => re.test(th.title ?? ''));
      projectIds.add(th.project_id);
      const dept = {
        id, title: oneLine(th.title, 100), num, name: override ? override[1] : name, kind: 'dept', project: th.project_id,
        model: th.model || '', start: Math.min(...starts), end: open ? null : Math.min(Math.max(...ends), to),
        runs, waits: [], prs: [], tokens: [],
      };
      depts.push(dept);
      deptBy.set(id, { dept, th, life, open });
      for (const x of myEmps) emps.push(x.row);

      // tokens: output plus input that was not read from the cache (the useful number)
      for (const r of all(`select completed_at c, ${J('turnTokenUsage.inputTokens')} i, ${J('turnTokenUsage.cachedInputTokens')} k, ${J('turnTokenUsage.outputTokens')} o
        from ${P}provider_turns where thread_id = ? and completed_at >= ? and completed_at < ?`, id, fromIso, toIso)) {
        const count = Math.max(0, (r.i || 0) - (r.k || 0)) + (r.o || 0);
        if (count > 0) dept.tokens.push([ms(r.c), count]);
      }
      dept.tokens.sort((a, b) => a[0] - b[0]);

      // steps of the manager and of every helper
      const actors = [{ id, thread: id, emp: false, end: dept.end, open }, ...myEmps.filter((x) => x.child).map((x) => ({ id: x.row.id, thread: x.child, emp: true, end: x.row.end, open: x.row.end === null }))];
      for (const a of actors) {
        const fromOrd = since?.get(a.id);
        const rows = fromOrd === undefined
          ? all(`${STEP_SELECT} and updated_at >= ? and updated_at < ? order by ordinal`, a.thread, fromIso, iso(to + 6 * 3600 * 1000))
          : all(`${STEP_SELECT} and ordinal >= ? order by ordinal`, a.thread, fromOrd);
        const list = [];
        for (const r of rows) {
          const step = stepOf(r, a.emp);
          if (!step) continue;
          if (step[0] < from || step[0] >= to) continue;
          if (step[1] === null && (!a.open || t - (ms(r.updated_at) ?? 0) > STEP_STALE_MS)) step[1] = Math.max(step[0], a.end ?? ms(r.updated_at) ?? step[0]);
          list.push(step);
        }
        if (list.length || fromOrd !== undefined) steps[a.id] = list;
      }
    }

    // owner waits, credited to the main thread above the asking thread
    for (const r of all(`select thread_id, status, created_at, resolved_at from ${P}runtime_requests where created_at < ? and created_at >= ?`, toIso, fromIso)) {
      const d = deptBy.get(rootOf(r.thread_id, cache));
      if (!d) continue;
      const s = ms(r.created_at);
      let e = ms(r.resolved_at);
      if (e === null) e = r.status === 'pending' && d.open ? null : Math.max(s, d.life);
      d.dept.waits.push([s, e === null ? null : Math.min(e, to)]);
    }

    // pull requests that were merged, closed, linked or updated that day
    for (const { dept, th } of deptBy.values()) {
      let prs = [];
      try { prs = th.prs ? JSON.parse(th.prs) : []; } catch { /* no PRs */ }
      for (const pr of prs) {
        const snap = pr.snapshot ?? {};
        const merged = ms(snap.mergedAt);
        const times = [merged, ms(snap.closedAt), ms(snap.updatedAt), ms(pr.linkedAt)];
        if (!pr.number || !times.some((x) => x !== null && x >= from && x < to)) continue;
        const state = merged || /merged/i.test(snap.state) ? 'merged' : /closed/i.test(snap.state) ? 'closed' : 'open';
        dept.prs.push({ number: pr.number, title: oneLine(snap.title || '', 100), state, url: String(pr.url || ''), mergedAt: merged });
      }
    }
    if (!roots) finishDepts(depts, settings);

    depts.sort((a, b) => a.start - b.start);
    emps.sort((a, b) => a.start - b.start);
    const projects = [...projectIds].filter(Boolean).map((id) => ({
      id, title: oneLine(all('select title from projection_projects where project_id = ?', id)[0]?.title ?? '', 60),
    }));
    return { day, from, to, now: t, projects, depts, emps, steps };
  }

  return { days, readDay, now, settings, today: () => localDay(now()), anyUpdate: (sinceIso) => all(`select thread_id, updated_at from ${P}threads where updated_at >= ?`, sinceIso), rootOf: (id) => rootOf(id, new Map()), maxUpdate: () => all(`select max(updated_at) m from ${P}threads`)[0].m, changedSubs: (sinceIso) => all(`select thread_id from ${P}subagents where updated_at >= ?`, sinceIso) };
}

function siblingHomes() {
  try {
    return fs.readdirSync(os.homedir(), { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('.claude')).map((d) => path.join(os.homedir(), d.name));
  } catch { return []; }
}

// The CEO is the thread whose title matches the pattern with the latest run that day; other matches are
// ordinary departments. Each pull request (per repository and number) is credited once, to a department before the CEO.
export function finishDepts(depts, settings) {
  let best = null;
  for (const d of depts) {
    d.kind = 'dept';
    if (!settings.ceoPattern.test(d.title)) continue;
    const last = d.runs.length ? d.runs[d.runs.length - 1][0] : 0;
    if (!best || last > best.last) best = { d, last };
  }
  if (best) best.d.kind = 'ceo';
  const seen = new Set();
  for (const d of [...depts].sort((a, b) => (a.kind === 'ceo') - (b.kind === 'ceo'))) {
    d.prs = d.prs.filter((p) => !seen.has(p.url || p.number) && seen.add(p.url || p.number)); // the url holds repository and number
  }
}

// ---------- live: today's Day kept in memory, patched about every 2 s ----------

export function createLive(reader) {
  let st = null;

  function load(day) {
    const wm = reader.maxUpdate() ?? iso(0);
    const d = reader.readDay(day);
    const stepIdx = {};
    for (const [id, list] of Object.entries(d.steps)) stepIdx[id] = new Map(list.map((s, i) => [s[5], i]));
    st = { day: d, wm, stepIdx };
    return d;
  }

  // -> {type:'day', day} when the day changed, else {type:'patch', patch|null, now}
  function poll() {
    const t = reader.now();
    const dayStr = localDay(t);
    if (!st || st.day.day !== dayStr) return { type: 'day', day: load(dayStr) };

    const roots = new Set();
    const sinceIso = iso(Math.max(0, Date.parse(st.wm) - 1000));
    let wm = st.wm;
    for (const r of reader.anyUpdate(sinceIso)) {
      roots.add(reader.rootOf(r.thread_id));
      if (r.updated_at > wm) wm = r.updated_at;
    }
    for (const r of reader.changedSubs(sinceIso)) roots.add(reader.rootOf(r.thread_id));
    for (const d of st.day.depts) if (d.end === null) roots.add(d.id);
    for (const e of st.day.emps) if (e.end === null) roots.add(e.dept);
    st.wm = wm;

    // read the last few steps again, and every step that was still open
    const since = new Map();
    for (const [id, list] of Object.entries(st.day.steps)) {
      let max = 0, open = Infinity;
      for (const s of list) { const o = Number(s[5]); max = Math.max(max, o); if (s[1] === null) open = Math.min(open, o); }
      since.set(id, Math.max(0, Math.min(max - 4, open)));
    }
    const part = reader.readDay(st.day.day, { roots, since });
    const patch = { now: t, depts: [], emps: [], steps: {} };
    st.day.now = t;
    const before = new Map(st.day.depts.map((d) => [d.id, JSON.stringify(d)]));
    for (const row of part.depts) {
      const at = st.day.depts.findIndex((x) => x.id === row.id);
      if (at === -1) st.day.depts.push(row); else st.day.depts[at] = row;
    }
    finishDepts(st.day.depts, reader.settings);
    for (const d of st.day.depts) if (before.get(d.id) !== JSON.stringify(d)) patch.depts.push(d);
    upsert(st.day.emps, part.emps, patch.emps);
    for (const p of part.projects) if (!st.day.projects.some((x) => x.id === p.id)) st.day.projects.push(p);
    for (const [id, list] of Object.entries(part.steps)) {
      const arr = (st.day.steps[id] ??= []);
      const idx = (st.stepIdx[id] ??= new Map());
      for (const s of list) {
        const at = idx.get(s[5]);
        if (at === undefined) { idx.set(s[5], arr.push(s) - 1); (patch.steps[id] ??= []).push(s); }
        else if (JSON.stringify(arr[at]) !== JSON.stringify(s)) { arr[at] = s; (patch.steps[id] ??= []).push(s); }
      }
    }
    const changed = patch.depts.length || patch.emps.length || Object.keys(patch.steps).length;
    return { type: 'patch', patch: changed ? patch : null, now: t };
  }

  function upsert(target, fresh, out) {
    for (const row of fresh) {
      const at = target.findIndex((x) => x.id === row.id);
      if (at === -1) { target.push(row); out.push(row); } else if (JSON.stringify(target[at]) !== JSON.stringify(row)) { target[at] = row; out.push(row); }
    }
  }

  // the state as it is now; the caller polls first when nobody has been polling
  return { poll, current: () => (st ? st.day : load(localDay(reader.now()))) };
}
