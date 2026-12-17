// app.js: the page. It loads a day (live or replay), keeps the clock, feeds the office
// drawing (world.js) with scenes and events, and builds the panels and the timeline.
// All text from the data goes in with textContent, never innerHTML.

import { createWorld } from './world.js';
import { drawPortrait, itemSprite } from './sprites.js';
import {
  stateAt, eventsBetween, indexDay, applyPatch, nameOf, actorInfo, lastSteps, roomLabel, prsAt, dayStats,
  stepsPerHour, activityCurve, marks, firstActivity, fmtDuration, fmtClock, fmtCount,
} from './state.js';
import { buildPaper } from './paper.js';
import { demoInfo, demoDay } from './demo.js';

const $ = (id) => document.getElementById(id);
const UPDATE_MS = 200; // how often the scene is rebuilt
const JUMP_MS = 90000; // a bigger step than this is a jump, not playing
const MIN = 60000;

// ---------- words ----------

const ROLE_WORDS = {
  builder: ['Builder', 'Builds new things and changes the code.'],
  frontend: ['Front-end builder', 'Works on what people see on the screen.'],
  backend: ['Back-end builder', 'Works on the parts behind the screen.'],
  migration: ['Data mover', 'Moves and reshapes stored data with care.'],
  tester: ['Tester', 'Runs tests to make sure things work.'],
  reviewer: ['Reviewer', 'Reads finished work and looks for mistakes.'],
  explorer: ['Explorer', 'Looks around and finds where things are.'],
  checker: ['Checker', 'Runs the last checks before work is accepted.'],
  writer: ['Writer', 'Writes notes, guides and help pages.'],
  helper: ['Helper', 'Does odd jobs for the team.'],
  manager: ['Team lead', 'Runs a department and hands out tasks.'],
  ceo: ['Head of the office', 'Sits in the front office and takes the big questions.'],
};
const roleWord = (r) => (ROLE_WORDS[r] ? ROLE_WORDS[r][0] : 'Helper');
const KIND_WORDS = { say: 'Saying', think: 'Thinking', run: 'Running a command', edit: 'Editing a file', tool: 'Using a tool', web: 'Looking something up', ask: 'Asking a question', err: 'Hit an error', owner: 'Reading your message' };
const MOOD_WORDS = { sweat: 'Stressed', sleep: 'Sleepy', coffee: 'Waiting for tests' };
const STATE_WORDS = { working: 'Working', waiting: 'Waiting for your answer', idle: 'Resting between runs', closing: 'Wrapping up' };
const END_WORDS = { completed: 'Finished', failed: 'Stopped with a problem', cancelled: 'Cancelled', interrupted: 'Interrupted' };

function modelWords(raw) {
  if (!raw) return 'Unknown model';
  const s = String(raw);
  let m = /(opus|sonnet|haiku)[-_ ]?(\d+)?(?:[-_.](\d+))?/i.exec(s);
  if (m) return 'Claude ' + m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() + (m[2] ? ' ' + m[2] + (m[3] ? '.' + m[3] : '') : '');
  m = /claude[-_](\d+)(?:[-_](\d+))?[-_](opus|sonnet|haiku)/i.exec(s);
  if (m) return 'Claude ' + m[3][0].toUpperCase() + m[3].slice(1).toLowerCase() + ' ' + m[1] + (m[2] ? '.' + m[2] : '');
  m = /gpt[-_ ]?([\w.]+)/i.exec(s);
  if (m) return 'GPT ' + m[1];
  return s.replace(/[-_]+/g, ' ');
}

// ---------- tiny DOM helper ----------

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null) e.append(k);
  return e;
}

const app = {
  demo: false, info: null, company: 'Agent Office', today: null, liveDay: null, day: null,
  live: false, t: 0, playing: false, speed: 1, skew: 0,
  scene: null, lastT: 0, lastUpdate: 0, world: null,
  panel: null, detail: null, opener: null, sig: '', panelAt: 0, pending: [],
  pastDays: new Map(), connLost: false, flashText: '', curveAt: 0,
};

const dayLabel = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};
const maxT = (day) => Math.min(day.to, day.now ?? day.to);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const nowT = () => clamp(Date.now() + app.skew, app.day.from, maxT(app.day));

// ---------- friendly page ----------

function friendly(title, text) {
  document.body.dataset.state = 'friendly';
  $('friendly-title').textContent = title;
  $('friendly-text').textContent = text;
  $('friendly').hidden = false;
  $('empty').hidden = true;
  document.title = 'Agent Office';
}

