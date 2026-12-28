// The runner for Vitest (see runner.mjs): `vitest run`. Without names it runs the tests that import, themselves or through
// others, a file the worktree changes against the integration branch (vitest's --changed). Every test runs when a lock
// file, package.json, a tsconfig or a vite config changed, and always with vitest 4 and older, whose --changed misses
// deleted files and more. A file that a test only reads from disk is not seen.
// Names: a test file or folder runs as it is, another file runs the tests that import it (vitest related), -t <name>
// filters, --all runs everything, and vitest's options are handed over. A named file or folder of which no test ran
// makes the run red.
// Several projects: every folder with its own vitest config, vite config with a `test` part or package.json that names
// vitest runs by itself, unless the one above lists it in its `projects`. The one above leaves it out where its config
// is plain (no projects, dir, root or taken-in file); else the folder runs twice. A folder with only a plain vite config
// is part of the one above, and a run of every test is red when none of its tests ran there.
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

const depth = (dir) => (dir === '.' ? 0 : dir.split('/').length);
const found = (top, patterns) => git(top, 'ls-files', '-co', '--exclude-standard', '-z', '--', ...patterns.flatMap((f) => [f, `*/${f}`])).split('\0')
  .filter((f) => f && !/(^|\/)node_modules\//.test(f) && fs.existsSync(`${top}/${f}`));
// Comments are no part of a config. The `//` and `/*` of a glob follow no space, comma or bracket.
const textOf = (top, files) => files.map((f) => fs.readFileSync(`${top}/${f}`, 'utf8')).join('\n')
  .replace(/(?<=^|[\s,[{(])(\/\/.*$|\/\*[\s\S]*?\*\/)/gm, '');
const starts = (file, name) => path.posix.basename(file).startsWith(name);
// --exclude reaches into every project of a config and counts from its dir or root, and a file it takes in may set any
// of them: such a config gets none.
const WIDE = /\b(projects|dir|root|mergeConfig)\b|(\bfrom|\bimport\s*\(?|\brequire\s*\()\s*['"]\.{1,2}\//;

/**
 * Whether the config in `parent` lists `dir` in its `test.projects`. Only the texts that stand directly in that array
 * count. Unsure means no: the folder then runs by itself as well.
 */
function listed(top, configs, parent, dir) {
  const own = configs.filter((f) => path.posix.dirname(f) === parent);
  if (own.some((f) => starts(f, 'vitest.workspace.'))) return false;
  // As vitest picks it: a vitest config wins over a vite config.
  const vitest = own.filter((f) => starts(f, 'vitest.'));
  const text = textOf(top, vitest.length ? vitest : own);
  const at = /\btest\s*:[\s\S]*?\bprojects\s*:\s*\[/.exec(text);
  if (!at || /\b(dir|root)\s*:/.test(text)) return false;
  // The folder, or a config file of it.
  const names = [dir, ...configs.filter((f) => path.posix.dirname(f) === dir)].map((f) => path.posix.relative(parent, f));
  let open = 1;
  let named = false;
  for (const [token, quote] of text.slice(at.index + at[0].length).matchAll(/(['"`])(?:(?!\1)[^\n])*\1|[[\]{}()]/g)) {
    if (!quote) open += '[{('.includes(token) ? 1 : -1;
    else if (open === 1) {
      const not = token[1] === '!';
      const glob = token.slice(not ? 2 : 1, -1).replace(/^\.\//, '').replace(/\/+$/, '');
      const match = new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*|\*/g, (m) => (m === '**' ? '.*' : '[^/]*'))}$`);
      if (!names.some((n) => match.test(n))) continue;
      if (not) return false;
      named = true;
    }
    if (!open) break;
  }
  return named;
}

/**
 * The folders vitest runs in: {dir, nested, covers, tests}. A candidate has a vite config under a package.json that names
 * vitest, or is such a package's own folder. One under another runs by itself when it is a project of its own, has tests
 * (or says what to include) and no running one above lists it. `nested` is what a folder leaves out, `covers` the folders
 * with a plain vite config whose tests it is to run, `tests` whether it has a test file of its own.
 */
function rootsOf(top) {
  const files = found(top, SEEN);
  const configs = files.filter((f) => path.posix.basename(f) !== 'package.json');
  const named = files.filter((f) => path.posix.basename(f) === 'package.json').map((f) => path.posix.dirname(f)).filter((dir) => {
    const p = readJson(`${top}/${dir}/package.json`);
    return !!(p?.dependencies?.vitest ?? p?.devDependencies?.vitest);
  });
  if (!named.length) return [];
  const configured = configs.map((f) => path.posix.dirname(f)).filter((dir) => named.some((n) => under(n, dir)));
  const all = [...new Set([...configured, ...named])].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  const tests = found(top, ['*.test.*', '*.spec.*', '*.test-d.*', '*.spec-d.*']).filter((f) => TEST.test(f));
  const kept = [];
  const plain = [];
  for (const dir of all) {
    const own = configs.filter((f) => path.posix.dirname(f) === dir);
    const text = textOf(top, own);
    const has = tests.some((t) => under(dir, t));
    if (!all.some((a) => a !== dir && under(a, dir))) kept.push(dir);
    else if (!named.includes(dir) && !own.some((f) => starts(f, 'vitest.')) && !/\btest\s*:/.test(text)) {
      if (has) plain.push(dir);
    } else if ((has || /\binclude\s*:/.test(text)) && !kept.some((a) => under(a, dir) && listed(top, configs, a, dir))) kept.push(dir);
  }
  const roots = kept.map((dir) => {
    const nested = kept.filter((d) => d !== dir && under(dir, d));
    const mine = (f) => under(dir, f) && !nested.some((n) => under(n, f));
    // The configs vitest may read for this folder: its own and those above it.
    const read = configs.filter((f) => under(path.posix.dirname(f), dir));
    const wide = read.some((f) => starts(f, 'vitest.workspace.')) || WIDE.test(textOf(top, read));
    return { dir, nested: wide ? [] : nested, covers: plain.filter(mine), tests: tests.some(mine) };
  });
  // A package folder without a config or a test of its own only holds the others.
  return roots.length > 1 ? roots.filter((r) => r.tests || configured.includes(r.dir)) : roots;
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

/** What the named files and folders are, per root: all of it, or folders and test files, and other files. */
function namedPicks(ctx, roots, names) {
  const picks = new Map();
  const pick = (root) => picks.get(root) ?? picks.set(root, { all: false, want: [], sources: [] }).get(root);
  const deepest = [...roots].sort((a, b) => depth(b.dir) - depth(a.dir));
  for (const name of names) {
    const file = ctx.file(name);
    if (!file) ctx.stop(`no such file or folder: ${name} (a test name goes with -t)`);
    const folder = fs.statSync(`${ctx.top}/${file}`).isDirectory();
    const root = deepest.find((r) => under(r.dir, file));
    const inside = folder ? roots.filter((r) => under(file, r.dir)) : [];
    for (const r of inside) pick(r).all = true;
    if (inside.length) {
      // The folder may also hold tests of the project around it.
      const around = deepest.find((r) => r.dir !== file && under(r.dir, file));
      const theirs = found(ctx.top, ['*.test.*', '*.spec.*']).some((t) => under(file, t) && !inside.some((r) => under(r.dir, t)));
      if (around && theirs) pick(around).want.push(`${ctx.top}/${file}/`);
      continue;
    }
    if (!root) ctx.stop(`no Vitest project holds ${name}`);
    if (folder) pick(root).want.push(`${ctx.top}/${file}/`);
    else if (TEST.test(file)) pick(root).want.push(`${ctx.top}/${file}`);
    // A source file: the projects around its own may hold tests that import it too.
    else for (const r of roots.filter((r) => under(r.dir, file))) pick(r).sources.push(file);
  }
  return picks;
}

function plan(ctx) {
  const { all, names, options } = words(ctx);
  const roots = rootsOf(ctx.top);
  const notes = [];
  const steps = [];
  const where = (root) => (root.dir === '.' ? '' : ` in ${root.dir}`);
  const step = (root, what, more = {}) => steps.push({
    cwd: root.dir === '.' ? ctx.top : `${ctx.top}/${root.dir}`,
    top: ctx.top,
    argv: [process.execPath, bin(ctx, root.dir), ...what, ...options, ...root.nested.map((d) => `--exclude=${path.posix.relative(root.dir, d)}/**`), ...ctx.rest],
    // How the run is named to the reader: no folders of this machine, and a short commit.
    said: `vitest ${[...what, ...options, ...ctx.rest].join(' ').split(`${ctx.top}/`).join('').replace(/(--changed=\w{8})\w+/, '$1')}${where(root)}`,
    ...more,
  });
  // A project of several that has no test of its own is no failure when everything runs.
  const whole = (root, more) => step(root, ['run', ...(roots.length > 1 && !root.tests ? ['--passWithNoTests'] : [])], { covers: root.covers, ...more });
  let changedOnly = false;
  if (all || options.some((o) => o.startsWith('--changed='))) {
    if (names.length) ctx.stop('name files, or --all or --changed=<ref>, not both');
    roots.forEach((root) => whole(root));
  } else if (names.length) {
    for (const [root, p] of namedPicks(ctx, roots, names)) {
      for (const source of p.sources) step(root, ['related', '--run', `${ctx.top}/${source}`, '--passWithNoTests'], { source });
      // A whole run has the named files in it, or says which one it left out.
      if (p.all) whole(root, { want: p.want });
      else if (p.want.length) step(root, ['run', ...p.want.map((w) => w.replace(/\/$/, ''))], { want: p.want });
    }
  } else {
    const changed = ctx.changed();
    if (changed.why) {
      notes.push(`this runs every test, because ${changed.why}`);
      roots.forEach((root) => whole(root));
    } else {
      if (!changed.files.length) ctx.stop(`this worktree changes nothing against origin/${changed.branch}: name files, or --all`);
      changedOnly = true;
      for (const root of roots) {
        const config = changed.files.find((f) => WHOLE.test(f) && (under(root.dir, f) || under(path.posix.dirname(f), root.dir)));
        const version = readJson(path.join(path.dirname(bin(ctx, root.dir)), 'package.json'))?.version ?? 'of an unknown version';
        const why = config ? `${config} changed` : !(Number.parseInt(version, 10) >= 5) && `vitest ${version} does not see every changed file, as 5 and newer do`;
        if (why) {
          notes.push(`every test${where(root)}, because ${why}`);
          changedOnly = false;
          whole(root);
        } else step(root, ['run', `--changed=${changed.base}`, '--passWithNoTests']);
      }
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
  const unrun = (w) => !ran.some((n) => (w.endsWith('/') ? n.startsWith(seen(w)) : n === seen(w)));
  const left = (step.want ?? []).filter(unrun);
  const uncovered = (step.covers ?? []).filter((dir) => unrun(`${step.top}/${dir}/`));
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
      ...uncovered.map((dir) => ({ suite: dir, name: '', message: 'vitest ran no test of it from the folder above: give it a vitest config of its own' })),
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
  used: (ctx) => rootsOf(ctx.top).length > 0,
  plan,
  // JT_WORKERS: a config of a project may read it, as heavy.sh sets it too.
  workers: (n) => ({ JT_WORKERS: String(n), NO_COLOR: '1' }),
  argv,
  read,
  missed,
};
