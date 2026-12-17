import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, createReader, createLive, loadSettings, batchNumber, dayRange, localDay } from '../reader.mjs';

const P = 'orchestration_v2_projection_';
const DAY = '2026-03-10';
const { from } = dayRange(DAY);
const at = (hours) => new Date(from + hours * 3600 * 1000).toISOString();
const NOW = from + 12 * 3600 * 1000; // "now" of the tests: noon of DAY
const SECRET = 'hunter2hunter2';

// A small throwaway T3 database: the same tables and columns the reader uses.
function makeDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    create table ${P}metadata (projection_name text, schema_version integer);
    insert into ${P}metadata values ('thread-projections', 2);
    create table projection_projects (project_id text, title text);
    create table ${P}threads (thread_id text primary key, project_id text, title text, created_at text, updated_at text, archived_at text, deleted_at text, payload_json text);
    create table ${P}subagents (subagent_id text primary key, thread_id text, run_id text, child_thread_id text, status text, started_at text, completed_at text, updated_at text, payload_json text);
    create table ${P}runs (run_id text, thread_id text, ordinal integer, status text, requested_at text, completed_at text);
    create table ${P}turn_items (turn_item_id text, thread_id text, ordinal integer, type text, status text, updated_at text, payload_json text);
    create table ${P}runtime_requests (runtime_request_id text, thread_id text, status text, created_at text, resolved_at text);
    create table ${P}provider_turns (provider_turn_id text, thread_id text, started_at text, completed_at text, payload_json text);
  `);
  return db;
}
const thread = (db, id, title, updated, payload = {}) => db.prepare(`insert into ${P}threads values (?,?,?,?,?,null,null,?)`).run(id, 'proj1', title, at(0), updated, JSON.stringify({ modelSelection: { model: 'model-x' }, lineage: {}, ...payload }));
const run = (db, thread_id, ordinal, status, a, b) => db.prepare(`insert into ${P}runs values (?,?,?,?,?,?)`).run(`${thread_id}:${ordinal}`, thread_id, ordinal, status, a, b);
const item = (db, thread_id, ordinal, type, status, updated, payload) => db.prepare(`insert into ${P}turn_items values (?,?,?,?,?,?,?)`).run(`${thread_id}:${ordinal}`, thread_id, ordinal, type, status, updated, JSON.stringify({ startedAt: updated, completedAt: status === 'running' ? null : updated, ...payload }));
const sub = (db, id, parent, child, status, a, b, updated, payload) => db.prepare(`insert into ${P}subagents values (?,?,?,?,?,?,?,?,?)`).run(id, parent, 'r', child, status, a, b, updated, JSON.stringify(payload));

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-test-'));
  const file = path.join(dir, 'state.sqlite');
  const db = makeDb(file);
  db.prepare('insert into projection_projects values (?,?)').run('proj1', 'Shop');
  const pr = (number, title) => ({ number, url: `https://example.test/acme/shop/pull/${number}`, repository: 'acme/shop', linkedAt: at(2), snapshot: { state: 'MERGED', title, mergedAt: at(3) } });
  // CEO thread, one department with a helper, one department that stalled, and a nested helper thread
  thread(db, 'ceo', 'Master thread', at(11.9));
  thread(db, 'dept', 'Batch B101 A: #55 Fix the stock count', at(11.95), { pullRequests: [pr(55, 'Fix the stock count'), { ...pr(56, 'Open one'), snapshot: { state: 'OPEN', title: 'Open one' } }] });
  thread(db, 'stale', 'Batch B102: #56 Stalled work', at(8));
  thread(db, 'kid', 'Helper thread', at(11.9), { lineage: { parentThreadId: 'dept', relationshipToParent: 'subagent' } });
  thread(db, 'old', 'Last month', '2026-02-01T10:00:00.000Z');
  // the CEO also links PR 55: it must stay with the department
  db.prepare(`update ${P}threads set payload_json = ? where thread_id = 'ceo'`).run(JSON.stringify({ modelSelection: { model: 'model-ceo' }, lineage: {}, pullRequests: [pr(55, 'Fix the stock count')] }));
  run(db, 'ceo', 1, 'completed', at(1), at(2));
  run(db, 'dept', 1, 'completed', at(1), at(4));
  run(db, 'dept', 2, 'running', at(11.5), null);
  run(db, 'stale', 1, 'running', at(7), null);
  run(db, 'old', 1, 'completed', '2026-02-01T09:00:00.000Z', '2026-02-01T10:00:00.000Z');
  sub(db, 'sub1', 'dept', 'kid', 'running', at(11.6), null, at(11.9), { title: 'Review the stock fix', prompt: 'please look', modelSelection: { model: 'model-y' }, nativeTaskRef: { nativeId: 'nid1' } });
  sub(db, 'sub2', 'dept', null, 'completed', at(2), at(3), at(3), { title: 'Review something', prompt: 'p', model: 'model-z', nativeTaskRef: { nativeId: 'nid2' } });
  item(db, 'dept', 1, 'user_message', 'completed', at(1), { createdBy: 'user', text: 'Please fix the count' });
  item(db, 'dept', 2, 'command_execution', 'completed', at(1.1), { input: `deploy --password ${SECRET} now`, output: `secret output ${SECRET}`, exitCode: 0 });
  item(db, 'dept', 3, 'command_execution', 'failed', at(1.2), { input: 'cd "/x y" && npm test', exitCode: 1 });
  item(db, 'dept', 4, 'file_change', 'completed', at(1.3), { fileName: 'C:\\work\\repo\\src\\count.ts', diffStr: 'x' });
  item(db, 'dept', 5, 'assistant_message', 'completed', at(1.4), { text: 'Done with the change.' });
  item(db, 'dept', 6, 'checkpoint', 'completed', at(1.5), {});
  item(db, 'dept', 7, 'command_execution', 'running', at(11.9), { input: 'npm run build' });
  item(db, 'dept', 8, 'reasoning', 'completed', '2026-03-09T05:00:00.000Z', { text: 'yesterday' });
  item(db, 'kid', 1, 'user_message', 'completed', at(11.6), { createdBy: 'agent', text: 'Review the fix' });
  item(db, 'kid', 2, 'reasoning', 'completed', at(11.7), { text: 'thinking about it' });
  db.prepare(`insert into ${P}runtime_requests values ('q1','dept','resolved',?,?)`).run(at(1.6), at(1.7));
  db.prepare(`insert into ${P}runtime_requests values ('q2','kid','pending',?,null)`).run(at(11.8));
  db.prepare(`insert into ${P}provider_turns values ('t1','dept',?,?,?)`).run(at(1), at(1.5), JSON.stringify({ turnTokenUsage: { inputTokens: 1000, cachedInputTokens: 900, outputTokens: 50 } }));
  // helper meta file: the agent type of "nid1" is a backend helper
  const home = path.join(dir, 'claude');
  fs.mkdirSync(path.join(home, 'projects', 'p', 's', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(home, 'projects', 'p', 's', 'subagents', 'agent-nid1.meta.json'), JSON.stringify({ agentType: 'backend' }));
  return { dir, file, db, home };
}