// ---------- clock and scene ----------

function showDay(day, { live = false, t, play = false } = {}) {
  app.day = day;
  app.live = live;
  app.playing = play;
  document.body.dataset.state = 'ready';
  $('friendly').hidden = true;
  $('date').textContent = dayLabel(day.day);
  $('scrub').max = String(Math.round((day.to - day.from) / 1000));
  ensureDayOption(day.day);
  $('day-pick').value = day.day;
  drawTimeline();
  setTime(live ? nowT() : t ?? firstActivity(day), { seek: true });
  syncControls();
}

function setTime(t, opts = {}) {
  const day = app.day;
  if (!day) return;
  t = clamp(t, day.from, maxT(day));
  const prevT = app.lastT;
  app.t = t;
  const now = performance.now();
  if (!opts.seek && now - app.lastUpdate < UPDATE_MS) return;
  app.lastUpdate = now;
  const scene = stateAt(day, t, app.live);
  app.scene = scene;
  const world = app.world;
  const jump = opts.seek || t < prevT || t - prevT > JUMP_MS;
  world.update(scene);
  if (jump) world.seek();
  else {
    for (const ev of eventsBetween(day, prevT, t)) {
      world.play(ev);
      if (app.live || app.speed <= 20) toastFor(ev);
    }
  }
  app.lastT = t;
  syncTime();
  refreshPanel(false);
}

function syncTime() {
  const day = app.day;
  $('clock').textContent = fmtClock(app.t, true);
  const sec = Math.round((app.t - day.from) / 1000);
  $('scrub').value = String(sec);
  $('scrub').setAttribute('aria-valuetext', fmtClock(app.t));
  $('played').style.width = ((app.t - day.from) / (day.to - day.from)) * 100 + '%';
  const sc = app.scene;
  const waiting = !!sc && sc.rooms.some((r) => r.hand);
  document.title = (waiting ? '(!) ' : '') + 'Agent Office' + (app.company && app.company !== 'Agent Office' ? ' - ' + app.company : '');
  $('empty').hidden = !!sc && sc.rooms.length > 0;
  if (!$('empty').hidden) $('empty').textContent = 'Nobody is at work right now. The office fills up as soon as someone starts a task.';
}

function syncControls() {
  const playing = app.live || app.playing;
  $('mode').textContent = app.live ? 'LIVE' : 'REPLAY';
  $('mode').classList.toggle('is-live', app.live);
  $('live-btn').setAttribute('aria-pressed', String(app.live));
  $('live-btn').disabled = app.demo || !app.liveDay;
  $('live-btn').title = app.demo ? 'Not available in the demo' : '';
  $('play-btn').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('ico-play').style.display = playing ? 'none' : '';
  $('ico-pause').style.display = playing ? '' : 'none';
  for (const b of document.querySelectorAll('[data-speed]')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === app.speed));
}

function goLive() {
  if (!app.liveDay) return;
  if (app.day !== app.liveDay) showDay(app.liveDay, { live: true });
  else {
    app.live = true;
    app.playing = false;
    setTime(nowT(), { seek: true });
    syncControls();
  }
}

function togglePlay() {
  if (!app.day) return;
  if (app.live) {
    app.live = false;
    app.playing = false;
  } else {
    app.playing = !app.playing;
    if (app.playing && app.t >= maxT(app.day) - 1000) {
      if (app.day === app.liveDay) return goLive();
      setTime(firstActivity(app.day), { seek: true });
    }
  }
  syncControls();
}

function jumpTo(t) {
  app.live = false;
  setTime(t, { seek: true });
  syncControls();
}

let lastFrame = performance.now();
function tick(ms) {
  const dt = Math.min(250, ms - lastFrame);
  lastFrame = ms;
  if (app.day) {
    if (app.live) setTime(nowT());
    else if (app.playing) {
      const end = maxT(app.day);
      const next = app.t + dt * app.speed;
      if (next >= end) {
        if (app.day === app.liveDay) goLive();
        else {
          app.playing = false;
          setTime(end);
          syncControls();
        }
      } else setTime(next);
    }
    app.world.frame(ms, app.live ? 1 : app.playing ? app.speed : 0);
  }
  requestAnimationFrame(tick);
}

// ---------- loading days ----------

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(url + ' ' + res.status);
  return res.json();
}

function ensureDayOption(key) {
  const pick = $('day-pick');
  if ([...pick.options].some((o) => o.value === key)) return;
  const opt = el('option', { value: key, text: dayLabel(key) + (key === app.today && !app.demo ? ' (today)' : '') });
  const after = [...pick.options].find((o) => o.value < key);
  pick.insertBefore(opt, after || null);
}

