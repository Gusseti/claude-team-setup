#!/usr/bin/env node
// diff-guard.mjs: slop guards on the diff of a branch (owner decisions 2026-11-29). check-receipt.sh runs it on
// every receipt (machine key TEAM_DIFF_GUARDS: block, the default, warn or off); run it by hand from the
// worktree of the branch:
//   node ~/.claude/gate/diff-guard.mjs [--base <ref>] [--head <ref>] [--pr <number> | --body-file <file>] [--help]
// The diff is merge-base(<base>, <head>)..<head>, base origin/<TEAM_INTEGRATION_BRANCH> and head HEAD by default. The
// PR body comes from gh (--pr) or a file; without either it is empty.
//
// Test weakening, in test files (TEAM_TEST_FILE_RE, default *.test.*, *.spec.*, *.pw.*, __tests__/):
//   TEST-EXPECT   the file has fewer expect( calls after the change than before (a deleted test file counts)
//   TEST-SKIP     an added .skip, .only, xit, xtest, xdescribe, fit or fdescribe
//   TEST-TIMEOUT  an added or raised jest timeout (jest.setTimeout, testTimeout, timeout:, or "}, <ms>)" after a test)
//   TEST-LOOSE    a hunk that removes a strict matcher (toEqual, toStrictEqual, toBe, toMatchObject, toHaveBeenCalledWith,
//                 toThrow(<something>)) and adds a loose one (toBeDefined, toBeTruthy, toBeFalsy, not.toBeNull,
//                 not.toBeUndefined, toHaveBeenCalled(), toThrow(), expect.anything)
//   TEST-GOLDEN   a changed snapshot or golden file (TEAM_GOLDEN_FILE_RE, default .snap, __snapshots__/, golden/, .golden.)
// Escape hatch: a "Test changes" section in the PR body (a line "Test changes:" or a heading "Test changes", up to the
// next heading) with a line that names the file's path and a reason (at least three more words). A named file's
// findings print as NAMED and do not fail.
//
// Tests that prove nothing (key TEAM_ASSERT_GUARD), added ones only, in JavaScript and TypeScript test files:
//   ASSERT-CONSTANT  an assert that is true whatever the code does: a constant against a constant, a value against itself
//   ASSERT-NONE      a test without any assert
//
// Comments (key TEAM_COMMENT_GUARD), on added lines of code files (JavaScript, TypeScript, Vue, Svelte, Rust, Python,
// shell, GDScript; a file without an extension by its shebang):
//   COMMENT        an added comment. Allowed: an order to a tool (a lint or type directive), a licence line, a shebang,
//                  the help text at the top of a script that reads and prints itself, and one line "why: <reason>"
//   COMMENT-WHY    a why: line with under three words, over 120 characters, a second one in a row, or with an excuse
//                  (for now, workaround, temporary, TODO, FIXME, hack, out of scope, pre-existing, good enough)
//   COMMENT-LIMIT  more than 5 added why: lines in one PR
// A comment that was there before or moved without a change never fails, nor one in a generated or vendored file
// (a folder vendor, third_party, node_modules, dist or generated, a .generated., .gen. or .min.js name, or a file whose
// first lines said "@generated" or "DO NOT EDIT" before this change).
//
// Shortcuts (key TEAM_SHORTCUT_GUARD), new ones only, except paths that match TEAM_SHORTCUT_IGNORE_RE (empty by default):
//   SHORTCUT      an empty catch (catch {} or .catch(() => {})), `as unknown as`, any eslint-disable comment (these in
//                 JavaScript and TypeScript), or an added "shortcut:" comment (in every code file)
// The only way through: a "Shortcuts" section in the PR body (the line "Shortcuts:" or a heading "Shortcuts") with a
// line that names the file's path and a reason (at least three more words).
//
// The three keys take block (the default), warn or off. A project sets one in .claude/team-setup.env; it is read from
// <base>, so a branch cannot turn its own guard off. Else the machine file or the environment answers.
// Exit 0 when nothing fails, 1 when a finding fails, 2 when the diff or the PR body could not be read. The last line is
// a one-line summary.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { team, parseText } from './config.mjs';
import { langOf, scan } from './source-scan.mjs';
import { weakProofs, provers, relativeImports } from './test-proof.mjs';

