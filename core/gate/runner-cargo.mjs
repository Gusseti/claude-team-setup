// The runner for Rust (see runner.mjs): `cargo test`. Without names it runs what the worktree changes against the
// integration branch:
//   a file of a package           that package and every package that depends on it by path
//   a test target tests/<x>.rs    only that target; another file under tests/, benches/ or examples/: that package only
//   Cargo.lock, the workspace's Cargo.toml, rust-toolchain, .cargo/config, a file in no package: the whole workspace
//   *.md, docs/, a dot folder outside the packages, and files outside every workspace: nothing
//   a file that a .rs file names (include_str!, a fixture; of a .rs file: #[path] or include!): also the packages that
//   name it and, as for a source file, those that depend on them
// Names: a file or folder runs its package (a test target only itself), -t <name> filters, --all runs everything, -p and
// cargo's other choices of targets are handed over as they are, and what stands behind -- goes to the test programs.
// Workers: CARGO_BUILD_JOBS and RUST_TEST_THREADS. Run slipway test on one target folder one at a time (cargo-turn.sh).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { slash } from './why-note.mjs';

// A build takes more per worker than jest (700 MB): `cargo test --no-run -j 4` of a middle-sized app peaked at 4.5 GB.
const WORKER_MB = 1200;
const CARGO_TEST = fileURLToPath(new URL('./cargo-test.mjs', import.meta.url));
const VALUED = new Set(['-p', '--package', '--test', '--bin', '--example', '--bench', '--features', '-F', '--profile', '--target', '--target-dir', '--exclude', '-j', '--jobs', '--manifest-path', '--color', '--config', '-Z', '--message-format']);
const CHOOSES = /^(-p.*|--package|--workspace|--all-targets|--test|--tests|--lib|--bins|--bin|--doc|--example|--examples|--bench|--benches|--manifest-path)(=|$)/;
const WHOLE = /^(?:(.*)\/)?(?:Cargo\.lock|rust-toolchain(?:\.toml)?|\.cargo\/config(?:\.toml)?)$/;
const PROSE = /\.md$|(^|\/)\.[^/]+\/|^docs\//i;
const OWN = /^(?:src|tests|benches|examples)\/|^(?:build\.rs|Cargo\.toml)$/;