async function selectDay(key) {
  if (app.demo || key === app.day?.day) return;
  if (key === app.today && app.liveDay) return goLive();
  flash('Loading the day...');
  try {
    let day = app.pastDays.get(key);
    if (!day) {
      day = await getJson('/api/day?d=' + encodeURIComponent(key));
      indexDay(day);
      app.pastDays.set(key, day);
    }
    flash('');
    showDay(day, { live: false, t: Math.max(day.from, firstActivity(day) - 2 * MIN) });
  } catch {
    flash('Could not load that day. Please try again.');
    $('day-pick').value = app.day.day;
  }
}

function flash(text) {
  app.flashText = text;
  syncNotice();
  if (text && !text.endsWith('...')) setTimeout(() => app.flashText === text && flash(''), 5000);
}

function syncNotice() {
  const text = app.connLost ? 'Connection lost, trying again' : app.flashText;
  $('notice').hidden = !text;
  $('notice').textContent = text;
}

function openLive() {
  const es = new EventSource('/api/live');
  const parse = (e) => {
    try {
      return JSON.parse(e.data);
    } catch {
      return null;
    }
  };
  const sync = (now) => now != null && (app.skew = now - Date.now());
  es.onopen = () => {
    app.connLost = false;
    syncNotice();
  };
  es.onerror = () => {
    app.connLost = true;
    syncNotice();
    if (es.readyState === EventSource.CLOSED) setTimeout(openLive, 3000);
  };
  es.addEventListener('day', (e) => {
    const day = parse(e);
    if (!day) return;
    indexDay(day);
    sync(day.now);
    const first = !app.liveDay;
    app.liveDay = day;
    app.today = day.day;
    ensureDayOption(day.day);
    if (first && !app.day) showDay(day, { live: true });
    else if (app.live) showDay(day, { live: true });
    else if (app.day?.day === day.day) showDay(day, { live: false, t: app.t, play: app.playing });
    else syncControls();
  });
  es.addEventListener('patch', (e) => {
    const patch = parse(e);
    if (!patch || !app.liveDay) return;
    applyPatch(app.liveDay, patch);
    sync(patch.now);
    if (app.day === app.liveDay && performance.now() - app.curveAt > 10000) drawTimeline();
  });
  es.addEventListener('ping', (e) => sync(parse(e)?.now));
  app.es = es;
  return es;
}

// ---------- timeline drawing ----------

function drawTimeline() {
  const day = app.day;
  const canvas = $('curve');
  const box = canvas.getBoundingClientRect();
  if (!day || !box.width) return;
  app.curveAt = performance.now();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(box.width * dpr);
  canvas.height = Math.round(box.height * dpr);
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const W = box.width;
  const H = box.height;
  const bins = activityCurve(day, 96);
  const top = Math.max(1, ...bins);
  g.fillStyle = css.getPropertyValue('--curve').trim();
  bins.forEach((v, i) => {
    const h = Math.round((v / top) * (H - 6));
    g.fillRect((i * W) / bins.length, H - h, W / bins.length + 0.5, h);
  });
  const x = (t) => ((t - day.from) / (day.to - day.from)) * W;
  const look = { merged: ['--good', 2, 11], ask: ['--warn', 15, 9], fail: ['--bad', H - 8, 6] };
  for (const m of marks(day)) {
    const [c, y, h] = look[m.type];
    g.fillStyle = css.getPropertyValue(c).trim();
    g.fillRect(Math.round(x(m.t)) - 1, y, 3, h);
  }
}

// ---------- panels ----------

function portrait(person, size = 44) {
  const px = Math.round(size * Math.min(2, window.devicePixelRatio || 1));
  const c = el('canvas', { class: size > 44 ? 'portrait big' : 'portrait', width: px, height: px, 'aria-hidden': 'true' });
  app.pending.push([c, (g) => drawPortrait(g, person, px)]);
  return c;
}

// The little item a role keeps on its desk (same picture as in the office).
function deskItem(role) {
  const c = el('canvas', { class: 'portrait', width: 32, height: 32, 'aria-hidden': 'true' });
  app.pending.push([c, (g) => g.drawImage(itemSprite(role), 0, 0, 32, 32)]);
  return c;
}

function flushPortraits() {
  for (const [c, draw] of app.pending) {
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    try {
      draw(g);
    } catch {
      /* shortcut: a portrait that cannot be drawn leaves an empty frame, the name is still there */
    }
  }
  app.pending = [];
}

