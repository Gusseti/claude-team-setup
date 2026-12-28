// The runner for Vitest (see runner.mjs): `vitest run`. Without names it runs the tests that import, themselves or through
// others, a file the worktree changes against the integration branch (vitest's --changed). Every test runs when a lock
// file, package.json, a tsconfig or a vite config changed. A file that a test only reads from disk is not seen.
// Names: a test file or folder runs as it is, another file runs the tests that import it (vitest related), -t <name>
// filters, --all runs everything, and vitest's options are handed over.
// Workers: vitest-cap.mjs holds maxWorkers to what the run was given; a smaller number, and one file at a time, stay.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bare } from './checks.mjs';
import { failuresOf, git, readJson, slash } from './why-note.mjs';

// Of two suites of 33 and 102 test files on 4 workers, the largest process took 135 and 390 MB; rounded up.
const WORKER_MB = 500;
const CAP = slash(fileURLToPath(new URL('./vitest-cap.mjs', import.meta.url)));
const SEEN = ['package.json', 'vite.config.*', 'vitest.config.*'];
const WHOLE = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|(ts|js)config[^/]*\.json|vite(st)?\.config\.[cm]?[jt]s)$/;
const TEST = /\.(test|spec)(-d)?\.[cm]?[jt]sx?$/;
const VALUED = new Set(['-t', '--testNamePattern', '-c', '--config', '-r', '--root', '--dir', '--project', '--pool', '--environment', '--testTimeout', '--hookTimeout', '--retry', '--bail', '--shard', '--exclude', '--reporter', '--outputFile', '--maxWorkers', '--mode']);
const OPEN = /^(-w|--watch|--ui|--standalone)(=(?!false$).*)?$/;
// What vitest says when it ends without a report because there is nothing to run.
const NONE = /^\s*No (affected test files|changed files|test files) found/m;

const under = (dir, file) => dir === '.' || file === dir || file.startsWith(`${dir}/`);

