#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELECT = { '-p': 1, '--package': 1, '--exclude': 1, '--workspace': 0, '--all': 0 };
const TARGET = { '--lib': 0, '--bins': 0, '--tests': 0, '--examples': 0, '--benches': 0, '--all-targets': 0, '--bin': 1, '--test': 1, '--example': 1, '--bench': 1 };
const BUILD = { '--features': 1, '-F': 1, '--all-features': 0, '--no-default-features': 0, '--release': 0, '-r': 0, '--target': 1, '--target-dir': 1, '--manifest-path': 1, '--locked': 0, '--offline': 0, '--frozen': 0, '--color': 1, '--config': 1, '-Z': 1, '--ignore-rust-version': 0 };
const OWN = { '--profile': 1, '-j': 1, '--jobs': 1, '--no-fail-fast': 0, '-q': 0, '--quiet': 0 };
const AFTER = { '--test-threads': 1, '--skip': 1, '--exact': 0, '--ignored': 0, '--include-ignored': 0, '-q': 0, '--quiet': 0 };
const GLOBAL_VALUED = ['--color', '--config', '-Z'];

const least = (...values) => { const n = values.map(Number).filter((v) => v > 0); return n.length ? Math.min(...n) : 0; };
const words = (list) => list.flatMap((o) => (o.value === undefined ? [o.name] : [o.name, o.value]));

function parse(list, table) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a.startsWith('-')) { out.push({ name: '', value: a }); continue; }
    const joined = /^(--[^=]+)=(.*)$/s.exec(a) ?? /^(-[pjFZ])=?(.+)$/s.exec(a);
    const name = joined ? joined[1] : a;
    if (!Object.hasOwn(table, name)) return { bad: a };
    const value = joined ? joined[2] : table[name] ? list[++i] : undefined;
    if (table[name] ? value === undefined : joined) return { bad: a };
    out.push({ name, value });
  }
  return { out };
}

function held(args, n) {
  if (!n) return args;
  const cap = (v) => (Number(v) > 0 ? String(Math.min(n, Number(v))) : v);
  return args.map((a, i) => {
    if (/^(-j|--jobs|--test-threads)$/.test(args[i - 1] ?? '')) return cap(a);
    return a.replace(/^(-j|--jobs=|--test-threads=)(\d+)$/, (_, flag, v) => flag + cap(v));
  });
}