const personOf = (id) => app.scene?.people.find((p) => p.id === id);
const roomOf = (id) => app.scene?.rooms.find((r) => r.id === id);
const roomName = (id) => {
  const r = roomOf(id);
  return r ? r.name || r.title : roomLabel(actorInfo(app.day, id)?.room || {});
};

// A person object for portraits, also for people who already left the picture.
function personFor(id) {
  const p = personOf(id);
  if (p) return p;
  const info = actorInfo(app.day, id);
  if (!info) return { id, kind: 'employee', role: 'helper', mood: 'ok', name: nameOf(id) };
  const mgr = info.kind === 'dept';
  return { id, kind: mgr ? (info.row.kind === 'ceo' ? 'ceo' : 'manager') : 'employee', role: mgr ? 'manager' : info.row.role, mood: 'ok', hand: false, name: nameOf(id), model: info.row.model };
}

function doingOf(p) {
  if (p.leaving) return 'Finished, handing over the notes';
  if (p.hand) return 'Waiting for your answer';
  if (p.act) return (KIND_WORDS[p.act.kind] || 'Working') + ': ' + p.act.text;
  return p.kind === 'employee' ? 'Thinking it over' : 'Between steps';
}

function personRow(p) {
  const chip = p.hand ? ['Needs you', 'waiting'] : MOOD_WORDS[p.mood] ? [MOOD_WORDS[p.mood], ''] : null;
  return el('li', {},
    el('button', { type: 'button', class: 'row', 'data-key': p.id, onclick: () => openDetails(p.id, 'person', { focusWorld: true }) },
      portrait(p),
      el('span', {}, el('span', { class: 'who' }, p.name + ' ', el('small', { text: roleWord(p.role) })), el('span', { class: 'doing', text: doingOf(p) })),
      chip ? el('span', { class: 'chip ' + chip[1], text: chip[0] }) : null));
}

function buildPeople() {
  const sc = app.scene;
  if (!sc || !sc.rooms.length) return { title: 'People', nodes: [el('p', { class: 'muted', text: 'Nobody is at work right now. People show up here as soon as they start a task.' })] };
  const nodes = [el('p', { class: 'muted', text: 'Pick someone to see what they are doing and to find them in the office.' })];
  for (const r of sc.rooms) {
    const people = sc.people.filter((p) => p.room === r.id);
    nodes.push(el('section', { class: 'group' },
      el('h3', {}, el('span', { text: (r.kind === 'ceo' ? 'Front office' : r.name || r.title) + ' - ' + (STATE_WORDS[r.state] || '') }),
        el('button', { type: 'button', class: 'group-link', 'data-key': 'room:' + r.id, onclick: () => openDetails(r.id, 'dept', { focusWorld: true }), text: 'Department' })),
      el('ul', { class: 'rows' }, people.map(personRow)),
      r.more ? el('p', { class: 'muted', text: '+ ' + r.more + ' more helper' + (r.more === 1 ? '' : 's') + ' not shown at a desk' }) : null));
  }
  return { title: 'People', nodes };
}

function buildScore() {
  const { depts, totals } = dayStats(app.day, app.t);
  const nodes = [el('p', { class: 'muted', text: 'Teams, not people: this counts finished work, not who did it. Numbers run up to ' + fmtClock(app.t) + '.' })];
  if (!depts.length) return { title: 'Scoreboard', nodes: [...nodes, el('p', { text: 'No work has started yet.' })] };
  const rows = depts.slice().sort((a, b) => b.merged - a.merged || b.done - a.done || a.name.localeCompare(b.name));
  const top = Math.max(1, ...rows.map((d) => d.merged));
  nodes.push(el('table', { class: 'score' },
    el('caption', { text: dayLabel(app.day.day) }),
    el('thead', {}, el('tr', {}, ['Department', 'Merged', 'Tasks done', 'Tokens'].map((h) => el('th', { scope: 'col', text: h })))),
    el('tbody', {}, rows.map((d) => el('tr', {},
      el('th', { scope: 'row', text: d.kind === 'ceo' ? 'Front office' : d.name }),
      el('td', { class: 'merged' }, String(d.merged), el('span', { class: 'meter', 'aria-hidden': 'true' }, el('i', { style: 'width:' + (d.merged / top) * 100 + '%' }))),
      el('td', { text: String(d.done) }),
      el('td', { text: fmtCount(d.tokens) })))),
    el('tfoot', {}, el('tr', {}, el('th', { scope: 'row', text: 'All together' }), el('td', { text: String(totals.merged) }), el('td', { text: String(totals.done) }), el('td', { text: fmtCount(totals.tokens) })))));
  nodes.push(el('p', { class: 'muted', text: 'Merged means a pull request was accepted into the main code. ' + totals.helpers + ' helper' + (totals.helpers === 1 ? '' : 's') + ' joined in so far today.' }));
  return { title: 'Scoreboard', nodes };
}