/** The folders vitest runs in: those with a vite config under a package.json that names vitest, else the package's own. */
function rootsOf(top) {
  const files = git(top, 'ls-files', '-co', '--exclude-standard', '-z', '--', ...SEEN.flatMap((f) => [f, `*/${f}`])).split('\0')
    .filter((f) => f && !/(^|\/)node_modules\//.test(f) && fs.existsSync(`${top}/${f}`));
  const dirs = (test) => files.filter(test).map((f) => path.posix.dirname(f));
  const named = dirs((f) => path.posix.basename(f) === 'package.json').filter((dir) => {
    const p = readJson(`${top}/${dir}/package.json`);
    return !!(p?.dependencies?.vitest ?? p?.devDependencies?.vitest);
  });
  const configs = dirs((f) => path.posix.basename(f) !== 'package.json').filter((dir) => named.some((n) => under(n, dir)));
  const all = [...new Set([...configs, ...named.filter((n) => !configs.some((c) => under(n, c) || under(c, n)))])];
  return all.filter((dir) => !all.some((other) => other !== dir && under(other, dir))).sort();
}

/** The installed vitest a run in this folder gets, as node would find it. */
function bin(ctx, root) {
  for (let dir = path.resolve(ctx.top, root); ; dir = path.dirname(dir)) {
    const at = path.join(dir, 'node_modules', 'vitest', 'vitest.mjs');
    if (fs.existsSync(at)) return slash(at);
    if (dir === path.dirname(dir)) ctx.stop(`vitest is not installed for ${root === '.' ? ctx.top : root}: no node_modules/vitest there or above it`);
  }
}

function words(ctx) {
  const got = { all: false, names: [], options: [] };
  for (let i = 0; i < ctx.args.length; i++) {
    const a = ctx.args[i];
    if (a === '--all') got.all = true;
    else if (OPEN.test(a)) ctx.stop(`${a} keeps vitest open and would hold the place in the queue: start vitest yourself for that`);
    else if (a === '--run' || a === '--changed') continue;
    else if (a.startsWith('-')) {
      got.options.push(a);
      if (VALUED.has(a)) got.options.push(ctx.args[++i] ?? ctx.stop(`${a} needs a value`));
    } else got.names.push(a);
  }
  return got;
}

/** What the named files and folders are, per root: all of it, or folders, test files and other files. */
function namedPicks(ctx, roots, names) {
  const picks = new Map();
  const pick = (root) => picks.get(root) ?? picks.set(root, { all: false, folders: [], tests: [], sources: [] }).get(root);
  for (const name of names) {
    const file = ctx.file(name);
    if (!file) ctx.stop(`no such file or folder: ${name} (a test name goes with -t)`);
    const folder = fs.statSync(`${ctx.top}/${file}`).isDirectory();
    const inside = folder ? roots.filter((r) => under(file, r)) : [];
    for (const r of inside) pick(r).all = true;
    if (inside.length) continue;
    const root = roots.find((r) => under(r, file));
    if (root === undefined) ctx.stop(`no Vitest project holds ${name}`);
    pick(root)[folder ? 'folders' : TEST.test(file) ? 'tests' : 'sources'].push(`${ctx.top}/${file}`);
  }
  return picks;
}

function plan(ctx) {
  const { all, names, options } = words(ctx);
  const roots = rootsOf(ctx.top);
  const notes = [];
  const steps = [];
  const where = (root) => (root === '.' ? '' : ` in ${root}`);
  const step = (root, ...what) => steps.push({
    cwd: root === '.' ? ctx.top : `${ctx.top}/${root}`,
    top: ctx.top,
    argv: [process.execPath, bin(ctx, root), ...what, ...options, ...ctx.rest],
    // How the run is named to the reader: no folders of this machine, and a short commit.
    said: `vitest ${[...what, ...options, ...ctx.rest].join(' ').split(`${ctx.top}/`).join('').replace(/(--changed=\w{8})\w+/, '$1')}${where(root)}`,
  });
  let changedOnly = false;
  if (all || options.some((o) => o.startsWith('--changed='))) {
    if (names.length) ctx.stop('name files, or --all or --changed=<ref>, not both');
    for (const root of roots) step(root, 'run');
  } else if (names.length) {
    for (const [root, p] of namedPicks(ctx, roots, names)) {
      if (p.all) { step(root, 'run'); continue; }
      if (p.sources.length) step(root, 'related', '--run', ...p.sources, ...p.tests);
      const run = [...p.folders, ...(p.sources.length ? [] : p.tests)];
      if (run.length) step(root, 'run', ...run);
    }
  } else {
    const changed = ctx.changed();
    if (changed.why) {
      notes.push(`this runs every test, because ${changed.why}`);
      for (const root of roots) step(root, 'run');
    } else {
      if (!changed.files.length) ctx.stop(`this worktree changes nothing against origin/${changed.branch}: name files, or --all`);
      for (const root of roots) {
        const whole = changed.files.find((f) => WHOLE.test(f) && (under(root, f) || under(path.posix.dirname(f), root)));
        if (whole) {
          notes.push(`every test${where(root)}, because ${whole} changed`);
          step(root, 'run');
        } else step(root, 'run', `--changed=${changed.base}`, '--passWithNoTests');
      }
      changedOnly = steps.every((s) => s.argv.includes('--passWithNoTests'));
      notes.push(`no file named, so this runs what your changes touch: ${steps.map((s) => s.said).join(' ; ')}`);
    }
  }
  const command = steps.map((s) => s.said).join(' ; ');
  return {
    label: steps[0].said + (steps.length > 1 ? ` (+${steps.length - 1})` : ''),
    command,
    steps,
    notes,
    mb: WORKER_MB,
    none: changedOnly ? 'no test imports what this worktree changes: name files, or --all' : '',
  };
}

/** A failure as `slipway why` shows it: the message without its stack, and the first line of it that is in this repository. */
function placed(failure, top) {
  const lines = bare(failure.message).split(/\r?\n/);
  let at;
  for (const line of lines) {
    const m = /^\s+at (?:.*?\()?(?:file:\/\/)?(.+?):(\d+):\d+\)?\s*$/.exec(line);
    if (!m) continue;
    const file = slash(path.relative(top, m[1].replace(/^\/(?=[A-Za-z]:)/, '')));
    if (file.startsWith('..') || path.isAbsolute(file) || file.includes('node_modules/') || !fs.existsSync(`${top}/${file}`)) continue;
    at = { file, line: Number(m[2]) };
    break;
  }
  const message = lines.filter((l) => !/^\s+at /.test(l)).join('\n').split(`${top}/`).join('').trim();
  return { ...failure, message, ...(at ? { at } : {}) };
}

function read(step, text) {
  const result = readJson(step.report);
  // No report: either there was nothing to run, or vitest broke, and then its exit code and the log say it.
  if (!result) return NONE.test(bare(text)) ? { failures: [], passed: 0, failed: 0, skipped: 0 } : null;
  return {
    failures: failuresOf(result, step.top).map((f) => placed(f, step.top)),
    passed: result.numPassedTests,
    failed: result.numFailedTests,
    skipped: result.numPendingTests + result.numTodoTests,
  };
}

/** The reporters: vitest's own output for the log, its JSON for the summary, and the one that holds the workers. */
function argv(list, n, step) {
  const own = list.some((a) => /^--reporter(=|$)/.test(a)) ? [] : ['--reporter=default'];
  return [...list, ...own, '--reporter=json', `--outputFile.json=${step.report}`, `--reporter=${CAP}`];
}

export default {
  tool: 'vitest',
  used: (ctx) => rootsOf(ctx.top).length > 0,
  plan,
  // JT_WORKERS: a config of a project may read it, as heavy.sh sets it too.
  workers: (n) => ({ JT_WORKERS: String(n), NO_COLOR: '1' }),
  argv,
  read,
};
