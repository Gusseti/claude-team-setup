// world.js - the living office: people, walking, bubbles, camera. It draws a Scene (see state.js)
// onto one canvas. No timers of its own: everything moves inside frame().
// Art is drawn small (one art pixel = S device pixels); text, signs and bubbles are drawn after it
// at device resolution so they stay sharp.

import {
  charSprite, itemSprite, lookOf, rugSprite, monitorSprite, keyboardSprite, beaconSprite, blit, shade,
  floorTile, wallTile, shaftsOverlay, WALL_H,
} from './sprites.js';
import { layoutFor, rowsForSlot, MIN_ROWS, DOOR, G } from './map.js';

const LADDER = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8]; // zoom steps with the wheel
const SANS = 'system-ui, "Segoe UI", Roboto, sans-serif';
const MONO = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const WALK = 46;           // art pixels per second at 1x
const MAX_SCRIPT = 4;
const BUBBLE_KINDS = { say: 1, think: 1, run: 1, ask: 1, err: 1, owner: 1, web: 1, edit: 1, tool: 1 };
const TYPING = { edit: 90, tool: 130, run: 210, think: 650, web: 380 };
const INK = '#2f2842', GOLD = '#ffd84a';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fitStep = (s) => Math.max(0.25, Math.floor(s * 8 + 1e-6) / 8);

