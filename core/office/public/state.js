// state.js: the pure part of the office. It turns a Day (see the contract) and a time
// into a Scene for the drawing code. No DOM, no clock, no network.
//
// Everything slow is done once in indexDay() (and again after applyPatch()):
// sorted arrays, prefix sums, room and seat numbers. stateAt() then only does
// binary searches, so it stays fast for a day with hundreds of people.

export const MIN = 60000;
const CLOSE_AFTER = 10 * MIN; // a room stays this long after its last activity
const LEAVE_MS = 20000; // an employee stays this long after finishing
const ALARM_MS = 60000; // the red lamp burns this long after a failed test
const SEATS = 5; // a department has a manager desk and five employee desks
const STEP_SHOWN_MS = 20000; // a finished step still counts as "doing" this long
// Commands that mean "waiting for tests or the queue".
const TEST_RE = /\b(jt\.sh|heavy\.sh|rdb-lock|land\.sh|check-receipt|npm (run )?test|jest|vitest|pytest)\b/i;

const NAMES = ('Alex Sam Robin Kai Noa Mika Jo Ari Lou Nico Remy Sky Rio Eli Ash Bay Cam Dani Eden Fin Gray Hollis ' +
  'Indy Jules Kit Lane Max Nova Onyx Pax Quin Rue Sage Tate Uma Val Wren Xan Yael Zev Abe Bo Cleo Dev Eve Fay Gus ' +
  'Hal Ida Jin Kes Lex Mo Ned Oli Pip Quill Ray Sol Tai Una Vic Wes Yuri Zane Arlo Blair Cass Drew Ellis Frankie ' +
  'Glen Harper Ivy Jordan Kendall Lee Morgan Nell Oak Parker Reese Shay Taylor Vesper Wynn Zion Aspen Briar Cedar ' +
  'Dale Echo Fern Gale Haven Iris Jade Kyle Lark Marlow Nyx Orion Palmer Quincy Robyn Stevie Tegan Umber Vale ' +
  'Wilder Yarrow Zephyr Avery Bailey Charlie Devon Emery Finley Greer Hayden Jamie Kelly Logan Noel Peyton Riley ' +
  'Spencer Toni Ainsley Briggs Corin Dorian Ewan Flynn Gwyn Hart Isla Jody Kern').split(' ');

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// Names handed out by indexDay (unique inside a room); a stable hash for unknown ids.
const nameReg = new Map();
export function nameOf(id) {
  return nameReg.get(id) ?? NAMES[hash(String(id)) % NAMES.length];
}

// ---------- small helpers ----------

const NONE = { steps: [], starts: new Float64Array(0), fail: new Int32Array(1) };

// Number of values <= t in a sorted Float64Array.
function countLE(arr, t) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

// Prefix maximum of ends: "is anything that started by t still open at t?"
function prefixMax(ends) {
  const out = new Float64Array(ends.length);
  let m = -Infinity;
  for (let i = 0; i < ends.length; i++) {
    m = Math.max(m, ends[i]);
    out[i] = m;
  }
  return out;
}

function openAt(starts, pre, t) {
  const i = countLE(starts, t) - 1;
  return i >= 0 && pre[i] > t;
}

function sortedBy(arr, key) {
  for (let i = 1; i < arr.length; i++) {
    if (key(arr[i]) < key(arr[i - 1])) return arr.slice().sort((a, b) => key(a) - key(b));
  }
  return arr;
}

// Lowest free slot, sticky: ids that already had a slot in `prev` keep it when it
// still fits. Returns Map id -> slot (-1 when `limit` slots are all busy).
function assignSlots(items, prev, limit) {
  const out = new Map();
  const busy = [];
  const fits = (slot, it) => !(busy[slot] || []).some((b) => it.start < b.end && b.start < it.end);
  const place = (it, slot) => {
    (busy[slot] ||= []).push(it);
    out.set(it.id, slot);
  };
  const sorted = items.slice().sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  const rest = [];
  for (const it of sorted) {
    const p = prev?.get(it.id);
    if (p !== undefined && p >= 0 && p < limit && fits(p, it)) place(it, p);
    else rest.push(it);
  }
  for (const it of rest) {
    let s = 0;
    while (s < limit && !fits(s, it)) s++;
    if (s >= limit) out.set(it.id, -1);
    else place(it, s);
  }
  return out;
}

