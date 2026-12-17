// sprites.js - the drawn pieces of the office: people, desks, chairs, plants, rugs and the room shell.
// Everything is painted in code at low resolution (one art pixel = one unit) and cached on small
// canvases, so a frame only copies images. The look is the approved "cosy pixel office".

export const OUT = '#4a2f3d';
export const DEPT_COLORS = ['#f28f7c', '#63b8b0', '#8f8fe0', '#f2b84b', '#7bb86f', '#e58bb4'];
const SKIN = ['#ffd9bd', '#f2bd94', '#d99a6c', '#a86d47', '#7a4b30'];
const HAIR = ['#3b2a2a', '#6b4230', '#c9803f', '#f0c462', '#8d8c9c', '#b5523b', '#2c3450'];
const TOPS = ['#6f83e8', '#ee7f7f', '#4fb39e', '#f0b54b', '#a67ee0', '#5aa5de'];

export function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shade(h, k) {
  if (h.length === 4) h = '#' + [...h.slice(1)].map((v) => v + v).join('');
  const n = parseInt(h.slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => (k < 0 ? v * (1 + k) : v + (255 - v) * k));
  return '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}
export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// ---- tiny painter: `c` is the canvas being painted, r() fills a rectangle on it
let c = null;
const r = (x, y, w, h, f) => { c.fillStyle = f; c.fillRect(x | 0, y | 0, w, h); };
export const px = (x, y, w, h, f) => r(x, y, w, h, f);
const cv = (w, h) => { const o = document.createElement('canvas'); o.width = w; o.height = h; return o; };
function plain(w, h, f) { const o = cv(w, h), s = c; c = o.getContext('2d'); f(); c = s; return o; }
// a sprite with a soft one pixel outline; the canvas is two pixels larger than w x h (blit() knows)
function spr(w, h, f, out = OUT) {
  const o = cv(w + 2, h + 2), s = c;
  c = o.getContext('2d', { willReadFrequently: true });
  c.translate(1, 1); f();
  const W = w + 2, H = h + 2, d = c.getImageData(0, 0, W, H), e = c.createImageData(W, H);
  e.data.set(d.data);
  const n = parseInt(out.slice(1), 16);
  const A = (x, y) => x >= 0 && y >= 0 && x < W && y < H && d.data[(y * W + x) * 4 + 3] > 200;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!A(x, y) && (A(x - 1, y) || A(x + 1, y) || A(x, y - 1) || A(x, y + 1))) {
      const i = (y * W + x) * 4; e.data[i] = n >> 16; e.data[i + 1] = (n >> 8) & 255; e.data[i + 2] = n & 255; e.data[i + 3] = 255;
    }
  }
  c.setTransform(1, 0, 0, 1, 0, 0); c.putImageData(e, 0, 0); c = s;
  return o;
}
export const blit = (g, s, x, y) => g.drawImage(s, Math.round(x) - 1, Math.round(y) - 1);
const memo = new Map();
const once = (key, f) => { let v = memo.get(key); if (!v) { v = f(); memo.set(key, v); } return v; };

// ---------------------------------------------------------------- people
const OUTFITS = { opus: 'suit', sonnet: 'shirt', haiku: 'hoodie', fable: 'cape' };
export function outfitOf(m) {
  const s = String(m || '').toLowerCase();
  for (const k of Object.keys(OUTFITS)) if (s.includes(k)) return OUTFITS[k];
  return 'turtle';
}
const looks = new Map();
export function lookOf(p) {
  const key = p.id + '|' + p.model + '|' + p.role + '|' + p.kind;
  let L = looks.get(key);
  if (L) return L;
  const h = hash(String(p.id));
  L = {
    key, skin: SKIN[h % 5], hair: HAIR[(h >>> 3) % 7], st: (h >>> 6) % 3, top: TOPS[(h >>> 9) % 6],
    glasses: (h >>> 13) % 5 === 0, phones: (h >>> 16) % 6 === 0, outfit: outfitOf(p.model), role: p.role, ceo: p.kind === 'ceo',
  };
  if (L.outfit === 'suit') L.top = '#434a73';
  if (L.outfit === 'turtle') L.top = ['#5b5a78', '#7b5a64', '#566f66'][h % 3];
  if (looks.size > 3000) looks.clear();
  looks.set(key, L);
  return L;
}

