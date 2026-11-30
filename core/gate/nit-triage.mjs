#!/usr/bin/env node
// nit-triage.mjs: the one-off triage pass over a parked nits list (owner decision 2026-11-29). The Master runs it; the
// steps, the agent briefs and the verdict rules are in ~/.claude/skills/master-dispatch/nit-triage.md.
//
//   node nit-triage.mjs extract [<issue>...] [--file <findings file>] [--skip <regex>] [--chunk 50] [--out <prefix>]
//        reads the body and every comment of each issue (gh api) and writes the open lines (`- [ ] ...`, not
//        `moved to #<n>`) to <prefix>-lines.jsonl, plus <prefix>-chunk-<i>.jsonl files of --chunk lines each for the
//        classifier agents. One JSON object per line: key, issue, comment (comment id, or null for the issue body),
//        text (the line without "- [ ] "), sev (low|medium|high or ""), proof (reproduced|reasoned or ""), risky (bool).
//        --file takes the open lines of a findings file instead (issue and comment null): they are never ticked, and
//        merge writes the worth-it ones to <prefix>-worth.md.
//        --skip leaves out every line whose text matches the regex: the lines a running batch or sweep holds (learn B504).
//   node nit-triage.mjs sample --lines <file> --verdicts <file>... [--rate 0.1] [--min 5] [--out <file>]
//        writes the lines for the Sonnet re-check: every medium or high line, every [reason: risky ...] line, and a
//        fixed sample of the rest (the same keys on every run). Default out: <lines prefix>-recheck.jsonl.
//   node nit-triage.mjs merge --lines <file> --verdicts <file>... [--out <prefix>]
//        verdict files hold one JSON object per line: {"key","verdict":"void|worth|not-worth","reason","by"}; a later
//        file wins (the Sonnet file goes last). Writes <prefix>-report.md and <prefix>-plan.json. Exit 1 when a verdict
//        line is malformed (the report is not written).
//   node nit-triage.mjs apply --plan <file> [--apply]
//        ticks the void and not-worth lines of the plan: `- [ ] <text>` becomes `- [x] void: <reason> (triage <date>) <text>`
//        or `- [x] won't fix: <reason> (triage <date>) <text>`. Without --apply it is a dry run that prints what it
//        would change and edits nothing. A line no longer found unticked exactly once in its comment is skipped and listed.
//
// The prefix defaults to <reports folder>/<YYYY-MM-DD>-nit-triage (TEAM_REPORTS_DIR, else <TEAM_REPO>/.claude/reports).
// The repository is TEAM_GH_REPO (--repo overrides). NIT_TRIAGE_GH names a script run with bash instead of gh (selftest).
// extract, sample and merge only read GitHub; apply --apply is the only call that writes.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { team } from './config.mjs';

const VERDICTS = new Set(['void', 'worth', 'not-worth']);
const die = (msg, code = 2) => { console.error(`nit-triage: ${msg}`); process.exit(code); };

function args(argv) {
  const o = { _: [], verdicts: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') { o.apply = true; continue; }
    if (a.startsWith('--')) {
      const v = argv[++i];
      if (v === undefined) die(`${a} needs a value`);
      if (a === '--verdicts') o.verdicts.push(v); else o[a.slice(2)] = v;
      continue;
    }
    o._.push(a);
  }
  return o;
}

function gh(ghArgs, input) {
  const sub = process.env.NIT_TRIAGE_GH;
  const [cmd, pre] = sub ? ['bash', [sub]] : ['gh', []];
  return execFileSync(cmd, [...pre, ...ghArgs], { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
}
const ghJson = (p) => JSON.parse(gh(['api', p]));
// --paginate --slurp gives one array per page; flatten it.
const ghPages = (p) => JSON.parse(gh(['api', '--paginate', '--slurp', p])).flat();

function prefixDefault() {
  const dir = team('TEAM_REPORTS_DIR') || path.join(team('TEAM_REPO') || '.', '.claude', 'reports');
  return path.join(dir, `${new Date().toISOString().slice(0, 10)}-nit-triage`);
}
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l, i) => {
  try { return JSON.parse(l); } catch { die(`${f}:${i + 1}: not JSON`, 1); }
});
const writeJsonl = (f, rows) => fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));