// ---------- the index ----------

const IDX_WEAK = new WeakMap(); // day object -> its index

function ixOf(day) {
  return IDX_WEAK.get(day) || indexDay(day);
}

export function indexDay(day) {
  const prev = IDX_WEAK.get(day);
  const openEnd = Math.min(day.now ?? day.to ?? Date.now(), day.to ?? Infinity);
  const projects = new Map((day.projects || []).map((p) => [p.id, p.title]));

  // Steps per actor: sorted by start, with a prefix count of failed steps.
  const steps = new Map();
  for (const id of Object.keys(day.steps || {})) {
    const arr = sortedBy(day.steps[id], (s) => s[0]);
    day.steps[id] = arr;
    const starts = new Float64Array(arr.length);
    const fail = new Int32Array(arr.length + 1);
    for (let i = 0; i < arr.length; i++) {
      starts[i] = arr[i][0];
      fail[i + 1] = fail[i] + (arr[i][4] === false ? 1 : 0);
    }
    steps.set(id, { steps: arr, starts, fail });
  }

  const empsOf = new Map();
  for (const e of day.emps || []) {
    if (!empsOf.has(e.dept)) empsOf.set(e.dept, []);
    empsOf.get(e.dept).push(e);
  }

  const byId = new Map();
  const rooms = [];
  for (const d of day.depts || []) {
    const emps = (empsOf.get(d.id) || []).slice().sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
    const runs = (d.runs || []).slice().sort((a, b) => a[0] - b[0]);
    if (!runs.length && !emps.length) continue; // nothing ever happened here
    const waits = (d.waits || []).slice().sort((a, b) => a[0] - b[0]);

    let first = runs.length ? runs[0][0] : Infinity;
    let last = runs.length ? runs[0][0] : 0;
    for (const r of runs) last = Math.max(last, r[1] ?? openEnd);
    for (const w of waits) last = Math.max(last, w[1] ?? openEnd);
    if (!runs.length && d.end != null) last = Math.max(last, d.end);
    for (const e of emps) {
      first = Math.min(first, e.start);
      last = Math.max(last, e.end ?? openEnd);
    }
    for (const id of [d.id, ...emps.map((e) => e.id)]) {
      for (const s of (steps.get(id) || NONE).steps) last = Math.max(last, s[1] ?? s[0]);
    }
    if (!isFinite(first)) first = d.start;
    last = Math.max(last, first);

    const merged = (d.prs || []).filter((p) => p.state === 'merged' && p.mergedAt != null).map((p) => p.mergedAt).sort((a, b) => a - b);
    const tok = (d.tokens || []).slice().sort((a, b) => a[0] - b[0]);
    const tokCum = new Float64Array(tok.length);
    let sum = 0;
    tok.forEach((x, i) => (tokCum[i] = sum += x[1]));

    // Failed test commands in this room (for the red lamp).
    const fails = [];
    for (const id of [d.id, ...emps.map((e) => e.id)]) {
      for (const s of (steps.get(id) || NONE).steps) {
        if (s[2] === 'run' && s[4] === false && TEST_RE.test(s[3])) fails.push(s[1] ?? s[0]);
      }
    }
    fails.sort((a, b) => a - b);

    const R = {
      id: d.id,
      d,
      kind: d.kind === 'ceo' ? 'ceo' : 'dept',
      project: projects.get(d.project) ?? d.project ?? '',
      start: first,
      last,
      end: last + CLOSE_AFTER,
      slot: -1,
      runS: Float64Array.from(runs, (r) => r[0]),
      runPre: prefixMax(runs.map((r) => r[1] ?? Infinity)),
      waitS: Float64Array.from(waits, (w) => w[0]),
      waitPre: prefixMax(waits.map((w) => w[1] ?? Infinity)),
      mergedAt: Float64Array.from(merged),
      tokS: Float64Array.from(tok, (x) => x[0]),
      tokCum,
      fails: Float64Array.from(fails),
      emps: emps.map((e) => ({
        e,
        id: e.id,
        start: e.start,
        vEnd: e.end != null ? e.end + LEAVE_MS : Infinity,
        seat: -1,
      })),
    };
    rooms.push(R);
    byId.set(d.id, { kind: 'dept', row: d, room: R });
    for (const E of R.emps) byId.set(E.id, { kind: 'emp', row: E.e, room: R });
  }
  rooms.sort((a, b) => (a.kind === 'ceo' ? -1 : 0) - (b.kind === 'ceo' ? -1 : 0) || a.start - b.start || (a.id < b.id ? -1 : 1));

  // Sticky room slots and seats, computed once from the intervals.
  const slots = assignSlots(
    rooms.filter((r) => r.kind === 'dept').map((r) => ({ id: r.id, start: r.start, end: r.end })),
    prev?.slots,
    Infinity
  );
  const seats = new Map();
  for (const R of rooms) {
    R.slot = R.kind === 'ceo' ? -1 : slots.get(R.id);
    const m = assignSlots(R.emps.map((E) => ({ id: E.id, start: E.start, end: E.vEnd })), prev?.seats, SEATS);
    for (const E of R.emps) {
      E.seat = m.get(E.id);
      seats.set(E.id, E.seat);
    }
  }

  // Names: stable hash, nudged on a clash so nobody shares a name inside a room.
  for (const R of rooms) {
    const used = new Set();
    for (const id of [R.id, ...R.emps.map((E) => E.id)]) {
      let n = hash(String(id)) % NAMES.length;
      while (used.has(NAMES[n]) && used.size < NAMES.length) n = (n + 1) % NAMES.length;
      used.add(NAMES[n]);
      nameReg.set(id, NAMES[n]);
    }
  }

  const ix = { rooms, steps, byId, slots, seats, events: buildEvents(rooms, steps), openEnd, day };
  IDX_WEAK.set(day, ix);
  return ix;
}