function paintPerson(L, o) {
  const back = o.dir === 'up', side = o.dir === 'side', step = o.step | 0;
  const t = L.top, s = L.skin, h = L.hair, st = L.st;
  const t2 = shade(t, -0.18), h2 = shade(h, -0.25), s2 = shade(s, -0.14), leg = '#4a4668', cape = '#b8405a';
  if (o.flip) { c.translate(16, 0); c.scale(-1, 1); }
  if (!o.seat) {
    if (side) { const a = step === 1 ? 1 : step === 3 ? -1 : 0; r(5 + a, 20, 3, a > 0 ? 3 : 4, leg); r(8 - a, 20, 3, a < 0 ? 3 : 4, leg); }
    else { r(4, 20, 3, step === 1 ? 3 : 4, leg); r(9, 20, 3, step === 3 ? 3 : 4, leg); }
  }
  if (side) {
    if (L.outfit === 'cape') r(2, 14, 5, 8, cape);
    r(4, 14, 8, 7, t); r(4, 19, 8, 2, t2);
    const a = step === 1 ? 1 : step === 3 ? -1 : 0;
    if (o.wave) { r(8, 6, 2, 9, t2); r(8, 4, 3, 3, s); } else { r(6 + a, 15, 3, 5, t2); r(6 + a, 19, 3, 2, s); }
    if (L.outfit === 'suit') r(10, 14, 1, 5, '#d9534a');
    r(4, 3, 10, 10, s); r(5, 2, 8, 12, s); r(11, 12, 3, 1, s2);
    r(2, 1, 10, 5, h); r(2, 3, 5, 9, h); r(3, 11, 4, 2, h2);
    if (st === 1) r(2, 5, 5, 10, h2);
    if (o.sleep) r(10, 9, 3, 1, '#3a2638'); else { r(10, 8, 2, 3, '#3a2638'); r(11, 8, 1, 1, '#fff'); }
    r(14, 9, 1, 2, s2); r(11, 11, 2, 1, o.mouth ? '#8a3a3a' : '#b25a55');
    if (L.glasses) r(10, 7, 4, 1, OUT);
    if (L.phones) { r(5, 5, 4, 5, '#e2574c'); r(4, 0, 8, 1, '#4b4770'); }
  } else {
    if (L.outfit === 'cape') { if (back) { r(1, 13, 14, 9, cape); r(1, 20, 14, 2, shade(cape, -0.2)); } else r(1, 14, 14, 8, shade(cape, -0.1)); }
    r(3, 14, 10, 7, t); r(3, 19, 10, 2, t2);
    const up = o.wave;
    r(2, 15, 2, 5, t2); if (up) { r(13, 6, 2, 9, t2); r(13, 4, 3, 3, s); } else r(12, 15, 2, 5, t2);
    const ty = o.type ? 20 : 19;
    r(2, ty, 2, 2, s); if (!up) r(12, ty, 2, 2, s);
    if (back) {
      if (L.outfit === 'hoodie') { r(4, 13, 8, 5, shade(t, 0.15)); r(5, 17, 6, 1, t2); }
    } else {
      if (L.outfit === 'suit') { r(6, 14, 4, 3, '#fff'); r(7, 14, 2, 5, '#d9534a'); }
      else if (L.outfit === 'hoodie') { r(3, 13, 10, 2, shade(t, 0.25)); r(6, 15, 1, 3, '#fff'); r(9, 15, 1, 3, '#fff'); r(5, 18, 6, 2, shade(t, -0.15)); }
      else if (L.outfit === 'cape') { r(6, 13, 4, 2, cape); r(7, 13, 2, 1, '#ffc93c'); }
      else if (L.outfit === 'turtle') r(4, 13, 8, 2, shade(t, -0.3));
      else { r(6, 14, 1, 3, '#fff'); r(9, 14, 1, 3, '#fff'); }
    }
    if (st === 1 && !back) r(1, 5, 14, 10, h2);
    r(2, 3, 12, 10, s); r(3, 2, 10, 12, s); r(2, 11, 12, 1, s2);
    if (back) {
      r(2, 1, 12, 11, h); r(1, 3, 14, 7, h); r(3, 11, 10, 2, h2); r(4, 3, 5, 1, shade(h, 0.22));
      if (st === 2) r(5, 0, 6, 2, h); if (st === 1) r(3, 11, 10, 5, h);
    } else {
      r(2, 1, 12, 4, h); r(1, 3, 3, 5, h); r(12, 3, 3, 5, h); r(4, 5, 4, 1, h); r(4, 2, 5, 1, shade(h, 0.25));
      if (st === 2) r(5, 0, 6, 2, h);
      if (o.sleep) { r(4, 10, 3, 1, '#3a2638'); r(9, 10, 3, 1, '#3a2638'); }
      else { r(4, 8, 2, 3, '#3a2638'); r(10, 8, 2, 3, '#3a2638'); r(4, 8, 1, 1, '#fff'); r(10, 8, 1, 1, '#fff'); }
      r(3, 11, 2, 1, '#f39a8c'); r(11, 11, 2, 1, '#f39a8c');
      if (o.mouth) r(7, 11, 2, 2, '#8a3a3a'); else r(7, 11, 2, 1, '#b25a55');
      if (L.glasses) { r(3, 7, 4, 1, OUT); r(9, 7, 4, 1, OUT); }
    }
    if (L.phones) { r(1, 0, 14, 1, '#4b4770'); r(0, 5, 2, 5, '#e2574c'); r(14, 5, 2, 5, '#e2574c'); }
  }
  if (L.role === 'builder') { r(3, 0, 10, 3, '#ffc93c'); r(2, 2, 12, 1, '#e0a53c'); }
  if (L.ceo) { r(4, 0, 8, 2, '#ffc93c'); r(4, -1, 1, 1, '#ffc93c'); r(7, -1, 2, 1, '#ffc93c'); r(11, -1, 1, 1, '#ffc93c'); }
  if (o.cup) { r(11, 16, 4, 4, '#fff'); r(12, 17, 2, 1, '#7a4a30'); r(14, 17, 1, 2, '#fff'); }
  if (o.paper) { r(11, 14, 5, 6, '#fff'); r(12, 16, 3, 1, '#9bd0ff'); r(12, 18, 2, 1, '#9bd0ff'); }
}

