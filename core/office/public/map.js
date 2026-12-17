// map.js - the one open office. Units are art pixels (the picture is drawn small and scaled up).
// Three columns of rugs; row 0 holds the CEO and two departments, row 2 the coffee corner and the
// meeting table, every other cell is a department. The office grows downward when a higher slot
// is used. Still things go on one cached canvas; furniture people pass behind or in front of is kept
// as separate props that world.js sorts with the people. A coarse grid with costs drives walking.

import {
  DEPT_COLORS, px, paintOn, rng, WALL_H, wallTile, paintWindow, paintWallDeco, paintDoor, paintRunner,
  deskSprite, chairSprite, bushSprite, sofaSprite, coffeeTableSprite, counterSprite, tableSprite, ceoDeskSprite,
  ceoMonitorSprite, throneSprite, trophySprite,
} from './sprites.js';

export const W = 485;
export const COLX = [20, 184, 350];
export const RUG_W = 116, RUG_H = 76, ROW_Y0 = 62, ROW_P = 86;
export const G = 4;                       // walking grid cell in art pixels
export const MIN_ROWS = 3, MAX_ROWS = 40;
export const DOOR = { x: 160.5, y: 61 };  // the front door, above the first vertical walkway
const WALKWAY_X = [153, 317];

// cell n of the grid: 0 CEO, 1..5 slots 0..4, 6 coffee, 7 meeting, 8.. slots 5..
export const cellOfSlot = (s) => (s <= 4 ? s + 1 : s + 3);
const slotOfCell = (n) => (n >= 1 && n <= 5 ? n - 1 : n >= 8 ? n - 3 : -1);
export const rowsForSlot = (maxSlot) => Math.max(MIN_ROWS, Math.min(MAX_ROWS, Math.floor(cellOfSlot(Math.max(0, maxSlot)) / 3) + 1));
export const slotCount = (rows) => rows * 3 - 4;

const cache = new Map();
export function layoutFor(rows) {
  rows = Math.max(MIN_ROWS, Math.min(MAX_ROWS, rows | 0));
  let L = cache.get(rows);
  if (!L) {
    if (cache.size > 3) cache.delete(cache.keys().next().value);
    L = build(rows);
    cache.set(rows, L);
  }
  return L;
}

