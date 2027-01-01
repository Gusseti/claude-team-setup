#!/usr/bin/env node
// findings.mjs: what hooks/merge-guard.js reads in a PR body before a merge.
//   node ~/.claude/gate/findings.mjs kinds [--repo <owner/name>]
// prints the kinds of the Findings lines of the merged PRs, one line each: "<kind>  PR #<n>, #<m>". Take one of them when it fits.
//
// Findings: a PR with a review verdict REQUEST CHANGES (a comment, or the button on GitHub) needs, under "Findings", one line
// per blocking finding:
//   - [<kind>] <finding> -> check: <file of the check>
//   - [<kind>] <finding> -> one-off: <why no check can see it>
//   - [<kind>] <finding> -> pr-text: <what was wrong and is corrected>   (only the PR's own words were wrong, no file of code)
// A blocking finding is one item of a list after the verdict, or after "Blocking": numbered or with bullets, or numbered
// headings or bold lines; or a line that starts with "BLOCKING <file>" or "Blocking: <text>", when there are more of those.
// A list ends at "Small fixes", "Not blocking", "Missing tests" and the like, or at a list that starts again; a bullet list
// also at a title or a paragraph about what was run or fixed. Every verdict adds its items; the same item in a later one
// (line numbers aside) counts once, and a later one also leaves out what it lists as fixed or still open, or under "The
// first review"; "when the order is closed" and "stays DONE" describe a fault, "<point>: closed" and "finding 2 is done" do not.
// A first verdict holds at least one, and at least the number it states ("2 blocking"); a later one without a list or such
// a line adds none.
// check: a file the PR adds or changes and no document; an approving verdict comment after the request says
// "Red then green: <file>" at the start of a line or of a sentence, and the file did not change after the commit it names.
// one-off: at least three words, and refused for a kind that stands on a second line of the PR or in an earlier merged PR.
// Not refused when the line carries "OWNER-OK: <when and what they said>": the owner's own yes for this finding (owner).
// pr-text: at least three words; for a finding about the PR's body or release note only (owner). It asks for no check and
// does not count as a kind that was seen.
//
// E lines: each "E<n>:" line, table row, heading or bold E<n> of the body names a test file, a test path (tests::name,
// file::test_name), a `name` selftest or a command in backticks, or says "manual: <why>" with at least three words.
// A command is two words or more that start with a program name or a path, or one word that runs by itself (`pytest`,
// `./gradlew`); `(`, `!` and quotes around the program are read past. Nobody runs it here: two words of
// prose in backticks that start with a small letter pass too.
// HTML comments and fenced blocks are not read.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const unfenced = (body) => {
  let open = false;
  return String(body || '').replace(/\r/g, '').split('\n').map((l) => {
    if (/^\s*(```|~~~)/.test(l)) { open = !open; return ''; }
    return open ? '' : l;
  }).join('\n').replace(/(`[^`\n]*`)|<!--[\s\S]*?-->/g, (m, code) => code || m.replace(/[^\n]/g, '')).split('\n');
};
const words = (s) => String(s).replace(/[`*:\-–—()[\]<>]/g, ' ').split(/\s+/).filter(Boolean).length;

const ITEM = /^ ?(?:[-*+]|(\d{1,3})[.)]|(?:#{1,6}\s*\**|\*\*)(\d{1,3})[.)]\**)\s+(.*)$/;
const BLOCKING = /^\s*(?:#+\s*)?[*_>\s]*blocking\b/i;
const OTHER = /^[#*_>\s-]*(?:small fix|follow[- ]?up|not[- ]blocking|non[- ]blocking|missing tests?|not proven|read deeply|nits?\b)/i;
const OTHER_TITLE = /^[#*_>\s-]*(?:also|fixed)\b/i;
const EARLIER = /^[#*_>\s-]*(?:(?:from |in )?(?:the )?(?:first|earlier|previous|last) (?:review|verdict|round|findings?)|answered|resolved)\b/i;
const NEW = /^[#*_>\s-]*(?:new|still (?:open|blocking)|blocking)\b/i;
const COMMIT = '(?:[\\s*_]+(?:in|by|with)\\s+(?:commit\\s+)?`?[0-9a-f]{7,40}`?)?';
const TAIL = `${COMMIT}(?:,\\s+the (?:new )?(?:test|check|case) (?:is|was) red (?:without|before) (?:it|the fix|the change))?(?:[\\s*_.]*\\([^)]*\\))?[\\s*_.]*$`;
const POINT = '(?:the\\s+)?(?:\\w+\\s+)?(?:finding|point|fault|blocker|problem|issue)s?(?:\\s+#?\\d+)?(?:\\s+(?:on|from|of|in|at)\\s+\\S+)?';
const DONE = [
  new RegExp(`(?:[:;—–]|\\s-|->|→)[\\s*_]*(?:(?:now )?(?:fixed|resolved|solved)|(?<!\\b(?:status|state)[\\s*_]*[:;—–-][\\s*_]*)(?:now )?(?:closed|done)|still (?:open|there)|not (?:yet )?fixed)${TAIL}`, 'i'),
  new RegExp(`\\bis(?: now)? (?:fixed|resolved|solved)${TAIL}`, 'i'),
  new RegExp(`^[\\s*_]*${POINT}\\s+(?:is|are|was|were)(?: now)? (?:fixed|resolved|solved|closed|done)${TAIL}`, 'i'),
  new RegExp(`(?<!\\b(?:not|NOT|never|NEVER|yet|YET)[\\s*_]*)\\bFIXED${TAIL}`),
  /^[\s*_]*(?:(?:fixed|resolved|solved|still open|not fixed)[\s*_]*(?::|—|–|-\s)|(?:closed|done)[\s*_]*:)/i,
  /(?:[:;—–]|\s-)\s*still missing[\s*_.]*$/i,
];
const isDone = (item) => DONE.some((re) => re.test(item));
const FILE_FLAG = /^ ?[#*_>\s]*blocking[\s*_:—–-]+(`?[\w@.~/\\-]*\w\.[a-z]\w{0,9}\b.*)$/i;
const TEXT_FLAG = /^ ?[*_>\s]*(?:BLOCKING\b|[Bb]locking[*_\s]*[:—–])[\s*_:—–-]*(?!(?:none|no|nothing|findings?|points?|issues?)\b)(\p{L}.*[^:*_\s])[*_\s]*$/u;
const flagOf = (line) => (FILE_FLAG.exec(line) || TEXT_FLAG.exec(line) || [])[1];
const REPORT = /^[*_>\s]*(?:(?:i|we)\s+(?:also\s+)?(?:ran|read|checked|tested|verified|tried)|(?:both|all|these|they)\b.*\b(?:fixed|repaired|pass|passed|green)|verified|verification|checked|tested|proof)\b/i;

const itemsOf = (body, later) => {
  const lines = unfenced(body);
  const at = lines.findIndex((l) => BLOCKING.test(l));
  const depth = at >= 0 ? (/^\s*(#*)/.exec(lines[at]))[1].length : 0;
  const items = [];
  let on = true;
  let broken = '';
  let blank = false;
  let kind = null;
  let last = 0;
  for (const line of lines.slice(at + 1)) {
    if (!line.trim()) { blank = true; continue; }
    const paragraph = blank;
    blank = false;
    const item = ITEM.exec(line);
    if (item) {
      const number = Number(item[1] || item[2] || 0);
      const own = item[2] ? 'heading' : item[1] ? 'number' : 'bullet';
      const bold = own === 'heading' && !/^\s*#/.test(line);
      if (bold && kind === 'bullet') broken = 'title';
      if (FILE_FLAG.test(item[3])) on = true;
      if (/^\**(?:not|non)[- ]blocking/i.test(item[3]) || (broken && own === 'number' && kind === 'number' && number <= last)) on = false;
      if (!on || (kind === 'heading' && own !== 'heading') || (kind === 'number' && own === 'bullet') || (kind === 'bullet' && (broken === 'title' || (broken && own !== 'bullet'))) || (broken && kind !== 'bullet' && number <= last)) continue;
      kind = kind || own;
      last = number;
      broken = '';
      if (!(later && isDone(item[3]))) items.push(item[3]);
      continue;
    }
    if (/^\s{2,}/.test(line)) continue;
    const heading = /^\s*(#+)/.exec(line);
    const title = !!heading || /:[*_\s]*$/.test(line) || /^\s*(\*\*|__).+\1\s*$/.test(line);
    const wraps = !paragraph && !title;
    if ((!wraps || !kind) && (OTHER.test(line) || (title && OTHER_TITLE.test(line)) || (later && EARLIER.test(line)))) on = false;
    else if (title && NEW.test(line)) { on = true; broken = ''; kind = null; last = 0; }
    else if (heading && at >= 0 && (!depth || heading[1].length <= depth)) on = false;
    else if (!wraps && kind) broken = title || flagOf(line) || REPORT.test(line) ? 'title' : broken || 'text';
  }
  const flags = lines.map(flagOf).filter((text) => text && !(later && isDone(text)));
  return flags.length > items.length ? flags : items;
};

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const NUMBER = `(\\d{1,2}|${NUMBERS.join('|')})\\s+(?:new\\s+)?blocking`;
const STATED = new RegExp(`(?<![#.])\\b${NUMBER}(?=\\s+(?:findings?|faults?|points?|issues?|problems?|bugs?|items?)\\b|\\s*(?:[:(),.;—–]|\\s-|$))`, 'i');
const HEADLINE = new RegExp(`REQUEST(?:S|ED)?\\s+CHANGES|\\bverdict\\b|^[#*_>\\s-]*${NUMBER}`, 'i');
const stated = (body) => Math.max(0, ...unfenced(body).filter((l) => HEADLINE.test(l)).map((l) => {
  const n = (STATED.exec(l) || [])[1];
  return n ? Number(n) || NUMBERS.indexOf(n.toLowerCase()) + 1 : 0;
}));

const sameAs = (item) => (flagOf(item) || item).replace(/\*\*/g, '').replace(/(:\d+(-\d+)?)+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

export function blockingCount(bodies) {
  if (!bodies.length) return 0;
  const said = bodies.filter((b) => String(b).trim());
  if (!said.length) return 1;
  const lists = said.map((b, i) => itemsOf(b, i > 0));
  const first = lists[0].length || 1;
  return new Set(lists.flat().map(sameAs)).size + (lists[0].length ? 0 : 1) + Math.max(0, stated(said[0]) - first);
}

const TITLE = /^\s*(?:#+\s*)?\**findings\**\s*(?::|$)|^\s*#+\s*\**findings\b/i;
const FINDING = /^\s*(?:(?:[-*+]|\d+[.)])\s+|\|\s*)?(.*)(?:->|→)\s*(\*\*|__|\*|_)?(check|one-off|pr-text)(?:\2)?\s*:(?:\2)?\s*(.*?)\s*\|?\s*$/i;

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
    out.push({ kind: /^[a-z0-9][a-z0-9-]{1,40}$/.test(kind) ? kind : '', finding: (tagged ? tagged[2] : m[1]).trim(), type: m[3].toLowerCase(), value: m[4] });
  }
  return out;
}

export function kindsOf(prs) {
  const out = new Map();
  for (const pr of prs) {
    for (const { kind, type } of findingLines(pr.body)) {
      if (!kind || type === 'pr-text') continue;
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

const fileOf = (value) => value.replace(/`|\*\*/g, '').trim().split(/\s+/)[0].replace(/::.*$/, '').replace(/[.,;]+$/, '').replace(/(:\d+(-\d+)?)+$/, '').replace(/^\.\//, '');
const SEEN = /(?:^|[.!?;,:|(—–-])[\s>*_#-]*red then green[*_]*\s*:(?:\*\*|__)?/gi;
const confirmed = (body) => {
  const lines = unfenced(body);
  return lines.flatMap((line, i) => [...line.matchAll(SEEN)].flatMap((m) => {
    let rest = line.slice(m.index + m[0].length);
    for (let j = i + 1; !rest.replace(/[*_\s]/g, '') && j < lines.length; j++) {
      if (!lines[j].trim()) continue;
      if (!/^\s*[-*+]\s/.test(lines[j])) break;
      while (/^\s*[-*+]\s/.test(lines[j] || '')) rest += ` ${lines[j++]}`;
    }
    rest = rest.split(/[.!?](?=\s|$)/)[0];
    return /^[\s*_`]*(?:no|not|none|never)\b/i.test(rest) ? [] : rest.split(/[\s,;()[\]&|]+/).map(fileOf);
  }));
};
const DOCUMENT = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const HOW = 'A line under "Findings" in the PR body per blocking finding: "- [<kind>] <finding> -> check: <file of the check>" or "- [<kind>] <finding> -> one-off: <why no check can see it>", or "-> pr-text: <what was corrected>" when only the PR\'s own words were wrong. The kinds used before: node ~/.claude/gate/findings.mjs kinds';
const owned = (line) => /\bOWNER-OK\s*:\s*["']?[\p{L}\d]/u.test(line.value);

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
    if (line.type === 'pr-text') {
      if (words(line.value) < 3) faults.push(`[${line.kind}] pr-text needs what was wrong in the PR's words, at least three words`);
      continue;
    }
    if (line.type === 'one-off') {
      if (words(line.value) < 3) faults.push(`[${line.kind}] one-off needs why no check can see it, at least three words`);
      else if (owned(line)) { /* the owner's own yes for this finding */ }
      else if (lines.filter((l) => l.kind === line.kind && l.type !== 'pr-text' && !owned(l)).length > 1) faults.push(`the kind "${line.kind}" stands on two lines of this PR: "one-off" is refused, name a check`);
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
    const proofs = approvals.filter((a) => confirmed(a.body).includes(file));
    if (!proofs.length) faults.push(`no delta review says "Red then green: ${file}": its approving verdict comment holds that line after it saw the check red on the faulty code and green on the fix`);
    else if (!proofs.some((a) => unchanged(a.sha, file))) faults.push(`${file} changed after the delta review saw it red and green: it confirms the new one in a new verdict`);
  }
  const unique = [...new Set(faults)];
  return unique.length
    ? { ok: false, reason: `blocking findings without their line or proof: ${unique.join('; ')}. ${HOW}` }
    : { ok: true, reason: `${need} blocking finding(s), each with its check, one-off or pr-text line` };
}

const ID = 'E\\d+[a-z]?(?:\\s*[-–]\\s*E?\\d+[a-z]?)?';
const E_LINE = new RegExp(`^(\\s*)((?:[-*+]|\\d+[.)])\\s+(?:\\[[ xX]\\]\\s*)?|\\|\\s*|#+\\s*)?(\\*\\*|__)?\\s*(${ID}(?:\\s*,\\s*(?:${ID}|[A-Z]\\d+(?:\\s*[-–]\\s*[A-Z]?\\d+)?))*)(?![\\w-])(.*)$`);
const SEPARATED = /^\s*(?::|\||\(|\.\s|—|–|-\s|->|→)/;
const BARE = /^[\s*_:—–>→-]*$|^\.(?:\*\*|__)[\s:]*$/;
const TEST = /[\w-]\.(?:test|spec|pw|selftest)\.[cm]?[jt]sx?\b|[\w-]_(?:test|spec)\.(?:go|py|rs|rb|exs?|c|cc|cpp|dart)\b|\btest_\w+\.(?:py|gd|rb)\b|-selftest\.sh\b|[\w-]\.bats\b|\w+Tests?\.(?:java|kt|cs|swift|php|scala)\b|(?:^|[\s`("'/])(?:tests?|__tests__)\/[\w./-]+|\b(?:\w+::)*(?:tests?|test_\w+|\w+_tests?)::\w+|\b\w+::test_\w+|`[\w.-]+`\s+selftests?\b/;
const RUNNER = /^(?:pytest|phpunit|ctest|rspec|jest|vitest|tox|nox|tsc|eslint|oxlint|phpstan|make)$/;
const PROGRAM = /^(?:\$\{?[A-Z_][A-Z0-9_]*\}?|(?:~|\.{1,2}|\$\w+|\$\{\w+\}|[A-Za-z]:)?\/[\w.+@/-]+|\.?[a-z][\w.+/-]*|Rscript|(?:Invoke|Test)-\w+)$/;
const SCRIPT = /^(?:\.|~|\$\w+)\/(?:[\w.-]+\/)*(?:[\w-]+|[\w.-]+\.(?:sh|ps1|cmd|bat))$/;
const runs = (span) => {
  const bare = span.trim().replace(/^(?:!\s+|\(\s*)+/, '').replace(/^(?:[A-Z_][A-Z0-9_]*=\S* +)+/, '')
    .replace(/^(["'])((?:[$~./\\]|[A-Za-z]:)[^"']*)\1(?=\s|$)/, (m, quote, file) => file.replace(/\s+/g, '-'));
  const [first, ...rest] = bare.split(/\s+/);
  const program = first.replace(/(?<=.)\\/g, '/');
  return rest.length ? PROGRAM.test(program) : RUNNER.test(program) || SCRIPT.test(program);
};
const commanded = (text) => (text.match(/`[^`\n]+`/g) || []).some((span) => runs(span.slice(1, -1)));

const eLine = (line) => {
  const m = E_LINE.exec(line);
  if (!m) return null;
  const marker = m[2] || '';
  const row = marker.startsWith('|');
  const bare = BARE.test(m[5]) || (row && /^\s*\|/.test(m[5]));
  if (!bare && (!/\p{L}/u.test(m[5]) || !(m[3] || SEPARATED.test(m[5])))) return null;
  return { indent: m[1].length, row, heading: marker.startsWith('#'), siblings: !bare || /^(?:[-*+]|\d)/.test(marker), id: m[4] };
};
const proven = (text) => TEST.test(text) || commanded(text) || words((/\bmanual\s*:(.*)/is.exec(text) || [])[1] || '') >= 3;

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
        if (!e.heading && /[\p{L}\d]/u.test(text) && next.length - next.trimStart().length <= e.indent) break;
      } else if (!e.heading && e.siblings && indent <= e.indent && /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/.test(l)) break;
      text += `\n${l}`;
    }
    return proven(text) ? [] : [e.id];
  });
}

export function judgeProof(body) {
  const bad = unprovenLines(body);
  return bad.length
    ? { ok: false, reason: `${bad.slice(0, 10).join(', ')} in the PR body without an automatic proof: name the test file or put the command with its arguments in backticks on the line, or write "manual: <why nothing can check it>". An E line this PR does not do goes into a sentence such as "Not in this PR: E4."` }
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