// o: dir 'down' | 'up' | 'side', step 0..3, seat (no legs), wave, mouth, cup, paper, sleep, type, flip. 16 x 24 art pixels.
export function charSprite(L, o) {
  const key = `${L.key}|${o.dir}|${o.step | 0}|${o.seat ? 1 : 0}|${o.wave ? 1 : 0}|${o.mouth ? 1 : 0}|${o.cup ? 1 : 0}|${o.paper ? 1 : 0}|${o.sleep ? 1 : 0}|${o.type ? 1 : 0}|${o.flip ? 1 : 0}`;
  let s = memo.get(key);
  if (s) return s;
  if (memo.size > 6000) memo.clear();
  s = spr(16, 24, () => paintPerson(L, o));
  memo.set(key, s);
  return s;
}

export function drawPortrait(ctx, person, size) {
  const L = lookOf(person), s = charSprite(L, { dir: 'down', seat: true });
  ctx.imageSmoothingEnabled = false;
  const bg = ['#f3dfc0', '#e9d4f0', '#d5ecf2', '#f6d8d0', '#dcefd2'][hash(String(person.id)) % 5];
  ctx.fillStyle = bg; ctx.fillRect(0, 0, size, size);
  const k = Math.max(1, Math.floor(size / 20)), w = 18 * k, h = 22 * k;
  ctx.drawImage(s, 0, 0, 18, 22, Math.round((size - w) / 2), Math.round(size - h), w, h);
}

