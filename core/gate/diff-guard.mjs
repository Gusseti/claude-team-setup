#!/usr/bin/env node
// diff-guard.mjs: two slop guards on the diff of a branch (owner decisions 2026-11-29). check-receipt.sh runs it on
// every receipt (machine or project key TEAM_DIFF_GUARDS: block, the default, warn or off); run it by hand from the
// worktree of the branch:
//   node ~/.claude/gate/diff-guard.mjs [--base <ref>] [--pr <number> | --body-file <file>]
// The diff is merge-base(<base>, HEAD)..HEAD, base origin/<TEAM_INTEGRATION_BRANCH> by default. The PR body comes from
// gh (--pr) or a file; without either it is empty.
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
// Shortcuts, on added lines of code files (.js .jsx .ts .tsx .mjs .cjs .mts .cts .vue .svelte), except paths that match
// TEAM_SHORTCUT_IGNORE_RE (a project key, empty by default):
//   SHORTCUT      an empty catch (catch {} or .catch(() => {})), `as unknown as`, or any eslint-disable comment,
//                 unless the same line or the line above carries `shortcut: <reason>`.
// Existing lines are never flagged. Exit 0 when nothing fails, 1 when a finding fails, 2 when the diff or the PR body
// could not be read. The last line is a one-line summary.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { team } from './config.mjs';

const die = (m) => { console.error(`diff-guard: ${m}`); process.exit(2); };
const o = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!['--base', '--pr', '--body-file'].includes(a) || process.argv[i + 1] === undefined) die(`usage: diff-guard.mjs [--base <ref>] [--pr <number> | --body-file <file>] (bad: ${a})`);
  o[a.slice(2)] = process.argv[++i];
}
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const base = o.base || `origin/${team('TEAM_INTEGRATION_BRANCH') || 'main'}`;
let diff;
try {
  const mb = run('git', ['merge-base', base, 'HEAD']).trim();
  diff = run('git', ['diff', '-M', '-U1', '--no-color', '--no-ext-diff', mb, 'HEAD']);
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

// The "Test changes" section: from its header line to the next Markdown heading.
const named = (() => {
  const lines = body.replace(/\r/g, '').split('\n');
  const at = lines.findIndex((l) => /^\s*(#+\s*)?\**test changes\**\s*:?/i.test(l));
  if (at < 0) return [];
  const out = [lines[at].replace(/^\s*(#+\s*)?\**test changes\**\s*:?/i, '')];
  for (const l of lines.slice(at + 1)) { if (/^\s*#/.test(l)) break; out.push(l); }
  return out.filter((l) => l.trim());
})();
const isNamed = (p) => named.some((l) => {
  const hit = l.includes(p) ? p : l.includes(p.split('/').pop()) ? p.split('/').pop() : null;
  return hit && l.replace(hit, ' ').replace(/[`*:\-–—()[\]]/g, ' ').trim().split(/\s+/).filter(Boolean).length >= 3;
});

// Parse the unified diff into files with hunks of [kind, text, newLineNo].
const files = [];
let f = null, h = null, nl = 0;
for (const raw of diff.split('\n')) {
  if (raw.startsWith('diff --git ')) { f = { path: null, old: null, hunks: [] }; files.push(f); h = null; continue; }
  if (!f) continue;
  if (raw.startsWith('--- ')) { f.old = raw === '--- /dev/null' ? null : raw.slice(6); continue; }
  if (raw.startsWith('+++ ')) { f.path = raw === '+++ /dev/null' ? f.old : raw.slice(6); continue; }
  const m = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
  if (m) { h = []; f.hunks.push(h); nl = Number(m[1]); continue; }
  if (!h) continue;
  const c = raw[0], t = raw.slice(1);
  if (c === '+') h.push(['+', t, nl++]);
  else if (c === '-') h.push(['-', t, null]);
  else if (c === ' ') h.push([' ', t, nl++]);
}

const findings = [];
const add = (kind, path, line, msg, testFile) => {
  const soft = testFile && isNamed(path);
  findings.push({ fail: !soft, text: `${soft ? 'NAMED ' + kind : kind} ${path}${line ? ':' + line : ''}: ${msg}` });
};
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
  if (GOLDEN_RE.test(p)) add('TEST-GOLDEN', p, null, 'a snapshot or golden file changed; name it with a reason in the PR body\'s "Test changes" section', true);
  if (TEST_RE.test(p)) {
    nTest++;
    const before = count(minus.map((x) => x[1]), /\bexpect\s*\(/g), after = count(plus.map((x) => x[1]), /\bexpect\s*\(/g);
    if (after < before) add('TEST-EXPECT', p, null, `${before - after} fewer expect( calls (${before} removed, ${after} added)`, true);
    const oldMax = Math.max(0, ...minus.map((x) => tnum(x[1]) ?? 0));
    for (const [, t, n] of plus) {
      if (SKIP.test(t)) add('TEST-SKIP', p, n, `added ${t.match(SKIP)[0].trim()}`, true);
      const v = tnum(t);
      if (v !== null && v > oldMax) add('TEST-TIMEOUT', p, n, oldMax ? `timeout raised ${oldMax} -> ${v}` : `timeout ${v} added`, true);
    }
    for (const hunk of file.hunks) {
      const lost = hunk.filter((x) => x[0] === '-' && STRICT.test(x[1])).length;
      const gained = hunk.filter((x) => x[0] === '+' && LOOSE.test(x[1]));
      const kept = hunk.filter((x) => x[0] === '+' && STRICT.test(x[1])).length;
      if (lost > kept && gained.length) add('TEST-LOOSE', p, gained[0][2], `a strict matcher became ${gained[0][1].match(LOOSE)[0].replace(/\($/, '')}`, true);
    }
  }
  if (CODE_RE.test(p) && !(IGNORE_RE && IGNORE_RE.test(p))) {
    for (const hunk of file.hunks) {
      const lines = hunk.filter((x) => x[0] !== '-');
      lines.forEach(([kind, t, n], i) => {
        if (kind !== '+') return;
        nAdded++;
        const why = /\bas\s+unknown\s+as\b/.test(t) ? '`as unknown as`'
          : /eslint-disable/.test(t) ? 'an eslint-disable comment'
          : /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(t) || /\.catch\(\s*(\(\s*\w*\s*\)|\w+)\s*=>\s*\{\s*\}\s*\)/.test(t) ? 'an empty catch'
          : /\bcatch\s*(\([^)]*\))?\s*\{\s*$/.test(t) && lines[i + 1] && /^\s*\}/.test(lines[i + 1][1]) ? 'an empty catch' : null;
        if (!why) return;
        const above = i > 0 ? lines[i - 1][1] : '';
        if (/shortcut:\s*\S/.test(t) || /shortcut:\s*\S/.test(above)) return;
        add('SHORTCUT', p, n, `${why} without a \`shortcut: <reason>\` comment on the line or the line above`, false);
      });
    }
  }
}

for (const x of findings) console.log(x.text);
const bad = findings.filter((x) => x.fail).length;
console.log(`diff-guard: ${bad ? `FAIL, ${bad} finding${bad > 1 ? 's' : ''}` : 'PASS'} (${nTest} test files, ${nAdded} added code lines, base ${base}${findings.length - bad ? `, ${findings.length - bad} named in Test changes` : ''})`);
process.exit(bad ? 1 : 0);
