// Tests for public/state.js: which rooms and people are visible at a time, sticky
// slots, moods, live patches, events and speed. Run: node --test core/office/test/state.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { stateAt, eventsBetween, nameOf, indexDay, applyPatch } from '../public/state.js';

const MIN = 60000;
const FROM = Date.UTC(2030, 0, 15, 0, 0, 0);
const at = (m) => FROM + m * MIN;

function dept(id, runs, extra = {}) {
  return { id, title: 'Task ' + id, num: 1, name: 'Team ' + id, kind: 'dept', project: 'p1', model: 'm', start: runs[0][0], end: null, runs, waits: [], prs: [], tokens: [], ...extra };
}
function emp(id, deptId, startMin, endMin, extra = {}) {
  return { id, dept: deptId, title: 'Help ' + id, role: 'builder', model: 'm', start: at(startMin), end: endMin == null ? null : at(endMin), status: endMin == null ? 'running' : 'completed', ...extra };
}
function day(over = {}) {
  return { day: '2030-01-15', from: FROM, to: FROM + 24 * 60 * MIN, now: at(600), projects: [{ id: 'p1', title: 'Project one' }], depts: [], emps: [], steps: {}, ...over };
}
const slotsOf = (sc) => Object.fromEntries(sc.rooms.map((r) => [r.id, r.slot]));

test('a room shows from its first run until 10 minutes after its last activity', () => {
  const d = day({ depts: [dept('a', [[at(60), at(90), 'completed']])] });
  assert.equal(stateAt(d, at(59)).rooms.length, 0);
  assert.equal(stateAt(d, at(60)).rooms[0].state, 'working');
  assert.equal(stateAt(d, at(91)).rooms[0].state, 'closing');
  assert.equal(stateAt(d, at(99)).rooms[0].state, 'closing');
  assert.equal(stateAt(d, at(100)).rooms.length, 0);
});

test('an employee or a step keeps the room open past the last run', () => {
  const d = day({
    depts: [dept('a', [[at(60), at(70), 'completed']])],
    emps: [emp('e1', 'a', 65, 100)],
    steps: { e1: [[at(100), at(101), 'say', 'late note', true, 'k1']] },
  });
  assert.equal(stateAt(d, at(110)).rooms.length, 1);
  assert.equal(stateAt(d, at(111)).rooms.length, 0);
  // a closing room only after the last activity
  assert.equal(stateAt(d, at(80)).rooms[0].state, 'idle');
});

test('working, waiting and idle', () => {
  const d = day({ depts: [dept('a', [[at(10), at(30), 'completed'], [at(40), at(60), 'completed']], { waits: [[at(20), at(25)]] })] });
  assert.equal(stateAt(d, at(15)).rooms[0].state, 'working');
  const w = stateAt(d, at(22));
  assert.equal(w.rooms[0].state, 'waiting');
  assert.equal(w.people[0].hand, true);
  assert.equal(w.people[0].mood, 'ok');
  assert.equal(stateAt(d, at(35)).rooms[0].state, 'idle');
});

test('slots are sticky, the lowest free one is taken, and a jump gives the same slots as playing', () => {
  const d = day({
    depts: [
      dept('a', [[at(10), at(30), 'completed']]), // visible 10..40
      dept('b', [[at(20), at(100), 'completed']]), // 20..110
      dept('c', [[at(45), at(60), 'completed']]), // starts after a is gone: takes slot 0
      dept('d', [[at(50), at(55), 'completed']]), // 50..65, slot 2
    ],
  });
  const played = {};
  for (let m = 0; m <= 130; m++) played[m] = slotsOf(stateAt(d, at(m)));
  const jumped = {};
  for (const m of [130, 70, 0, 55, 25, 45, 120, 10, 5, 100, 42, 64]) jumped[m] = slotsOf(stateAt(d, at(m)));
  for (const m of Object.keys(jumped)) assert.deepEqual(jumped[m], played[m], 'minute ' + m);
  assert.equal(played[25].a, 0);
  assert.equal(played[25].b, 1);
  assert.equal(played[50].c, 0);
  assert.equal(played[50].b, 1);
  assert.equal(played[55].d, 2);
  // a room never moves while it is visible
  for (const id of ['a', 'b', 'c', 'd']) {
    const seen = new Set(Object.values(played).map((s) => s[id]).filter((x) => x !== undefined));
    assert.equal(seen.size, 1, id);
  }
});

test('the CEO room has slot -1; managers and employees have seats -1 and 0..4; the rest count as more', () => {
  const emps = [];
  for (let i = 0; i < 9; i++) emps.push(emp('e' + i, 'ceo1', 11, 60));
  const d = day({ depts: [dept('ceo1', [[at(10), at(60), 'completed']], { kind: 'ceo' }), dept('b', [[at(10), at(20), 'completed']])], emps });
  const sc = stateAt(d, at(25));
  assert.equal(sc.rooms.find((r) => r.id === 'ceo1').slot, -1);
  assert.equal(sc.rooms.find((r) => r.id === 'b').slot, 0);
  assert.equal(sc.people.find((p) => p.id === 'ceo1').kind, 'ceo');
  assert.equal(sc.people.find((p) => p.id === 'ceo1').seat, -1);
  const seats = sc.people.filter((p) => p.kind === 'employee').map((p) => p.seat).sort();
  assert.deepEqual(seats, [0, 1, 2, 3, 4]);
  assert.equal(sc.rooms.find((r) => r.id === 'ceo1').more, 4);
});