// ---------------------------------------------------------------- desk things
export function itemSprite(role) {
  return once('item|' + role, () => plain(8, 8, () => {
    switch (role) {
      case 'reviewer': r(1, 0, 4, 1, OUT); r(0, 1, 1, 3, OUT); r(5, 1, 1, 3, OUT); r(1, 4, 4, 1, OUT); r(1, 1, 4, 3, '#bfe6ff'); r(5, 5, 1, 1, OUT); r(6, 6, 2, 2, '#9a5c3f'); break;
      case 'tester': r(2, 0, 4, 1, '#fff'); r(2, 1, 1, 5, '#dff3ff'); r(5, 1, 1, 5, '#dff3ff'); r(3, 3, 2, 3, '#6be58a'); r(2, 6, 4, 1, '#dff3ff'); break;
      case 'builder': r(0, 0, 3, 1, '#b9b2c4'); r(0, 1, 1, 2, '#b9b2c4'); r(2, 2, 2, 2, '#b9b2c4'); r(3, 3, 2, 2, '#d9d2e0'); r(5, 5, 2, 2, '#9a93a8'); r(6, 6, 2, 2, '#e2574c'); break;
      case 'frontend': r(1, 1, 6, 5, '#e8c99d'); r(2, 0, 4, 1, '#e8c99d'); r(2, 2, 1, 1, '#e2574c'); r(4, 2, 1, 1, '#4f7fc0'); r(3, 4, 1, 1, '#7bb86f'); r(5, 4, 1, 1, '#ffc93c'); r(5, 5, 1, 1, '#7a5440'); break;
      case 'backend': r(1, 0, 6, 7, '#4b4770'); r(2, 1, 4, 1, '#6f6a9c'); r(2, 3, 4, 1, '#6f6a9c'); r(5, 5, 1, 1, '#8ff0b5'); r(2, 5, 1, 1, '#ffd479'); break;
      case 'migration': r(1, 1, 6, 6, '#7488dc'); r(1, 0, 6, 2, '#9bb0f0'); r(1, 3, 6, 1, '#5368bd'); r(1, 5, 6, 1, '#5368bd'); break;
      case 'explorer': r(0, 1, 8, 6, '#f4e6d4'); r(3, 1, 1, 6, '#d7c3a0'); r(5, 1, 1, 6, '#d7c3a0'); r(5, 3, 2, 1, '#e2574c'); r(6, 2, 1, 3, '#e2574c'); break;
      case 'checker': r(1, 0, 6, 8, '#9a5c3f'); r(2, 2, 4, 5, '#fff'); r(3, 3, 2, 1, '#9bd0ff'); r(3, 5, 2, 1, '#9bd0ff'); r(3, 0, 2, 1, '#b9b2c4'); break;
      case 'writer': r(5, 0, 2, 2, '#e2574c'); r(4, 2, 2, 2, '#4a2f3d'); r(3, 4, 2, 2, '#4a2f3d'); r(2, 6, 1, 1, '#ffc93c'); r(1, 7, 1, 1, '#4a2f3d'); break;
      case 'helper': r(0, 2, 8, 5, '#e2574c'); r(0, 4, 8, 1, '#a8342f'); r(2, 0, 4, 1, '#b9b2c4'); r(2, 1, 1, 1, '#b9b2c4'); r(5, 1, 1, 1, '#b9b2c4'); r(3, 4, 2, 2, '#ffc93c'); break;
      default: r(1, 2, 5, 5, '#fff'); r(6, 3, 1, 3, '#fff'); r(2, 2, 3, 1, '#7a4a30'); break;
    }
  }));
}

export const deskSprite = (b) => once('desk' + b, () => spr(28, 16, () => {
  r(0, 0, 28, 9, '#c98554'); r(0, 0, 28, 1, '#e3a873'); r(1, 2, 10, 1, '#d7945f'); r(15, 6, 9, 1, '#d7945f'); r(0, 9, 28, 2, '#9a5c3f');
  if (b) { r(1, 11, 3, 5, '#834c36'); r(24, 11, 3, 5, '#834c36'); } else r(0, 11, 28, 5, '#834c36');
}));
// b = 1: the screen faces us (a person sits behind it); b = 0: we see the back of the monitor
export const monitorSprite = (b) => once('mon' + b, () => b
  ? spr(16, 12, () => { r(0, 0, 16, 10, '#f4efe6'); r(1, 1, 14, 8, '#2e3558'); r(6, 10, 4, 2, '#b9b2c4'); })
  : spr(16, 11, () => { r(0, 0, 16, 9, '#ece5dc'); r(0, 7, 16, 2, '#cfc5c4'); r(6, 9, 4, 2, '#b9b2c4'); }));