function configured(root, env) {
  let text;
  try { text = fs.readFileSync(path.join(root, '.config', 'nextest.toml'), 'utf8'); } catch { return 0; }
  const said = {};
  let table = '';
  for (const line of text.split('\n')) {
    table = /^\s*\[+\s*([\w.-]+)/.exec(line)?.[1] ?? table;
    const m = /^\s*test-threads\s*=\s*(-?\d+)/.exec(line);
    if (m) said[table] = Number(m[1]);
  }
  const v = said[`profile.${env.NEXTEST_PROFILE || 'default'}`] ?? said['profile.default'] ?? 0;
  return v < 0 ? Math.max(1, os.availableParallelism() + v) : v;
}

function ownHarness(manifest, benches) {
  let table = '';
  return fs.readFileSync(manifest, 'utf8').split('\n').some((line) => {
    table = /^\s*\[+\s*([\w.-]+)/.exec(line)?.[1] ?? table;
    return /\bharness\s*=\s*false/.test(line) && (benches || table !== 'bench');
  });
}

function selected(meta, options, from) {
  const values = (...names) => options.filter((o) => names.includes(o.name)).map((o) => o.value);
  const named = values('-p', '--package');
  const excluded = values('--exclude');
  const real = (p) => { try { return fs.realpathSync.native(p).toLowerCase(); } catch { return path.resolve(p).toLowerCase(); } };
  let list = meta.packages;
  if (named.length) list = list.filter((p) => named.some((n) => /[*?[/#:]/.test(n) || n.replace(/@.*$/, '') === p.name));
  else if (!options.some((o) => o.name === '--workspace' || o.name === '--all')) {
    let dir = path.resolve(from);
    while (!fs.existsSync(path.join(dir, 'Cargo.toml')) && path.dirname(dir) !== dir) dir = path.dirname(dir);
    const here = list.filter((p) => real(p.manifest_path) === real(path.join(dir, 'Cargo.toml')));
    list = here.length ? here : list.filter((p) => meta.workspace_default_members?.includes(p.id) ?? true);
  }
  return list.filter((p) => !excluded.includes(p.name));
}

export function plan(args, env = process.env, cwd = process.cwd()) {
  const toolchain = args[0]?.startsWith('+') ? [args[0]] : [];
  const rest = args.slice(toolchain.length);
  const end = rest.indexOf('--');
  const before = end < 0 ? rest : rest.slice(0, end);
  const at = before.findIndex((a, i) => !a.startsWith('-') && !GLOBAL_VALUED.includes(before[i - 1]));
  if (!['test', 't'].includes(before[at])) return { cargo: args };
  const grant = least(env.TD_WORKERS, env.SLIPWAY_WORKERS);
  const plain = { cargo: held(args, grant) };
  const cargo = (more, o = {}) => spawnSync('cargo', [...toolchain, ...more], { cwd, env, encoding: 'utf8', maxBuffer: 64 << 20, ...o });
  if (cargo(['nextest', '--version']).status !== 0) return plain;
  const not = (why) => ({ ...plain, why });
  const head = parse(before.filter((_, i) => i !== at), { ...SELECT, ...TARGET, ...BUILD, ...OWN });
  const tail = parse(end < 0 ? [] : rest.slice(end + 1), AFTER);
  if (head.bad ?? tail.bad) return not(`it does not take ${head.bad ?? tail.bad}`);
  const options = head.out.filter((o) => o.name);
  const has = (...names) => options.some((o) => names.includes(o.name));
  const last = (list, ...names) => list.filter((o) => names.includes(o.name)).at(-1)?.value;

  const asked = last(tail.out, '--test-threads') ?? env.RUST_TEST_THREADS;
  if (Number(asked) === 1) return not('one test thread was asked for');

  const manifest = last(options, '--manifest-path');
  const read = cargo(['metadata', '--no-deps', '--format-version', '1', ...(manifest ? ['--manifest-path', manifest] : [])]);
  if (read.status !== 0) return not('cargo cannot read the manifest');
  const meta = JSON.parse(read.stdout);
  const benches = has('--bench', '--benches', '--all-targets') || meta.packages.some((p) => p.targets.some((t) => t.test && t.kind.includes('bench')));
  if (meta.packages.some((p) => ownHarness(p.manifest_path, benches))) return not('a target has its own harness (harness = false)');

  let threads = least(asked, grant);
  const known = least(threads, env.NEXTEST_TEST_THREADS);
  const own = known ? least(known, configured(meta.workspace_root, env)) : 0;
  const jobs = least(last(options, '-j', '--jobs') ?? env.CARGO_BUILD_JOBS, grant);
  const profile = last(options, '--profile');
  const quiet = has('-q', '--quiet') || tail.out.some((o) => o.name === '-q' || o.name === '--quiet');
  const keep = (table) => words(options.filter((o) => Object.hasOwn(table, o.name)));
  const after = [...head.out.filter((o) => !o.name), ...tail.out.filter((o) => !['--test-threads', '-q', '--quiet'].includes(o.name))]
    .flatMap((o) => (o.name ? words([o]) : [o.value]));
  const behind = after.length ? ['--', ...after] : [];
  const onward = has('--no-fail-fast') ? ['--no-fail-fast'] : [];

  const run = [...toolchain, 'nextest', 'run', ...keep({ ...SELECT, ...TARGET, ...BUILD }).map((w) => (w === '--all' ? '--workspace' : w)),
    ...(profile ? ['--cargo-profile', profile] : []), '--no-fail-fast', ...(quiet ? ['--status-level', 'fail'] : []),
    '--no-tests=pass', '--retries=0', '--ignore-default-filter', '--failure-output=immediate-final', ...(own ? ['--test-threads', String(own)] : []), ...behind];
  const docs = !has(...Object.keys(TARGET)) && selected(meta, options, manifest ? path.dirname(path.resolve(cwd, manifest)) : cwd).some((p) => p.targets.some((t) => t.doctest));
  const doc = docs ? [...toolchain, 'test', '--doc', ...keep({ ...SELECT, ...BUILD }), ...(profile ? ['--profile', profile] : []), ...onward, ...(quiet ? ['-q'] : []), ...behind] : null;
  const more = { ...(jobs ? { CARGO_BUILD_JOBS: String(jobs) } : {}), ...(threads ? { RUST_TEST_THREADS: String(threads) } : {}) };
  return { nextest: run, doc, all: Boolean(onward.length), cargo: plain.cargo, env: more };
}

function main(args) {
  const p = plan(args);
  const go = (list, env = process.env) => {
    const ran = spawnSync('cargo', list, { stdio: 'inherit', env });
    if (ran.error) process.stderr.write(`cargo did not start: ${ran.error.message}\n`);
    return ran.status ?? 1;
  };
  if (!p.nextest) {
    if (p.why) process.stderr.write(`nextest: not used, ${p.why}; this runs as cargo test\n`);
    return go(p.cargo);
  }
  const env = { ...process.env, ...p.env };
  process.stderr.write(`nextest: cargo ${p.nextest.join(' ')}${p.doc ? ' ; then the doc tests' : ''}\n`);
  let code = go(p.nextest, env);
  if (code === 2 || code === 104) {
    process.stderr.write(`nextest: it could not run these tests (exit ${code}); this runs as cargo test\n`);
    return go(p.cargo);
  }
  if (p.doc && (code === 0 || (code === 100 && p.all))) {
    const doc = go(p.doc, env);
    code ||= doc;
  }
  return code === 100 ? 101 : code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