// Merge a live patch into the day (whole rows replace rows with the same id, steps with
// the same key) and index again. Rooms that are visible keep their slot.
export function applyPatch(day, patch) {
  if (patch.now != null) day.now = patch.now;
  const upsert = (list, rows) => {
    for (const row of rows || []) {
      const i = list.findIndex((x) => x.id === row.id);
      if (i >= 0) list[i] = row;
      else list.push(row);
    }
  };
  day.depts ||= [];
  day.emps ||= [];
  day.steps ||= {};
  upsert(day.depts, patch.depts);
  upsert(day.emps, patch.emps);
  for (const id of Object.keys(patch.steps || {})) {
    const arr = (day.steps[id] ||= []);
    const at = new Map(arr.map((s, i) => [s[5], i]));
    for (const s of patch.steps[id]) {
      const i = s[5] === undefined ? undefined : at.get(s[5]);
      if (i !== undefined) arr[i] = s;
      else {
        arr.push(s);
        at.set(s[5], arr.length - 1);
      }
    }
  }
  return indexDay(day);
}

// ---------- events ----------

const ORDER = { opened: 0, hired: 1, ask: 2, testfail: 3, merged: 4, report: 5, closed: 6 };

function buildEvents(rooms, steps) {
  const ev = [];
  for (const R of rooms) {
    ev.push({ t: R.start, type: 'opened', room: R.id, person: null, text: R.d.name || R.d.title || '' });
    ev.push({ t: R.end, type: 'closed', room: R.id, person: null, text: R.d.name || R.d.title || '' });
    for (const w of R.d.waits || []) ev.push({ t: w[0], type: 'ask', room: R.id, person: R.id, text: 'Needs an answer' });
    for (const p of R.d.prs || []) {
      if (p.state === 'merged' && p.mergedAt != null) ev.push({ t: p.mergedAt, type: 'merged', room: R.id, person: null, text: p.title || '' });
    }
    for (const E of R.emps) {
      ev.push({ t: E.start, type: 'hired', room: R.id, person: E.id, text: E.e.title || E.e.role || '' });
      if (E.e.end != null) ev.push({ t: E.e.end, type: 'report', room: R.id, person: E.id, text: E.e.title || E.e.role || '' });
    }
    for (const id of [R.id, ...R.emps.map((E) => E.id)]) {
      for (const s of (steps.get(id) || NONE).steps) {
        if (s[2] === 'run' && s[4] === false && TEST_RE.test(s[3])) ev.push({ t: s[1] ?? s[0], type: 'testfail', room: R.id, person: id, text: s[3] });
      }
    }
  }
  return ev.sort((a, b) => a.t - b.t || ORDER[a.type] - ORDER[b.type]);
}

