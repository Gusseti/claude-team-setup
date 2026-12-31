#!/usr/bin/env node
// findings.mjs: what hooks/merge-guard.js reads in a PR body before a merge.
//   node ~/.claude/gate/findings.mjs kinds [--repo <owner/name>]
// prints the kinds of the Findings lines of the merged PRs, one line each: "<kind>  PR #<n>, #<m>". Take one of them when it fits.
//
// Findings: a PR with a review verdict REQUEST CHANGES (a comment, or the button on GitHub) needs, under "Findings", one line
// per blocking finding:
//   - [<kind>] <finding> -> check: <file of the check>
//   - [<kind>] <finding> -> one-off: <why no check can see it>
// A blocking finding is one item of the first list after the verdict, or after "Blocking". Every verdict adds its items; the same
// item in a later one (line numbers aside) counts once. A first verdict without a list holds one, a later one without adds none.
// check: a file the PR adds or changes and no document; an approving verdict comment after the request holds the line
// "Red then green: <file>", and the file did not change after the commit that verdict names.
// one-off: at least three words, and refused for a kind that stands on a second line of the PR or in an earlier merged PR.
//
// E lines: each "E<n>:" line, table row or bold E<n> of the body names a test file, a test path (a::b), a `name` selftest or a command in
// backticks, or says "manual: <why>" with at least three words.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const unfenced = (body) => {
  let open = false;
  return String(body || '').replace(/\r/g, '').split('\n').map((l) => {
    if (/^\s*(```|~~~)/.test(l)) { open = !open; return ''; }
    return open ? '' : l;
  });
};
const words = (s) => String(s).replace(/[`*:\-–—()[\]<>]/g, ' ').split(/\s+/).filter(Boolean).length;

const ITEM = /^ ?(?:[-*+]|\d+[.)])\s+(.*)$/;
const BLOCKING = /^\s*(?:#+\s*)?[*_>\s]*blocking\b/i;
const ELSE = /^[#*_>\s-]*(?:small fix|follow[- ]?up|not[- ]blocking|non[- ]blocking|missing tests?|also\b|fixed\b|not proven|read deeply|nits?\b)/i;

const itemsOf = (body) => {
  const lines = unfenced(body);
  const at = lines.findIndex((l) => BLOCKING.test(l));
  const items = [];
  for (const line of lines.slice(at + 1)) {
    const item = ITEM.exec(line);
    if (item) {
      if (/^\**(?:not|non)[- ]blocking/i.test(item[1])) break;
      items.push(item[1]);
    } else if (!line.trim() || (items.length && /^\s{2,}/.test(line))) continue;
    else if (items.length || ELSE.test(line) || (at >= 0 && /^\s*#/.test(line))) break;
  }
  return items;
};

const sameAs = (item) => item.replace(/(:\d+(-\d+)?)+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

export function blockingCount(bodies) {
  if (!bodies.length) return 0;
  const lists = bodies.map(itemsOf);
  return new Set(lists.flat().map(sameAs)).size + (lists[0].length ? 0 : 1);
}

const TITLE = /^\s*(?:#+\s*)?\**findings\**\s*(?::|$)|^\s*#+\s*\**findings\b/i;
const FINDING = /^\s*(?:(?:[-*+]|\d+[.)])\s+|\|\s*)?(.*)(?:->|→)\s*(check|one-off)\s*:\s*(.*?)\s*\|?\s*$/i;

export function findingLines(body) {
  const out = [];
  let inside = false;
  for (let line of unfenced(body)) {
    const title = TITLE.exec(line);
    if (title) { inside = true; line = line.slice(title[0].length); } else if (/^\s*#/.test(line)) inside = false;
    const m = inside && FINDING.exec(line);
    if (!m) continue;
    const tagged = /^\**\[([^\]]+)\]\**(.*)$/.exec(m[1].trim());
    const kind = tagged ? tagged[1].trim().toLowerCase().replace(/[\s_]+/g, '-') : '';
    out.push({ kind: /^[a-z0-9][a-z0-9-]{1,40}$/.test(kind) ? kind : '', finding: (tagged ? tagged[2] : m[1]).trim(), type: m[2].toLowerCase(), value: m[3] });
  }
  return out;
}

export function kindsOf(prs) {
  const out = new Map();
  for (const pr of prs) {
    for (const { kind } of findingLines(pr.body)) {
      if (!kind) continue;
      const seen = out.get(kind) || [];
      if (!seen.includes(pr.number)) out.set(kind, [...seen, pr.number]);
    }
  }
  return out;
}

export function mergedWithFindings(repo, cwd) {
  const args = ['pr', 'list', ...(repo ? ['-R', repo] : []), '--state', 'merged', '--search', 'Findings in:body', '--limit', '1000', '--json', 'number,body'];
  return JSON.parse(execFileSync('gh', args, { cwd, encoding: 'utf8', timeout: 15000, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
}

const fileOf = (value) => value.replace(/`/g, '').trim().split(/\s+/)[0].replace(/::.*$/, '').replace(/[.,;]+$/, '').replace(/(:\d+(-\d+)?)+$/, '').replace(/^\.\//, '');
const DOCUMENT = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const HOW = 'A line under "Findings" in the PR body per blocking finding: "- [<kind>] <finding> -> check: <file of the check>" or "- [<kind>] <finding> -> one-off: <why no check can see it>". The kinds used before: node ~/.claude/gate/findings.mjs kinds';

export function judgeFindings({ asked, approvals, body, changed, unchanged, history, number }) {
  if (!asked.length) return { ok: true, reason: 'no blocking finding on this PR' };
  const need = blockingCount(asked);
  const lines = [...new Map(findingLines(body).map((l) => [JSON.stringify(l), l])).values()];
  const faults = [];
  if (lines.length < need) faults.push(`${need} blocking finding(s) in the review and ${lines.length} line(s) under "Findings"`);
  let past = null;
  const before = () => {
    try {
      past = past || kindsOf(history().filter((pr) => pr.number !== number));
    } catch (err) {
      faults.push(`could not read the Findings lines of the merged PRs, so "one-off" cannot be judged (${String(err.stderr || err.message).trim().slice(0, 200)})`);
      past = new Map();
    }
    return past;
  };
  for (const line of lines) {
    if (!line.kind) { faults.push(`the line "${line.finding.slice(0, 60)}" has no [kind]`); continue; }
    if (line.type === 'one-off') {
      if (words(line.value) < 3) faults.push(`[${line.kind}] one-off needs why no check can see it, at least three words`);
      else if (lines.filter((l) => l.kind === line.kind).length > 1) faults.push(`the kind "${line.kind}" stands on two lines of this PR: "one-off" is refused, name a check`);
      else {
        const seen = before().get(line.kind);
        if (seen) faults.push(`the kind "${line.kind}" was seen before (PR ${seen.slice(0, 5).map((n) => `#${n}`).join(', ')}): "one-off" is refused, name a check`);
      }
      continue;
    }
    const file = fileOf(line.value);
    if (DOCUMENT.test(file)) { faults.push(`${file} is a document: a rule file is no check (lint rule, type, test or .claude/team/checks.json)`); continue; }
    if (!changed) { faults.push(`git could not list the files of this PR, so the check ${file} cannot be judged`); continue; }
    if (!changed.includes(file)) { faults.push(`${file || 'the named check'} is not a file this PR adds or changes`); continue; }
    const proofs = approvals.filter((a) => [...String(a.body).matchAll(/^[\s>*_-]*red then green\**\s*:(.*)$/gim)].some((m) => m[1].split(',').map(fileOf).includes(file)));
    if (!proofs.length) faults.push(`no delta review says "Red then green: ${file}": its approving verdict comment holds that line after it saw the check red on the faulty code and green on the fix`);
    else if (!proofs.some((a) => unchanged(a.sha, file))) faults.push(`${file} changed after the delta review saw it red and green: it confirms the new one in a new verdict`);
  }
  const unique = [...new Set(faults)];
  return unique.length
    ? { ok: false, reason: `blocking findings without their line or proof: ${unique.join('; ')}. ${HOW}` }
    : { ok: true, reason: `${need} blocking finding(s), each with its check or one-off line` };
}

const ID = 'E\\d+[a-z]?(?:\\s*[-–]\\s*E?\\d+[a-z]?)?';
const E_LINE = new RegExp(`^(\\s*)((?:[-*+]|\\d+[.)])\\s+(?:\\[[ xX]\\]\\s*)?|\\|\\s*|#+\\s*)?(\\*\\*|__)?\\s*(${ID}(?:\\s*,\\s*(?:${ID}|[A-Z]\\d+(?:\\s*[-–]\\s*[A-Z]?\\d+)?))*)(?![\\w-])(.*)$`);
const SEPARATED = /^\s*(?::|\||\(|\.\s|—|–|-\s|->|→)/;
const TEST = /[\w-]\.(?:test|spec|pw|selftest)\.[cm]?[jt]sx?\b|\w_test\.(?:go|py|rs|rb|exs)\b|\btest_\w+\.(?:py|gd)\b|-selftest\.sh\b|\w+Tests?\.(?:java|kt|cs|swift)\b|(?:^|[\s`("'/])(?:tests?|__tests__)\/[\w./-]+|\b\w+::\w+|`[\w.-]+`\s+selftests?\b/;
const COMMAND = /`(?:[A-Z_]+=\S* +)*(?:(?:node|npm|npx|pnpm|yarn|bun|deno|bash|sh|pwsh|python3?|pytest|cargo|go|make|just|slipway|git|gh|mvn|gradlew?|dotnet|godot|ruby|bundle|rake|php|composer|docker|cd|tsc|eslint|oxlint|jest|vitest|ruff|mypy|swift|flutter)(?: [^`]*)?|(?:\.\/)?[\w./-]+\.(?:sh|mjs|js|py|ps1)(?: [^`]*)?)`/;

const eLine = (line) => {
  const m = E_LINE.exec(line);
  if (!m || !/\p{L}/u.test(m[5]) || !(m[3] || SEPARATED.test(m[5]))) return null;
  return { indent: m[1].length, row: (m[2] || '').startsWith('|'), id: m[4] };
};
const proven = (text) => TEST.test(text) || COMMAND.test(text) || words((/\bmanual\s*:(.*)/is.exec(text) || [])[1] || '') >= 3;

export function unprovenLines(body) {
  const lines = unfenced(body);
  return lines.flatMap((line, i) => {
    const e = eLine(line);
    if (!e) return [];
    let text = line.slice(line.indexOf(e.id) + e.id.length);
    for (let j = i + 1; !e.row && j < lines.length; j++) {
      const l = lines[j];
      const indent = l.length - l.trimStart().length;
      if (/^\s*#/.test(l) || eLine(l)) break;
      if (!l.trim()) {
        const next = lines.slice(j).find((x) => x.trim()) || '';
        if (next.length - next.trimStart().length <= e.indent) break;
      } else if (indent <= e.indent && /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/.test(l)) break;
      text += `\n${l}`;
    }
    return proven(text) ? [] : [e.id];
  });
}

export function judgeProof(body) {
  const bad = unprovenLines(body);
  return bad.length
    ? { ok: false, reason: `${bad.slice(0, 10).join(', ')} in the PR body without an automatic proof: name the test file or put the command in backticks on the line, or write "manual: <why nothing can check it>". An E line this PR does not do goes into a sentence such as "Not in this PR: E4."` }
    : { ok: true, reason: 'every E line of the PR body has a proof' };
}

async function main(args) {
  if (args[0] === '-h' || args[0] === '--help') {
    const own = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1);
    console.log(own.slice(0, own.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return;
  }
  if (args[0] !== 'kinds' || (args.length > 1 && (args[1] !== '--repo' || args.length !== 3))) throw new Error('usage: findings.mjs kinds [--repo <owner/name>]');
  const { team } = await import('./config.mjs');
  const found = kindsOf(mergedWithFindings(args[2] || team('TEAM_GH_REPO'), process.cwd()));
  for (const [kind, prs] of [...found].sort()) console.log(`${kind}  PR ${prs.map((n) => `#${n}`).join(', ')}`);
  if (!found.size) console.log('no Findings line on a merged PR yet');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => { console.error(`findings: ${String(err.stderr || err.message).trim()}`); process.exit(2); });
}
