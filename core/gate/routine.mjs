#!/usr/bin/env node
// routine.mjs: the planned work the Slipway app starts, without any agent.
//   node routine.mjs tick                        every 5 minutes; returns fast and runs no job. Prints, tab separated:
//                                                  DUE <job>                          a job to start
//                                                  PROBLEM <key> new|old <sentence>   what is wrong now; new the first time
//   node routine.mjs run core|weekly|daily       does the job (may take hours), under its own lock, into its own log
//                                                exit 0 done, 1 failed, 3 the same job is already running
// Jobs: core (routine-core.mjs, off while TEAM_CORE_CMD is unset), weekly and daily (history-copy.mjs, off while
// TEAM_HISTORY_DIR is unset). State and logs are beside this script.
import path from 'node:path';
import { HOUR, held, home, jobState, oneLine, readJson, runJob, secondHomes, settings, stateDir, utc, writeJson } from './routine-lib.mjs';
import { coreDue, coreSettings, readResults, runCore } from './routine-core.mjs';
import { daily, historySettings, lastOk, newestCopy, staleDbs, weekly } from './history-copy.mjs';
import { weeklyLimits } from './routine-limits.mjs';

const MINUTE = 60_000;
const DAY = 24 * HOUR;
const clock = (ms) => new Date(ms).toLocaleString('sv-SE').slice(0, 16);

function tick() {
  const now = Date.now();
  const file = path.join(stateDir(), 'routine-state.json');
  const state = readJson(file);
  state.firstSeen ??= {};
  const due = [];
  const problems = [];
  const problem = (key, text) => problems.push([oneLine(key), oneLine(text, 400)]);
  // One part that cannot be looked at must not hide the others.
  const part = (name, work, why = (e) => e.message) => {
    try { work(); } catch (e) { problem(`routine:${name}`, `The planned work could not check ${name}: ${why(e)}`); }
  };
  // When nothing was ever made, the age counts from the first time we saw that something should be.
  const since = (id, last) => last ?? (state.firstSeen[id] ??= now);
  const cfg = settings();

  // The computer slept or the app was closed.
  state.gaps = (state.gaps ?? []).filter((g) => now - g.to < 2 * DAY);
  if (state.lastTick && now - state.lastTick > 20 * MINUTE) state.gaps.push({ from: state.lastTick, to: now });
  for (const g of state.gaps) {
    if (now - g.to < 3 * HOUR) problem(`gap:${utc(g.from)}`, `The computer slept or Slipway was closed from ${clock(g.from)} to ${clock(g.to)}.`);
  }

  state.limits ??= {};
  part('the weekly limits', () => {
    const accounts = [path.join(home(), '.claude'), ...secondHomes(cfg)];
    const changed = Math.max((state.lastTick ?? 0) - MINUTE, now - 12 * HOUR);
    for (const [key, limit] of weeklyLimits(accounts, changed)) {
      if (limit.seen > (state.limits[key]?.seen ?? 0)) state.limits[key] = limit;
    }
  }, (e) => e.code ?? 'an error'); // never a message that could quote a session file
  for (const [key, limit] of Object.entries(state.limits)) {
    if (now - limit.seen > 12 * HOUR) delete state.limits[key];
    else problem(key, `The account ${limit.account} reached its weekly limit; it resets ${limit.reset}.`);
  }

  part('the core tests', () => {
    const core = coreSettings(cfg);
    if (!core) return;
    const run = readJson(jobState('core'));
    if (!held('core') && coreDue(core, run, now)) due.push('core');
    const results = readResults(core.log);
    const last = results.at(-1);
    if (last?.result === 'RED') problem(`core-red:${last.commit}`, `The core tests are red on ${core.branch} at ${last.commit.slice(0, 9)}: ${last.note}`);
    const newest = since('core', results.length ? Math.max(...results.map((r) => r.time)) : null);
    if (now - newest > core.alarmHours * HOUR) {
      const why = [
        state.gaps.some((g) => g.to > newest) && 'the computer slept or Slipway was closed',
        Object.keys(state.limits).length && 'an account reached its weekly limit',
        run.failed > newest && `the last try did not run: ${run.error}`,
      ].filter(Boolean);
      problem(`core-stale:${utc(newest)}`, `No core test result for ${Math.floor((now - newest) / HOUR)} hours${why.length ? ` (${why.join('; ')})` : ''}.`);
    }
  });

  part('the history copies', () => {
    const history = historySettings(cfg);
    if (!history) return;
    const free = (job, pause) => !held(job) && now - (readJson(jobState(job)).start ?? 0) >= pause;
    const good = lastOk(history);
    if (history.sources.some(([, name]) => now - (good.get(name) ?? 0) > DAY) && free('daily', HOUR)) due.push('daily');
    if (staleDbs(history, now).length && free('weekly', 6 * HOUR)) due.push('weekly');
    for (const [, name] of history.sources) {
      const last = since(`source:${name}`, good.get(name));
      if (now - last > 36 * HOUR) problem(`history-daily:${name}:${utc(last)}`, `No good copy of the ${name} history since ${clock(last)}.`);
    }
    for (const { name } of history.dbs) {
      const last = since(`db:${name}`, newestCopy(history, name));
      if (now - last > 8 * DAY) problem(`history-db:${name}:${utc(last)}`, `No good copy of the ${name} database since ${clock(last)}.`);
    }
  });

  const reported = state.reported ?? {};
  const lines = due.map((job) => `DUE\t${job}`);
  for (const [key, text] of problems) {
    lines.push(`PROBLEM\t${key}\t${key in reported ? 'old' : 'new'}\t${text}`);
    reported[key] = now;
  }
  state.reported = Object.fromEntries(Object.entries(reported).filter(([, seen]) => now - seen < 30 * DAY));
  state.lastTick = now;
  writeJson(file, state);
  if (lines.length) process.stdout.write(`${lines.join('\n')}\n`);
}

function run(job) {
  const cfg = settings();
  if (job === 'core') {
    const core = coreSettings(cfg);
    return core ? runJob('core', (log, stem) => runCore(core, log, stem)) : 0;
  }
  const history = historySettings(cfg);
  return history ? runJob(job, (log) => ({ daily, weekly })[job](history, log)) : 0;
}

const [command, job] = process.argv.slice(2);
if (command === 'tick') tick();
else if (command === 'run' && ['core', 'weekly', 'daily'].includes(job)) process.exitCode = await run(job);
else {
  console.error('usage: routine.mjs tick | run core|weekly|daily');
  process.exitCode = 2;
}