function setup() {
  const f = fixture();
  const settings = loadSettings(f.home);
  const reader = createReader({ db: f.db, settings, homes: [f.home], now: () => NOW });
  return { ...f, settings, reader };
}

test('openDb: missing file, unknown schema version, good file', async () => {
  const f = fixture();
  assert.match((await openDb(path.join(f.dir, 'nope.sqlite'))).error, /not found/);
  f.db.exec(`update ${P}metadata set schema_version = 9`);
  assert.match((await openDb(f.file)).error, /schema version 9/);
  f.db.exec(`update ${P}metadata set schema_version = 2`);
  const ok = await openDb(f.file);
  assert.ok(ok.db && !ok.error);
  assert.throws(() => ok.db.exec(`delete from ${P}runs`), /readonly|read-only/i); // the reader never writes
});

test('departments, helpers, CEO, waits, tokens and pull requests of one day', () => {
  const { reader } = setup();
  const d = reader.readDay(DAY);
  const ids = d.depts.map((x) => x.id).sort();
  assert.deepEqual(ids, ['ceo', 'dept', 'stale']); // not the helper thread, not last month
  const byId = Object.fromEntries(d.depts.map((x) => [x.id, x]));
  assert.equal(byId.ceo.kind, 'ceo');
  assert.equal(byId.dept.kind, 'dept');
  assert.equal(byId.dept.num, 'B101');
  assert.equal(byId.dept.name, 'The Stock Room'); // named after the subject of its title
  assert.equal(byId.dept.work, 'Fix the stock count');
  assert.equal(byId.ceo.name, 'Front office');
  assert.equal(new Set(d.depts.map((x) => x.name)).size, 3); // no two teams share a name
  assert.equal(byId.dept.model, 'model-x');
  assert.deepEqual(d.projects, [{ id: 'proj1', title: 'Shop' }]);
  // the PR is credited to the department, not the CEO; the open one is not "that day" work unless linked that day
  assert.deepEqual(byId.dept.prs.map((p) => [p.number, p.state]), [[55, 'merged'], [56, 'open']]);
  assert.deepEqual(byId.ceo.prs, []);
  assert.equal(byId.dept.prs[0].mergedAt, from + 3 * 3600 * 1000);
  // useful tokens: 50 output + (1000 input - 900 cached)
  assert.deepEqual(byId.dept.tokens, [[from + 1.5 * 3600 * 1000, 150]]);
  // waits: the resolved one of the department, and the pending one of its helper, still open
  assert.deepEqual(byId.dept.waits, [[from + 1.6 * 3600 * 1000, from + 1.7 * 3600 * 1000], [from + 11.8 * 3600 * 1000, null]]);
  // a running department is open; the stalled one ends at its last sign of life and is interrupted
  assert.equal(byId.dept.end, null);
  assert.deepEqual(byId.stale.runs, [[from + 7 * 3600 * 1000, from + 8 * 3600 * 1000, 'interrupted']]);
  assert.equal(byId.stale.end, from + 8 * 3600 * 1000);
});