const under = (dir, file) => dir === '.' || file === dir || file.startsWith(`${dir}/`);
const within = (dir, file) => (dir === '.' ? file : file.slice(dir.length + 1));
const depth = (dir) => (dir === '.' ? 0 : dir.split('/').length);
const deepest = (list, file, dirOf) => list.filter((x) => under(dirOf(x), file)).sort((a, b) => depth(dirOf(b)) - depth(dirOf(a)))[0];
const lines0 = (top, ...args) => execFileSync('git', ['-C', top, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean);
const manifests = (top) => lines0(top, 'ls-files', '-co', '--exclude-standard', '-z', '--', 'Cargo.toml', '*/Cargo.toml').filter((f) => fs.existsSync(`${top}/${f}`));

/** A path cargo names, as a path from the top. */
function fromTop(top, file) {
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  return slash(path.relative(real(top), real(file))) || '.';
}

/** Every cargo workspace of the worktree, with its packages; folders and files are paths from the top. */
function workspaces(ctx) {
  const found = [];
  const members = new Set();
  for (const file of manifests(ctx.top).sort((a, b) => depth(a) - depth(b))) {
    const dir = path.posix.dirname(file);
    if (members.has(dir)) continue;
    const r = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], { cwd: `${ctx.top}/${dir}`, encoding: 'utf8', maxBuffer: 64 << 20 });
    if (r.error) ctx.stop(`cargo did not start: ${r.error.message}`);
    if (r.status) {
      // A manifest inside a workspace that is no member of it (a fixture, a vendored copy) is not a project of its own.
      if (found.some((w) => under(w.root, dir))) continue;
      ctx.stop(`cargo cannot read ${file} (TEAM_TEST_CMD can name another command): ${r.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
    }
    const meta = JSON.parse(r.stdout);
    const root = fromTop(ctx.top, meta.workspace_root);
    if (found.some((w) => w.root === root)) continue;
    const packages = meta.packages.map((p) => ({
      name: p.name,
      dir: fromTop(ctx.top, path.dirname(p.manifest_path)),
      targets: p.targets.map((t) => ({ name: t.name, kind: t.kind, src: fromTop(ctx.top, t.src_path) })),
      // Without a path: by name, as `[patch]` puts a package of the worktree in its place.
      deps: p.dependencies.map((d) => ({ name: d.name, dir: d.path ? fromTop(ctx.top, d.path) : null, dev: d.kind === 'dev' })),
    }));
    for (const p of packages) members.add(p.dir);
    found.push({ root, target: slash(meta.target_directory), packages });
  }
  return found;
}

/** The packages whose Rust sources name this file: compiled in (include_str!) or read by a test. */
function namedBy(top, spaces, file) {
  const name = path.posix.basename(file);
  // A Rust file is named by many words; only these two take it into another package.
  const how = name.endsWith('.rs') ? ['-E', '-e', `(#\\[[[:space:]]*path[[:space:]]*=|include![[:space:]]*[([{]).*${name.replace(/[.[\]()*+?{}|^$\\]/g, '\\$&')}"`] : ['-F', '-e', name];
  const r = spawnSync('git', ['-C', top, 'grep', '-lz', '--untracked', ...how, '--', '*.rs'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  // 1 is no match; a search that failed says nothing, so everything runs.
  if (r.status !== 0 && r.status !== 1) return spaces.flatMap((w) => w.packages.map((pkg) => ({ w, pkg })));
  return r.stdout.split('\0').filter(Boolean).flatMap((source) => {
    const w = deepest(spaces, source, (x) => x.root);
    const pkg = w && deepest(w.packages, source, (p) => p.dir);
    return pkg ? [{ w, pkg }] : [];
  });
}

/** What the changed files touch: per workspace, why all of it runs, or its packages and test targets. */
function touched(top, spaces, files) {
  const picks = new Map(spaces.map((w) => [w, { why: '', packages: new Set(), tests: new Map() }]));
  const changed = [];
  const all = (w, why) => { picks.get(w).why ||= why; };
  for (const file of files) {
    const whole = WHOLE.exec(file);
    if (whole) {
      const dir = whole[1] ?? '.';
      for (const w of spaces) if (under(dir, w.root) || under(w.root, dir)) all(w, `${file} changed`);
      continue;
    }
    // Before the rules below: a file of one package, prose or a file outside every workspace can be compiled into another.
    if (!/(^|\/)Cargo\.toml$/.test(file)) {
      // Of a .rs file only another package's use counts: its own is what the rules below say.
      const own = file.endsWith('.rs') ? spaces.flatMap((x) => x.packages).filter((p) => under(p.dir, file)).sort((a, b) => depth(b.dir) - depth(a.dir))[0]?.dir : null;
      changed.push(...namedBy(top, spaces, file).filter((u) => u.pkg.dir !== own));
    }
    const w = deepest(spaces, file, (x) => x.root);
    if (!w) continue;
    if (file === (w.root === '.' ? 'Cargo.toml' : `${w.root}/Cargo.toml`)) { all(w, `${file} changed`); continue; }
    let pkg = deepest(w.packages, file, (p) => p.dir);
    // A package at the top of its workspace does not own every file below it, only its own folders.
    if (pkg && pkg.dir === w.root && !OWN.test(within(pkg.dir, file))) {
      if (PROSE.test(within(pkg.dir, file))) continue;
      if (w.packages.length > 1) pkg = null;
    }
    if (!pkg) {
      if (!PROSE.test(within(w.root, file))) all(w, `${file} is in no package, and a test may read it`);
      continue;
    }
    const test = pkg.targets.find((t) => t.kind.includes('test') && t.src === file);
    if (test) picks.get(w).tests.set(pkg.name, (picks.get(w).tests.get(pkg.name) ?? new Set()).add(test.name));
    else if (/^(tests|benches|examples)\//.test(within(pkg.dir, file))) picks.get(w).packages.add(pkg.name);
    else changed.push({ w, pkg });
  }
  // Who depends on a changed package runs too; who only tests with it (dev-dependency) passes it on to nobody.
  const seen = new Set();
  while (changed.length) {
    const { w, pkg } = changed.pop();
    picks.get(w).packages.add(pkg.name);
    if (seen.has(pkg.dir)) continue;
    seen.add(pkg.dir);
    for (const other of spaces) {
      for (const p of other.packages) {
        const uses = p.deps.filter((d) => (d.dir ? d.dir === pkg.dir : d.name === pkg.name));
        if (!uses.length) continue;
        if (uses.some((d) => !d.dev)) changed.push({ w: other, pkg: p });
        else picks.get(other).packages.add(p.name);
      }
    }
  }
  return picks;
}

/** What the named files and folders are, in the same shape. */
function namedPicks(ctx, spaces, names) {
  const picks = new Map(spaces.map((w) => [w, { why: '', packages: new Set(), tests: new Map() }]));
  for (const name of names) {
    const file = ctx.file(name);
    if (!file) ctx.stop(`no such file or folder: ${name} (a test name goes with -t)`);
    const folder = fs.statSync(`${ctx.top}/${file}`).isDirectory();
    let some = false;
    for (const w of spaces) {
      let inside = folder ? w.packages.filter((p) => under(file, p.dir)) : [];
      if (!inside.length && deepest(spaces, file, (x) => x.root) === w) inside = [deepest(w.packages, file, (p) => p.dir)].filter(Boolean);
      for (const pkg of inside) {
        some = true;
        const test = !folder && pkg.targets.find((t) => t.kind.includes('test') && t.src === file);
        if (test) picks.get(w).tests.set(pkg.name, (picks.get(w).tests.get(pkg.name) ?? new Set()).add(test.name));
        else picks.get(w).packages.add(pkg.name);
      }
    }
    if (!some) ctx.stop(`no Rust package holds ${name}`);
  }
  return picks;
}

function words(ctx) {
  const got = { all: false, chosen: false, names: [], filters: [], options: [] };
  for (let i = 0; i < ctx.args.length; i++) {
    const a = ctx.args[i];
    if (a === '--all') got.all = true;
    else if (a === '-t' || a === '--testNamePattern') got.filters.push(ctx.args[++i] ?? ctx.stop(`${a} needs a name`));
    else if (a.startsWith('--testNamePattern=')) got.filters.push(a.slice(a.indexOf('=') + 1));
    else if (a === '-q' || a === '--quiet') continue;
    else if (a.startsWith('-')) {
      got.chosen ||= CHOOSES.test(a);
      got.options.push(a);
      if (VALUED.has(a)) got.options.push(ctx.args[++i] ?? ctx.stop(`${a} needs a value`));
    } else got.names.push(a);
  }
  return got;
}

function plan(ctx) {
  const { all, chosen, names, filters, options } = words(ctx);
  const spaces = workspaces(ctx);
  if (!spaces.length) ctx.stop('no cargo workspace found');
  const after = [...filters, ...ctx.rest];
  const notes = [];
  const steps = [];
  const step = (w, which) => steps.push({
    cwd: w.root === '.' ? ctx.top : `${ctx.top}/${w.root}`,
    argv: ['cargo', 'test', '--no-fail-fast', ...which, ...options, ...(after.length ? ['--', ...after] : [])],
    top: ctx.top,
    target: w.target,
    targets: w.packages.flatMap((p) => p.targets.map((t) => ({ ...t, pkg: p.name }))),
  });
  const where = (w) => (w.root === '.' ? '' : ` in ${w.root}`);
  if (chosen) {
    if (names.length || all) ctx.stop('name files, or --all, or choose targets as cargo does (-p, --test, ...), not two of them');
    const from = ctx.file(ctx.from) ?? '.';
    const w = deepest(spaces, from, (x) => x.root) ?? (spaces.length === 1 ? spaces[0] : ctx.stop('there is more than one cargo workspace: start this inside the one you mean'));
    step(w, []);
  } else if (all) {
    for (const w of spaces) step(w, ['--workspace']);
  } else {
    let picks;
    if (names.length) picks = namedPicks(ctx, spaces, names);
    else {
      const changed = ctx.changed();
      if (changed.why) {
        notes.push(`this runs every test, because ${changed.why}`);
        picks = new Map(spaces.map((w) => [w, { why: 'all', packages: new Set(), tests: new Map() }]));
      } else {
        picks = touched(ctx.top, spaces, changed.files);
        for (const [w, p] of picks) if (p.why) notes.push(`every test${where(w)}, because ${p.why}`);
      }
    }
    for (const [w, p] of picks) {
      if (p.why) { step(w, ['--workspace']); continue; }
      const whole = [...p.packages].sort();
      if (whole.length === w.packages.length) step(w, ['--workspace']);
      else if (whole.length) step(w, whole.flatMap((n) => ['-p', n]));
      for (const [name, tests] of p.tests) if (!p.packages.has(name)) step(w, ['-p', name, ...[...tests].sort().flatMap((t) => ['--test', t])]);
    }
    if (!steps.length) ctx.stop(`nothing this worktree changes is part of a Rust package: name files, or --all`);
  }
  const said = (s) => s.argv.join(' ');
  if (!names.length && !chosen && !all) notes.push(`no file named, so this runs what your changes touch: ${steps.map(said).join(' ; ')}`);
  return { label: said(steps[0]) + (steps.length > 1 ? ` (+${steps.length - 1})` : ''), command: steps.map(said).join(' ; '), steps, notes, mb: WORKER_MB, locks: [...new Set(steps.map((s) => s.target))] };
}

// --- what failed, from libtest's and rustc's own words ---

const PANIC = /^thread '.*'(?: \(\d+\))? panicked at (.+?):(\d+):\d+:\s*$/;
const STATUS = /^\s*([A-Z][A-Z0-9 +_-]*?) \[[^\]]*\d+s\]\s+(?:\(\s*\d+\/\d+\)\s+)?(\S+) (\S+)$/;
const GREEN = /^(PASS|SLOW|LEAK|SKIP|FLAKY)$/;

function read(step, text) {
  const all = text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const failures = [];
  const total = { passed: 0, failed: 0, skipped: 0 };
  const top = step.top;
  const at = (file, line) => {
    const rel = fromTop(top, path.resolve(step.cwd, file));
    return { file: rel.startsWith('..') || path.isAbsolute(rel) ? slash(file) : rel, line: Number(line) };
  };
  const add = (f) => { if (!failures.some((x) => x.suite === f.suite && x.name === f.name && x.message === f.message && x.at?.file === f.at?.file && x.at?.line === f.at?.line)) failures.push(f); };

  const failure = (name, block) => {
    const panic = block.findIndex((l) => PANIC.test(l));
    let said = panic < 0 ? block : block.slice(panic + 1);
    // why: other notes say what is wrong (a #[should_panic] that did not panic).
    const note = said.findIndex((l) => /^note: (run with|Some details)|^stack backtrace:/.test(l));
    if (note >= 0) said = said.slice(0, note);
    said = said.filter((l) => l.trim());
    const found = panic < 0 ? block.map((l) => /did not panic as expected at (.+?):(\d+):\d+/.exec(l)).find(Boolean) : PANIC.exec(block[panic]);
    const doc = /^(.+?) - .*\(line (\d+)\)$/.exec(name);
    return { name: name.replace(/ - compile( fail)?$/, ''), message: (panic < 0 ? said.slice(-6) : said.slice(0, 8)).join('\n') || 'failed, and said nothing', ...(doc ? { at: at(doc[1], doc[2]) } : found ? { at: at(found[1], found[2]) } : {}) };
  };

  const source = (id) => {
    const [pkg, program] = id.split('::');
    const [kind, name] = program?.includes('/') ? program.split('/') : ['test', program];
    return step.targets.find((t) => t.pkg === pkg && (program ? t.name === name && t.kind.includes(kind) : !t.kind.some((k) => /^(bin|test|example|bench|custom-build)$/.test(k))))?.src ?? id;
  };
  // why: nextest indents what a red test wrote, so its block ends at the next status line or unindented one.
  const nextest = (i, id, name) => {
    const block = [];
    while (++i < all.length && !STATUS.test(all[i]) && !/^\S|^\s+(Summary \[|Doc-tests )/.test(all[i])) block.push(all[i].replace(/^ {1,4}/, ''));
    const err = block.findIndex((l) => /^\s*stderr (───|---)/.test(l));
    const panicked = block.some((l) => PANIC.test(l) || l.includes('did not panic as expected'));
    const how = block.filter((l) => /^\s*- with /.test(l)).map((l) => l.trim());
    const rest = panicked || err < 0 ? block : block.slice(err + 1);
    const found = failure(name, rest.filter((l) => !/^\s*(stdout|stderr) (───|---)/.test(l)));
    add({ suite: source(id), ...found, ...(how.length && !panicked ? { message: [...how, found.message].join('\n') } : {}) });
  };

  let part = null; // the test program whose output this is
  const close = () => {
    if (!part) return;
    for (const name of part.red) if (!part.found.some((f) => f.name === name)) part.found.push({ name, message: 'failed; what it printed is in the log' });
    if (part.crashed && !part.counted) part.found.push({ name: '', message: `the test program ended without a result: ${part.crashed}` });
    // Cargo names a program from its package's folder: of several with that name, its rerun line says whose this is.
    const suite = part.targets.length === 1 ? part.targets[0].src : part.targets.find((t) => t.pkg === part.pkg)?.src ?? part.suite;
    for (const f of part.found) add({ suite, ...f });
    part = null;
  };
  const open = (suite, targets = []) => { close(); part = { suite, targets, pkg: '', found: [], section: '', red: new Set(), counted: false, crashed: '' }; };

  for (let i = 0; i < all.length; i++) {
    const line = all[i];
    let m;
    if ((m = STATUS.exec(line))) {
      if (!GREEN.test(m[1])) nextest(i, m[2], m[3]);
    } else if ((m = /^\s+Summary \[[^\]]*\] \d+(?:\/\d+)? tests? run: (.+)$/.exec(line))) {
      const count = (words) => [...m[1].matchAll(new RegExp(`(\\d+) (?:${words})\\b`, 'g'))].reduce((n, x) => n + Number(x[1]), 0);
      total.passed += count('passed');
      total.failed += count('failed|exec failed|timed out');
      total.skipped += count('skipped');
    } else if ((m = /^\s+Running (?:unittests )?(.+) \((.+)\)\s*$/.exec(line))) {
      const file = slash(m[1]);
      const program = path.basename(slash(m[2])).replace(/(-[0-9a-f]{16})?(\.exe)?$/, '').replace(/-/g, '_');
      open(file, step.targets.filter((t) => t.name.replace(/-/g, '_') === program && (t.src === file || t.src.endsWith(`/${file}`))));
    } else if ((m = /^\s+Doc-tests (\S+)/.exec(line))) {
      open(`doc tests of ${m[1]}`);
    } else if (!part) {
      // Before the first program runs: what the compiler refused.
      if (!(m = /^error(\[E\d+\])?: (.+)$/.exec(line))) continue;
      const found = all.slice(i + 1, i + 6).map((l) => /^\s*--> (.+?):(\d+):\d+/.exec(l)).find(Boolean);
      if (found) { const place = at(found[1], found[2]); add({ suite: place.file, name: '', message: `${m[1] ?? ''} ${m[2]}`.trim(), at: place }); }
    } else if ((m = /^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored;/.exec(line))) {
      part.counted = true;
      total.passed += Number(m[1]);
      total.failed += Number(m[2]);
      total.skipped += Number(m[3]);
    } else if ((m = /to rerun pass `(?:-p|--package) ([^ @`]+)/.exec(line))) {
      part.pkg = m[1];
    } else if (/^(successes|failures):$/.test(line)) {
      // With --show-output a passed test has a block as a failed one does.
      part.section = line;
    } else if ((m = /^test (.+?)(?: - should panic| - compile fail| - compile)? \.\.\. FAILED$/.exec(line))) {
      part.red.add(m[1]);
    } else if ((m = /process didn't exit successfully: .*\((.+)\)\s*$/.exec(line))) {
      part.crashed = m[1];
    } else if (part.section !== 'successes:' && (m = /^---- (.+) stdout ----$/.exec(line))) {
      const name = m[1];
      const block = [];
      while (i + 1 < all.length && !/^---- .+ stdout ----$|^failures:$|^test result: /.test(all[i + 1])) block.push(all[++i]);
      part.found.push(failure(name, block));
    }
  }
  close();
  return { failures, ...total };
}

function workers(n, env) {
  const most = (key) => String(Math.min(n, Number(env[key]) > 0 ? Number(env[key]) : n));
  return { CARGO_BUILD_JOBS: most('CARGO_BUILD_JOBS'), RUST_TEST_THREADS: most('RUST_TEST_THREADS'), CARGO_TERM_COLOR: 'never' };
}

export default { tool: 'cargo', used: (ctx) => manifests(ctx.top).length > 0, plan, workers, argv: (list) => [process.execPath, CARGO_TEST, ...list.slice(1)], read };