function buildPaperPanel() {
  const day = app.day;
  const p = buildPaper(day, day === app.liveDay ? maxT(day) : day.to);
  return {
    title: 'Newspaper',
    nodes: [
      el('article', { class: 'paper' },
        el('header', { class: 'mast' }, el('h3', { text: p.title }), el('p', { text: p.date })),
        el('h4', { text: p.headline }),
        p.stories.map((s) => el('section', { class: 'story' }, el('h5', { text: s.head }), el('p', { text: s.text }))),
        el('dl', { class: 'numbers' }, p.numbers.map(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])),
        el('p', { class: 'weather', text: p.weather })),
      el('div', { class: 'paper-actions' }, el('button', { type: 'button', onclick: () => window.print(), text: 'Print this page' })),
    ],
  };
}

function legendItem(pic, name, text) {
  return el('li', {}, pic, el('div', {}, el('b', { text: name }), el('span', { text })));
}

function buildHelp() {
  const base = { kind: 'employee', mood: 'ok', hand: false, role: 'helper' };
  const who = (id, role, kind) => portrait({ ...base, id: 'legend-' + id, role, kind: kind || 'employee', model: 'claude-sonnet-4' });
  const outfit = (id, model, kind) => portrait({ ...base, id: 'legend-' + id, model, kind: kind || 'employee' });
  const roles = Object.entries(ROLE_WORDS).filter(([r]) => r !== 'manager' && r !== 'ceo').map(([role, [name, text]]) => legendItem(deskItem(role), name, text + ' Keeps this on the desk.'));
  return {
    title: 'Help',
    nodes: [
      el('p', { text: 'This is a live picture of the work done by AI helpers. Each room is one team. Nothing here can change the work, you can only look.' }),
      el('section', {}, el('h3', { text: 'Outfits: which model' }), el('ul', { class: 'legend' },
        legendItem(outfit('opus', 'claude-opus-4'), 'Grey suit and red tie', 'Works with the Opus model.'),
        legendItem(outfit('sonnet', 'claude-sonnet-4'), 'White collar and buttons', 'Works with the Sonnet model.'),
        legendItem(outfit('haiku', 'claude-haiku-4'), 'Scarf', 'Works with the small and quick Haiku model.'),
        legendItem(outfit('other', 'other-model'), 'Plain shirt', 'Works with another model.'),
        legendItem(outfit('ceo', 'claude-opus-4', 'ceo'), 'Gold badge', 'The head of the office, who sits in the front room.'),
        legendItem(who('builder', 'builder'), 'Yellow hard hat', 'Builders wear one.'))),
      el('section', {}, el('h3', { text: 'Desk items: which job' }), el('ul', { class: 'legend' }, roles)),
      el('section', {}, el('h3', { text: 'How people feel' }), el('ul', { class: 'keys' },
        el('li', { text: 'Hand up: needs an answer from you before it can go on. The tab title shows (!) while this happens.' }),
        el('li', { text: 'Stressed: three or more of the last eight steps went wrong.' }),
        el('li', { text: 'Sleepy: one step has taken over ten minutes, or the team lead has had nothing to do for five.' }),
        el('li', { text: 'Coffee break: waiting for a long test run or the queue to finish (over a minute and a half).' }))),
      el('section', {}, el('h3', { text: 'What happens in the rooms' }), el('ul', { class: 'keys' },
        el('li', { text: 'A team lead hands a paper to a new helper: a helper has started a task.' }),
        el('li', { text: 'A helper carries a paper back and leaves: the task is done.' }),
        el('li', { text: 'Confetti: a pull request was merged.' }),
        el('li', { text: 'A red lamp: a test run failed, for about a minute.' }),
        el('li', { text: 'A room closes ten minutes after its last activity.' }))),
      el('section', {}, el('h3', { text: 'The time bar' }), el('ul', { class: 'keys' },
        el('li', { text: 'Green marks: pull requests merged. Red marks: failed tests. Amber marks: questions waiting for you.' }),
        el('li', { text: 'The light hills show how busy the office was.' }),
        el('li', { text: 'Live follows the real time. Drag the bar, or pick a day, to watch a replay.' }))),
      el('section', {}, el('h3', { text: 'Keys' }), el('ul', { class: 'keys' },
        el('li', {}, el('kbd', { text: 'Space' }), ' play or pause'),
        el('li', {}, el('kbd', { text: 'Left' }), ' and ', el('kbd', { text: 'Right' }), ' one minute back or forward'),
        el('li', {}, el('kbd', { text: 'Esc' }), ' close the panel'),
        el('li', { text: 'Drag the picture to move, scroll to zoom.' }))),
    ],
  };
}