export const keyboardSprite = () => once('kbd', () => spr(10, 2, () => r(0, 0, 10, 2, '#fff')));
export const chairSprite = (col) => once('chair' + col, () => spr(14, 16, () => {
  r(1, 0, 12, 10, col); r(2, 1, 10, 7, shade(col, 0.18)); r(1, 9, 12, 3, shade(col, -0.2)); r(6, 12, 2, 2, '#6b5a6e'); r(3, 14, 8, 1, '#6b5a6e');
}));
export const bushSprite = (k) => once('bush' + k, () => spr(18, 28, () => {
  const g = ['#3f8a56', '#58ab68', '#86cc82'];
  if (k) {
    [[3, 4, 12, 13], [1, 7, 16, 8], [5, 2, 8, 16]].forEach((a) => r(...a, g[0]));
    [[4, 4, 9, 9], [2, 8, 12, 5]].forEach((a) => r(...a, g[1]));
    [[5, 5, 4, 3], [10, 9, 3, 2], [4, 10, 2, 2]].forEach((a) => r(...a, g[2]));
    r(8, 17, 2, 3, '#7a5440');
  } else {
    [[8, 1, 2, 18], [3, 4, 3, 8], [5, 10, 3, 5], [12, 3, 3, 9], [10, 11, 3, 4], [1, 9, 3, 5], [14, 10, 3, 4], [5, 1, 3, 6], [10, 0, 3, 7]].forEach((a, i) => r(...a, g[i % 2]));
    [[4, 5, 1, 5], [13, 4, 1, 6], [6, 2, 1, 4], [11, 1, 1, 4]].forEach((a) => r(...a, g[2]));
  }
  const p = k ? '#d9694f' : '#f4e6d4';
  r(3, 19, 12, 3, shade(p, 0.15)); r(4, 22, 10, 5, p); r(11, 22, 3, 5, shade(p, -0.15));
}));

// the rug of a department: 'on' strong colour, 'soft' for a sleeping or closing one, 'free' for an unused slot
export function rugSprite(w, h, col, mode) {
  return once(`rug${w}x${h}${col}${mode}`, () => {
    const f = mode === 'on' ? col : mode === 'soft' ? shade(col, 0.32) : shade(col, 0.62);
    const edge = mode === 'free' ? shade(f, -0.12) : shade(f, -0.25);
    return plain(w, h + 2, () => {
      c.translate(0, 1);
      r(0, 0, w, h, edge); r(1, 1, w - 2, h - 2, f); r(3, 3, w - 6, h - 6, shade(f, 0.55)); r(5, 5, w - 10, h - 10, shade(f, 0.28));
      for (let i = 8; i < w - 8; i += 8) for (let j = 9; j < h - 8; j += 8) r(i + (((j / 8) | 0) % 2) * 4, j, 1, 1, shade(f, 0.6));
      for (let i = 1; i < w; i += 3) { r(i, -1, 1, 1, shade(f, 0.4)); r(i, h, 1, 1, shade(f, 0.4)); }
    });
  });
}