test('an employee stays about 20 seconds after finishing, marked as leaving', () => {
  const d = day({ depts: [dept('a', [[at(10), at(60), 'completed']])], emps: [emp('e1', 'a', 12, 20)] });
  assert.equal(stateAt(d, at(19)).people.find((p) => p.id === 'e1').leaving, false);
  assert.equal(stateAt(d, at(20) + 5000).people.find((p) => p.id === 'e1').leaving, true);
  assert.equal(stateAt(d, at(20) + 21000).people.find((p) => p.id === 'e1'), undefined);
  assert.equal(stateAt(d, at(11)).people.find((p) => p.id === 'e1'), undefined);
});

test('moods: coffee, sleep, sweat and their order', () => {
  const run = (start, end, text, ok = true, key = 'k' + start) => [at(start), end == null ? null : at(end), /jt\.sh|jest/.test(text) ? 'test' : 'run', text, ok, key];
  const d = day({
    depts: [dept('a', [[at(10), at(200), 'completed']], { waits: [[at(150), at(160)]] })],
    emps: [emp('c', 'a', 10, 200), emp('s', 'a', 10, 200), emp('w', 'a', 10, 200), emp('both', 'a', 10, 200), emp('plain', 'a', 10, 200)],
    steps: {
      c: [run(20, null, 'bash ~/x/jt.sh --rdb tests/')],
      s: [run(20, null, 'tail -f build.log')],
      w: [run(20, 21, 'grep a b', false), run(21, 22, 'grep a b', false), run(22, 23, 'grep a b', false), run(23, 24, 'ls')],
      both: [run(20, null, 'npx jest --watch')], // a test command for 25 minutes: coffee wins over sleep
      plain: [run(20, null, 'node build.js')],
    },
  });
  const m = (t) => Object.fromEntries(stateAt(d, at(t)).people.map((p) => [p.id, p.mood]));
  assert.equal(m(20.5).c, 'ok'); // 30 s: not yet
  assert.equal(m(25).c, 'coffee'); // 5 minutes of tests
  assert.equal(m(25).s, 'ok');
  assert.equal(m(35).s, 'sleep'); // 15 minutes on one step
  assert.equal(m(35).both, 'coffee');
  assert.equal(m(35).plain, 'sleep');
  assert.equal(m(30).w, 'sweat'); // 3 of the last 4 steps failed
  assert.equal(m(30).plain, 'ok');
});

test('the manager falls asleep when the room has been idle for over 5 minutes, and wakes up on the next run', () => {
  const d = day({ depts: [dept('a', [[at(10), at(20), 'completed'], [at(60), at(70), 'completed']])] });
  const mood = (t) => stateAt(d, at(t)).people[0].mood;
  assert.equal(mood(24), 'ok');
  assert.equal(mood(26), 'sleep');
  assert.equal(mood(61), 'ok');
});

test('alarm burns for 60 seconds after a failed test command; merged and tokens count up to t', () => {
  const d = day({
    depts: [dept('a', [[at(10), at(60), 'completed']], {
      prs: [{ number: 1, title: 'x', state: 'merged', url: 'https://example.com/1', mergedAt: at(40) }, { number: 2, title: 'y', state: 'open', url: 'https://example.com/2', mergedAt: null }],
      tokens: [[at(15), 100], [at(35), 50]],
    })],
    steps: { a: [[at(30), at(30) + 5000, 'test', 'bash jt.sh tests/', false, 'f1'], [at(31), at(31) + 5000, 'run', 'ls nothing', false, 'f2']] },
  });
  assert.equal(stateAt(d, at(30) + 4000).rooms[0].alarm, false);
  assert.equal(stateAt(d, at(30) + 5000 + 30000).rooms[0].alarm, true);
  assert.equal(stateAt(d, at(30) + 5000 + 61000).rooms[0].alarm, false);
  assert.equal(stateAt(d, at(31) + 6000).rooms[0].alarm, false); // not a test command
  assert.equal(stateAt(d, at(39)).rooms[0].merged, 0);
  assert.equal(stateAt(d, at(41)).rooms[0].merged, 1);
  assert.equal(stateAt(d, at(20)).rooms[0].tokens, 100);
  assert.equal(stateAt(d, at(36)).rooms[0].tokens, 150);
});

test('act shows the step in progress, and nothing a while after it ended', () => {
  const d = day({ depts: [dept('a', [[at(10), at(60), 'completed']])], steps: { a: [[at(20), at(21), 'say', 'hello', true, 'k']] } });
  assert.equal(stateAt(d, at(20) + 1000).people[0].act.text, 'hello');
  assert.equal(stateAt(d, at(21) + 10000).people[0].act.text, 'hello');
  assert.equal(stateAt(d, at(25)).people[0].act, null);
});