function build(rows) {
  const H = ROW_P * rows + 64;
  const gw = Math.ceil(W / G), gh = Math.ceil(H / G);
  const cost = new Uint8Array(gw * gh);       // 0 blocked, 1 walkway, 2 floor, 3 rug
  const L = { W, H, rows, gw, gh, cost, props: [], rugs: [], shadows: [], ceo: null, coffee: null, meet: null, depts: [], coffeeSpots: [] };

  const blocks = [];
  const block = (x, y, w, h) => blocks.push([x, y, w, h]);
  const shadow = (x, y, w, h = 4) => L.shadows.push([x, y, w, h]);
  const prop = (img, x, y, sortY, o = {}) => { const p = Object.assign({ img, x: Math.round(x) - 1, y: Math.round(y) - 1, sortY, kind: 'deco' }, o); L.props.push(p); return p; };
  const plant = (x, y, k) => { shadow(x, y, 17, 5); prop(bushSprite(k), x - 9, y - 27, y, { kind: 'plant' }); block(x - 8, y - 7, 16, 8); };

  // ---- departments (cells of the grid)
  const deptIsland = (slot, x, y) => {
    const col = DEPT_COLORS[slot % DEPT_COLORS.length];
    const D = { kind: 'dept', slot, x, y, w: RUG_W, h: RUG_H, color: col, rect: { x, y, w: RUG_W, h: RUG_H }, seats: [] };
    L.rugs.push(D);
    for (let k = 0; k < 6; k++) {
      const b = k < 3 ? 0 : 1, i = k % 3, dx = x + 11 + i * 33, dy = b ? y + 39 : y + 22;
      shadow(dx + 14, dy + 16, 30, 5);
      const desk = prop(deskSprite(b), dx, dy, b ? dy + 14 : dy + 13.5, { kind: 'desk', dx, dy, b, gi: D, seat: k, color: col });
          if (b) { shadow(dx + 14, dy + 29, 16, 4); prop(chairSprite(col), dx + 7, dy + 14, dy + 21); } else prop(chairSprite(col), dx + 7, dy - 11, dy + 1);
      block(dx, b ? dy - 8 : dy - 18, 28, b ? 39 : 34);
      D.seats.push({
        x: dx + 14, y: b ? dy + 28 : dy + 6, sortY: b ? dy + 20 : dy + 2, back: !!b, dx, dy, desk,
        stand: { x: dx - 2.5, y: b ? dy + 24 : dy - 6 },
      });
    }
    L.depts[slot] = D;
  };

  // ---- CEO
  {
    const C = { kind: 'ceo', x: 22, y: 66, w: 112, h: 66, color: '#e0a53c', rect: { x: 22, y: 66, w: 112, h: 66 } };
    L.rugs.push(C);
    prop(throneSprite(), 68, 72, 80);
    shadow(78, 114, 62, 7);
    prop(ceoDeskSprite(), 49, 92, 104);
    prop(ceoMonitorSprite(), 53, 86, 104.1); prop(trophySprite(), 96, 91, 104.2);
    block(47, 72, 62, 46);
    C.seat = { x: 78, y: 100, sortY: 82, back: false, stand: { x: 42, y: 100 }, ceo: true };
    plant(31, 84, 0); plant(126, 84, 1);
    L.ceo = C;
  }
  // ---- coffee corner
  {
    const C = { kind: 'coffee', x: 20, y: 236, w: 116, h: 68, color: '#e58d78', rect: { x: 20, y: 236, w: 116, h: 68 } };
    L.rugs.push(C);
    shadow(52, 266, 58, 6); prop(sofaSprite(), 25, 240, 262); block(24, 239, 56, 28);
    shadow(52, 286, 30, 5); prop(coffeeTableSprite(), 39, 274, 284); block(38, 273, 28, 14);
    shadow(110, 284, 40, 6); prop(counterSprite(), 91, 242, 280); block(90, 241, 38, 44);
    L.coffeeSpots = [
      { x: 41, y: 264, sit: true, sortY: 263, stand: { x: 30, y: 270 } }, { x: 63, y: 264, sit: true, sortY: 263, stand: { x: 74, y: 270 } },
      { x: 100, y: 292 }, { x: 34, y: 294 }, { x: 118, y: 294 }, { x: 70, y: 296 }, { x: 52, y: 297 }, { x: 84, y: 297 },
    ];
    L.coffee = C;
  }
  // ---- meeting table (the CEO's own people)
  {
    const C = { kind: 'meet', x: 184, y: 236, w: 116, h: 68, color: '#5aa5c9', rect: { x: 184, y: 236, w: 116, h: 68 }, seats: [] };
    L.rugs.push(C);
    const chair = chairSprite('#4f7fc0');
    [[224, 263], [244, 262], [264, 263]].forEach(([x, y]) => {
      prop(chair, x - 7, y - 14, y);
      C.seats.push({ x, y: y + 3, sortY: y + 1, back: false, stand: { x, y: 238 } });
    });
    [[228, 297], [258, 297]].forEach(([x, y]) => {
      prop(chair, x - 7, y - 11, y + 1);
      C.seats.push({ x, y: y + 3, sortY: y, back: true, stand: { x, y: 306 } });
    });
    shadow(243, 284, 74, 8); prop(tableSprite(), 208, 262, 280); block(206, 240, 76, 63);
    L.meet = C;
  }
  // ---- the rest of the cells
  for (let n = 0; n < rows * 3; n++) {
    const s = slotOfCell(n);
    if (s < 0) continue;
    deptIsland(s, COLX[n % 3], ROW_Y0 + ROW_P * ((n / 3) | 0));
  }
  // ---- plants beside the walkways and in the corners
  const R2 = rng(7);
  const row0 = [[145, 84], [309, 84], [474, 84]];
  row0.forEach(([x, y]) => plant(x, y, R2() < 0.5 ? 0 : 1));
  for (let r = 0; r < rows; r++) {
    const yb = 134 + ROW_P * r;
    for (const x of [12, 176, 342]) plant(x, yb + (x === 12 ? 2 : 0), R2() < 0.5 ? 0 : 1);
    for (const x of [145, 309, 474]) plant(x, yb + 2, R2() < 0.5 ? 0 : 1);
  }
  L.props.sort((a, b) => a.sortY - b.sortY);

  // ---- walking grid: costs from the picture, blocks from the furniture
  const set = (x, y, w, h, v) => {
    for (let gy = Math.max(0, Math.floor(y / G)); gy <= Math.min(gh - 1, Math.floor((y + h - 1) / G)); gy++) {
      for (let gx = Math.max(0, Math.floor(x / G)); gx <= Math.min(gw - 1, Math.floor((x + w - 1) / G)); gx++) {
        const cx = gx * G + G / 2, cy = gy * G + G / 2;
        if (cx >= x && cx < x + w && cy >= y && cy < y + h) cost[gy * gw + gx] = v;
      }
    }
  };
  set(0, WALL_H + 4, W, H - WALL_H - 4, 2);
  for (const r of L.rugs) set(r.x, r.y, r.w, r.h, 3);
  for (let r = 0; r < rows - 1; r++) set(8, 140 + ROW_P * r, W - 16, 8, 1);
  for (const x of WALKWAY_X) set(x, WALL_H + 3, 15, H - WALL_H - 9, 1);
  set(WALKWAY_X[0], WALL_H - 2, 16, 7, 1);
  for (const [x, y, w, h] of blocks) set(x, y, w, h, 0);
  L.freeCell = (x, y) => { const gx = Math.floor(x / G), gy = Math.floor(y / G); return gx >= 0 && gy >= 0 && gx < gw && gy < gh && cost[gy * gw + gx] > 0; };

  // ---- the still picture
  const back = document.createElement('canvas');
  back.width = W; back.height = H;
  const g = back.getContext('2d');
  paintOn(g, () => {
    const R = rng(11);
    for (let y = WALL_H; y < H; y += 7) {
      let x = -((R() * 30) | 0);
      while (x < W) {
        const l = 26 + ((R() * 22) | 0);
        px(x, y, l, 7, ['#dba56f', '#d59d67', '#e0ad78', '#d8a16b'][(R() * 4) | 0]); px(x, y + 6, l, 1, '#c48a58'); px(x + l - 1, y, 1, 7, '#c48a58');
        if (R() < 0.3) px(x + 5 + R() * 10, y + 3, 6, 1, '#cb935f');
        x += l;
      }
    }
    for (let r = 0; r < rows - 1; r++) paintRunner(8, 140 + ROW_P * r, W - 16, 15);
    for (const x of WALKWAY_X) { px(x, WALL_H + 3, 15, H - WALL_H - 9, '#f1d9b3'); px(x + 2, WALL_H + 3, 11, H - WALL_H - 9, '#e8c99d'); }
    const wt = wallTile();
    for (let x = 0; x < W; x += 56) g.drawImage(wt, x, 0);
    [14, 95, 176, 257, 338, 419].forEach((x) => paintWindow(x));
    [74, 236, 317, 398].forEach((x) => paintWallDeco(x, x === 317 ? 3 : 0));
    paintDoor(152);
  });
  L.back = back;
  const sh = document.createElement('canvas');
  sh.width = W; sh.height = H;
  const sg = sh.getContext('2d');
  sg.fillStyle = 'rgba(74,35,50,.22)';
  for (const [x, y, w, h] of L.shadows) { sg.beginPath(); sg.ellipse(x, y, w / 2, h / 2, 0, 0, 7); sg.fill(); }
  L.shadowLayer = sh;
  return L;
}