// furniture of the corners
export const sofaSprite = () => once('sofa', () => spr(54, 26, () => {
  r(0, 0, 54, 14, '#5f74c9'); r(2, 2, 24, 10, '#7488dc'); r(28, 2, 24, 10, '#7488dc'); r(5, 14, 44, 7, '#8598e8');
  r(0, 8, 6, 16, '#5368bd'); r(48, 8, 6, 16, '#5368bd'); r(6, 21, 42, 3, '#4a5dad');
}));
export const coffeeTableSprite = () => once('ctable', () => spr(26, 12, () => {
  r(1, 0, 24, 6, '#d7945f'); r(1, 0, 24, 1, '#eab583'); r(1, 6, 24, 2, '#9a5c3f'); r(3, 8, 2, 4, '#834c36'); r(21, 8, 2, 4, '#834c36');
  r(8, 1, 4, 3, '#fff'); r(15, 1, 6, 3, '#7bb86f');
}));
export const counterSprite = () => once('counter', () => spr(36, 42, () => {
  r(0, 14, 36, 9, '#d7945f'); r(0, 14, 36, 1, '#eab583'); r(0, 23, 36, 19, '#f4e6d4'); r(3, 26, 13, 13, '#e4caa4'); r(19, 26, 13, 13, '#e4caa4');
  r(3, 0, 15, 18, '#4b4770'); r(5, 2, 11, 5, '#6f6a9c'); r(7, 9, 7, 6, '#2b2745'); r(9, 12, 3, 3, '#fff'); r(15, 3, 2, 2, '#e2574c');
  r(22, 11, 4, 5, '#ee7f7f'); r(28, 11, 4, 5, '#f0b54b');
}));
export const tableSprite = () => once('table', () => spr(70, 24, () => {
  r(4, 0, 62, 15, '#d7945f'); r(0, 3, 70, 9, '#d7945f'); r(4, 0, 62, 1, '#eab583'); r(0, 12, 70, 4, '#9a5c3f'); r(4, 15, 62, 3, '#9a5c3f');
  r(31, 18, 8, 6, '#834c36'); r(12, 4, 8, 6, '#fff'); r(30, 3, 10, 6, '#fff7d8'); r(50, 5, 8, 5, '#fff'); r(23, 6, 3, 3, '#ee7f7f'); r(45, 4, 3, 3, '#7bb86f');
}));
export const ceoDeskSprite = () => once('ceodesk', () => spr(58, 22, () => {
  r(0, 0, 58, 11, '#a85f43'); r(0, 0, 58, 1, '#d08a62'); r(0, 11, 58, 11, '#7d4234'); r(3, 13, 16, 7, '#8f4e3c'); r(39, 13, 16, 7, '#8f4e3c'); r(27, 13, 4, 4, '#ffc93c');
}));
export const ceoMonitorSprite = () => once('ceomon', () => spr(18, 12, () => { r(0, 0, 18, 10, '#ece5dc'); r(8, 4, 2, 2, '#ffc93c'); r(7, 10, 4, 2, '#b9b2c4'); }));
export const throneSprite = () => once('throne', () => spr(20, 24, () => { r(0, 0, 20, 22, '#8a4fc4'); r(2, 2, 16, 16, '#a56bdc'); }));
export const trophySprite = () => once('trophy', () => spr(6, 7, () => { r(0, 0, 6, 3, '#ffc93c'); r(2, 3, 2, 2, '#e0a53c'); r(1, 5, 4, 2, '#8a5646'); }));
export const beaconSprite = (on) => once('beacon' + on, () => spr(6, 5, () => { r(1, 0, 4, 3, on ? '#e2574c' : '#a89aa8'); r(0, 3, 6, 2, '#6b5a6e'); if (on) r(2, 0, 1, 1, '#ffd0c8'); }));

