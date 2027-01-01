// The runner for Vitest (see runner.mjs): `vitest run`. Without names it runs the tests that import, themselves or through
// others, a file the worktree changes against the integration branch (vitest's --changed). Every test runs when a lock
// file, package.json, a tsconfig or a vite config changed, when a file is deleted or renamed, when the project has type
// tests (*.test-d.*), and always with vitest 4 and older, whose --changed misses more. A file that a test only reads from disk is not seen.
// Names: a test file or folder runs as it is, another file runs the tests that import it (vitest related), -t <name>
// filters, --all runs everything, and vitest's options are handed over. A named file or folder of which no test ran
// makes the run red.
// One project per repository: one folder holds the vite or vitest config and the package.json that names vitest. Where
// more than one folder does, nothing runs: TEAM_TEST_CMD says what to run there.
// Workers: vitest-cap.mjs holds maxWorkers to what the run was given; a smaller number, and one file at a time, stay.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bare } from './checks.mjs';
import { failuresOf, git, readJson, slash } from './why-note.mjs';

// Of two suites of 33 and 102 test files on 4 workers, the largest process took 135 and 390 MB; rounded up.
const WORKER_MB = 500;
const CAP = slash(fileURLToPath(new URL('./vitest-cap.mjs', import.meta.url)));
const SEEN = ['package.json', 'vite.config.*', 'vitest.config.*', 'vitest.workspace.*'];
const WHOLE = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|(ts|js)config[^/]*\.json|[^/]*vite[^/]*\.config[^/]*\.[cm]?[jt]s|vitest\.(shared|workspace)[^/]*\.[cm]?[jt]s)$/;
const TEST = /\.(test|spec)(-d)?\.[cm]?[jt]sx?$/;
const VALUED = new Set(['-t', '--testNamePattern', '-c', '--config', '-r', '--root', '--dir', '--project', '--pool', '--environment', '--testTimeout', '--hookTimeout', '--retry', '--bail', '--shard', '--exclude', '--reporter', '--outputFile', '--maxWorkers', '--mode']);
const OPEN = /^(-w|--watch|--ui|--standalone)(=(?!false$).*)?$/;
// What vitest says when it ends without a report because there is nothing to run.
const NONE = /^\s*No (affected test files|changed files|test files) found/m;

const under = (dir, file) => dir === '.' || file === dir || file.startsWith(`${dir}/`);

