#!/usr/bin/env node
// checks.mjs: the part of check-receipt.sh that reads the project's own list of checks (owner 2026-12-22). Only that script calls it.
//   node checks.mjs plan <merge base> <file with the typed commands, NUL between them>
//       one line per check of the list that this diff needs: "check<TAB>quick|full<TAB><command>", and per typed command
//       that the list covers: "drop<TAB><index><TAB><name>". No list in the project: nothing.
//   node checks.mjs faults <output of a failed command>
//       every fault in it, a line each, and "repair: ..." with what the list says to run.
// The list is .claude/team/checks.json at the top of the worktree:
//   { "checks": [ { "name", "cmd", "quick": true|false, "when": [<regex on a changed path>, ...], "covers": <regex> } ],
//     "repair": { "<regex on the output>": "<what to run or do>" } }
// "quick" checks take seconds to a minute and run before everything else. Without "when" a check always runs. "covers" names other
// ways to type the same check; it must match the whole command, read without heavy.sh.
// Self-check: node checks.selftest.js
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function parse(text) {
  const list = JSON.parse(text);
  for (const c of list.checks) {
    if (typeof c.name !== 'string' || typeof c.cmd !== 'string' || /[\t\n]/.test(c.name + c.cmd)) throw new Error(`a check needs a name and a cmd on one line: ${JSON.stringify(c)}`);
    c.when = (c.when ?? ['']).map((r) => new RegExp(r));
    c.covers = c.covers ? new RegExp(`^(?:${c.covers})$`) : null;
  }
  return list;
}

/** A command without what changes nothing about its result: the queue and its priority. */
export const plain = (cmd) => cmd.trim().replace(/\s+/g, ' ').replace(/\bbash \S*heavy\.sh (--gpu )?/g, '');

export function plan(list, changed, typed) {
  const need = list.checks.filter((c) => changed.some((f) => c.when.some((r) => r.test(f))));
  const drop = typed.flatMap((t, i) => {
    const c = need.find((n) => plain(n.cmd) === plain(t) || n.covers?.test(plain(t)));
    return c ? [[i, c.name]] : [];
  });
  return { need, drop };
}

export const bare = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
/** The lines that say what is wrong: of a jest message the received side of the difference, else its first lines. */
export function told(message) {
  const lines = bare(message).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s+at |^\s*(>\s*)?\d+ \||^\s*\|/.test(l));
  const got = lines.filter((l) => /^\s*\+ /.test(l) && !/^\s*\+ Received/.test(l) && /[\w]/.test(l)).map((l) => l.trim().slice(2).trim());
  return (got.length ? got : lines).slice(0, 12).map((l) => l.trim().slice(0, 300));
}

/** why: output that is no jest result gets the error lines of tsc, the linters and Rust tests, else its last 20. */
function plainFaults(out) {
  const rows = bare(out).split(/\r?\n/).filter((l) => l.trim() && !/^(queue|testdeck|slipway|nap): /.test(l));
  const bad = [];
  let file = '';
  for (const [i, l] of rows.entries()) {
    if (/panicked at .+:\d+:\d+:$/.test(l)) {
      const said = rows.slice(i + 1, i + 4);
      const end = said.findIndex((x) => /^\s*note: /.test(x));
      if (!bad.includes(l)) bad.push(l, ...said.slice(0, end < 0 ? 3 : end));
    } else if (/^\s*FAIL \[|^\s*---- .+ stdout ----$/.test(l)) {
      if (!bad.includes(l)) bad.push(l);
    } else if (/^\S.*\.[cm]?[jt]sx?$/.test(l)) file = l;
    else if (/error TS\d+|^\s+\d+:\d+\s+error\s|^\s*[×✖]\s|╭─\[/.test(l)) {
      if (file && /^\s+\d+:\d+/.test(l)) { bad.push(file); file = ''; }
      bad.push(l);
    }
  }
  return (bad.length ? bad.slice(0, 40) : rows.slice(-20)).map((l) => l.slice(0, 300));
}

/** A path as node reads it: Git Bash writes /c/... into its output. */
export const real = (p) => (process.platform === 'win32' && p.startsWith('/') ? execFileSync('cygpath', ['-w', p], { encoding: 'utf8' }).trim() + (p.endsWith('/') ? '\\' : '') : p);

export function faults(out, list, results = []) {
  const failed = results.flatMap((r) => (r.testResults ?? []).filter((t) => t.status === 'failed').flatMap((t) => {
    const suite = t.name.replace(/\\/g, '/').replace(/^.*\/tests\//, 'tests/');
    const bad = t.assertionResults.filter((a) => a.status === 'failed');
    return bad.length ? bad.map((a) => [`${suite}: ${a.fullName}`, ...told(a.failureMessages.join('\n'))]) : [[suite, ...told(t.message)]];
  }));
  const lines = failed.length
    ? failed.flatMap(([head, ...rest]) => [head, ...rest.map((l) => `  ${l}`)])
    : plainFaults(out);
  const all = lines.join('\n');
  const fix = Object.entries(list?.repair ?? {}).filter(([r]) => new RegExp(r).test(all)).map(([, f]) => `repair: ${f}`);
  return [...lines, ...fix];
}

function main([what, ...args]) {
  const file = path.join(process.cwd(), '.claude/team/checks.json');
  const list = fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8')) : null;
  if (what === 'plan') {
    if (!list) return;
    const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
    const changed = git('diff', '-z', '--name-only', '--no-renames', args[0], 'HEAD').split('\0').filter(Boolean);
    const typed = fs.readFileSync(args[1], 'utf8').split('\0').slice(0, -1);
    const { need, drop } = plan(list, changed, typed);
    for (const c of need) console.log(['check', c.quick ? 'quick' : 'full', c.cmd].join('\t'));
    for (const [i, name] of drop) console.log(['drop', i, name].join('\t'));
  } else if (what === 'faults') {
    const out = fs.readFileSync(args[0], 'utf8');
    const logs = [...new Set([...bare(out).matchAll(/full log (\S*)jest\.log/g)].map((m) => m[1]))];
    const results = logs.flatMap((d) => { try { return [JSON.parse(fs.readFileSync(path.join(real(d), 'result.json'), 'utf8'))]; } catch { return []; } });
    console.log(faults(out, list, results).join('\n'));
  } else throw new Error('usage: checks.mjs plan|faults');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(`checks: ${e.message}`); process.exit(2); }
}
