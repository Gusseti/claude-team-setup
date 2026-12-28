#!/usr/bin/env node
// runner.mjs: `slipway test` where there is no jest config; jest keeps its own path (slipway-test.sh, jt.sh), which is asked first.
// One runner per other test tool, runner-<tool>.mjs, answers five things (and may have a sixth, missed(steps, reads): failures only all steps together show):
//   used(ctx)         is this tool used here
//   plan(ctx)         which files are tests, and the commands for the named files or for what changed
//                     -> { label, steps: [{ cwd, argv }], notes: [], mb?: MB per worker, locks?: cargo target folders }
//   workers(n, env)   how to hold it to n workers: the environment to add
//   argv(argv, n, step)  (when the command line itself can name more, or must name more) the command line to start
//   read(step, text)  what failed: { failures: [{ suite, name, message, at }], passed, failed, skipped }, or null when only
//                     the exit code can say. step.report is a file of the run folder that the command may write
// This file does the rest: the place in the queue (runner-turn.sh), the run folder `slipway why` reads, and the summary.
// Exit: 0 passed, the tool's code when red, 2 wrong use, 3 cancelled in the queue, 4 the queue is frozen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bare } from './checks.mjs';
import { teamConfig } from './config.mjs';
import { git, readJson, slash } from './why-note.mjs';
import cargo from './runner-cargo.mjs';
import command from './runner-command.mjs';
import vitest from './runner-vitest.mjs';

// The first that is used here answers: what the project names itself comes before what is guessed from its files.
const RUNNERS = [command, cargo, vitest];
const SHOWN = 30;
const here = slash(path.dirname(fileURLToPath(import.meta.url)));

class Stop extends Error {}
const stop = (message) => { throw new Stop(message); };
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const tail = (text, n) => text.replace(/\s+$/, '').split('\n').slice(-n);

/** The files this worktree changes against the integration branch, or why that cannot be said. */
function changed(top, cfg) {
  const branch = cfg('TEAM_INTEGRATION_BRANCH', 'staging');
  let base;
  try { base = git(top, 'merge-base', `origin/${branch}`, 'HEAD').trim(); } catch {
    return { why: `there is no common commit with origin/${branch} (TEAM_INTEGRATION_BRANCH in .claude/team-setup.env)` };
  }
  const list = (...args) => git(top, ...args, '-z').split('\0').filter(Boolean);
  return { branch, base, files: [...new Set([...list('diff', '--name-only', '--no-renames', base), ...list('ls-files', '-o', '--exclude-standard')])] };
}

function context(args) {
  let top;
  try { top = slash(git(process.cwd(), 'rev-parse', '--show-toplevel')); } catch { stop('not inside a git worktree'); }
  const from = slash(process.cwd());
  const end = args.indexOf('--');
  const own = end < 0 ? args : args.slice(0, end);
  const cfg = teamConfig(top);
  return {
    top,
    from,
    cfg,
    changed: () => changed(top, cfg),
    args: own.filter((a) => a !== '--full'),
    rest: end < 0 ? [] : args.slice(end + 1),
    full: own.includes('--full'),
    stop,
    /** A file or folder named from the current folder or from the top, as a path from the top; null when there is none. */
    file(name) {
      for (const base of [from, top]) {
        const at = path.resolve(base, name);
        if (!fs.existsSync(at)) continue;
        const rel = slash(path.relative(fs.realpathSync.native(top), fs.realpathSync.native(at)));
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel || '.';
      }
      return null;
    },
  };
}