// Details of a person (manager or employee) or of a department.
function buildDetails() {
  const { id, mode } = app.detail;
  const day = app.day;
  const t = app.t;
  const info = actorInfo(day, id);
  if (!info || t < (info.row.start ?? 0) - 60 * MIN) return { title: 'Details', nodes: [el('p', { text: 'This person is not in the office at this time.' })] };
  const dept = info.room;
  const person = personFor(id);
  const room = roomOf(dept.id);
  const prs = prsAt(dept, t);
  const nodes = [];

  const link = (text, id2, m) => el('button', { type: 'button', 'data-key': (m === 'dept' ? 'room:' : '') + id2, text, onclick: () => openDetails(id2, m, { focusWorld: true }) });
  const prList = () => el('section', {}, el('h3', { text: 'Pull requests' }),
    prs.length
      ? el('ul', { class: 'prs' }, prs.map((p) => el('li', {},
        (p.url || '').startsWith('https://') ? el('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: '#' + p.number + ' ' + p.title }) : '#' + p.number + ' ' + p.title,
        ' - ' + { merged: 'merged', open: 'open', closed: 'closed' }[p.state])))
      : el('p', { class: 'muted', text: 'None yet.' }));

  if (mode === 'dept') {
    const mgr = personFor(dept.id);
    const helpers = (day.emps || []).filter((e) => e.dept === dept.id && e.start <= t);
    const hours = stepsPerHour(day, dept.id, t);
    const top = Math.max(1, ...hours);
    const stats = dayStats(day, t).depts.find((d) => d.id === dept.id);
    const busiest = hours.indexOf(Math.max(...hours));
    nodes.push(
      el('div', { class: 'who-head' }, portrait(mgr, 88), el('div', {}, el('h3', { text: dept.kind === 'ceo' ? 'Front office' : roomLabel(dept) }), el('span', { class: 'muted', text: STATE_WORDS[room?.state] || 'Not in the office right now' }))),
      el('dl', { class: 'facts' },
        el('dt', { text: 'Team lead' }), el('dd', {}, link(mgr.name, dept.id, 'person')),
        el('dt', { text: 'Task' }), el('dd', { text: dept.title || '-' }),
        el('dt', { text: 'Project' }), el('dd', { text: room?.project || dept.project || '-' }),
        el('dt', { text: 'Helpers today' }), el('dd', { text: String(helpers.length) }),
        el('dt', { text: 'Merged' }), el('dd', { text: String(stats?.merged ?? 0) }),
        el('dt', { text: 'Tokens' }), el('dd', { text: fmtCount(stats?.tokens ?? 0) })),
      prList(),
      el('section', {}, el('h3', { text: 'Steps per hour' }),
        el('div', { class: 'bars', role: 'img', 'aria-label': 'Steps per hour of the day. Busiest hour: ' + String(busiest).padStart(2, '0') + ':00 with ' + hours[busiest] + ' steps.' },
          hours.map((v) => el('i', { style: 'height:' + (v / top) * 100 + '%' }))),
        el('div', { class: 'bars-axis', 'aria-hidden': 'true' }, ['00', '06', '12', '18', '24'].map((x) => el('span', { text: x })))),
      el('section', {}, el('h3', { text: 'Helpers today' }),
        helpers.length ? el('ul', { class: 'rows' }, helpers.map((e) => {
          const p = personFor(e.id);
          return el('li', {}, el('button', { type: 'button', class: 'row', 'data-key': e.id, onclick: () => openDetails(e.id, 'person', { focusWorld: true }) },
            portrait(p), el('span', {}, el('span', { class: 'who' }, p.name + ' ', el('small', { text: roleWord(e.role) })), el('span', { class: 'doing', text: e.title || '' })),
            el('span', { class: 'chip', text: e.end != null && t >= e.end ? END_WORDS[e.status] || 'Done' : 'Working' })));
        })) : el('p', { class: 'muted', text: 'No helpers yet.' })));
    return { title: dept.kind === 'ceo' ? 'Front office' : roomLabel(dept), nodes };
  }

  // a person
  const isEmp = info.kind === 'emp';
  const row = info.row;
  const start = isEmp ? row.start : dept.runs?.[0]?.[0] ?? dept.start;
  let used = 0;
  if (isEmp) used = Math.max(0, Math.min(t, row.end ?? t) - row.start);
  else for (const r of dept.runs || []) if (r[0] < t) used += Math.min(r[1] ?? t, t) - r[0];
  let status;
  if (isEmp) status = row.end != null && t >= row.end ? END_WORDS[row.status] || 'Done' : 'Working';
  else status = STATE_WORDS[room?.state] || 'Not in the office right now';
  const steps = lastSteps(day, id, t, 12);
  nodes.push(
    el('div', { class: 'who-head' }, portrait(person, 88), el('div', {}, el('h3', { text: person.name }), el('span', { class: 'muted', text: roleWord(person.role) + ' - ' + modelWords(row.model) }))),
    el('dl', { class: 'facts' },
      el('dt', { text: 'Department' }), el('dd', {}, link(dept.kind === 'ceo' ? 'Front office' : roomLabel(dept), dept.id, 'dept')),
      el('dt', { text: 'Task' }), el('dd', { text: row.title || '-' }),
      el('dt', { text: 'Started' }), el('dd', { text: fmtClock(start) }),
      el('dt', { text: 'Time used' }), el('dd', { text: fmtDuration(used) }),
      el('dt', { text: 'Status' }), el('dd', { text: status + (MOOD_WORDS[person.mood] ? ' (' + MOOD_WORDS[person.mood].toLowerCase() + ')' : '') })),
    el('section', {}, el('h3', { text: 'Last steps' }),
      steps.length
        ? el('ol', { class: 'steps' }, steps.map((s) => el('li', {}, el('time', { text: fmtClock(s[0], true) }),
          el('span', { class: 'text' }, s[4] === false ? el('span', { class: 'failed', text: 'Failed. ' }) : null, (KIND_WORDS[s[2]] || 'Step') + ': ' + s[3]))))
        : el('p', { class: 'muted', text: 'No steps yet.' })),
    prList());
  return { title: person.name, nodes };
}

const BUILDERS = { people: buildPeople, score: buildScore, paper: buildPaperPanel, help: buildHelp, details: buildDetails };

function refreshPanel(force) {
  if (!app.panel || !app.day) return;
  const now = performance.now();
  if (!force && now - app.panelAt < 1000) return;
  app.panelAt = now;
  app.pending = [];
  const { title, nodes } = BUILDERS[app.panel]();
  const wrap = el('div', {}, nodes);
  const sig = title + '|' + wrap.innerHTML;
  if (!force && sig === app.sig) {
    app.pending = [];
    return;
  }
  app.sig = sig;
  const body = $('panel-body');
  const active = document.activeElement;
  const key = body.contains(active) ? active.dataset.key : null;
  $('panel-title').textContent = title;
  body.replaceChildren(...wrap.childNodes);
  flushPortraits();
  if (key) body.querySelector('[data-key="' + CSS.escape(key) + '"]')?.focus({ preventScroll: true });
}

function openPanel(type, opener) {
  if (app.panel === type && type !== 'details') return closePanel();
  const was = app.panel;
  app.panel = type;
  if (!was) app.opener = opener || document.activeElement;
  if (was === 'details' && type !== 'details') app.world.select(null);
  $('panel-body').scrollTop = 0;
  $('panel').classList.add('open');
  $('panel').inert = false;
  for (const b of document.querySelectorAll('[data-panel]')) b.setAttribute('aria-expanded', String(b.dataset.panel === type));
  refreshPanel(true);
  $('panel-title').focus({ preventScroll: true });
}

function closePanel() {
  if (!app.panel) return;
  if (app.panel === 'details') app.world.select(null);
  app.panel = null;
  $('panel').classList.remove('open');
  $('panel').inert = true;
  for (const b of document.querySelectorAll('[data-panel]')) b.setAttribute('aria-expanded', 'false');
  const back = app.opener;
  app.opener = null;
  if (back && document.contains(back) && !back.closest('#panel')) back.focus();
  else $('panel-close').blur();
}

function openDetails(id, mode, { focusWorld = false } = {}) {
  app.detail = { id, mode };
  if (focusWorld) app.world.focus(id);
  app.world.select(id);
  const fromList = app.panel === 'people' || app.panel === 'details';
  openPanel('details', fromList ? undefined : document.activeElement);
}

function onPick(id) {
  if (id == null) {
    if (app.panel === 'details') closePanel();
    return;
  }
  openDetails(id, roomOf(id) ? 'dept' : 'person');
}

// ---------- toasts ----------

function toastFor(ev) {
  const room = roomName(ev.room);
  const texts = {
    merged: ['merged', 'A pull request was merged', room + (ev.text ? ': ' + ev.text : '')],
    testfail: ['testfail', 'Tests failed', room],
    ask: ['ask', room + ' needs your answer', 'Someone is waiting for you.'],
  };
  const t = texts[ev.type];
  if (!t) return;
  const box = $('toasts');
  const li = el('li', { class: 'toast ' + t[0] }, el('i', { 'aria-hidden': 'true' }), el('div', {}, el('b', { text: t[1] }), el('span', { text: t[2] })));
  box.append(li);
  while (box.children.length > 3) box.firstElementChild.remove();
  setTimeout(() => li.remove(), 7000);
}

// ---------- start ----------

function wire() {
  for (const b of document.querySelectorAll('[data-panel]')) b.addEventListener('click', () => openPanel(b.dataset.panel, b));
  $('panel-close').addEventListener('click', closePanel);
  $('live-btn').addEventListener('click', goLive);
  $('play-btn').addEventListener('click', togglePlay);
  $('day-pick').addEventListener('change', (e) => selectDay(e.target.value));
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.addEventListener('click', () => {
      app.speed = Number(b.dataset.speed);
      syncControls();
    });
  }
  $('scrub').addEventListener('input', (e) => jumpTo(app.day.from + Number(e.target.value) * 1000));
  $('demo-btn').addEventListener('click', () => {
    location.search = '?demo=1';
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return closePanel();
    if (e.ctrlKey || e.metaKey || e.altKey || !app.day) return;
    const tag = e.target.tagName;
    if (tag === 'SELECT' || tag === 'TEXTAREA' || (tag === 'INPUT' && e.target.type !== 'range')) return;
    if (e.key === ' ' && tag !== 'BUTTON') {
      e.preventDefault();
      togglePlay();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && tag !== 'INPUT') {
      e.preventDefault();
      jumpTo(app.t + (e.key === 'ArrowLeft' ? -MIN : MIN));
    }
  });
  const dark = matchMedia('(prefers-color-scheme: dark)');
  dark.addEventListener?.('change', drawTimeline);
  new ResizeObserver(() => {
    app.world?.resize();
    drawTimeline();
  }).observe($('stage'));
}