// An open line: "- [ ] " at the start, not a moved line. CR is dropped (comments come back with CRLF).
const OPEN = /^- \[ \] (.*)$/;
function openLines(body) {
  const out = [];
  for (const raw of (body || '').split('\n')) {
    const m = raw.replace(/\r$/, '').match(OPEN);
    if (m && !/moved to #\d+/.test(m[1])) out.push(m[1]);
  }
  return out;
}
function fields(text) {
  const sev = (text.match(/ - (low|medium|high) - /) || [])[1] || '';
  const proof = (text.match(/ - (reproduced|reasoned)\b/) || [])[1] || '';
  return { sev, proof, risky: /\[reason: risky/.test(text) };
}

function extract(o) {
  if (!o._.length && !o.file) die('extract needs at least one issue number or --file <findings file>');
  const repo = o._.length ? (o.repo || team('TEAM_GH_REPO') || die('TEAM_GH_REPO is not set (or pass --repo)')) : (o.repo || team('TEAM_GH_REPO') || '');
  const prefix = o.out || prefixDefault();
  const chunk = Number(o.chunk || 50);
  const rows = [];
  // A findings file (the monthly audit, monthly-audit.md): its open lines are triaged but never ticked; merge writes the
  // worth-it ones to <prefix>-worth.md for one comment on the parked list.
  if (o.file) {
    openLines(fs.readFileSync(o.file, 'utf8')).forEach((text, k) => rows.push({ key: `file-${k}`, repo, issue: null, comment: null, file: o.file, text, ...fields(text) }));
    console.log(`${o.file}: ${rows.length} open lines`);
  }
  for (const n of o._) {
    if (!/^\d+$/.test(n)) die(`not an issue number: ${n}`);
    const sources = [{ comment: null, body: ghJson(`repos/${repo}/issues/${n}`).body },
      ...ghPages(`repos/${repo}/issues/${n}/comments?per_page=100`).map((c) => ({ comment: c.id, body: c.body }))];
    let count = 0;
    for (const s of sources) {
      openLines(s.body).forEach((text, k) => {
        rows.push({ key: `${n}-${s.comment ?? 'body'}-${k}`, repo, issue: Number(n), comment: s.comment, text, ...fields(text) });
        count++;
      });
    }
    console.log(`#${n}: ${count} open lines in ${sources.length} sources`);
  }
  if (o.skip) {
    let re;
    try { re = new RegExp(o.skip); } catch (e) { die(`--skip is not a valid regex: ${e.message}`); }
    const held = rows.filter((r) => re.test(r.text));
    rows.splice(0, rows.length, ...rows.filter((r) => !re.test(r.text)));
    console.log(`skipped ${held.length} lines that match --skip (held by a running batch)`);
  }
  fs.mkdirSync(path.dirname(prefix), { recursive: true });
  writeJsonl(`${prefix}-lines.jsonl`, rows);
  let c = 0;
  for (let i = 0; i < rows.length; i += chunk) writeJsonl(`${prefix}-chunk-${++c}.jsonl`, rows.slice(i, i + chunk));
  console.log(`${rows.length} lines in ${prefix}-lines.jsonl, ${c} chunks of at most ${chunk}`);
}

// A fixed, even spread: FNV-1a of the key, so the same lines are picked on every run.
function fnv(s) { let h = 0x811c9dc5; for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h; }

function verdictMap(files) {
  const map = new Map(); const bad = [];
  for (const f of files) {
    readJsonl(f).forEach((v, i) => {
      const where = `${f}:${i + 1}`;
      if (!v || typeof v.key !== 'string') return bad.push(`${where}: no key`);
      if (!VERDICTS.has(v.verdict)) return bad.push(`${where}: verdict "${v.verdict}" is not void, worth or not-worth`);
      if (typeof v.reason !== 'string' || !v.reason.trim() || /[\r\n]/.test(v.reason)) return bad.push(`${where}: reason must be one non-empty line`);
      map.set(v.key, { verdict: v.verdict, reason: v.reason.trim(), by: v.by || '' });
    });
  }
  return { map, bad };
}

function sample(o) {
  if (!o.lines) die('sample needs --lines');
  const rows = readJsonl(o.lines);
  const { map } = verdictMap(o.verdicts);
  const rate = Number(o.rate ?? 0.1), min = Number(o.min ?? 5);
  const must = rows.filter((r) => r.sev === 'medium' || r.sev === 'high' || r.risky);
  const rest = rows.filter((r) => !must.includes(r)).sort((a, b) => fnv(a.key) - fnv(b.key));
  const take = Math.min(rest.length, Math.max(min, Math.ceil(rest.length * rate)));
  const pick = [...must, ...rest.slice(0, take)].map((r) => ({ ...r, first: map.get(r.key) || null }));
  const out = o.out || o.lines.replace(/-lines\.jsonl$/, '') + '-recheck.jsonl';
  writeJsonl(out, pick);
  console.log(`${pick.length} lines to re-check (${must.length} medium, high or risky, ${take} sampled) in ${out}`);
}

function merge(o) {
  if (!o.lines || !o.verdicts.length) die('merge needs --lines and at least one --verdicts');
  const rows = readJsonl(o.lines);
  const { map, bad } = verdictMap(o.verdicts);
  if (bad.length) { bad.forEach((b) => console.error(b)); die(`${bad.length} malformed verdict lines, no report written`, 1); }
  const known = new Set(rows.map((r) => r.key));
  const stray = [...map.keys()].filter((k) => !known.has(k));
  const prefix = o.out || o.lines.replace(/-lines\.jsonl$/, '');
  // A medium, high or risky line is ticked only on a Sonnet verdict (nit-triage.md, "Verdicts"); without one it stays open.
  const by = { void: [], 'not-worth': [], worth: [], unclassified: [], unconfirmed: [] };
  for (const r of rows) {
    const v = map.get(r.key);
    const needsSonnet = r.sev === 'medium' || r.sev === 'high' || r.risky;
    const list = !v ? by.unclassified : v.verdict !== 'worth' && needsSonnet && v.by !== 'sonnet' ? by.unconfirmed : by[v.verdict];
    list.push({ ...r, ...(v || {}) });
  }
  const date = new Date().toISOString().slice(0, 10);
  const fromFile = by.worth.filter((r) => r.issue === null);
  if (fromFile.length) fs.writeFileSync(`${prefix}-worth.md`, fromFile.map((r) => `- [ ] ${r.text}`).join('\n') + '\n');
  const plan = { date, repo: o.repo || (rows[0] && rows[0].repo) || team('TEAM_GH_REPO') || '', ticks: [...by.void, ...by['not-worth']].filter((r) => r.issue !== null).map((r) => ({
    key: r.key, issue: r.issue, comment: r.comment, text: r.text,
    label: r.verdict === 'void' ? 'void' : "won't fix", reason: r.reason })) };
  fs.writeFileSync(`${prefix}-plan.json`, JSON.stringify(plan, null, 2) + '\n');
  const issueRow = (r) => (r.sev === 'medium' || r.sev === 'high') && r.proof === 'reproduced';
  const md = [`# Nit triage ${date}`, '',
    `${rows.length} open lines: ${by.void.length} void, ${by['not-worth'].length} real but not worth it, ${by.worth.length} real and worth it, ${by.unclassified.length} unclassified, ${by.unconfirmed.length} waiting for the Sonnet re-check.`,
    `Ticks planned: ${plan.ticks.length} (\`node ~/.claude/gate/nit-triage.mjs apply --plan ${prefix}-plan.json\`, dry run; add \`--apply\` to write).`,
    `Worth it and medium or high and reproduced (issue and batch as usual): ${by.worth.filter(issueRow).length}.`, ''];
  if (fromFile.length) md.push(`Worth it from the findings file: ${fromFile.length} lines in \`${prefix}-worth.md\`, to post as one comment on the parked list.`, '');
  if (stray.length) md.push(`Verdicts for keys not in the lines file (ignored): ${stray.join(', ')}`, '');
  const sect = (title, list, withReason) => {
    md.push(`## ${title} (${list.length})`, '');
    for (const r of list) md.push(`- \`${r.key}\`${withReason ? ` ${r.verdict === 'worth' && issueRow(r) ? '**issue+batch** ' : ''}(${r.by || '?'}: ${r.reason})` : ''} ${r.text}`);
    md.push('');
  };
  sect('Real and worth it, stays open', by.worth, true);
  sect('Void, ticked', by.void, true);
  sect('Real but not worth it, ticked as won\'t fix', by['not-worth'], true);
  sect('Medium, high or risky without a Sonnet verdict, stays open', by.unconfirmed, true);
  sect('Unclassified, stays open', by.unclassified, false);
  fs.writeFileSync(`${prefix}-report.md`, md.join('\n'));
  console.log(`report ${prefix}-report.md, plan ${prefix}-plan.json (${plan.ticks.length} ticks)`);
}

function apply(o) {
  if (!o.plan) die('apply needs --plan');
  const plan = JSON.parse(fs.readFileSync(o.plan, 'utf8'));
  const repo = o.repo || plan.repo || team('TEAM_GH_REPO') || die('no repository in the plan, TEAM_GH_REPO or --repo');
  const groups = new Map();
  for (const t of plan.ticks) {
    const id = t.comment === null ? `issue ${t.issue}` : `comment ${t.comment}`;
    if (!groups.has(id)) groups.set(id, { t, list: [] });
    groups.get(id).list.push(t);
  }
  let done = 0; const skipped = [], failed = [];
  for (const [id, { t, list }] of groups) {
    const api = t.comment === null ? `repos/${repo}/issues/${t.issue}` : `repos/${repo}/issues/comments/${t.comment}`;
    const body = ghJson(api).body || '';
    const eol = body.includes('\r\n') ? '\r\n' : '\n';
    const lines = body.split(eol);
    let changed = 0;
    for (const x of list) {
      const want = `- [ ] ${x.text}`;
      const at = lines.reduce((a, l, i) => (l === want ? [...a, i] : a), []);
      if (at.length !== 1) { skipped.push(`${x.key} (${at.length ? 'found twice' : 'changed or ticked since extract'})`); continue; }
      lines[at[0]] = `- [x] ${x.label}: ${x.reason} (triage ${plan.date}) ${x.text}`;
      changed++;
    }
    if (!changed) continue;
    if (o.apply) {
      try { gh(['api', '-X', 'PATCH', api, '--input', '-'], JSON.stringify({ body: lines.join(eol) })); }
      catch (e) { failed.push(`${id}: ${String(e.stderr || e.message).trim().split('\n')[0]}`); continue; }
    }
    done += changed;
    console.log(`${o.apply ? 'ticked' : 'would tick'} ${changed} lines in ${id}`);
  }
  console.log(`${o.apply ? 'ticked' : 'dry run: would tick'} ${done} of ${plan.ticks.length}; skipped ${skipped.length}`);
  skipped.forEach((s) => console.log(`skipped ${s}`));
  failed.forEach((s) => console.log(`FAILED ${s}`));
  if (failed.length) process.exit(1);
}

const [cmd, ...rest] = process.argv.slice(2);
const o = args(rest);
({ extract, sample, merge, apply }[cmd] || (() => die('usage: nit-triage.mjs extract|sample|merge|apply ... (see the head of the file)')))(o);