function runFolder() {
  const tmp = process.env.TMPDIR || os.tmpdir();
  const now = Math.floor(Date.now() / 1000);
  // Named as a jt.sh run folder is, so `slipway why` finds it and Slipway's cleanup removes it.
  for (let id = process.pid; ; id++) {
    const dir = slash(path.join(tmp, `jt-${id}-${now}`));
    try { fs.mkdirSync(dir); return dir; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

/** The first part: what to run, then the queue. */
function start(args) {
  const ctx = context(args);
  const runner = RUNNERS.find((r) => r.used(ctx));
  if (!runner) {
    stop(`no jest.config file, no Cargo.toml, no package.json with vitest and no TEAM_TEST_CMD in ${ctx.top}: write the command that runs its tests into ${ctx.top}/.claude/team-setup.env, as TEAM_TEST_CMD="<command>"`);
  }
  const plan = runner.plan(ctx);
  const line = (s) => String(s).replace(/\s+/g, ' ').trim();
  // One line each, opening with words `slipway why` knows (RUNNING there): any other `slipway:` line of a saved output reads as
  // a run that did not start.
  for (const note of plan.notes ?? []) console.error(`slipway: ${line(note)}`);
  const dir = runFolder();
  fs.writeFileSync(`${dir}/plan.json`, JSON.stringify({ ...plan, tool: runner.tool, top: ctx.top, full: ctx.full }));
  const turn = [plan.label, plan.command ?? plan.label, plan.workers ?? '', plan.mb ?? '', ...(plan.locks ?? [])];
  fs.writeFileSync(`${dir}/turn.txt`, turn.map((s) => `${line(s)}\n`).join(''));
  // Said before the queue: a saved output of a run that still waits, or was cancelled, must not read as green.
  console.error(`slipway: run ${path.basename(dir)} starts`);
  const run = spawnSync('bash', [`${here}/runner-turn.sh`, dir], { cwd: ctx.top, stdio: 'inherit' });
  return run.status ?? 1;
}

/** The second part, inside the queue place: the commands, what failed, the summary. */
function run(dir, workers) {
  const plan = readJson(`${dir}/plan.json`);
  const runner = RUNNERS.find((r) => r.tool === plan.tool);
  const log = `${dir}/run.log`;
  const env = { ...process.env, SLIPWAY_WORKERS: String(workers) };
  Object.assign(env, runner.workers(workers, env));
  console.error(`slipway: ${plan.tool}, ${workers} worker(s)`);
  // One handle for the whole run, opened for writing: Git Bash programs write nothing into one opened for appending.
  const out = fs.openSync(log, 'w');
  const failures = [];
  const total = { passed: 0, failed: 0, skipped: 0 };
  let code = 0;
  let counted = false;
  const reads = [];
  for (const [i, planned] of plan.steps.entries()) {
    const step = { ...planned, report: `${dir}/report-${i}.json` };
    const from = fs.statSync(log).size;
    const argv = runner.argv?.(step.argv, workers, step) ?? step.argv;
    const ran = spawnSync(argv[0], argv.slice(1), { cwd: step.cwd, env: { ...env, ...step.env }, stdio: ['ignore', out, out] });
    if (ran.error) fs.writeSync(out, `slipway: ${step.argv[0]} did not start: ${ran.error.message}\n`);
    const rc = ran.status ?? 1;
    const read = runner.read(step, fs.readFileSync(log).subarray(from).toString('utf8'), plan);
    reads.push(read);
    if (read) {
      counted = true;
      failures.push(...read.failures);
      for (const k of Object.keys(total)) total[k] += read[k];
    }
    // A red run can say so only in its output (a tool that exits 0 with a failed test).
    if (!code) code = rc || (read?.failures.length ? 1 : 0);
  }
  fs.closeSync(out);
  // What a runner was asked to test and no step did.
  const unran = runner.missed?.(plan.steps, reads) ?? [];
  if (unran.length) { failures.push(...unran); code ||= 1; }
  const said = [];
  const text = fs.readFileSync(log, 'utf8');
  for (const f of failures.slice(0, SHOWN)) {
    const first = f.message.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' | ');
    said.push(cut(f.name ? `FAIL ${f.suite} > ${f.name}: ${first}` : `SUITE FAIL ${f.suite}: ${first}`, 400));
  }
  if (failures.length > SHOWN) said.push(`... ${failures.length - SHOWN} more failures not shown`);
  // Without a list of failures the end of the log says what happened.
  if (!failures.length && text.trim() && (code || !counted)) said.push(...tail(text, code ? 20 : 5).map((l) => cut(bare(l).trimEnd(), 400)));
  if (counted) {
    const some = (n, word) => (n ? `${n} ${word}, ` : '');
    said.push(`Tests:       ${some(total.failed, 'failed')}${some(total.skipped, 'skipped')}${total.passed} passed, ${total.passed + total.failed + total.skipped} total`);
    // As with jest (jt.sh): a green run in which no test ran proves nothing.
    if (!code && total.passed + total.failed === 0) {
      said.push('slipway: no test ran, so the run counts as failed');
      if (plan.none) said.push(`slipway: ${plan.none}`);
      code = 1;
    }
  }
  said.push(code ? `slipway: exit ${code}, full log ${log} (what failed: slipway why)` : `slipway: pass, full log ${log}`);
  // A log without a last newline would take the first line of the summary onto its own.
  if (plan.full && text) process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  console.log(said.join('\n'));
  const meta = { ticket: Number(process.env.TD_TICKET) || null, top: plan.top, tool: plan.tool, code, time: Math.floor(Date.now() / 1000) };
  // said and full: `slipway why` tells these lines of a saved output from what else is in it.
  fs.writeFileSync(`${dir}/run.json`, JSON.stringify({ ...meta, label: plan.label, failures, said: said.join('\n').split('\n'), full: plan.full }));
  // meta.json is what `slipway why` without a name looks for: only a red run has one.
  if (code) fs.writeFileSync(`${dir}/meta.json`, JSON.stringify(meta));
  return code;
}

try {
  const args = process.argv.slice(2);
  process.exitCode = args[0] === '--run' ? run(args[1], Number(args[2]) || 1) : start(args);
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.error(`slipway: ${e.message}`);
  process.exitCode = 2;
}