test('helpers: role from the meta file, role guessed from the title, status', () => {
  const { reader } = setup();
  const d = reader.readDay(DAY);
  const e1 = d.emps.find((e) => e.id === 'sub1');
  const e2 = d.emps.find((e) => e.id === 'sub2');
  assert.equal(e1.role, 'backend'); // the meta file wins over the word "Review"
  assert.equal(e1.dept, 'dept');
  assert.equal(e1.model, 'model-y');
  assert.equal(e1.end, null);
  assert.equal(e1.status, 'running');
  assert.equal(e2.role, 'reviewer'); // no meta file: guessed from the title
  assert.equal(e2.model, 'model-z');
  assert.equal(e2.status, 'completed');
  assert.equal(e2.end, from + 3 * 3600 * 1000);
});

test('steps: kinds, masking, ok flags, day window, open steps', () => {
  const { reader } = setup();
  const d = reader.readDay(DAY);
  const steps = d.steps.dept;
  assert.deepEqual(steps.map((s) => s[2]), ['owner', 'run', 'test', 'edit', 'say', 'run']); // checkpoint and yesterday are left out
  assert.equal(steps[0][3], 'The boss says: "Please fix the count"');
  assert.ok(!JSON.stringify(d).includes(SECRET), 'a secret reached the answer'); // masked in the command, and the output is not shown
  assert.ok(!JSON.stringify(d).includes('secret output'));
  assert.equal(steps[2][4], false); // npm test failed
  assert.equal(steps[1][4], true);
  assert.equal(steps[4][3], 'Done with the change.'); // a plain sentence stays as it is
  for (const s of steps) assert.doesNotMatch(s[3], /npm|deploy|password|\.ts|[\\/]/); // no command and no path reaches the page
  assert.equal(steps[5][1], null); // the build still runs
  assert.deepEqual(new Set(steps.map((s) => s[5])).size, steps.length); // keys are unique
  // the helper's first message is its task
  assert.deepEqual(d.steps.kid ?? d.steps.sub1, d.steps.sub1);
  assert.equal(d.steps.sub1[0][2], 'say');
  assert.doesNotMatch(d.steps.sub1[0][3], /Review the fix/);
});

