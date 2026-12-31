#!/usr/bin/env node
// slipway weekly [<weeks>]   per week: merged PRs, blocking findings per PR, findings that became a check
//
// Reads the bodies of the PRs merged into TEAM_INTEGRATION_BRANCH of TEAM_GH_REPO in the last <weeks> weeks (8 without a
// number, at most 52), this week included; a week starts on Monday, UTC. A blocking finding is a line under "Findings" of a
// PR body, "<finding> -> check: <file>" or "<finding> -> one-off: <why>"; the first form is one that became a check. A
// finding no body names is not counted. Each week is one search.
// Exit: 0 printed; 1 GitHub did not answer, or it gave for one week as many PRs as it was asked for, so some may be missing;
// 2 wrong use.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { teamConfig } from './config.mjs';

const LIMIT = 1000;
const DAY = 86400000;
const TITLE = /^\s*(#+\s*)?\**findings\**\s*(:|$)|^\s*(#+)\s*\**findings\b/i;
const FINDING = /\S\s*(?:->|→)\s*(check|one-off)\s*:\s*\S/i;
const UNREAD = /^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1.*$|(?![\s\S]))|<!--[\s\S]*?(?:-->|(?![\s\S]))|((`+)[^`\n]*\3)/gm;

const stop = (code, message) => { console.error(`slipway weekly: ${message}`); process.exit(code); };
const [first = '8', ...more] = process.argv.slice(2);
const weeks = /^[1-9]\d?$/.test(first) && !more.length ? Number(first) : 0;
if (!weeks || weeks > 52) {
  const own = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1);
  console.log(own.slice(0, own.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(/^(-h|--help)$/.test(first) ? 0 : 2);
}

function findings(body) {
  const written = body.replace(UNREAD, (all, fence, span) => span ?? '');
  const kinds = [];
  let inside = 0;
  for (let line of written.split(/\r?\n/)) {
    const title = TITLE.exec(line);
    const level = /^\s*(#{1,6})\s/.exec(line)?.[1].length;
    if (title) {
      inside = (title[1]?.trim() ?? title[3])?.length || 7;
      line = line.replace(TITLE, '');
    } else if (level && (inside === 7 || level <= inside)) inside = 0;
    const hit = inside && FINDING.exec(line);
    if (hit) kinds.push(hit[1].toLowerCase());
  }
  return kinds;
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const weekName = (monday) => {
  const thursday = monday + 3 * DAY, year = new Date(thursday).getUTCFullYear();
  return `${year}-W${String(Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1).padStart(2, '0')}`;
};

const cfg = teamConfig();
const repo = cfg('TEAM_GH_REPO'), branch = cfg('TEAM_INTEGRATION_BRANCH', 'staging');
if (!repo) stop(2, 'set TEAM_GH_REPO="owner/name" in .claude/team-setup.env of the project');
const now = Date.now();
const today = now - (now % DAY);
const since = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY - (weeks - 1) * 7 * DAY;
const table = Array.from({ length: weeks }, (_, i) => ({ monday: since + i * 7 * DAY, prs: 0, findings: 0, checks: 0 }));
for (const week of table) {
  const range = `merged:${day(week.monday)}..${day(week.monday + 6 * DAY)}`;
  let prs;
  try {
    prs = JSON.parse(execFileSync('gh', ['pr', 'list', '-R', repo, '--state', 'merged', '--base', branch, '--search', range, '--limit', String(LIMIT), '--json', 'body'], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 120000 }));
  } catch (e) { stop(1, `could not read the merged PRs of ${repo}: ${String(e.stderr || e.message).trim()}`); }
  if (prs.length >= LIMIT) stop(1, `GitHub gave ${LIMIT} PRs for the week ${weekName(week.monday)}, so some may be missing and no number is printed`);
  for (const pr of prs) {
    const kinds = findings(pr.body ?? '');
    week.prs += 1;
    week.findings += kinds.length;
    week.checks += kinds.filter((k) => k === 'check').length;
  }
}

const row = (...cells) => cells.map((c, i) => String(c)[i < 2 ? 'padEnd' : 'padStart']([8, 10, 4, 17, 6, 14][i])).join('  ');
console.log(`${repo}, PRs merged into ${branch}, counted from the Findings lines of their bodies`);
console.log(row('week', 'from', 'PRs', 'blocking findings', 'per PR', 'became a check'));
for (const w of table) console.log(row(weekName(w.monday), day(w.monday), w.prs, w.findings, w.prs ? (w.findings / w.prs).toFixed(2) : '-', w.checks));