// ---------------------------------------------------------------- the room shell
export const WALL_H = 58;
export function floorTile() {
  return once('floor', () => plain(120, 28, () => {
    const R = rng(11);
    for (let y = 0; y < 28; y += 7) {
      let x = -(R() * 30 | 0);
      while (x < 120) {
        const l = 26 + (R() * 22 | 0);
        r(x, y, l, 7, ['#dba56f', '#d59d67', '#e0ad78', '#d8a16b'][R() * 4 | 0]); r(x, y + 6, l, 1, '#c48a58'); r(x + l - 1, y, 1, 7, '#c48a58');
        if (R() < 0.3) r(x + 5 + R() * 10, y + 3, 6, 1, '#cb935f');
        x += l;
      }
    }
  }));
}
export function wallTile() {
  return once('wall', () => plain(56, WALL_H + 1, () => {
    r(0, 0, 56, WALL_H, '#7fb0a6');
    for (let x = 0; x < 56; x += 8) r(x, 0, 3, WALL_H, '#86b8ad');
    r(0, 0, 56, 4, '#5b8780'); r(0, 42, 56, 14, '#f3dfc0');
    for (let x = 3; x < 56; x += 14) { r(x, 45, 10, 8, '#e4caa4'); r(x + 1, 46, 9, 7, '#ecd5b1'); }
    r(0, 41, 56, 1, '#b98a63'); r(0, 56, 56, 3, '#8a5646');
  }));
}
export function paintOn(g, f) { const s = c; c = g; f(); c = s; }
export function paintWindow(x) {
  r(x - 2, 5, 54, 36, '#8a5646'); r(x, 7, 50, 32, '#ffcf8a'); r(x, 7, 50, 9, '#f7a77b'); r(x, 14, 50, 5, '#fbb981');
  r(x + 33, 15, 8, 8, '#fff1c0'); r(x + 32, 16, 10, 6, '#fff1c0'); r(x + 4, 18, 14, 2, '#ffe7bd'); r(x + 8, 16, 8, 2, '#ffe7bd');
  [[0, 9, 11], [8, 7, 16], [16, 10, 9], [27, 6, 13], [34, 9, 8], [43, 7, 15]].forEach(([a, w, h]) => {
    r(x + a, 39 - h, w, h, '#a0648a');
    for (let i = 0; i < h - 3; i += 4) r(x + a + 2 + (i % 3), 39 - h + 2 + i, 2, 2, '#ffd98a');
  });
  r(x + 24, 7, 2, 32, '#8a5646'); r(x, 22, 50, 1, '#8a5646'); r(x - 4, 40, 58, 3, '#a86b50'); r(x - 4, 40, 58, 1, '#c98d68');
}
export function paintWallDeco(x, i) {
  if (i % 2) { r(x + 1, 12, 13, 15, '#8a5646'); r(x + 2, 13, 11, 13, ['#f6c15c', '#f58d8d'][i >> 1] || '#f6c15c'); r(x + 4, 20, 7, 4, '#7bb86f'); r(x + 6, 15, 4, 4, '#fff'); }
  else {
    r(x + 3, 10, 9, 10, '#fff3c8'); r(x + 5, 8, 5, 3, '#c98d63');
    c.fillStyle = 'rgba(255,236,160,.35)'; c.beginPath(); c.arc(x + 7, 16, 14, 0, 7); c.fill();
  }
}
export function paintDoor(x) {
  r(x - 1, 13, 19, 46, '#8a5646'); r(x, 14, 17, 45, '#c98554'); r(x + 1, 15, 15, 43, '#d7945f');
  r(x + 3, 18, 11, 14, '#ffcf8a'); r(x + 3, 18, 11, 4, '#f7a77b'); r(x + 8, 18, 1, 14, '#8a5646'); r(x + 3, 25, 11, 1, '#8a5646');
  r(x + 3, 36, 11, 18, '#c98554'); r(x + 12, 44, 2, 3, '#ffc93c');
  r(x - 4, 58, 25, 4, '#c9785f'); r(x - 3, 59, 23, 2, '#f1d9b3');
}
export function paintRunner(x, y, w, h) {
  r(x, y, w, h, '#c9785f'); r(x + 1, y + 1, w - 2, h - 2, '#f1d9b3'); r(x + 3, y + 3, w - 6, h - 6, '#e8c99d');
  for (let i = x + 6; i < x + w - 6; i += 6) for (let j = y + 6; j < y + h - 5; j += 6) if (((i + j) / 6) & 1) r(i, j, 2, 2, '#f3dcb8');
}
// window light shafts, painted once; world.js lays them over the office with soft-light
export function shaftsOverlay(W) {
  return once('shafts' + W, () => {
    const o = cv(W, 150), g = o.getContext('2d');
    g.fillStyle = 'rgba(255,240,170,.55)';
    [14, 95, 176, 257, 338, 419].forEach((x) => { g.beginPath(); g.moveTo(x, WALL_H); g.lineTo(x + 50, WALL_H); g.lineTo(x + 78, 150); g.lineTo(x + 18, 150); g.fill(); });
    return o;
  });
}