const die = (m) => { console.error(`diff-guard: ${m}`); process.exit(2); };
const o = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '-h' || a === '--help') {
    const own = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1);
    console.log(own.slice(0, own.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(0);
  }
  if (!['--base', '--head', '--pr', '--body-file'].includes(a) || process.argv[i + 1] === undefined) die(`usage: diff-guard.mjs [--base <ref>] [--head <ref>] [--pr <number> | --body-file <file>] [--help] (bad: ${a})`);
  o[a.slice(2)] = process.argv[++i];
}
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const base = o.base || `origin/${team('TEAM_INTEGRATION_BRANCH') || 'main'}`;
const head = o.head || 'HEAD';
let diff, mb;
try {
  mb = run('git', ['merge-base', base, head]).trim();
  diff = run('git', ['-c', 'core.quotepath=off', 'diff', '-M', '-U1', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', mb, head]);
} catch (e) { die(`cannot read the diff against ${base}: ${String(e.stderr || e.message).trim().split('\n')[0]}`); }

let body = '';
try {
  if (o['body-file']) body = fs.readFileSync(o['body-file'], 'utf8');
  else if (o.pr) {
    const sub = process.env.DIFF_GUARD_GH; // a script run with bash instead of gh (selftest)
    const repo = team('TEAM_GH_REPO');
    const args = ['pr', 'view', o.pr, '--json', 'body', '--jq', '.body', ...(repo ? ['-R', repo] : [])];
    body = sub ? run('bash', [sub, ...args]) : run('gh', args);
  }
} catch (e) { die(`cannot read the PR body: ${String(e.stderr || e.message).trim().split('\n')[0]}`); }

const re = (key, dflt) => { const v = team(key); try { return v ? new RegExp(v) : dflt; } catch { die(`${key} is not a valid regular expression`); } };
const TEST_RE = re('TEAM_TEST_FILE_RE', /(\.(test|spec|pw)\.[cm]?[jt]sx?$)|(^|\/)__tests__\//);
const GOLDEN_RE = re('TEAM_GOLDEN_FILE_RE', /\.snap$|(^|\/)__snapshots__\/|(^|\/)golden\/|\.golden\./);
const IGNORE_RE = re('TEAM_SHORTCUT_IGNORE_RE', null);
const CODE_RE = /\.(js|jsx|ts|tsx|mjs|cjs|mts|cts|vue|svelte)$/;

const projectKeys = (() => {
  try { return parseText(execFileSync('git', ['show', `${base}:.claude/team-setup.env`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return {}; }
})();
const mode = (key) => { const v = projectKeys[key] || team(key); return v === 'warn' || v === 'off' ? v : 'block'; };
const COMMENTS = mode('TEAM_COMMENT_GUARD'), SHORTCUTS = mode('TEAM_SHORTCUT_GUARD'), ASSERTS = mode('TEAM_ASSERT_GUARD');

const section = (title) => {
  const rx = new RegExp(`^\\s*(#+\\s*)?\\**${title}\\**\\s*(:|$)|^\\s*#+\\s*\\**${title}\\b`, 'i');
  const lines = body.replace(/\r/g, '').split('\n');
  const at = lines.findIndex((l) => rx.test(l));
  if (at < 0) return [];
  const out = [lines[at].replace(rx, '')];
  for (const l of lines.slice(at + 1)) { if (/^\s*#/.test(l)) break; out.push(l); }
  return out.filter((l) => l.trim());
};
const testChanges = section('test changes'), shortcuts = section('shortcuts');
const isNamed = (named, p) => named.some((l) => {
  const hit = l.includes(p) ? p : l.includes(p.split('/').pop()) ? p.split('/').pop() : null;
  return hit && l.replace(hit, ' ').replace(/[`*:\-–—()[\]]/g, ' ').trim().split(/\s+/).filter(Boolean).length >= 3;
});

const files = [];
let f = null, h = null, nl = 0, ol = 0;
for (const raw of diff.split('\n')) {
  if (raw.startsWith('diff --git ')) { f = { path: null, old: null, gone: false, hunks: [] }; files.push(f); h = null; continue; }
  if (!f) continue;
  if (!h && raw.startsWith('--- ')) { f.old = raw === '--- /dev/null' ? null : raw.slice(6).replace(/\t$/, ''); continue; }
  if (!h && raw.startsWith('+++ ')) { f.gone = raw === '+++ /dev/null'; f.path = f.gone ? f.old : raw.slice(6).replace(/\t$/, ''); continue; }
  const m = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
  if (m) { h = []; f.hunks.push(h); ol = Number(m[1]); nl = Number(m[2]); continue; }
  if (!h) continue;
  const c = raw[0], t = raw.slice(1);
  if (c === '+') h.push(['+', t, nl++, null]);
  else if (c === '-') h.push(['-', t, null, ol++]);
  else if (c === ' ') h.push([' ', t, nl++, ol++]);
}

const findings = [];
const add = (kind, path, line, msg, { named = false, warn = false } = {}) => {
  const tag = named ? 'NAMED ' : warn ? 'WARN ' : '';
  findings.push({ tag, text: `${tag}${kind} ${path}${line ? ':' + line : ''}: ${msg}` });
};
const addTest = (kind, path, line, msg) => add(kind, path, line, msg, { named: isNamed(testChanges, path) });
const count = (lines, rx) => lines.reduce((n, l) => n + (l.match(rx) || []).length, 0);
const STRICT = /\.(toEqual|toStrictEqual|toBe|toMatchObject|toHaveBeenCalledWith)\(|\.toThrow\(\s*\S/;
const LOOSE = /\.(toBeDefined|toBeTruthy|toBeFalsy)\(|\.not\.(toBeNull|toBeUndefined)\(|\.toHaveBeenCalled\(\s*\)|\.toThrow\(\s*\)|expect\.anything\(/;
const SKIP = /\b(it|test|describe)\.(skip|only)\b|\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(/;
const TIMEOUT = /jest\.setTimeout\(\s*(\d+)|testTimeout\s*:\s*(\d+)|\btimeout\s*:\s*(\d+)|^\s*\}\s*,\s*(\d{3,})\s*\)/;
const tnum = (l) => { const m = l.match(TIMEOUT); return m ? Number(m[1] || m[2] || m[3] || m[4]) : null; };
let nTest = 0, nAdded = 0;

for (const file of files) {
  const p = file.path;
  if (!p) continue;
  const all = file.hunks.flat();
  const plus = all.filter((x) => x[0] === '+'), minus = all.filter((x) => x[0] === '-');
  if (GOLDEN_RE.test(p)) addTest('TEST-GOLDEN', p, null, 'a snapshot or golden file changed; name it with a reason in the PR body\'s "Test changes" section');
  if (!TEST_RE.test(p)) continue;
  nTest++;
  const before = count(minus.map((x) => x[1]), /\bexpect\s*\(/g), after = count(plus.map((x) => x[1]), /\bexpect\s*\(/g);
  if (after < before) addTest('TEST-EXPECT', p, null, `${before - after} fewer expect( calls (${before} removed, ${after} added)`);
  const oldMax = Math.max(0, ...minus.map((x) => tnum(x[1]) ?? 0));
  for (const [, t, n] of plus) {
    if (SKIP.test(t)) addTest('TEST-SKIP', p, n, `added ${t.match(SKIP)[0].trim()}`);
    const v = tnum(t);
    if (v !== null && v > oldMax) addTest('TEST-TIMEOUT', p, n, oldMax ? `timeout raised ${oldMax} -> ${v}` : `timeout ${v} added`);
  }
  for (const hunk of file.hunks) {
    const lost = hunk.filter((x) => x[0] === '-' && STRICT.test(x[1])).length;
    const gained = hunk.filter((x) => x[0] === '+' && LOOSE.test(x[1]));
    const kept = hunk.filter((x) => x[0] === '+' && STRICT.test(x[1])).length;
    if (lost > kept && gained.length) addTest('TEST-LOOSE', p, gained[0][2], `a strict matcher became ${gained[0][1].match(LOOSE)[0].replace(/\($/, '')}`);
  }
}

const contents = (specs) => {
  if (!specs.length) return new Map();
  const out = execFileSync('git', ['cat-file', '--batch'], { input: specs.join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024 });
  const found = new Map();
  for (let i = 0, k = 0; k < specs.length; k++) {
    const end = out.indexOf(10, i);
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(out.toString('utf8', i, end));
    i = end + 1;
    if (!m) continue;
    if (m[1] === 'blob') found.set(specs[k], out.toString('utf8', i, i + Number(m[2])).replace(/\r\n/g, '\n'));
    i += Number(m[2]) + 1;
  }
  return found;
};
const blobs = contents(files.flatMap((x) => [x.path && !x.gone && `${head}:${x.path}`, x.old && `${mb}:${x.old}`].filter(Boolean)));

const GENERATED_PATH = /(^|\/)(node_modules|vendor|vendored|third_party|third-party|generated|__generated__|dist)\/|\.(generated|gen)\.\w+$|\.min\.[cm]?js$|_pb2(_grpc)?\.py$/;
const GENERATED_HEAD = /@generated\b|\bDO NOT EDIT\b|\bCode generated by\b/;
const code = [];
for (const file of files) {
  if (!file.path) continue;
  const now = file.gone ? '' : blobs.get(`${head}:${file.path}`) ?? '';
  const was = file.old ? blobs.get(`${mb}:${file.old}`) ?? '' : '';
  const lang = langOf(file.path, now || was);
  if (!lang) continue;
  const added = new Map(), removed = new Map();
  file.hunks.forEach((hunk, i) => hunk.forEach(([kind, , n, m]) => { if (kind === '+') added.set(n, i); else if (kind === '-') removed.set(m, i); }));
  const generated = GENERATED_PATH.test(file.path) || GENERATED_HEAD.test(was.split('\n').slice(0, 5).join('\n'));
  if (!generated) nAdded += added.size;
  code.push({ path: file.path, lang, now, was, added, removed, generated, newScan: scan(now, lang, file.path), oldScan: scan(was, lang, file.old || file.path) });
}

const commentKey = (c) => c.text || c.raw;
const oldComments = new Map();
for (const x of code) for (const c of x.oldScan.comments) if (x.removed.has(c.line)) oldComments.set(commentKey(c), (oldComments.get(commentKey(c)) || 0) + 1);
const takeOld = (c) => {
  const left = oldComments.get(commentKey(c));
  if (left) oldComments.set(commentKey(c), left - 1);
  return !!left;
};

const DIRECTIVE = {
  js: /^(\/\s*<reference\s|eslint-(disable|enable)(-next-line|-line)?(\s|$)|eslint-env\s|eslint\s+[\w@/-]+\s*:|oxlint-|biome-ignore|prettier-ignore|deno-lint-ignore|@ts-(ignore|expect-error|nocheck|check)\b|(istanbul|c8|v8) ignore|webpack[A-Z]\w+\s*:|turbopack[A-Z]\w+\s*:|@vite-ignore|[#@]__[A-Z_]+__$|@(jest|vitest)-environment\s|@jsx\w*\s|# source(Mapping)?URL=|@(type|satisfies)\s*\{.*\}$|cspell:|noinspection\s|stylelint-)/,
  sh: /^shellcheck\s+(disable|enable|source|shell)=/,
  py: /^(noqa\b|type:\s*(ignore\b|[\w.]+(\[.*\])?$)|pylint:|pyright:|mypy:|ruff:|flake8:|fmt:\s*(off|on|skip)|isort:|pragma:\s*no ?(cover|branch)|nosec\b|-\*-|coding[:=])/,
  rs: /^(cbindgen:|grcov-excl|tarpaulin:)/,
  gd: /^(gdlint|gdformat)\b.*:/,
};
const GLOBALS = /^globals?\s+[\w$]+(\s*:\s*\w+)?(\s*,\s*[\w$]+(\s*:\s*\w+)?)*,?$/;
const LICENCE = /^(SPDX-[A-Za-z-]+:|@(license|licence|copyright|preserve)\b|copyright\s+(\(c\)|©|\d{4})|\(c\)\s*\d{4}|©|licensed (under|to)\b)/i;
const EXCUSE = /\b(for now|work-?around|temporar(y|ily)|todo|fixme|hack|out of scope|pre-?existing|good enough)\b/i;
const SELF = {
  sh: /\b(sed|awk|grep|head|tail|cat)\b(\s+('[^']*'|"[^"$]*"|[^\s'"|;()$<>`]+))*\s+"?\$(0|\{0\}|\{BASH_SOURCE(\[0\])?\}|BASH_SOURCE)"?(?=[\s);|&<>]|$)/m,
  js: /readFileSync\(\s*(__filename\b|fileURLToPath\(\s*import\.meta\.url\s*\)|new URL\(\s*import\.meta\.url\s*\))/,
  py: /\bopen\(\s*__file__\b|\bPath\(\s*__file__\s*\)\s*\.\s*read_text\b/,
};
const helpLines = ({ lang, now, newScan }) => {
  const out = new Set();
  if (!SELF[lang]?.test(newScan.bare)) return out;
  const own = new Set(newScan.comments.filter((c) => c.own).map((c) => c.line));
  const bare = newScan.bare.split('\n');
  let line = now.startsWith('#!') ? 2 : 1;
  while (line <= bare.length && !own.has(line) && !bare[line - 1].trim()) line++;
  for (; own.has(line); line++) out.add(line);
  return out;
};
const allowed = (x, c, help) => (c.line === 1 && c.raw.startsWith('#!'))
  || help.has(c.line)
  || DIRECTIVE[x.lang].test(c.text)
  || (x.lang === 'js' && c.raw.startsWith('/*') && GLOBALS.test(c.text))
  || (x.lang === 'gd' && /^#(end)?region\b/.test(c.raw))
  || LICENCE.test(c.text);

const PATTERNS = (src, { mask, comments }) => {
  const code = mask.split('\n'), text = src.split('\n');
  const off = new Set(comments.filter((c) => /eslint-disable/.test(c.text)).map((c) => c.line));
  return code.flatMap((t, i) => {
    let close = 0;
    if (/\bcatch\s*(\([^)]*\))?\s*\{\s*$|\.catch\(\s*(\(\s*\w*\s*\)|\w+)\s*=>\s*\{\s*$/.test(t)) {
      let j = i + 1;
      while (j < code.length && !code[j].trim()) j++;
      if (/^\s*\}/.test(code[j] || '')) close = j + 1;
    }
    const kind = /\bas\s+unknown\s+as\b/.test(t) ? '`as unknown as`'
      : off.has(i + 1) ? 'an eslint-disable comment'
      : close || /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(t) || /\.catch\(\s*(\(\s*\w*\s*\)|\w+)\s*=>\s*\{\s*\}\s*\)/.test(t) ? 'an empty catch' : null;
    return kind ? [{ kind, line: i + 1, last: kind === 'an empty catch' && close ? close : i + 1, key: `${kind} ${text[i].trim()}` }] : [];
  });
};

const newOnes = (find) => {
  const found = code.map((x) => {
    const touched = (set, hit) => {
      for (let n = hit.line; n <= hit.last; n++) if (set.has(n)) return set.get(n);
      return undefined;
    };
    const hits = (side, set) => find(x, side).map((hit) => ({ ...hit, hunk: touched(set, hit) })).filter((hit) => hit.hunk !== undefined);
    return { x, now: hits('now', x.added), was: hits('was', x.removed) };
  });
  const pool = found.flatMap((y) => y.was.map((hit) => ({ ...hit, x: y.x })));
  const pair = (hit, same) => {
    const at = pool.findIndex(same);
    if (at >= 0) pool.splice(at, 1);
    return at >= 0;
  };
  const left = found.flatMap((y) => y.now.map((hit) => ({ ...hit, x: y.x }))).filter((hit) => !pair(hit, (old) => old.key === hit.key));
  return left.filter((hit) => !pair(hit, (old) => old.x === hit.x && old.hunk === hit.hunk && old.kind === hit.kind)).filter((hit) => !hit.x.generated);
};

const markers = new Map();
const whys = [];
for (const x of code) {
  if (x.generated) continue;
  const shortcut = SHORTCUTS !== 'off' && !(IGNORE_RE && IGNORE_RE.test(x.path));
  const fresh = x.newScan.comments.filter((c) => x.added.has(c.line) && !takeOld(c));
  const help = helpLines(x);
  const bad = [], empty = [], good = new Set();
  let lastWhy = -9;
  for (const c of fresh) {
    if (shortcut && /(?<!["'`])\bshortcut:\s*[^\s"'`]/.test(c.text)) { markers.set(`${x.path}:${c.line}`, x); good.add(c.id); continue; }
    if (allowed(x, c, help)) { good.add(c.id); continue; }
    if (!c.text) { empty.push(c); continue; }
    const why = /^why:\s*(.*)$/i.exec(c.text);
    if (!why) { bad.push(c); continue; }
    good.add(c.id);
    whys.push({ x, line: c.line });
    const excuse = EXCUSE.exec(why[1]);
    const fault = excuse ? `a why: line with an excuse ("${excuse[0]}"): fix it, or leave the line out`
      : why[1].split(/\s+/).filter(Boolean).length < 3 ? 'a why: line without a reason (at least three words)'
      : c.text.length > 120 ? `a why: line of ${c.text.length} characters, at most 120`
      : lastWhy === c.line - 1 ? 'why: is one line, this is a second one in a row' : null;
    lastWhy = c.line;
    if (fault && COMMENTS !== 'off') add('COMMENT-WHY', x.path, c.line, fault, { warn: COMMENTS === 'warn' });
  }
  if (COMMENTS === 'off') continue;
  const failing = new Set(bad.map((c) => c.id));
  bad.push(...empty.filter((c) => !good.has(c.id) || failing.has(c.id)));
  const lines = [...new Map(bad.sort((a, b) => a.line - b.line).map((c) => [c.line, c])).values()];
  for (let i = 0, j; i < lines.length; i = j) {
    for (j = i + 1; j < lines.length && lines[j].line === lines[j - 1].line + 1 && (lines[j].id === lines[j - 1].id || (lines[j].own && lines[j - 1].own)); j++);
    const first = lines.slice(i, j).find((c) => c.text);
    add('COMMENT', x.path, lines[i].line, `${j - i > 1 ? `${j - i} added comment lines` : 'an added comment'}${first ? ` ("${first.text.slice(0, 50)}")` : ''}; remove it, or one line "why: <reason outside the code>"`, { warn: COMMENTS === 'warn' });
  }
}
if (whys.length > 5 && COMMENTS !== 'off') add('COMMENT-LIMIT', whys[5].x.path, whys[5].line, `${whys.length} added why: lines in this PR, more than 5 are not allowed`, { warn: COMMENTS === 'warn' });

if (SHORTCUTS !== 'off') {
  const shortcut = (path, line, what) => add('SHORTCUT', path, line, `${what}; a new shortcut passes only when the PR body names the file and the reason under "Shortcuts"`, { named: isNamed(shortcuts, path), warn: SHORTCUTS === 'warn' });
  const patterns = newOnes((x, side) => (CODE_RE.test(x.path) && !(IGNORE_RE && IGNORE_RE.test(x.path)) ? PATTERNS(x[side], side === 'now' ? x.newScan : x.oldScan) : []));
  for (const hit of patterns) {
    markers.delete(`${hit.x.path}:${hit.line}`);
    markers.delete(`${hit.x.path}:${hit.line - 1}`);
    shortcut(hit.x.path, hit.line, hit.kind);
  }
  for (const [at, x] of markers) shortcut(x.path, Number(at.slice(x.path.length + 1)), 'an added shortcut: comment');
}

const atHead = (file) => {
  try { return execFileSync('git', ['cat-file', 'blob', `${head}:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
};
const imported = (file, src, seen = new Set([file])) => relativeImports(src).flatMap(({ spec, named, whole }) => {
  const bare = path.posix.join(path.posix.dirname(file), spec).replace(/\.[cm]?js$/, '');
  for (const end of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.js', '']) {
    const target = bare + end;
    const text = seen.has(target) ? null : atHead(target);
    if (text === null) continue;
    seen.add(target);
    const names = provers(scan(text, 'js', target).mask, imported(target, text, seen));
    return [...named.filter(([from]) => names.has(from)).map(([, as]) => as), ...(whole && names.size ? [whole] : [])];
  }
  return [];
});

if (ASSERTS !== 'off') {
  const proofs = newOnes((x, side) => (x.lang === 'js' && TEST_RE.test(x.path)
    ? weakProofs({ src: x[side], scan: side === 'now' ? x.newScan : x.oldScan, imported: () => imported(x.path, x[side]) }) : []));
  for (const hit of proofs) add(hit.kind, hit.x.path, hit.line, hit.msg, { warn: ASSERTS === 'warn' });
}

for (const x of findings) console.log(x.text);
const bad = findings.filter((x) => !x.tag).length;
const named = findings.filter((x) => x.tag === 'NAMED ').length, warned = findings.filter((x) => x.tag === 'WARN ').length;
console.log(`diff-guard: ${bad ? `FAIL, ${bad} finding${bad > 1 ? 's' : ''}` : 'PASS'} (${nTest} test files, ${nAdded} added code lines, base ${base}${named ? `, ${named} named in the PR body` : ''}${warned ? `, ${warned} warning${warned > 1 ? 's' : ''}` : ''})`);
process.exit(bad ? 1 : 0);