const found = (top, patterns) => git(top, 'ls-files', '-co', '--exclude-standard', '-z', '--', ...patterns.flatMap((f) => [f, `*/${f}`])).split('\0')
  .filter((f) => f && !/(^|\/)node_modules\//.test(f) && fs.existsSync(`${top}/${f}`));

/**
 * The folders that have a vite or vitest config, or a package.json with vitest among its packages or scripts; none where
 * no package.json has it among its packages.
 */
function folders(top) {
  let installed = false;
  const dirs = found(top, SEEN).filter((f) => {
    if (path.posix.basename(f) !== 'package.json') return true;
    const p = readJson(`${top}/${f}`);
    const has = !!(p?.dependencies?.vitest ?? p?.devDependencies?.vitest);
    installed ||= has;
    return has || /\bvitest\b/.test(JSON.stringify(p?.scripts ?? {}));
  }).map((f) => path.posix.dirname(f));
  return installed ? [...new Set(dirs)].sort() : [];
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

/** What the named files and folders are: the whole project, or folders and test files, and other files. */
function namedPicks(ctx, root, names) {
  const picks = { all: false, want: [], sources: [] };
  for (const name of names) {
    const file = ctx.file(name);
    if (!file) ctx.stop(`no such file or folder: ${name} (a test name goes with -t)`);
    const folder = fs.statSync(`${ctx.top}/${file}`).isDirectory();
    if (folder && under(file, root)) picks.all = true;
    else if (!under(root, file)) ctx.stop(`${name} is outside the Vitest project in ${root}`);
    else if (folder) picks.want.push(`${ctx.top}/${file}/`);
    else if (TEST.test(file)) picks.want.push(`${ctx.top}/${file}`);
    else picks.sources.push(file);
  }
  return picks;
}

function plan(ctx) {
  const { all, names, options } = words(ctx);
  const dirs = folders(ctx.top);
  if (dirs.length > 1) {
    ctx.stop(`more than one folder has Vitest or a Vite config (${dirs.slice(0, 4).join(', ')}${dirs.length > 4 ? ', ...' : ''}), and slipway test runs one Vitest project per repository: name the command that runs all your tests in TEAM_TEST_CMD, in .claude/team-setup.env`);
  }
  const [root] = dirs;
  const notes = [];
  const steps = [];
  const step = (what, more = {}) => steps.push({
    cwd: root === '.' ? ctx.top : `${ctx.top}/${root}`,
    top: ctx.top,
    argv: [process.execPath, bin(ctx, root), ...what, ...options, ...ctx.rest],
    // How the run is named to the reader: no folders of this machine, and a short commit.
    said: `vitest ${[...what, ...options, ...ctx.rest].join(' ').split(`${ctx.top}/`).join('').replace(/(--changed=\w{8})\w+/, '$1')}${root === '.' ? '' : ` in ${root}`}`,
    ...more,
  });
  let changedOnly = false;
  if (all || options.some((o) => o.startsWith('--changed='))) {
    if (names.length) ctx.stop('name files, or --all or --changed=<ref>, not both');
    step(['run']);
  } else if (names.length) {
    const p = namedPicks(ctx, root, names);
    for (const source of p.sources) step(['related', '--run', `${ctx.top}/${source}`, '--passWithNoTests'], { source });
    // A whole run has the named files in it, or says which one it left out.
    if (p.all) step(['run'], { want: p.want });
    else if (p.want.length) step(['run', ...p.want.map((w) => w.replace(/\/$/, ''))], { want: p.want });
  } else {
    const changed = ctx.changed();
    if (changed.why) {
      notes.push(`this runs every test, because ${changed.why}`);
      step(['run']);
    } else {
      if (!changed.files.length) ctx.stop(`this worktree changes nothing against origin/${changed.branch}: name files, or --all`);
      const config = changed.files.find((f) => WHOLE.test(f) && (under(root, f) || under(path.posix.dirname(f), root)));
      const version = readJson(path.join(path.dirname(bin(ctx, root)), 'package.json'))?.version ?? 'of an unknown version';
      // --changed follows the imports of today: not to a file that is gone, nor from a type test to the types it imports.
      const gone = changed.files.find((f) => !fs.existsSync(`${ctx.top}/${f}`));
      const why = (config && `${config} changed`)
        || (gone && `${gone} is deleted or renamed, and vitest does not pick every test that loads it`)
        || (found(ctx.top, ['*.test-d.*', '*.spec-d.*']).length > 0 && 'the project has type tests, which vitest does not pick by the types they import')
        || (!(Number.parseInt(version, 10) >= 5) && `vitest ${version} does not see every changed file, as 5 and newer do`);
      changedOnly = !why;
      if (why) notes.push(`every test, because ${why}`);
      step(why ? ['run'] : ['run', `--changed=${changed.base}`, '--passWithNoTests']);
      notes.push(`no file named, so this runs what your changes touch: ${steps[0].said}`);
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
  // An error in a hook of a describe leaves no message in the report.
  return { ...failure, message: message || 'it failed outside its tests: see the log', ...(at ? { at } : {}) };
}

const seen = (file) => (process.platform === 'win32' ? slash(file).toLowerCase() : slash(file));

function read(step, text) {
  const result = readJson(step.report);
  // No report: either there was nothing to run, or vitest broke, and then its exit code and the log say it.
  if (!result && !NONE.test(bare(text))) return null;
  const ran = (result?.testResults ?? []).map((r) => seen(r.name));
  // Names are only filters for vitest: a named file outside what its config includes is left out without a word.
  const left = (step.want ?? []).filter((w) => !ran.some((n) => (w.endsWith('/') ? n.startsWith(seen(w)) : n === seen(w))));
  const counts = {
    passed: result?.numPassedTests ?? 0,
    failed: result?.numFailedTests ?? 0,
    skipped: (result?.numPendingTests ?? 0) + (result?.numTodoTests ?? 0),
  };
  return {
    ...counts,
    failures: [
      ...(result ? failuresOf(result, step.top).map((f) => placed(f, step.top)) : []),
      ...left.map((w) => ({ suite: w.slice(step.top.length + 1), name: '', message: 'named, but vitest ran no test of it: outside what the config includes, or without a test' })),
    ],
    // The named source file whose tests this step ran.
    source: ran.length ? step.source : undefined,
  };
}

/** The named source files for which no step ran a test. */
function missed(steps, reads) {
  return [...new Set(steps.map((s) => s.source).filter(Boolean))].filter((source) => !reads.some((r) => r?.source === source))
    .map((source) => ({ suite: source, name: '', message: 'no test imports this file, so nothing ran for it: name its test file, or --all' }));
}

/** The reporters: vitest's own output for the log, its JSON for the summary, and the one that holds the workers. */
function argv(list, n, step) {
  const own = list.some((a) => /^--reporter(=|$)/.test(a)) ? [] : ['--reporter=default'];
  return [...list, ...own, '--reporter=json', `--outputFile.json=${step.report}`, `--reporter=${CAP}`];
}

export default {
  tool: 'vitest',
  used: (ctx) => folders(ctx.top).length > 0,
  plan,
  // JT_WORKERS: a config of a project may read it, as heavy.sh sets it too.
  workers: (n) => ({ JT_WORKERS: String(n), NO_COLOR: '1' }),
  argv,
  read,
  missed,
};