test('no two people in one room share a name, and nameOf agrees with the scene', () => {
  const emps = [];
  for (let i = 0; i < 40; i++) emps.push(emp('id-' + i, 'a', 11, 60));
  const d = day({ depts: [dept('a', [[at(10), at(60), 'completed']])], emps });
  indexDay(d);
  const sc = stateAt(d, at(30));
  const names = sc.people.map((p) => p.name);
  assert.equal(new Set(names).size, names.length);
  for (const p of sc.people) assert.equal(p.name, nameOf(p.id));
  assert.ok(new Set(Array.from({ length: 400 }, (_, i) => nameOf('x' + i))).size >= 120);
});

test('applyPatch replaces rows and steps by key and keeps visible rooms in place', () => {
  const d = day({
    now: at(100),
    depts: [dept('a', [[at(10), null, 'running']]), dept('b', [[at(20), null, 'running']])],
    steps: { a: [[at(30), null, 'test', 'jt.sh', true, 'k1']] },
  });
  indexDay(d);
  const before = slotsOf(stateAt(d, at(100)));
  applyPatch(d, {
    now: at(101),
    depts: [dept('c', [[at(100), null, 'running']]), { ...d.depts[0], runs: [[at(10), at(95), 'completed']] }],
    emps: [emp('e1', 'c', 100, null)],
    steps: { a: [[at(30), at(31), 'test', 'jt.sh', false, 'k1'], [at(96), null, 'say', 'new', true, 'k2']] },
  });
  assert.equal(d.now, at(101));
  assert.equal(d.steps.a.length, 2);
  assert.equal(d.steps.a[0][4], false);
  const after = stateAt(d, at(101));
  assert.equal(slotsOf(after).a, before.a);
  assert.equal(slotsOf(after).b, before.b);
  assert.equal(after.rooms.find((r) => r.id === 'c').slot, 2);
  assert.ok(after.people.find((p) => p.id === 'e1'));
});

test('eventsBetween lists events in (a, b] in time order', () => {
  const d = day({
    depts: [dept('a', [[at(10), at(60), 'completed']], {
      waits: [[at(30), at(35)]],
      prs: [{ number: 1, title: 'x', state: 'merged', url: 'https://example.com/1', mergedAt: at(50) }],
    })],
    emps: [emp('e1', 'a', 12, 40)],
    steps: { e1: [[at(20), at(21), 'test', 'npm test', false, 'k']] },
  });
  const types = (a, b) => eventsBetween(d, at(a), at(b)).map((e) => e.type);
  assert.deepEqual(types(0, 15), ['opened', 'hired']);
  assert.deepEqual(types(15, 45), ['testfail', 'ask', 'report']);
  assert.deepEqual(types(45, 200), ['merged', 'closed']);
  assert.deepEqual(types(10, 10), []); // (a, b] leaves out a
  const ev = eventsBetween(d, at(0), at(200));
  assert.equal(ev.find((e) => e.type === 'hired').person, 'e1');
  assert.equal(ev.find((e) => e.type === 'ask').room, 'a');
});

test('an empty day gives an empty scene and no events', () => {
  const d = day();
  const sc = stateAt(d, at(300), true);
  assert.deepEqual(sc.rooms, []);
  assert.deepEqual(sc.people, []);
  assert.equal(sc.live, true);
  assert.deepEqual(eventsBetween(d, 0, Infinity), []);
  assert.deepEqual(stateAt({ day: 'x', from: 0, to: 1 }, 0).rooms, []);
});

test('stateAt is fast: 350 actors and 24,000 steps in under 2 ms', () => {
  const depts = [];
  const emps = [];
  const steps = {};
  const add = (id, n, base) => {
    steps[id] = [];
    for (let i = 0; i < n; i++) steps[id].push([at(base + i * 0.4), at(base + i * 0.4 + 0.2), i % 17 === 0 ? 'test' : 'run', 'ls', i % 7 !== 0, id + ':' + i]);
  };
  for (let r = 0; r < 20; r++) {
    depts.push(dept('d' + r, [[at(60 + r * 5), at(600), 'completed']]));
    add('d' + r, 72, 60 + r * 5);
    for (let k = 0; k < 16; k++) {
      emps.push(emp('e' + r + '-' + k, 'd' + r, 70 + r * 5 + k * 10, 90 + r * 5 + k * 10 + 100));
      add('e' + r + '-' + k, 72, 70 + r * 5 + k * 10);
    }
  }
  const d = day({ depts, emps, steps });
  const total = Object.values(steps).reduce((a, s) => a + s.length, 0);
  assert.ok(total >= 24000 && depts.length + emps.length >= 340, 'fixture size ' + total);
  indexDay(d);
  const times = [];
  for (let i = 0; i < 300; i++) {
    const t0 = performance.now();
    stateAt(d, at(100 + (i * 37) % 400));
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[150];
  assert.ok(median < 2, 'median ' + median.toFixed(2) + ' ms');
});