async function boot() {
  app.demo = new URLSearchParams(location.search).get('demo') === '1';
  app.world = createWorld($('office'), { onPick, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches });
  wire();
  requestAnimationFrame(tick);
  $('empty').hidden = false;
  $('empty').textContent = 'Loading the office...';

  if (app.demo) {
    app.info = demoInfo();
    app.company = app.info.company;
    $('company').textContent = app.company;
    app.today = app.info.today;
    const day = demoDay();
    indexDay(day);
    app.speed = 5;
    showDay(day, { live: false, t: firstActivity(day) + 20 * MIN, play: true });
    app.world.fit();
    return;
  }

  let info;
  try {
    info = await getJson('/api/info');
  } catch {
    return friendly('The office server is not reachable', 'The page could not talk to the server that feeds it. Start it again and reload this page. Meanwhile you can look at a made-up office.');
  }
  app.info = info;
  if (!info.ok) return friendly('There is nothing to show yet', info.error || 'The work data could not be read.');
  if (!info.days || !info.days.length) return friendly('No work has been done yet', 'As soon as someone starts a task in T3 Code, the office fills up. Meanwhile you can look at a made-up office.');
  app.company = info.company || 'Agent Office';
  $('company').textContent = app.company;
  app.today = info.today;
  for (const d of info.days) ensureDayOption(d);
  app.skew = info.now - Date.now();
  const es = openLive();
  // The server sends today's day first; if it does not, fall back to a plain request.
  setTimeout(async () => {
    if (app.day) return;
    try {
      const day = await getJson('/api/day?d=' + encodeURIComponent(info.today));
      indexDay(day);
      if (!app.day) showDay(day, { live: false, t: day.now ?? firstActivity(day) });
    } catch {
      if (!app.day && es.readyState !== EventSource.OPEN) friendly('Cannot load today', 'The office server answered, but today could not be loaded. Please reload the page in a moment.');
    }
  }, 5000);
  app.world.fit();
}

boot();
