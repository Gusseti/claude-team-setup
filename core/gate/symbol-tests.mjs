#!/usr/bin/env node
// symbol-tests.mjs [--base <ref>] [--head <ref>] [--ran-list <file>] [--cap <n>]: the symbol-grep guard of the combined check (weekly
// review 2026-11-30, BIG 2). A related-tests search follows imports, so it misses a test that asserts a changed rule by
// name or reads source text (learn B484: a guard test asserted a rule constant the PR changed; B488: a parameter-list
// guard; B480, B506, G57). This guard takes the names the diff declares or changes, and lists the test files that name one
// of them; with --ran-list (one test file per line, as jest wrote them) it names those that did not run.
//
// Names: declarations on changed lines (function, class, const/let/var, type, interface, enum, an object or class method),
// the function a changed hunk sits in (git's hunk header), and UPPER_CASE constants on changed lines. Only code files
// (.js .jsx .ts .tsx .mjs .cjs); names under 5 characters and common words (index, setup, render, handler...) are left out.
// A test file is a file under a tests, test or __tests__ folder, or a name with .test., .spec. or .pw. in it.
// The base is --base, else origin/<TEAM_INTEGRATION_BRANCH> (default staging, as in config.sh); the diff is <base>...<head> (--head, default
// HEAD), and the test files are read from that head (the work tree when it is HEAD).
// Output: one summary line last: "symbol tests: <n> names, <m> test files name them, <k> did not run". With --ran-list,
// one "NOT-RUN <file> (names: ...)" line per file first. Exit: 0 all ran (or no names, or no base), 1 a file did not run,
// 3 every name alone passes --cap (default TEAM_RELATED_TESTS_CAP or 300): the summary starts with "capped". When only the
// union passes the cap, the files of the rarest names up to the cap are checked and the summary says "narrowed".
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const git = (args, opts = {}) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], ...opts });
const tryGit = (args) => { try { return git(args); } catch { return null; } };
// Only what a runner picks up: a helper or a JSON baseline under tests/ is not a suite that did not run (learn B640-2).
export const isTest = (f) => (/\.(test|spec|pw)\./.test(f) || /(^|\/)__tests__\//.test(f)) && CODE.test(f);
const CODE = /\.(m|c)?[jt]sx?$/;
const COMMON = new Set(['index', 'setup', 'render', 'handler', 'default', 'module', 'exports', 'require', 'constructor', 'return', 'async', 'await', 'function', 'const', 'string', 'number', 'boolean', 'object', 'Promise', 'Error', 'Array', 'expect', 'describe', 'value', 'result', 'response', 'request', 'error', 'options', 'params', 'props', 'state', 'config', 'console', 'process', 'undefined', 'typeof', 'switch', 'while', 'catch', 'finally', 'throw', 'export', 'import', 'static', 'public', 'private', 'protected', 'readonly', 'extends', 'implements', 'interface', 'unknown', 'never']);
const DECL = [
  /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)/g,
  /\b(?:class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g,
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/g,
  /^\s*(?:export\s+)?(?:public\s+|private\s+|protected\s+|static\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{]+)?\{\s*$/g,
  /^\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>)/g,
];
const KEYWORDS = /^(if|for|while|switch|catch|return|function|else|do|try|new|typeof|await|super|this)$/;

/** The names a unified diff (-U0, with function context headers) declares or changes. */
export function namesOf(diff) {
  const names = new Set();
  let code = false;
  const take = (text) => {
    for (const re of DECL) for (const m of text.matchAll(re)) names.add(m[1]);
    for (const m of text.matchAll(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g)) names.add(m[0]);
    if (!header) for (const m of text.matchAll(/\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\b/g)) if (m[0].length >= 8) names.add(m[0]);
  };
  let header = false;
  for (const line of diff.split('\n')) {
    // A spec file's own names are not a contract; a shared test helper's are (tests/support/...).
    if (line.startsWith('diff --git ')) {
      const f = (/ b\/(\S+)$/.exec(line) || [])[1] || '';
      code = CODE.test(f) && !/\.(test|spec|pw)\./.test(f);
      // A guard that reads source text names the file (serial-spill.ts), not a symbol.
      const stem = f.split('/').pop().replace(/\.[^.]+$/, '');
      if (code && /[-_A-Z]/.test(stem.slice(1))) names.add(stem);
      continue;
    }
    if (!code || line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('@@')) { header = true; take(line.replace(/^@@[^@]*@@/, '')); header = false; continue; }
    if (line.startsWith('+') || line.startsWith('-')) take(line.slice(1));
  }
  // A plain word (product, resume, Tenant) names too much to point at a contract: a name needs an inner capital or an
  // underscore (claimBatch, MAX_BATCH_QTY).
  return [...names].filter((n) => n.length >= 5 && !COMMON.has(n) && !KEYWORDS.test(n) && /.[A-Z_-]/.test(n) && !/^[A-Z][A-Z0-9]*$/.test(n)).sort();
}

const norm = (s) => String(s).replace(/\\/g, '/').toLowerCase();

if (process.argv[1] && /symbol-tests\.mjs$/.test(process.argv[1])) {
  const a = process.argv.slice(2);
  const opt = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const base = opt('--base') || `origin/${process.env.TEAM_INTEGRATION_BRANCH || 'staging'}`;
  const cap = Number(opt('--cap') || process.env.TEAM_RELATED_TESTS_CAP || 300);
  if (tryGit(['rev-parse', '-q', '--verify', `${base}^{commit}`]) === null) { console.log(`symbol tests: base ${base} not found, nothing checked`); process.exit(0); }
  const head = opt('--head') || 'HEAD';
  const top = git(['rev-parse', '--show-toplevel']).trim();
  const names = namesOf(tryGit(['-C', top, 'diff', '-U0', '--no-color', `${base}...${head}`]) || '');
  if (!names.length) { console.log('symbol tests: 0 names, nothing to check'); process.exit(0); }
  const pf = `${fs.mkdtempSync(`${process.env.TEMP || process.env.TMPDIR || '/tmp'}/symt-`)}/names`;
  fs.writeFileSync(pf, names.join('\n') + '\n');
  const inTree = head === 'HEAD' ? [] : [head];   // another head: grep its commit, whose lines start with "<head>:"
  const byName = new Map();
  let out = '';
  try { out = git(['-C', top, 'grep', '-o', '-w', '-F', '-f', pf, ...inTree]); } catch { out = ''; }
  fs.rmSync(pf.slice(0, -'/names'.length), { recursive: true, force: true });
  for (const line of out.split('\n')) {
    const at = line.lastIndexOf(':');
    if (at < 0) continue;
    const file = (inTree.length ? line.slice(head.length + 1, at) : line.slice(0, at)).trim();
    if (!isTest(file)) continue;
    if (!byName.has(line.slice(at + 1))) byName.set(line.slice(at + 1), new Set());
    byName.get(line.slice(at + 1)).add(file);
  }
  // A name that many test files use (a shared fixture, a status word) says nothing about which test asserts the change.
  const nameCap = Number(process.env.SYMBOL_TESTS_NAME_CAP || 50);
  const common = [...byName].filter(([, s]) => s.size > nameCap).map(([n]) => n);
  // Over the cap, the rarest names go first and a name whose files would pass the cap is left out: a rare name points at the
  // test that asserts the change, so a large diff still checks those instead of listing nothing (learn B484).
  const kept = [];
  const found = new Set();
  let dropped = 0;
  for (const [n, s] of [...byName].filter(([, f]) => f.size <= nameCap).sort((x, y) => x[1].size - y[1].size || x[0].localeCompare(y[0]))) {
    const more = [...s].filter((f) => !found.has(f)).length;
    if (found.size + more > cap) { dropped++; continue; }
    for (const f of s) found.add(f);
    kept.push([n, s]);
  }
  const hits = [...found].sort();
  const skipped = (common.length ? `; skipped ${common.length} name(s) in over ${nameCap} test files each: ${common.slice(0, 4).join(', ')}` : '')
    + (dropped ? `; narrowed to the rarest names under the cap of ${cap}, ${dropped} name(s) left to the full gate` : '');
  if (dropped && !kept.length) { console.log(`capped: every changed name is in more than ${cap} test files; the full gate covers them${skipped}`); process.exit(3); }
  const ranFile = opt('--ran-list');
  if (!ranFile) { for (const h of hits) console.log(h); console.log(`symbol tests: ${names.length} names, ${hits.length} test files name them${skipped}`); process.exit(0); }
  const ran = fs.readFileSync(ranFile, 'utf8').split(/\r?\n/).filter(Boolean).map(norm);
  const missing = hits.filter((h) => !ran.some((r) => r.endsWith('/' + norm(h)) || r === norm(h)));
  for (const m of missing) console.log(`NOT-RUN ${m} (names: ${kept.filter(([, s]) => s.has(m)).map(([n]) => n).slice(0, 4).join(', ')})`);
  console.log(`symbol tests: ${names.length} names, ${hits.length} test files name them, ${missing.length} did not run${missing.length ? `: ${missing.slice(0, 3).join(', ')}` : ''}${skipped}`);
  process.exit(missing.length ? 1 : 0);
}