// Events with a < t <= b, oldest first.
export function eventsBetween(day, a, b) {
  const ev = ixOf(day).events;
  let lo = 0;
  let hi = ev.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (ev[m].t <= a) lo = m + 1;
    else hi = m;
  }
  const out = [];
  for (let i = lo; i < ev.length && ev[i].t <= b; i++) out.push(ev[i]);
  return out;
}

// ---------- the scene ----------

// What one actor does at t: the newest step, and the mood that follows from it.
function look(A, t, handUp, idleSleepy) {
  const i = countLE(A.starts, t) - 1;
  const cur = i >= 0 ? A.steps[i] : null;
  const open = !!cur && (cur[1] == null || cur[1] > t);
  const act = cur && (open || t - cur[1] <= STEP_SHOWN_MS) ? { kind: cur[2], text: cur[3], start: cur[0], ok: cur[4] !== false, key: cur[5] } : null;
  let mood = 'ok';
  if (!handUp) {
    if (open && cur[2] === 'run' && t - cur[0] > 90000 && TEST_RE.test(cur[3])) mood = 'coffee';
    else if ((open && t - cur[0] > 10 * MIN) || idleSleepy) mood = 'sleep';
    else if (i >= 0 && A.fail[i + 1] - A.fail[Math.max(0, i + 1 - 8)] >= 3) mood = 'sweat';
  }
  return { act, mood };
}

export function stateAt(day, t, live = false) {
  const ix = ixOf(day);
  const rooms = [];
  const people = [];
  for (const R of ix.rooms) {
    if (t < R.start || t >= R.end) continue;
    const hand = openAt(R.waitS, R.waitPre, t);
    const working = openAt(R.runS, R.runPre, t);
    const state = hand ? 'waiting' : working ? 'working' : t >= R.last ? 'closing' : 'idle';

    // How long has the room done nothing? (the manager falls asleep after 5 minutes)
    let sleepy = false;
    if (!hand && !working) {
      const ri = countLE(R.runS, t) - 1;
      const wi = countLE(R.waitS, t) - 1;
      const since = Math.max(R.start, ri >= 0 ? R.runPre[ri] : 0, wi >= 0 ? R.waitPre[wi] : 0);
      sleepy = t - since > 5 * MIN;
    }

    const j = countLE(R.fails, t) - 1;
    const room = {
      id: R.id,
      kind: R.kind,
      slot: R.slot,
      num: R.d.num,
      name: R.d.name,
      title: R.d.title,
      project: R.project,
      managerId: R.id,
      state,
      alarm: j >= 0 && t - R.fails[j] < ALARM_MS,
      hand,
      merged: countLE(R.mergedAt, t),
      tokens: (() => {
        const k = countLE(R.tokS, t) - 1;
        return k >= 0 ? R.tokCum[k] : 0;
      })(),
      more: 0,
    };
    rooms.push(room);

    const m = look(ix.steps.get(R.id) || NONE, t, hand, sleepy);
    people.push({
      id: R.id, room: R.id, seat: -1, kind: R.kind === 'ceo' ? 'ceo' : 'manager', name: nameOf(R.id),
      role: R.kind === 'ceo' ? 'ceo' : 'manager', model: R.d.model, mood: m.mood, hand, act: m.act, leaving: false,
    });

    for (const E of R.emps) {
      if (t < E.start || t >= E.vEnd) continue;
      if (E.seat < 0) {
        room.more++;
        continue;
      }
      const w = look(ix.steps.get(E.id) || NONE, t, false, false);
      people.push({
        id: E.id, room: R.id, seat: E.seat, kind: 'employee', name: nameOf(E.id),
        role: E.e.role, model: E.e.model, mood: w.mood, hand: false, act: w.act,
        leaving: E.e.end != null && t >= E.e.end,
      });
    }
  }
  return { t, live, rooms, people };
}