export function createWorld(canvas, opts = {}) {
  const onPick = opts.onPick || (() => {});
  const reduced = !!opts.reducedMotion;
  const ctx = canvas.getContext('2d');

  let dpr = 1, vw = 0, vh = 0;           // canvas size in device pixels
  let S = 1, camX = 0, camY = 0;         // device px per art px; top-left of the view in art px
  let ox = 0, oy = 0;                    // whole device pixel offset of the art origin
  let layout = layoutFor(MIN_ROWS);
  let scene = null, sceneT = 0;
  const people = new Map();              // id -> person
  const rooms = new Map();               // scene room id -> room
  const roomByGeom = new Map();          // rug geometry -> room
  const sceneById = new Map();
  const spotTaken = new Map();           // coffee spot index -> person id
  const confetti = [];
  let selected = null, hover = null, followId = null, camGoal = null;
  let clock = 0, curSpeed = 1, directNext = true, userMoved = false, alive = true;
  let lastMs = 0, avgMs = 0, sizeCheck = 0;
  let floorPat = null, wallPat = null;

  // ------------------------------------------------------------ camera
  function resize() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.floor(r.width * dpr), h = Math.floor(r.height * dpr);
    if (w !== canvas.width || h !== canvas.height) { canvas.width = w; canvas.height = h; }
    vw = w; vh = h;
    if (!w || !h) return;
    if (!userMoved) fit(); else clampCam();
    if (clock) draw(); // a resized canvas is blank: repaint at once
  }
  function clampCam() {
    const a = vw / S, b = vh / S, W = layout.W, H = layout.H;
    camX = W <= a ? (W - a) / 2 : clamp(camX, -a * 0.1, W - a * 0.9);
    camY = H <= b ? -(b - H) * (b > H * 1.4 ? 0 : 0.5) : clamp(camY, -b * 0.1, H - b * 0.9);
  }
  function fit() {
    if (!vw || !vh) return;
    S = fitStep(Math.min(vw / layout.W, vh / layout.H));
    camX = layout.W / 2 - vw / (2 * S);
    camY = layout.H / 2 - vh / (2 * S);
    userMoved = false; followId = null; camGoal = null;
    clampCam();
  }
  function zoomBy(f, x, y) {
    if (!vw) return;
    const px0 = x == null ? vw / 2 : x * dpr, py0 = y == null ? vh / 2 : y * dpr;
    let n = S;
    if (f > 1) n = LADDER.find((v) => v > S * 1.02) || S; else if (f < 1) { n = S; for (const v of LADDER) if (v < S * 0.98) n = v; }
    if (n === S) return;
    const ax = camX + px0 / S, ay = camY + py0 / S;
    S = n; camX = ax - px0 / S; camY = ay - py0 / S;
    userMoved = true; followId = null; camGoal = null; clampCam();
  }
  function findRect(id) {
    const P0 = people.get(id);
    if (P0) return { x: P0.x, y: P0.y - 10, room: null };
    const Rm = rooms.get(id);
    if (Rm && Rm.geom) { const g = Rm.geom.rect; return { x: g.x + g.w / 2, y: g.y + g.h / 2, room: g }; }
    return null;
  }
  function focus(id) {
    const t = findRect(id);
    if (!t || !vw) return;
    const cx = camX + vw / (2 * S), cy = camY + vh / (2 * S);
    const want = t.room ? Math.min(6, fitStep(Math.min(vw / (t.room.w * 1.25), vh / (t.room.h * 1.35)))) : Math.max(S, 2.5);
    S = want; camX = cx - vw / (2 * S); camY = cy - vh / (2 * S);
    userMoved = true; camGoal = { x: t.x, y: t.y };
    followId = t.room ? null : id;
    if (reduced) { camX = t.x - vw / (2 * S); camY = t.y - vh / (2 * S); camGoal = null; }
    clampCam();
  }

  // ------------------------------------------------------------ paths: cheapest way on the walking grid, few turns
  let dist = null, prev = null;
  const heapK = [], heapV = [];
  function hpush(k, v) {
    let i = heapK.length; heapK.push(k); heapV.push(v);
    while (i > 0) { const p = (i - 1) >> 1; if (heapK[p] <= k) break; heapK[i] = heapK[p]; heapV[i] = heapV[p]; i = p; }
    heapK[i] = k; heapV[i] = v;
  }
  function hpop() {
    const v0 = heapV[0], k = heapK.pop(), v = heapV.pop(), n = heapK.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= n) break;
        if (c + 1 < n && heapK[c + 1] < heapK[c]) c++;
        if (heapK[c] >= k) break;
        heapK[i] = heapK[c]; heapV[i] = heapV[c]; i = c;
      }
      heapK[i] = k; heapV[i] = v;
    }
    return v0;
  }
  function snapCell(x, y) {
    const { gw, gh, cost } = layout, gx = Math.floor(x / G), gy = Math.floor(y / G);
    if (gx >= 0 && gy >= 0 && gx < gw && gy < gh && cost[gy * gw + gx]) return gy * gw + gx;
    let best = -1, bd = 1e9;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const nx = gx + dx, ny = gy + dy;
      if (nx < 0 || ny < 0 || nx >= gw || ny >= gh || !cost[ny * gw + nx]) continue;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = ny * gw + nx; }
    }
    return best;
  }
  function gridPath(sx, sy, tx, ty) {
    const { gw, gh, cost } = layout, N = gw * gh;
    const s = snapCell(sx, sy), t = snapCell(tx, ty);
    if (s < 0 || t < 0) return null;
    if (s === t) return [];
    if (!dist || dist.length !== N * 4) { dist = new Float32Array(N * 4); prev = new Int32Array(N * 4); }
    dist.fill(1e9); prev.fill(-1);
    heapK.length = 0; heapV.length = 0;
    for (let d = 0; d < 4; d++) { dist[s * 4 + d] = 0; hpush(0, s * 4 + d); }
    let end = -1;
    while (heapK.length) {
      const k = heapK[0], st = hpop();
      if (k > dist[st]) continue;
      const c = st >> 2, dir = st & 3;
      if (c === t) { end = st; break; }
      const x = c % gw, y = (c / gw) | 0;
      for (let nd = 0; nd < 4; nd++) {
        const nx = x + (nd === 0 ? 1 : nd === 1 ? -1 : 0), ny = y + (nd === 2 ? 1 : nd === 3 ? -1 : 0);
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const n = ny * gw + nx, cs = cost[n];
        if (!cs) continue;
        const nd2 = k + cs + (nd !== dir ? 3 : 0), ns = n * 4 + nd;
        if (nd2 < dist[ns]) { dist[ns] = nd2; prev[ns] = st; hpush(nd2, ns); }
      }
    }
    if (end < 0) return null;
    const pts = [];
    for (let st = end; st >= 0 && (st >> 2) !== s; st = prev[st]) pts.push({ x: (st >> 2) % gw * G + G / 2, y: (((st >> 2) / gw) | 0) * G + G / 2 });
    pts.reverse();
    const out = [];               // keep only the corners of the walk
    for (let i = 0; i < pts.length; i++) {
      const a = out.length ? out[out.length - 1] : { x: (s % gw) * G + G / 2, y: ((s / gw) | 0) * G + G / 2 };
      const b = pts[i], c2 = pts[i + 1];
      if (c2 && ((b.x - a.x) * (c2.y - b.y) === (b.y - a.y) * (c2.x - b.x)) && Math.sign(b.x - a.x) === Math.sign(c2.x - b.x) && Math.sign(b.y - a.y) === Math.sign(c2.y - b.y)) continue;
      out.push(b);
    }
    return out;
  }
  // the points to walk through to reach (tx,ty); a person who sits first steps out to the side of the chair
  function routeTo(p, tx, ty) {
    const wps = [];
    let sx = p.x, sy = p.y;
    if (p.seat) { sx = p.seat.stand.x; sy = p.seat.stand.y; wps.push({ x: sx, y: sy }); p.seat = null; }
    const cells = gridPath(sx, sy, tx, ty);
    if (!cells) return null;
    for (const c of cells) wps.push(c);
    wps.push({ x: tx, y: ty });
    return wps;
  }

  // ------------------------------------------------------------ people
  function makePerson(d) {
    return { id: d.id, d, R: null, look: lookOf(d), x: DOOR.x, y: DOOR.y, dir: 'down', flip: false, wps: [], script: [], goal: null, seat: null,
      phase: 0, carry: null, gone: false, remove: false, handUntil: 0, nodUntil: 0, jumpUntil: 0, spot: -1, offX: 0};
  }
  function releaseSpot(p) { if (p.spot >= 0) { if (spotTaken.get(p.spot) === p.id) spotTaken.delete(p.spot); p.spot = -1; } }
  function seatOf(p) {
    const d = p.d, rm = p.R;
    if (!rm || !rm.geom) return null;
    if (rm.geom.kind === 'ceo') return d.kind === 'employee' ? layout.meet.seats[d.seat] : layout.ceo.seat;
    return rm.geom.seats[d.kind === 'employee' ? d.seat + 1 : 0];
  }
  function goalOf(p) {
    const d = p.d;
    if (p.gone || d.leaving) { releaseSpot(p); return { t: 'exit' }; }
    if (d.mood === 'coffee') {
      const spots = layout.coffeeSpots;
      if (p.spot < 0) {
        for (let i = 0; i < spots.length; i++) if (!spotTaken.has(i)) { p.spot = i; spotTaken.set(i, p.id); break; }
        if (p.spot < 0) p.spot = 2 + (p.id.length + p.id.charCodeAt(p.id.length - 1)) % (spots.length - 2);
      }
      return { t: 'coffee', spot: spots[p.spot] };
    }
    releaseSpot(p);
    const seat = seatOf(p);
    return seat ? { t: 'seat', seat } : { t: 'wait' };
  }
  const sameGoal = (a, b) => a && a.t === b.t && a.seat === b.seat && a.spot === b.spot;
  function placeAt(p, g) {
    p.wps = []; p.script = []; p.carry = null; p.dir = 'down'; p.phase = 0;
    if (g.t === 'exit') { p.remove = true; return; }
    const at = g.t === 'seat' ? g.seat : g.t === 'coffee' ? g.spot : DOOR;
    p.x = at.x; p.y = at.y; p.seat = g.t === 'seat' || (g.t === 'coffee' && g.spot.sit) ? at : null;
  }
  function applyGoal(p, g, snap) {
    if (!snap && sameGoal(p.goal, g)) return;
    p.goal = g;
    if (snap || reduced) { placeAt(p, g); return; }
    let wps = null;
    if (g.t === 'exit') wps = routeTo(p, DOOR.x, DOOR.y);
    else if (g.t === 'wait') wps = routeTo(p, DOOR.x, DOOR.y + 6);
    else if (g.t === 'seat' || (g.t === 'coffee' && g.spot.sit)) {
      const at = g.t === 'seat' ? g.seat : g.spot;
      if (p.seat === at && !p.wps.length) return;
      wps = routeTo(p, at.stand.x, at.stand.y);
      if (wps) wps.push({ x: at.x, y: at.y, sit: at });
    } else wps = routeTo(p, g.spot.x, g.spot.y);
    if (!wps) { placeAt(p, g); return; }
    p.wps = wps;
  }
  function walkStep(p, dt, spd) {
    const n = p.wps[0];
    const dx = n.x - p.x, dy = n.y - p.y, dist2 = Math.hypot(dx, dy), len = WALK * spd * dt / 1000;
    if (dist2 > 0.01) {
      if (Math.abs(dx) > Math.abs(dy) * 1.2) { p.dir = 'side'; p.flip = dx < 0; } else p.dir = dy > 0 ? 'down' : 'up';
    }
    if (dist2 <= len) { p.x = n.x; p.y = n.y; p.wps.shift(); if (n.sit) { p.seat = n.sit; p.dir = 'down'; } }
    else { p.x += dx / dist2 * len; p.y += dy / dist2 * len; }
    p.phase += dt / 1000 * 7 * Math.min(spd, 2.5);
  }
  function simPerson(p, dt, spd) {
    if (p.script.length) {
      const s = p.script[0];
      if (s.t === 'goto') {
        if (!s.started) { s.started = true; p.carry = s.carry || null; p.wps = routeTo(p, s.x, s.y) || []; p.goal = null; }
        if (p.wps.length) walkStep(p, dt, spd); else p.script.shift();
      } else {
        if (s.left == null) s.left = s.ms;
        if (s.face) { p.dir = s.face.dir; p.flip = s.face.flip; }
        p.carry = s.carry || null;
        s.left -= dt;
        if (s.left <= 0) p.script.shift();
      }
      if (!p.script.length) { p.carry = null; p.goal = null; }
      return;
    }
    if (!p.goal) applyGoal(p, goalOf(p), false);
    if (p.wps.length) { walkStep(p, dt, spd); return; }
    if (p.goal.t === 'exit') p.remove = true;
    else if (p.goal.t !== 'seat') p.dir = 'down';
  }

  // ------------------------------------------------------------ scene in
  function update(sc) {
    if (!alive || !sc) return;
    scene = sc; sceneT = sc.t || 0;
    let maxSlot = -1;
    for (const r of sc.rooms || []) if (r.kind !== 'ceo' && r.slot > maxSlot) maxSlot = r.slot;
    const nl = layoutFor(maxSlot < 0 ? MIN_ROWS : rowsForSlot(maxSlot));
    const changed = nl !== layout;
    if (changed) { layout = nl; dist = null; if (!userMoved) fit(); for (const p of people.values()) p.goal = null; }
    const direct = directNext || reduced || curSpeed > 20;
    directNext = false;

    // rooms
    const seenR = new Set(); roomByGeom.clear();
    for (const r of sc.rooms || []) {
      const geom = r.kind === 'ceo' ? layout.ceo : (r.slot >= 0 ? layout.depts[r.slot] : null);
      if (!geom || roomByGeom.has(geom)) continue;
      let rm = rooms.get(r.id);
      const lit = r.state === 'closing' ? 0 : 1;
      if (!rm) { rm = { id: r.id, geom, light: lit, lightT: lit, lampUntil: 0, state: r.state, d: r }; rooms.set(r.id, rm); }
      else if (rm.geom !== geom) { rm.geom = geom; for (const p of people.values()) if (p.R === rm) { p.goal = null; p.snapNow = true; } }
      if (rm.state !== r.state) { rm.lightT = lit; rm.state = r.state; }
      rm.d = r; seenR.add(r.id); roomByGeom.set(geom, rm);
    }
    for (const id of [...rooms.keys()]) if (!seenR.has(id)) rooms.delete(id);

    // people
    sceneById.clear();
    const seen = new Set(); let newcomers = 0;
    const list = sc.people || [];
    for (const d of list) if (rooms.has(d.room)) newcomers += people.has(d.id) ? 0 : 1;
    const burst = newcomers > 8;
    for (const d of list) {
      const rm = rooms.get(d.room);
      if (!rm) continue;
      if (d.kind === 'employee' && !(d.seat >= 0 && d.seat < 5)) continue;
      sceneById.set(d.id, d); seen.add(d.id);
      let p = people.get(d.id), fresh = false;
      if (!p) { p = makePerson(d); people.set(d.id, p); fresh = true; }
      p.d = d; p.R = rm; p.look = lookOf(d); p.gone = false;
      const g = goalOf(p);
      if (fresh) {
        if (direct || burst || g.t === 'exit') { p.goal = g; placeAt(p, g); }
        else { p.x = DOOR.x; p.y = DOOR.y; applyGoal(p, g, false); }
      } else applyGoal(p, g, p.snapNow || (direct && g.t === 'exit'));
      p.snapNow = false;
    }
    for (const p of people.values()) {
      if (seen.has(p.id) || p.gone) continue;
      p.gone = true;
      if (direct || !p.R) { p.remove = true; releaseSpot(p); } else applyGoal(p, goalOf(p), false);
    }
    for (const [id, p] of [...people]) if (p.remove) { releaseSpot(p); people.delete(id); if (hover === id) hover = null; }
  }

  function seek() {
    for (const [id, p] of [...people]) {
      p.script = []; p.carry = null;
      if (!sceneById.has(id)) p.remove = true;
      else { const g = goalOf(p); p.goal = g; placeAt(p, g); }
      if (p.remove) { releaseSpot(p); people.delete(id); }
    }
    for (const rm of rooms.values()) { rm.lightT = rm.d.state === 'closing' ? 0 : 1; rm.light = rm.lightT; }
    confetti.length = 0; directNext = true;
  }

  // ------------------------------------------------------------ events
  const scriptLoad = () => { let n = 0; for (const p of people.values()) n += p.script.length; return n; };
  const managerOf = (rm) => { for (const p of people.values()) if (p.R === rm && p.d.kind !== 'employee' && !p.gone) return p; return null; };
  function play(ev) {
    if (!alive || !ev) return;
    const rm = rooms.get(ev.room);
    const quiet = reduced || curSpeed > 20 || scriptLoad() > 10;
    switch (ev.type) {
      case 'merged': {
        if (!rm || quiet) break;
        const g = rm.geom.rect;
        for (let i = 0; i < 46 && confetti.length < 160; i++) {
          confetti.push({ x: g.x + 10 + Math.random() * (g.w - 20), y: g.y - 6 + Math.random() * 20, vx: (Math.random() - 0.5) * 30, vy: 10 + Math.random() * 30,
            c: ['#e2574c', '#ffc93c', '#5aa5de', '#7bb86f', '#ee7f7f', '#fff'][i % 6], life: 2200 + Math.random() * 800 });
        }
        for (const p of people.values()) if (p.R === rm) p.jumpUntil = clock + 1800;
        break;
      }
      case 'testfail': if (rm) rm.lampUntil = clock + 4000; break;
      case 'ask': { const p = people.get(ev.person); if (p) p.handUntil = clock + 3500; break; }
      case 'opened': if (rm) rm.lightT = 1; break;
      case 'closed': if (rm) rm.lightT = 0; break;
      case 'hired': {
        const e = people.get(ev.person), m = rm && managerOf(rm), seat = e && seatOf(e);
        if (quiet || !m || !seat || m.script.length > MAX_SCRIPT - 2) break;
        m.script.push({ t: 'goto', x: seat.stand.x, y: seat.stand.y, carry: 'paper' }, { t: 'wait', ms: 1100, carry: 'paper', face: { dir: 'side', flip: false } });
        break;
      }
      case 'report': {
        const e = people.get(ev.person), m = rm && managerOf(rm), seat = m && seatOf(m);
        if (quiet || !e || !seat || e.gone || e.script.length > MAX_SCRIPT - 2) break;
        e.script.push({ t: 'goto', x: seat.stand.x, y: seat.stand.y, carry: 'paper' }, { t: 'wait', ms: 900, carry: 'paper', face: { dir: 'side', flip: false } });
        m.nodUntil = clock + 3200;
        break;
      }
      default: break;
    }
  }

  // ------------------------------------------------------------ simulation
  function sim(dt) {
    const spd = clamp(Math.sqrt(curSpeed), 1, 5);
    for (const [id, p] of [...people]) {
      simPerson(p, dt, spd);
      if (p.remove) { releaseSpot(p); people.delete(id); if (hover === id) hover = null; }
    }
    // people who stand on the same spot stand next to each other
    const groups = new Map();
    for (const p of people.values()) {
      if (p.seat || p.wps.length || p.script.length) { p.offT = 0; continue; }
      const k = Math.round(p.x / 6) * 1000 + Math.round(p.y / 6);
      const a = groups.get(k); if (a) a.push(p); else groups.set(k, [p]);
    }
    for (const a of groups.values()) {
      if (a.length < 2) { a[0].offT = 0; continue; }
      a.sort((u, v) => (u.id < v.id ? -1 : 1));
      a.forEach((p, i) => { p.offT = (i - (a.length - 1) / 2) * 8; });
    }
    for (const p of people.values()) { const t = p.offT || 0; p.offX += clamp(t - p.offX, -dt * 0.04, dt * 0.04); }
    for (const rm of rooms.values()) {
      if (reduced) rm.light = rm.lightT; else rm.light += clamp(rm.lightT - rm.light, -dt / 500, dt / 500);
    }
    for (let i = confetti.length - 1; i >= 0; i--) {
      const c = confetti[i];
      c.life -= dt; c.vy += 60 * dt / 1000; c.x += c.vx * dt / 1000; c.y += c.vy * dt / 1000;
      if (c.life <= 0) confetti.splice(i, 1);
    }
    if (camGoal && !reduced) {
      if (followId) { const p = people.get(followId); if (p) camGoal = { x: p.x, y: p.y - 10 }; }
      const cx = camX + vw / (2 * S), cy = camY + vh / (2 * S), k = Math.min(1, dt / 220);
      camX += (camGoal.x - cx) * k; camY += (camGoal.y - cy) * k;
      if (!followId && Math.abs(camGoal.x - cx) + Math.abs(camGoal.y - cy) < 0.5) camGoal = null;
      clampCam();
    }
  }

  // ------------------------------------------------------------ drawing things (art pixels)
  const anim = () => (reduced ? 0 : clock);
  const R = (x, y, w, h, f) => { ctx.fillStyle = f; ctx.fillRect(x, y, w, h); };
  // what the monitor shows (14 x 8 art pixels), by what the person is doing
  function screen(x, y, act, asleep) {
    const t = anim(), kind = act && act.ok === false && (act.kind === 'run' || act.kind === 'tool') ? 'err' : act && act.kind;
    const f = Math.floor(t / (kind === 'edit' ? 120 : 260)), w = 14, h = 8;
    if (!act || asleep) return;
    if (kind === 'run') {
      R(x, y, w, h, '#17261f');
      for (let i = 0; i < 3; i++) R(x + 1, y + 1 + i * 2, 2 + ((f * 5 + i * 3) % 9), 1, '#8ff0b5');
      if (f % 2 === 0 || reduced) R(x + 11, y + 6, 2, 1, '#8ff0b5');
    } else if (kind === 'edit' || kind === 'tool') {
      R(x, y, w, h, kind === 'edit' ? '#f4efe6' : '#e8dcc4');
      const cols = kind === 'edit' ? ['#4f7fc0', '#e2574c', '#58ab68'] : ['#9a5c3f', '#e0a53c', '#6b5a6e'];
      for (let i = 0; i < 4; i++) { const a = 2 + ((f + i * 3) % 5); R(x + 1, y + 1 + i * 2, a, 1, cols[(f + i) % 3]); R(x + 2 + a, y + 1 + i * 2, 2 + ((f * 3 + i) % 4), 1, cols[(f + i + 1) % 3]); }
    } else if (kind === 'web') {
      R(x, y, w, h, '#bfe6ff'); R(x + 4, y + 1, 6, 6, '#4f7fc0'); R(x + 5, y, 4, 8, '#4f7fc0'); R(x + 5 + (f % 2), y + 2, 3, 3, '#7bb86f');
    } else if (kind === 'think') {
      R(x, y, w, h, '#2e3558');
      for (let i = 0; i < 3; i++) R(x + 3 + i * 3, y + 3, 2, 2, i === f % 3 ? '#ffd479' : '#6b6f9c');
    } else if (kind === 'err') {
      R(x, y, w, h, f % 2 || reduced ? '#e2574c' : '#a8342f');
      for (const [a, b] of [[5, 2], [8, 2], [6, 3], [7, 3], [6, 4], [7, 4], [5, 5], [8, 5]]) R(x + a, y + b, 1, 1, '#fff');
    } else if (kind === 'ask') {
      R(x, y, w, h, '#ffd479');
      for (const [a, b] of [[6, 1], [7, 1], [8, 2], [7, 3], [6, 4], [6, 6]]) R(x + a, y + b, 1, 1, '#4a2f3d');
    } else {
      R(x, y, w, h, '#2e3558'); R(x + 2, y + 5, 5, 1, '#9bd0ff'); if (f % 3 || reduced) R(x + 2, y + 2, 2, 2, '#f4efe6');
    }
  }
  function drawDesk(pr) {
    const D = pr.gi, seat = D.seats[pr.seat], occ = seatOcc.get(seat), rm = roomByGeom.get(D);
    const { dx, dy } = pr;
    ctx.drawImage(pr.img, pr.x, pr.y);
    const asleep = occ && occ.d.mood === 'sleep';
    if (pr.b) {
      blit(ctx, monitorSprite(1), dx + 6, dy - 7);
      if (occ) screen(dx + 7, dy - 6, occ.d.act, asleep);
      blit(ctx, keyboardSprite(), dx + 8, dy + 6);
    } else {
      blit(ctx, monitorSprite(0), dx + 6, dy - 3);
      R(dx + 13, dy, 2, 2, pr.color);
    }
    if (occ) ctx.drawImage(itemSprite(occ.d.role), dx + 20, dy + (pr.b ? 2 : 1));
    if (pr.seat === 0 && rm) {
      const on = rm.d.alarm || rm.lampUntil > clock;
      const flick = on && (reduced || Math.floor(clock / 350) % 2 === 0);
      blit(ctx, beaconSprite(!!on), dx + 22, dy - 1);
      if (flick) { ctx.fillStyle = 'rgba(226,87,76,.2)'; ctx.beginPath(); ctx.ellipse(dx + 25, dy + 1, 15, 9, 0, 0, 7); ctx.fill(); }
    }
  }
  const seatOcc = new Map();
  function drawPerson(p) {
    const d = p.d, L = p.look, act = d.act, kind = act && act.kind, t = anim();
    const seated = !!p.seat && !p.wps.length && !p.script.length;
    const hand = d.hand || p.handUntil > clock || kind === 'ask';
    const x = Math.round(p.x + p.offX);
    let y = Math.round(p.y);
    if (p.jumpUntil > clock && !reduced) y -= Math.round(Math.abs(Math.sin(clock / 90)) * 5);
    if (p.nodUntil > clock && !reduced && Math.floor(clock / 160) % 2) y += 1;
    if (!seated) { R(x - 5, y - 2, 10, 2, 'rgba(74,35,50,.28)'); R(x - 3, y - 3, 6, 1, 'rgba(74,35,50,.2)'); }
    const o = { dir: p.dir, flip: p.dir === 'side' && p.flip, wave: hand, step: 0, seat: seated, type: false, mouth: false, sleep: false, cup: false, paper: p.carry === 'paper' };
    if (seated) {
      o.dir = p.seat.back ? 'up' : 'down';
      const rate = TYPING[kind];
      if (rate) o.type = Math.floor(t / rate) % 2 === 0;
      if ((kind === 'say' || kind === 'owner') && !reduced) o.mouth = Math.floor(t / 170) % 2 === 0;
      o.sleep = d.mood === 'sleep';
      o.cup = d.mood === 'coffee';
    } else if (p.wps.length) o.step = Math.floor(p.phase) % 4;
    else {
      if (kind === 'say' && !reduced) o.mouth = Math.floor(t / 170) % 2 === 0;
      o.cup = !!(p.goal && p.goal.t === 'coffee');
    }
    if (o.dir === 'side') o.seat = false;
    const img = charSprite(L, o);
    blit(ctx, img, x - 8, y - 24);
    if (d.mood === 'sweat') { const k = reduced ? 0 : Math.floor(clock / 220) % 4; R(x + 7, y - 20 + k, 1, 2, '#9bd0ff'); R(x - 8, y - 17 + ((k + 2) % 4), 1, 2, '#9bd0ff'); }
    if (kind === 'think' && !seated && !reduced) { const k = Math.floor(clock / 300) % 3; for (let i = 0; i <= k; i++) R(x + 8 + i * 2, y - 26 - i * 2, 1, 1, '#fff'); }
  }

  // ------------------------------------------------------------ draw
  const rugOf = (g, rm) => {
    if (g.kind === 'ceo') return rm ? 'on' : 'soft';
    if (g.kind === 'dept') return rm ? 'on' : 'free';
    return 'on';
  };
  function draw() {
    const t0 = performance.now();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ox = Math.round(-camX * S); oy = Math.round(-camY * S);
    const vx0 = -ox / S, vy0 = -oy / S, vx1 = vx0 + vw / S, vy1 = vy0 + vh / S;
    ctx.setTransform(S, 0, 0, S, ox, oy);
    ctx.imageSmoothingEnabled = S < 1;
    // wall and floor go on past the edges of the office
    if (!floorPat) { floorPat = ctx.createPattern(floorTile(), 'repeat'); wallPat = ctx.createPattern(wallTile(), 'repeat'); }
    ctx.fillStyle = floorPat; ctx.fillRect(vx0 - 1, Math.max(vy0, WALL_H) - 1, vx1 - vx0 + 2, vy1 - Math.max(vy0, WALL_H) + 2);
    if (vy0 < WALL_H) { ctx.fillStyle = wallPat; ctx.fillRect(vx0 - 1, 0, vx1 - vx0 + 2, WALL_H + 1); }
    if (vy0 < 0) R(vx0 - 1, vy0 - 1, vx1 - vx0 + 2, -vy0 + 1, '#5b8780');
    const sx = clamp(Math.floor(vx0), 0, layout.W), sy = clamp(Math.floor(vy0), 0, layout.H);
    const ex = clamp(Math.ceil(vx1), 0, layout.W), ey = clamp(Math.ceil(vy1), 0, layout.H);
    if (ex > sx && ey > sy) ctx.drawImage(layout.back, sx, sy, ex - sx, ey - sy, sx, sy, ex - sx, ey - sy);

    // rugs: strong colour when the department works, a softer one when it is closing, a pale one when free
    for (const g of layout.rugs) {
      if (g.x > vx1 || g.x + g.w < vx0 || g.y > vy1 || g.y + g.h < vy0) continue;
      const rm = roomByGeom.get(g), mode = rugOf(g, rm);
      if (rm && rm.light < 0.99) {
        ctx.drawImage(rugSprite(g.w, g.h, g.color, 'soft'), g.x, g.y - 1);
        ctx.globalAlpha = rm.light; ctx.drawImage(rugSprite(g.w, g.h, g.color, 'on'), g.x, g.y - 1); ctx.globalAlpha = 1;
      } else ctx.drawImage(rugSprite(g.w, g.h, g.color, mode), g.x, g.y - 1);
    }
    if (ex > sx && ey > sy) ctx.drawImage(layout.shadowLayer, sx, sy, ex - sx, ey - sy, sx, sy, ex - sx, ey - sy);

    // who sits where
    seatOcc.clear();
    for (const p of people.values()) if (p.seat && !p.wps.length && !p.script.length) seatOcc.set(p.seat, p);
    // sorted things
    const items = [];
    for (const pr of layout.props) {
      if (pr.y > vy1 || pr.y + pr.img.height < vy0 || pr.x > vx1 || pr.x + pr.img.width < vx0) continue;
      items.push(pr);
    }
    for (const p of people.values()) {
      if (p.x < vx0 - 16 || p.x > vx1 + 16 || p.y < vy0 - 2 || p.y > vy1 + 30) continue;
      const seated = !!p.seat && !p.wps.length && !p.script.length;
      items.push({ person: p, sortY: seated ? p.seat.sortY : p.y + 0.5 });
    }
    items.sort((a, b) => a.sortY - b.sortY);
    for (const it of items) {
      if (it.person) drawPerson(it.person);
      else if (it.kind === 'desk') drawDesk(it);
      else ctx.drawImage(it.img, it.x, it.y);
    }
    for (const c of confetti) R(Math.round(c.x), Math.round(c.y), 2, 2, c.c);
    // golden light from the windows
    ctx.globalCompositeOperation = 'soft-light';
    ctx.drawImage(shaftsOverlay(layout.W), 0, 0);
    R(0, 0, layout.W, layout.H, 'rgba(255,190,120,.16)');
    ctx.globalCompositeOperation = 'source-over';

    // text on top, crisp at device resolution
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawTexts(vx0, vy0, vx1, vy1);
    lastMs = performance.now() - t0;
    avgMs = avgMs * 0.9 + lastMs * 0.1;
  }

  const sx_ = (ax) => ox + Math.round(ax * S), sy_ = (ay) => oy + Math.round(ay * S);
  const rrect = (x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); };
  function wrap(text, max) {
    const words = String(text).replace(/\s+/g, ' ').trim().split(' ');
    const lines = []; let cur = '';
    for (let w of words) {
      while (w.length > max) { if (cur) { lines.push(cur); cur = ''; } lines.push(w.slice(0, max)); w = w.slice(max); }
      if (!cur) cur = w; else if ((cur + ' ' + w).length <= max) cur += ' ' + w; else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    if (lines.length > 2) { lines.length = 2; lines[1] = lines[1].slice(0, Math.max(1, max - 1)) + '…'; }
    return lines;
  }
  const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  const trunc = (s, maxW) => {
    if (ctx.measureText(s).width <= maxW) return s;
    while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
    return s + '…';
  };

  // a rounded label: dot, text. Returns its rectangle.
  function pill(x, y, text, col, o = {}) {
    const fpx = clamp(Math.round(5.2 * S), 9, 24), h = Math.round(fpx * 1.9);
    ctx.font = `700 ${fpx}px ${SANS}`;
    const label = trunc(text, Math.max(40, (o.maxW || 140) * S - fpx * 3.2));
    const dotW = o.noDot ? 0 : fpx * 1.5;
    const w = Math.round(ctx.measureText(label).width + fpx * 1.3 + dotW), by = y - Math.round(h / 2);
    ctx.save();
    ctx.shadowColor = 'rgba(40,30,60,.22)'; ctx.shadowBlur = fpx * 0.5; ctx.shadowOffsetY = fpx * 0.2;
    ctx.fillStyle = col; rrect(x, by, w, h, h / 2); ctx.fill();
    ctx.restore();
    if (!o.noDot) { ctx.fillStyle = o.dot || '#fff'; ctx.beginPath(); ctx.arc(x + h / 2, y, fpx * 0.3, 0, 7); ctx.fill(); }
    ctx.fillStyle = o.fg || INK; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(label, x + dotW + fpx * 0.65, y + 1);
    return { x, y: by, w, h };
  }

  function drawTexts(vx0, vy0, vx1, vy1) {
    const blockers = [];
    // signs of the rugs, then the small counters beside them
    for (const g of layout.rugs) {
      if (g.x > vx1 || g.x + g.w < vx0 || g.y > vy1 + 4 || g.y + g.h < vy0) continue;
      const rm = roomByGeom.get(g);
      let text, col, free = false;
      if (g.kind === 'dept') {
        free = !rm;
        text = rm ? `${rm.d.num == null ? '' : rm.d.num} ${rm.d.name || rm.d.title || ''}`.trim() : 'free';
        if (S < 0.7 && rm) text = String(rm.d.num == null ? '' : rm.d.num) || text;
        col = shade(g.color, free ? 0.6 : 0.25);
      } else if (g.kind === 'ceo') { text = rm ? (rm.d.name || rm.d.title || 'CEO') : 'CEO is out'; col = '#ffc93c'; free = !rm; if (free) col = shade(col, 0.55); }
      else if (g.kind === 'coffee') { text = 'Coffee corner'; col = '#ffc2ad'; }
      else { text = 'Meeting'; col = '#a9dbf0'; }
      const px0 = sx_(g.x + 9), py0 = sy_(g.y + g.h);
      const r = pill(px0, py0, text, col, { dot: free ? shade(col, -0.2) : '#fff', fg: free ? '#7a7388' : INK, maxW: g.w - 14 });
      blockers.push(r);
      if (rm && S >= 0.7) {
        let cx = r.x + r.w + Math.round(S * 2.5);
        const chips = [];
        if (rm.d.more > 0) chips.push(['+' + rm.d.more, '#fff', INK]);
        if (rm.d.merged > 0) chips.push(['PR ' + rm.d.merged, '#c9f2cf', '#235a35']);
        for (const [s, bg, fg] of chips) {
          const c2 = pill(cx, py0, s, bg, { noDot: true, fg });
          blockers.push(c2); cx += c2.w + Math.round(S * 2);
        }
      }
    }
    // faces: bubbles stay off them
    const heads = [];
    for (const p of people.values()) {
      if (p.x < vx0 - 16 || p.x > vx1 + 16 || p.y < vy0 || p.y > vy1 + 30) continue;
      const seated = !!p.seat && !p.wps.length && !p.script.length;
      heads.push({ p, r: { x: sx_(p.x - 7), y: sy_(p.y - 24), w: Math.round(14 * S), h: Math.round(15 * S) }, seated });
    }
    const hot = (id) => id === selected || id === hover;
    // selection ring: a rounded frame round the whole figure, so it shows on a seated person too
    for (const h of heads) {
      if (!hot(h.p.id)) continue;
      const rx = sx_(h.p.x + h.p.offX - 10), ry = sy_(h.p.y - 26), rw = Math.round(20 * S), rh = Math.round(29 * S);
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, Math.round(S * 1.2)) + 2; ctx.strokeStyle = 'rgba(47,40,66,.75)'; rrect(rx, ry, rw, rh, rw * 0.3); ctx.stroke();
      ctx.lineWidth = Math.max(3, Math.round(S * 1.2)); ctx.strokeStyle = GOLD; rrect(rx, ry, rw, rh, rw * 0.3); ctx.stroke();
    }
    // bubbles
    const showBubbles = S >= 0.75 || !!selected;
    if (showBubbles) {
      const fpx = clamp(Math.round(5.3 * S), 10, 18), lh = Math.round(fpx * 1.3), pad = Math.round(fpx * 0.8);
      const perRoom = new Map();
      for (const p of people.values()) {
        const act = p.d.act;
        if (!act || !act.text || !BUBBLE_KINDS[act.kind] || p.gone) continue;
        if (p.x < vx0 - 12 || p.x > vx1 + 12 || p.y < vy0 + 2 || p.y > vy1 + 24) continue;
        const sel = p.id === selected;
        const age = sceneT - act.start;
        let alpha = 1;
        if (act.kind !== 'run' && !sel) { if (age > 8000) continue; if (age > 7000) alpha = (8000 - age) / 1000; }
        if (S < 0.75 && !sel) continue;
        const arr = perRoom.get(p.d.room) || []; arr.push({ p, act, sel, alpha }); perRoom.set(p.d.room, arr);
      }
      const chosen = [];
      for (const arr of perRoom.values()) {
        arr.sort((a, b) => (b.sel - a.sel) || (b.act.start - a.act.start));
        chosen.push(arr[0]);
        for (const c of arr) if (c.sel && c !== arr[0]) chosen.push(c);
      }
      chosen.sort((a, b) => (b.sel - a.sel) || (a.p.y - b.p.y));
      const placed = [];
      for (const c of chosen) {
        const { p, act } = c;
        const lines = wrap(act.kind === 'run' ? '$ ' + act.text : act.text, S < 1.5 ? 26 : 34);
        const mono = act.kind === 'run', think = act.kind === 'think';
        ctx.font = mono ? `600 ${fpx - 1}px ${MONO}` : `${think ? 'italic ' : ''}600 ${fpx}px ${SANS}`;
        let tw = 0; for (const l of lines) tw = Math.max(tw, ctx.measureText(l).width);
        const w = Math.round(tw + pad * 2), h = lines.length * lh + pad * 2 - Math.round(lh * 0.25);
        const ax = sx_(p.x + p.offX), top = sy_(p.y - 24) - Math.round(S);
        const gap = Math.round(fpx * 0.7);
        const cands = [];
        // never further aside than half its width, so the tail still points at the speaker
        const above = (lift) => { for (const sh of [0, 0.2, -0.2, 0.42, -0.42]) cands.push({ x: ax - Math.round(w / 2) + Math.round(sh * w), y: top - gap - h - lift * Math.round(h * 0.7 + 4), tail: true }); };
        above(0);
        // then below, on the speaker's own desk; over the room above only when nothing else is free
        for (const sh of [0, 0.2, -0.2, 0.42, -0.42]) cands.push({ x: ax - Math.round(w / 2) + Math.round(sh * w), y: sy_(p.y - 8) + gap, tail: false });
        above(1); above(2);
        let rect = null;
        for (const cd of cands) {
          const rc = { x: clamp(cd.x, 4, Math.max(4, vw - w - 4)), y: Math.max(2, cd.y), w, h, tail: cd.tail };
          const ownHead = heads.find((q) => q.p === p);
          const bad = placed.some((r) => overlaps(r, rc)) || blockers.some((r) => overlaps(r, rc)) || heads.some((q) => q !== ownHead && overlaps(q.r, rc)) || (ownHead && overlaps(ownHead.r, rc));
          if (!bad) { rect = rc; break; }
        }
        if (!rect) {
          if (!c.sel) continue;
          rect = { x: clamp(cands[0].x, 4, Math.max(4, vw - w - 4)), y: Math.max(2, cands[0].y), w, h, tail: true };
        }
        placed.push(rect);
        const fill = mono ? '#332c4d' : act.kind === 'err' ? '#fbd9d3' : act.kind === 'ask' ? '#ffe08a' : '#fff';
        ctx.save();
        ctx.globalAlpha = c.alpha;
        ctx.shadowColor = 'rgba(40,30,60,.28)'; ctx.shadowBlur = fpx * 0.8; ctx.shadowOffsetY = fpx * 0.25;
        ctx.fillStyle = fill; rrect(rect.x, rect.y, w, h, Math.min(h / 2, fpx * 0.95)); ctx.fill();
        ctx.shadowColor = 'transparent';
        if (rect.tail) {
          const tx = clamp(ax, rect.x + fpx * 1.2, rect.x + w - fpx * 1.2), ty = rect.y + h, tl = Math.max(fpx * 0.6, top - ty - 1); // all the way to the speaker, also from a lifted bubble
          ctx.beginPath(); ctx.moveTo(tx - fpx * 0.5, ty - 1); ctx.quadraticCurveTo(tx, ty + tl * 0.3, ax > rect.x && ax < rect.x + w ? ax : tx, ty + tl); ctx.quadraticCurveTo(tx + fpx * 0.25, ty + tl * 0.3, tx + fpx * 0.55, ty - 1); ctx.fill();
        }
        else {
          const tx = clamp(ax, rect.x + fpx * 1.2, rect.x + w - fpx * 1.2);
          ctx.beginPath(); ctx.moveTo(tx - fpx * 0.55, rect.y + 1); ctx.lineTo(ax, rect.y - fpx * 0.7); ctx.lineTo(tx + fpx * 0.55, rect.y + 1); ctx.fill();
        }
        ctx.fillStyle = mono ? '#8ff0b5' : INK; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        lines.forEach((l, i) => ctx.fillText(l, rect.x + pad, rect.y + pad - Math.round(lh * 0.1) + i * lh));
        ctx.restore();
      }
    }
    // marks above heads and name tags
    const mpx = clamp(Math.round(3.5 * S + 3), 8, 20);
    for (const { p, seated } of heads) {
      const d = p.d;
      const hx = sx_(p.x + p.offX);
      if (d.mood === 'sleep' && seated) {
        const k = reduced ? 0 : (clock / 800) % 1;
        ctx.font = `700 ${mpx}px ${SANS}`; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#fff'; ctx.strokeStyle = '#4a2f3d'; ctx.lineWidth = 3; ctx.lineJoin = 'round';
        const zx = hx + Math.round(7 * S), zy = sy_(p.y - 14) - Math.round(k * 6 * S);
        ctx.strokeText('z', zx, zy); ctx.fillText('z', zx, zy);
        ctx.font = `700 ${Math.round(mpx * 0.75)}px ${SANS}`; ctx.strokeText('z', zx + mpx, zy - mpx); ctx.fillText('z', zx + mpx, zy - mpx);
      }
      if (d.hand || p.handUntil > clock || (d.act && d.act.kind === 'ask')) {
        ctx.font = `800 ${mpx + 3}px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
        ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#c0392b';
        const bob = reduced ? 0 : Math.round(Math.abs(Math.sin(clock / 220)) * 2 * S);
        const mx = hx + Math.round(10 * S), my = sy_(p.y - 24) - Math.round(1 * S) - bob;
        ctx.strokeText('!', mx, my); ctx.fillText('!', mx, my);
      }
      if (hot(p.id) && S >= 0.5) {
        const name = String(d.name || d.id), sub = d.role ? ' · ' + d.role : '';
        const f = clamp(Math.round(3 * S + 7), 10, 16);
        ctx.font = `700 ${f}px ${SANS}`; const w1 = ctx.measureText(name).width;
        ctx.font = `${f - 1}px ${SANS}`; const w2 = ctx.measureText(sub).width;
        const w = Math.round(w1 + w2 + f * 1.4), h = Math.round(f * 1.9);
        const x = clamp(hx - Math.round(w / 2), 2, Math.max(2, vw - w - 2)), y = Math.min(vh - h - 2, sy_(p.y) + Math.round(3 * S) + 2);
        ctx.fillStyle = 'rgba(47,40,66,.94)'; rrect(x, y, w, h, h / 2); ctx.fill();
        ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        ctx.font = `700 ${f}px ${SANS}`; ctx.fillStyle = '#fff'; ctx.fillText(name, x + Math.round(f * 0.7), y + h / 2 + 1);
        ctx.font = `${f - 1}px ${SANS}`; ctx.fillStyle = '#d9d3e8'; ctx.fillText(sub, x + Math.round(f * 0.7 + w1), y + h / 2 + 1);
      }
    }
  }

  // ------------------------------------------------------------ frame
  function frame(now, speed) {
    if (!alive || !vw || !vh) { if (alive && now - sizeCheck > 500) { sizeCheck = now; resize(); } return; }
    if (typeof document !== 'undefined' && document.hidden) { clock = now; return; }
    if (clock && now - clock < 27) return; // about 30 frames per second
    const dt = clock ? clamp(now - clock, 0, 100) : 16;
    clock = now;
    curSpeed = speed > 0 ? speed : 1;
    if (now - sizeCheck > 1000) { sizeCheck = now; const r = canvas.getBoundingClientRect(); if (Math.floor(r.width * dpr) !== vw || Math.floor(r.height * dpr) !== vh) resize(); }
    sim(dt);
    draw();
  }

  // ------------------------------------------------------------ input
  const pointers = new Map();
  let drag = null, pinchD = 0, wheelAcc = 0;
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const toArt = (x, y) => ({ x: camX + x * dpr / S, y: camY + y * dpr / S });
  function personAt(a) {
    let best = null, by = -1;
    for (const p of people.values()) {
      const x = Math.round(p.x + p.offX) - 8, y = Math.round(p.y) - 24;
      if (a.x >= x + 1 && a.x < x + 15 && a.y >= y && a.y < y + 24 && p.y > by) { best = p; by = p.y; }
    }
    return best;
  }
  function roomAt(a) {
    for (const rm of rooms.values()) { const r = rm.geom.rect; if (a.x >= r.x && a.x < r.x + r.w && a.y >= r.y && a.y < r.y + r.h) return rm; }
    return null;
  }
  function pick(x, y) {
    const a = toArt(x, y), p = personAt(a);
    if (p) return p.id;
    const rm = roomAt(a);
    return rm ? rm.id : null;
  }
  const onDown = (e) => {
    canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
    drag = { moved: false, sx: e.clientX, sy: e.clientY };
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinchD = Math.hypot(a.x - b.x, a.y - b.y); drag.moved = true; }
  };
  const onMove = (e) => {
    const pt = local(e);
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === 'mouse') { const a = toArt(pt.x, pt.y), p = personAt(a); hover = p ? p.id : null; canvas.style.cursor = p ? 'pointer' : 'grab'; }
      return;
    }
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, pt);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dd = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchD > 0) {
        const r = dd / pinchD;
        if (r > 1.3) { zoomBy(2, (a.x + b.x) / 2, (a.y + b.y) / 2); pinchD = dd; } else if (r < 0.77) { zoomBy(0.5, (a.x + b.x) / 2, (a.y + b.y) / 2); pinchD = dd; }
      }
      camX -= (pt.x - prev.x) * dpr / S / 2; camY -= (pt.y - prev.y) * dpr / S / 2; clampCam();
      return;
    }
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) drag.moved = true;
    if (drag.moved) {
      camX -= (pt.x - prev.x) * dpr / S; camY -= (pt.y - prev.y) * dpr / S;
      userMoved = true; followId = null; camGoal = null; clampCam(); canvas.style.cursor = 'grabbing';
    }
  };
  const onUp = (e) => {
    const pt = local(e);
    const wasPinch = pointers.size >= 2;
    pointers.delete(e.pointerId);
    if (drag && !drag.moved && !wasPinch) onPick(pick(pt.x, pt.y));
    if (!pointers.size) { drag = null; pinchD = 0; canvas.style.cursor = 'grab'; }
  };
  const onLeave = () => { hover = null; };
  const onWheel = (e) => {
    e.preventDefault();
    wheelAcc += e.deltaY * (e.deltaMode === 1 ? 33 : 1);
    if (Math.abs(wheelAcc) < 50) return;
    const pt = local(e);
    zoomBy(wheelAcc < 0 ? 2 : 0.5, pt.x, pt.y);
    wheelAcc = 0;
  };
  canvas.style.touchAction = 'none'; canvas.style.cursor = 'grab';
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  function destroy() {
    alive = false;
    canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('pointerleave', onLeave); canvas.removeEventListener('wheel', onWheel);
    people.clear(); rooms.clear(); confetti.length = 0;
  }

  resize();
  return {
    update, play, seek, frame, zoomBy, fit, focus, resize, destroy,
    select(id) { selected = id == null ? null : id; },
    get frameMs() { return avgMs; },
    get lastFrameMs() { return lastMs; },
  };
}