test('days lists only days with work, newest first', () => {
  const { reader } = setup();
  assert.deepEqual(reader.days(), [DAY, localDay(Date.parse('2026-02-01T10:00:00.000Z'))]);
});

test('an empty day has no rows', () => {
  const { reader } = setup();
  const d = reader.readDay('2026-03-09');
  assert.deepEqual([d.depts, d.emps, d.steps], [[], [], {}]);
});

test('live: a new step and a finished command come as a patch with whole rows', () => {
  const { db, reader } = setup();
  const live = createLive(reader);
  const first = live.poll();
  assert.equal(first.type, 'day');
  assert.equal(first.day.steps.dept.length, 6);
  assert.equal(live.poll().patch, null); // nothing changed
  // the build finishes (same ordinal, now complete) and the manager says something
  db.prepare(`update ${P}turn_items set status = 'completed', payload_json = ?, updated_at = ? where thread_id = 'dept' and ordinal = 7`).run(JSON.stringify({ startedAt: at(11.9), completedAt: at(11.95), input: 'npm run build' }), at(11.95));
  item(db, 'dept', 9, 'assistant_message', 'completed', at(11.96), { text: 'Build is green.' });
  db.prepare(`update ${P}threads set updated_at = ? where thread_id = 'dept'`).run(at(11.96));
  const r = live.poll();
  assert.equal(r.type, 'patch');
  const keys = r.patch.steps.dept.map((s) => s[5]).sort();
  assert.deepEqual(keys, ['7', '9']);
  assert.equal(r.patch.steps.dept.find((s) => s[5] === '7')[1], from + 11.95 * 3600 * 1000);
  // the day in memory now equals a fresh build of the same day
  assert.deepEqual(JSON.parse(JSON.stringify(live.current().steps.dept)), reader.readDay(DAY).steps.dept);
});

test('live: a helper that nobody touched for a long time is not running any more', () => {
  const { reader } = setup();
  const d = createLive(reader).poll().day;
  assert.equal(d.emps.find((e) => e.id === 'sub1').end, null); // touched 6 minutes ago
  const late = createReader({ db: setup().db, settings: loadSettings(), homes: [], now: () => NOW + 3 * 3600 * 1000 });
  const old = late.readDay(DAY);
  assert.notEqual(old.emps.find((e) => e.id === 'sub1').end, null);
  assert.equal(old.emps.find((e) => e.id === 'sub1').status, 'interrupted');
});

test('settings: defaults, a good file, a bad file gives a warning and the defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-settings-'));
  assert.equal(loadSettings(dir).company, 'Agent Office');
  fs.writeFileSync(path.join(dir, 'office.json'), JSON.stringify({ company: 'Acme', port: 5000, ceoPattern: '/boss/i', names: { 'B1\\d+': 'Stock team' } }));
  const s = loadSettings(dir);
  assert.equal(s.company, 'Acme');
  assert.equal(s.port, 5000);
  assert.ok(s.ceoPattern.test('The BOSS'));
  assert.ok(s.names[0][0].test('B101'));
  fs.writeFileSync(path.join(dir, 'office.json'), '{ not json');
  const bad = loadSettings(dir);
  assert.match(bad.warning, /Ignoring .*office\.json/);
  assert.equal(bad.company, 'Agent Office');
  fs.writeFileSync(path.join(dir, 'office.json'), JSON.stringify({ port: 'x' }));
  assert.match(loadSettings(dir).warning, /port/);
});

test('batchNumber: only a batch title has one', () => {
  assert.equal(batchNumber('Batch B937 C: #4733 Some text'), 'B937');
  assert.equal(batchNumber('Batch B937: #1, #2 Fix it'), 'B937');
  assert.equal(batchNumber('Something else'), '');
});

test('a name of your own in office.json wins, and no other team gets it', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.home, 'office.json'), JSON.stringify({ names: { 'B102': 'The Stock Room' } }));
  const d = createReader({ db: f.db, settings: loadSettings(f.home), homes: [f.home], now: () => NOW }).readDay(DAY);
  assert.equal(d.depts.find((x) => x.id === 'stale').name, 'The Stock Room');
  assert.notEqual(d.depts.find((x) => x.id === 'dept').name, 'The Stock Room');
});