// ---------- helpers for the panels ----------

export function actorInfo(day, id) {
  const hit = ixOf(day).byId.get(id);
  return hit ? { kind: hit.kind, row: hit.row, room: hit.room.d } : null;
}

// The last n steps that started by t, newest first.
export function lastSteps(day, id, t, n) {
  const A = ixOf(day).steps.get(id) || NONE;
  const i = countLE(A.starts, t);
  return A.steps.slice(Math.max(0, i - n), i).reverse();
}

export function roomLabel(d) {
  return d.name || d.title || 'Department';
}

// PR state as seen at t (a PR merged later is still open at t).
export function prsAt(d, t) {
  return (d.prs || []).map((p) => ({ ...p, state: p.state === 'merged' && !(p.mergedAt != null && p.mergedAt <= t) ? 'open' : p.state }));
}

// Numbers per department, up to t.
export function dayStats(day, t) {
  const ix = ixOf(day);
  const bad = new Set(['failed', 'cancelled', 'interrupted']);
  const depts = [];
  for (const R of ix.rooms) {
    if (t < R.start) continue;
    const k = countLE(R.tokS, t) - 1;
    let done = R.d.runs ? R.d.runs.filter((r) => r[1] != null && r[1] <= t && !bad.has(r[2])).length : 0;
    let helpers = 0;
    for (const E of R.emps) {
      if (E.start > t) continue;
      helpers++;
      if (E.e.status === 'completed' && E.e.end != null && E.e.end <= t) done++;
    }
    depts.push({ id: R.id, kind: R.kind, name: roomLabel(R.d), merged: countLE(R.mergedAt, t), done, tokens: k >= 0 ? R.tokCum[k] : 0, helpers });
  }
  const totals = depts.reduce((a, d) => ({ merged: a.merged + d.merged, done: a.done + d.done, tokens: a.tokens + d.tokens, helpers: a.helpers + d.helpers }), { merged: 0, done: 0, tokens: 0, helpers: 0 });
  return { depts, totals };
}

function hourBins(day, ids, t) {
  const ix = ixOf(day);
  const bins = new Array(24).fill(0);
  for (const id of ids) {
    for (const s of (ix.steps.get(id) || NONE).steps) {
      if (s[0] > t) break;
      bins[Math.min(23, Math.max(0, Math.floor((s[0] - day.from) / 3600000)))]++;
    }
  }
  return bins;
}

// Steps per hour of one department (manager and helpers), up to t.
export function stepsPerHour(day, roomId, t) {
  const R = ixOf(day).byId.get(roomId)?.room;
  return hourBins(day, R ? [R.id, ...R.emps.map((E) => E.id)] : [], t);
}

// A light activity curve for the timeline: steps per slice of the day.
export function activityCurve(day, bins = 96) {
  const out = new Array(bins).fill(0);
  const span = (day.to - day.from) / bins;
  for (const id of Object.keys(day.steps || {})) {
    for (const s of day.steps[id]) {
      const b = Math.floor((s[0] - day.from) / span);
      if (b >= 0 && b < bins) out[b]++;
    }
  }
  return out;
}

// Small marks for the timeline.
export function marks(day) {
  const names = { merged: 'merged', testfail: 'fail', ask: 'ask' };
  return ixOf(day).events.filter((e) => names[e.type]).map((e) => ({ t: e.t, type: names[e.type] }));
}

export function firstActivity(day) {
  const r = ixOf(day).rooms;
  return r.length ? Math.min(...r.map((x) => x.start)) : day.from;
}

export function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + ' s';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  return h + ' h ' + String(m % 60).padStart(2, '0') + ' min';
}

export function fmtClock(ms, seconds = false) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + (seconds ? ':' + p(d.getSeconds()) : '');
}

// 1234 -> "1.2k", 3400000 -> "3.4M"
export function fmtCount(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
  return String(Math.round(n));
}
