#!/usr/bin/env node
// PreToolUse hook (learn proposal G9, 2026-11-24): refuses a PR merge when the PR head has no approving review verdict.
//
// Why: the rule "every commit after the last verdict gets a delta review, posted as a PR comment" was skipped twice in
// one day (B273, S21): a fix commit landed after the verdicts and merged minutes later. A prompt rule did not hold.
//
// A merge passes when:
//   1. a PR comment is a review verdict APPROVE (or APPROVE WITH NITS) that names the current head, or
//   2. the last verdict is an APPROVE of an older commit and the head adds nothing of its own on top of it: only
//      merges of the base branch (the PR's own changed lines are the same at both commits), or
//   3. a waiver comment names the head: `No-review (head <sha>): <reason>` (Master docs PRs, dependabot).
// It is refused when a verdict REQUEST CHANGES names the head or the last reviewed commit, or when nothing covers the head.
//
// A verdict comment holds the word review or verdict, a verdict word, and the reviewed commit, written as one of:
// "head <sha>", "Head SHA: <sha>", "Head reviewed: <sha>", "verdict on <sha>", "review of <sha>", or a range `a..b`.
// Recommended line: `Review: <model> (<effort>), reviewed head <sha>. Verdict: APPROVE.`
//
// Check receipt (2026-11-24): the same question for the combined check. `gate/check-receipt.sh` posts the comment
// "Check: PASS (head <sha>)" after the check passed on the PR head. A head is covered by a receipt that names it, by a
// receipt of an older commit when the head adds only merges of the base, or by the waiver "No-check (head <sha>): <reason>".
// A waiver whose reason starts with "text-only" counts only when a full receipt covers an earlier commit of the PR and every
// file the PR changed after it is a .md file (docs, release fragments; owner 2026-11-30, learn B493).
// What a missing receipt does is the machine key TEAM_MERGE_GUARD_CHECK (or the environment's MERGE_GUARD_CHECK):
// `block` (default, owner 2026-11-26) refuses the merge, `warn` lets it pass and says so, `off` skips the question.
// Every answer is one line in merge-guard-check.log in the project's reports folder.
// Related tests (learn R148): a receipt whose related-tests line is a WARN ran fewer related test files than the guard
// names, so it does not count unless TEAM_RELATED_TESTS_MODE is `warn` or `off`. A "capped" line states why and counts.
//
// Latest verdict per reviewer (learn G16, 2026-11-24): the first question passes on ANY approving verdict on the head, so
// a PR merged while another reviewer's last verdict still asked for changes. With the machine key TEAM_REVIEWERS (comma
// list of the names the verdict comments use, e.g. "Opus,Terra") every listed reviewer that has a verdict on the PR needs
// its LATEST verdict to approve the head (or a commit the head only merges the base onto). A verdict comment belongs to
// the listed name that comes first in its text; a comment that holds both an approve and a request for changes counts as
// a request for changes. The exception is a comment that names the head: the waiver above, or `Ruling (head <sha>):
// <reason>` for the fix-loop exception of orchestrate.md step 6. Mode: TEAM_MERGE_GUARD_REVIEWERS (or the environment's
// MERGE_GUARD_REVIEWERS), `warn` (default), `block` or `off`; logged to the same file with the word "reviewers:".
// Without TEAM_REVIEWERS the question is not asked.
//
// PR body (learn B805-1: 4 of 40 batch PRs had no Reuse line): a merge is refused when the PR body has no `Review path:`
// line, or no `Reuse:` line while the diff adds a file that is not a .md file (docs and release-note fragments need
// none). Mode: the machine key TEAM_MERGE_GUARD_BODY (or the environment's MERGE_GUARD_BODY), `block` (default), `warn`
// or `off`; logged to the same file with the word "body:". Added files that git cannot list are not asked about.
//
// Stale head (owner 2026-11-30, learn B505: a PR merged 48 commits behind its base): a merge is refused when a file the PR
// changes also changed on origin/<base> after the PR's merge base, because its receipt never ran with that change. The
// batch merges origin/<base> into its branch and runs a delta check (check-receipt.sh --delta). No commit cap: a busy
// base moves dozens of commits an hour. It follows the check-receipt mode (TEAM_MERGE_GUARD_CHECK); a comparison that
// cannot run (no fetch) passes and says so.
//
// Covers: the T3 tool `pull_request_merge`, `gh pr merge` and `gh api .../pulls/<n>/merge` in Bash.
// Guarded repositories: MERGE_GUARD_REPOS (comma list of owner/name), else TEAM_GH_REPO of the project file of the directory the
// hook runs in (<project root>/.claude/team-setup.env) AND of ~/.claude/gate/team-setup.env together (the union: a branch that
// edits its checked-in project file cannot switch the guard off), else the environment (gate/config.mjs).
// Any other repository passes untouched; with neither set, nothing is guarded.
// CLI: node merge-guard.js --check <pr number> [owner/repo]   (exit 0 pass, 1 refuse, 2 could not read the PR)

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

/**
 * Guarded repositories (lower case) for a directory: MERGE_GUARD_REPOS, else the UNION of the project file's and the machine
 * file's TEAM_GH_REPO (a branch that edits its checked-in project file cannot switch the guard off), else the environment's.
 */
async function guardedRepos(cwd) {
  let list = process.env.MERGE_GUARD_REPOS || '';
  if (!list) {
    try {
      const { teamConfig } = await import(pathToFileURL(path.join(__dirname, '..', 'gate', 'config.mjs')).href);
      const L = teamConfig(cwd || process.cwd()).layers('TEAM_GH_REPO');
      list = [L.project, L.machine].filter(Boolean).join(',') || L.env;
    } catch {
      list = '';
    }
  }
  return [...new Set(list.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean))];
}
const SHA = '[0-9a-f]{7,40}';
const VERDICT = /\b(APPROVED?|REQUEST(?:S|ED)?\s+CHANGES)\b/;
const first = (re, text) => (re.exec(text) || [])[1] || null;

/** { verdict: 'approve' | 'changes', sha } for a review verdict comment, else null. */
function parseVerdict(body) {
  const text = String(body || '').slice(0, 800);
  const m = VERDICT.exec(text);
  // A check receipt lists commands and test names: it is never a verdict, whatever words they hold.
  if (!m || !/review|verdict/i.test(text) || /^Check: /.test(text)) return null;
  const ranges = [...text.matchAll(new RegExp(`(${SHA})\\.\\.\\.?(${SHA})`, 'gi'))];
  const sha = first(new RegExp(`\\bhead(?:\\s+(?:sha|reviewed))?\\W{0,4}(${SHA})\\b(?!\\.\\.)`, 'i'), text)
    || first(new RegExp(`\\bverdict\\s+on\\W{0,3}(${SHA})\\b(?!\\.\\.)`, 'i'), text)
    || first(new RegExp(`\\breview\\s+of\\W{0,3}(${SHA})\\b(?!\\.\\.)`, 'i'), text)
    || (ranges.length ? ranges[ranges.length - 1][2] : null);
  if (!sha) return null;
  return { verdict: /^REQUEST/i.test(m[1]) ? 'changes' : 'approve', sha: sha.toLowerCase() };
}

/** The reason of a waiver comment (`No-review`, or `No-check` for the check receipt) for this head, else null. */
function parseWaiver(body, head, word = 'No-review') {
  const m = new RegExp(`^${word}\\b[^\\n:]*?(${SHA})[^\\n:]*:\\s*(\\S.*)$`, 'mi').exec(String(body || ''));
  return m && head.startsWith(m[1].toLowerCase()) ? m[2].trim() : null;
}

/** The commit a check receipt comment covers ("Check: PASS (head <sha>)", posted by gate/check-receipt.sh), else null. */
function parseCheck(body) {
  const sha = first(new RegExp(`^Check: PASS \\(head (${SHA})\\)`, 'mi'), String(body || ''));
  return sha && sha.toLowerCase();
}

/**
 * { ok, reason }: does a full check receipt cover the PR head? Same shape and same `sameChange` as judge(). A delta
 * receipt ("Delta check: PASS", posted after a fix) never counts: the full check runs once on the head that merges (learn R160).
 */
function judgeCheck(pr, sameChange = () => false, relatedBlock = true, nonText = () => null) {
  const head = String(pr.headRefOid || '').toLowerCase();
  const short = head.slice(0, 9);
  const checked = [];
  let waiver = null;
  let fewer = false;
  for (const c of pr.comments || []) {
    waiver = parseWaiver(c.body, head, 'No-check') || waiver;
    const sha = parseCheck(c.body);
    if (!sha) continue;
    if (relatedBlock && /^- WARN \(exit \d+\): related tests/m.test(c.body)) fewer = true;
    else checked.push(sha);
  }
  if (checked.some((sha) => head.startsWith(sha))) return { ok: true, reason: `head ${short} has a check receipt` };
  const last = checked.length ? checked[checked.length - 1] : null;
  if (waiver && /^text-only\b/i.test(waiver)) {
    const bad = last ? nonText(last, head) : null;
    if (bad && !bad.length) return { ok: true, reason: `text-only waiver for head ${short}: only .md files changed after the checked ${last.slice(0, 9)}` };
    const what = !last ? 'no full receipt covers an earlier commit of this PR' : bad ? `files other than .md changed after the checked ${last.slice(0, 9)}: ${bad.slice(0, 5).join(', ')}` : `git could not compare ${last.slice(0, 9)} with the head`;
    return { ok: false, reason: `the text-only waiver for head ${short} does not hold: ${what}. Run the full combined check on the head: bash ~/.claude/gate/check-receipt.sh <PR> '<command>' ...` };
  }
  if (waiver) return { ok: true, reason: `check waiver for head ${short}: ${waiver}` };
  if (last && sameChange(last, head)) return { ok: true, reason: `head ${short} adds only merges of the base on top of the checked ${last.slice(0, 9)}` };
  const how = `${fewer ? 'A receipt on this PR ran fewer related test files than the related-tests guard names (its WARN line) and does not count: run them too. ' : ''}`
    + `Run the full combined check (not --delta) on the head from its worktree: bash ~/.claude/gate/check-receipt.sh <PR> '<command>' ..., `
    + `or, for a PR that needs no check, post the comment "No-check (head ${short}): <reason>".`;
  return { ok: false, reason: `${last ? `no check receipt covers the head ${short}: it has changes of its own after the last checked commit ${last.slice(0, 9)}` : `no check receipt names a commit of this PR (head ${short})`}. ${how}` };
}

/**
 * { ok, reason }: does the latest verdict of every listed reviewer approve the PR head (learn G16)? `names` is the list of
 * TEAM_REVIEWERS; a reviewer without a verdict on the PR is not asked for one. Same `sameChange` as judge().
 */
function judgeReviewers(pr, names, sameChange = () => false) {
  const head = String(pr.headRefOid || '').toLowerCase();
  const short = head.slice(0, 9);
  const res = names.map((n) => [n, new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')]);
  const latest = new Map();
  let waiver = null;
  for (const c of pr.comments || []) {
    waiver = parseWaiver(c.body, head) || parseWaiver(c.body, head, 'Ruling') || waiver;
    const v = parseVerdict(c.body);
    if (!v) continue;
    const text = String(c.body).slice(0, 800);
    const who = res.map(([n, re]) => [n, text.search(re)]).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1])[0];
    if (who) latest.set(who[0], { sha: v.sha, verdict: /\bREQUEST(?:S|ED)?\s+CHANGES\b/.test(text) ? 'changes' : v.verdict });
  }
  if (waiver) return { ok: true, reason: `waiver or ruling for head ${short}: ${waiver}` };
  const how = `or, when the orchestrator ruled its open points below the blocking bar (orchestrate.md step 6), post the comment "Ruling (head ${short}): <reason>".`;
  for (const [n, v] of latest) {
    const at = v.sha.slice(0, 9);
    if (v.verdict === 'changes') return { ok: false, reason: `the latest verdict of ${n} (on ${at}) is REQUEST CHANGES. Get its delta review of the head ${short} as a comment with one verdict, ${how}` };
    if (!head.startsWith(v.sha) && !sameChange(v.sha, head)) return { ok: false, reason: `the latest verdict of ${n} covers ${at}, and the head ${short} has changes of its own after it. Get its delta review of ${at}..${short}, ${how}` };
  }
  return { ok: true, reason: latest.size ? `the latest verdict of ${[...latest.keys()].join(' and ')} approves the head ${short}` : `no listed reviewer has a verdict on this PR (head ${short})` };
}

/**
 * { mode, log, rmode, bmode, names, relatedBlock } for a directory: `mode` (check receipt, default 'block'), `rmode` (latest
 * verdict per reviewer, default 'warn') and `bmode` (PR body lines, default 'block') are 'warn' | 'block' | 'off', `log` a path or '', `names` the reviewer list,
 * `relatedBlock` whether a receipt with a related-tests WARN line is refused. The checked-in project file cannot set them.
 */
async function checkSetup(cwd) {
  const pick = (m, def) => (['warn', 'block', 'off'].includes(m) ? m : def);
  let relatedBlock = true;
  let mode = process.env.MERGE_GUARD_CHECK || '';
  let rmode = process.env.MERGE_GUARD_REVIEWERS || '';
  let bmode = process.env.MERGE_GUARD_BODY || '';
  let names = '';
  let log = '';
  try {
    const { teamConfig } = await import(pathToFileURL(path.join(__dirname, '..', 'gate', 'config.mjs')).href);
    const team = teamConfig(cwd || process.cwd());
    mode = mode || team('TEAM_MERGE_GUARD_CHECK');
    rmode = rmode || team('TEAM_MERGE_GUARD_REVIEWERS');
    bmode = bmode || team('TEAM_MERGE_GUARD_BODY');
    names = team('TEAM_REVIEWERS') || '';
    relatedBlock = !['warn', 'off'].includes(team('TEAM_RELATED_TESTS_MODE'));
    const dir = team('TEAM_REPORTS_DIR') || (team('TEAM_REPO') && path.join(team('TEAM_REPO'), '.claude', 'reports'));
    if (dir) log = path.join(dir, 'merge-guard-check.log');
  } catch { /* no config: the default modes, no log, no reviewer list */ }
  return { mode: pick(mode, 'block'), log, rmode: pick(rmode, 'warn'), bmode: pick(bmode, 'block'), names: String(names).split(',').map((s) => s.trim()).filter(Boolean), relatedBlock };
}

/**
 * { ok, reason } for a PR as `gh pr view --json headRefOid,comments` returns it.
 * `sameChange(reviewedSha, head)` answers whether the head adds nothing of its own on top of the reviewed commit.
 */
function judge(pr, sameChange = () => false) {
  const head = String(pr.headRefOid || '').toLowerCase();
  const short = head.slice(0, 9);
  const verdicts = [];
  let waiver = null;
  for (const c of pr.comments || []) {
    waiver = parseWaiver(c.body, head) || waiver;
    const v = parseVerdict(c.body);
    if (v) verdicts.push(v);
  }
  const onHead = verdicts.filter((v) => head.startsWith(v.sha));
  if (onHead.some((v) => v.verdict === 'changes')) return { ok: false, reason: `a review verdict REQUEST CHANGES names the head ${short}: fix it and get a delta review of the new head` };
  if (onHead.length) return { ok: true, reason: `head ${short} has an approving verdict` };
  if (waiver) return { ok: true, reason: `waiver for head ${short}: ${waiver}` };
  const last = verdicts.length ? verdicts[verdicts.length - 1].sha : null;
  const lastShort = last ? last.slice(0, 9) : 'none';
  const how = `Get a delta review of ${last ? `${lastShort}..${short}` : short} and post its verdict as a PR comment `
    + `("Review: <model>, reviewed head ${short}. Verdict: APPROVE."), or, for a PR that needs no review, post the comment `
    + `"No-review (head ${short}): <reason>". Then merge again.`;
  if (!last) return { ok: false, reason: `no review verdict comment names a commit of this PR (head ${short}). ${how}` };
  if (verdicts.some((v) => v.sha === last && v.verdict === 'changes')) {
    return { ok: false, reason: `the last reviewed commit ${lastShort} has a verdict REQUEST CHANGES and no verdict covers the head ${short}. ${how}` };
  }
  if (sameChange(last, head)) return { ok: true, reason: `head ${short} adds only merges of the base on top of the approved ${lastShort}` };
  return { ok: false, reason: `no review verdict covers the head ${short}: it has changes of its own after the last reviewed commit ${lastShort}. ${how}` };
}

/** True when `reviewed` is an ancestor of `head` and the PR's own changed lines against `baseRef` are the same at both. */
function sameOwnChange(cwd, baseRef, reviewed, head) {
  const git = (args, input) => execFileSync('git', args, { cwd, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    git(['merge-base', '--is-ancestor', reviewed, head]);
    const id = (sha) => git(['patch-id', '--stable'], git(['diff', '-U0', '--no-color', `${baseRef}...${sha}`])).split(/\s+/)[0] || 'empty';
    return id(reviewed) === id(head);
  } catch {
    return false;
  }
}

/**
 * The files whose own change against baseRef differs between `checked` and `head` and do not end in .md; null when git
 * cannot tell or `checked` is not an ancestor of `head`. A merge of the base changes no file's own change.
 */
function nonTextSince(cwd, baseRef, checked, head) {
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    git(['merge-base', '--is-ancestor', checked, head]);
    const own = (sha) => new Map(git(['diff', '-U0', '--no-color', `${baseRef}...${sha}`]).split(/^(?=diff --git )/m).filter(Boolean)
      .map((c) => [(/^diff --git a\/(\S+)/.exec(c) || [])[1], c.replace(/^index .*$/m, '').replace(/^@@[^@]*@@/gm, '@@')]));
    const a = own(checked);
    const b = own(head);
    return [...new Set([...a.keys(), ...b.keys()])].filter((f) => a.get(f) !== b.get(f) && !/\.md$/i.test(f));
  } catch {
    return null;
  }
}

/** The files the PR adds since its merge base with baseRef, without .md files; null when git cannot tell. */
function addedFiles(cwd, baseRef, head) {
  try {
    const out = execFileSync('git', ['diff', '--name-only', '--diff-filter=A', `${baseRef}...${head}`], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').map((s) => s.trim()).filter((f) => f && !/\.md$/i.test(f));
  } catch {
    return null;
  }
}

/**
 * { ok, reason }: does the PR body carry its `Review path:` line, and a `Reuse:` line when the diff adds a file
 * (learn B805-1)? `added` is the answer of addedFiles(): null asks only for the Review path line.
 */
function judgeBody(body, added) {
  const has = (word) => new RegExp(`(^|\\n)[ \\t>*_#-]*${word}\\**\\s*:`, 'i').test(String(body || ''));
  if (!has('Review path')) return { ok: false, reason: 'the PR body has no `Review path:` line. Add `Review path: R (<the area that picked it>)` or `Review path: S (<why none>)` (orchestrate.md, Reviews) to the PR body and merge again.' };
  if (added && added.length && !has('Reuse')) {
    const list = added.slice(0, 3).join(', ') + (added.length > 3 ? `, and ${added.length - 3} more` : '');
    return { ok: false, reason: `the diff adds ${added.length} file(s) (${list}) and the PR body has no \`Reuse:\` line. Add each builder's line \`Reuse: <what you searched for> -> <what you found and used, or none found>\` to the PR body and merge again.` };
  }
  return { ok: true, reason: `the PR body has its Review path line${added === null ? '; added files not checked (git could not compare)' : added.length ? ' and a Reuse line for its added files' : ''}` };
}

/** The files the PR changes since its merge base with baseRef that also changed on baseRef since then; null when git cannot tell. */
function upstreamOverlap(cwd, baseRef, head) {
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const mb = git(['merge-base', baseRef, head]).trim();
    const files = (to) => git(['diff', '--name-only', mb, to]).split('\n').map((s) => s.trim()).filter(Boolean);
    const up = new Set(files(baseRef));
    return files(head).filter((f) => up.has(f));
  } catch {
    return null;
  }
}

/** { ok, reason } for the stale-head question, from upstreamOverlap(). */
function judgeStale(files, base, head) {
  const short = String(head || '').slice(0, 9);
  if (files === null) return { ok: true, reason: `stale head not checked: git could not compare ${short} with origin/${base}` };
  if (!files.length) return { ok: true, reason: `no file of head ${short} changed on origin/${base} after its merge base` };
  // No check reads a .md file, so an overlap of only .md files asks for no re-check (owner 2026-11-30, learn B493).
  if (files.every((f) => /\.md$/i.test(f))) return { ok: true, reason: `only .md files of head ${short} changed on origin/${base} after its merge base (${files.slice(0, 5).join(', ')})` };
  const list = files.slice(0, 5).join(', ') + (files.length > 5 ? `, and ${files.length - 5} more` : '');
  return { ok: false, reason: `origin/${base} changed ${files.length} file(s) of this PR after its merge base, so no check ran with both changes (${list}). Merge origin/${base} into the branch, run check-receipt.sh --delta on the new head, and merge again.` };
}

function readPr(number, repo, cwd) {
  const args = ['pr', 'view'];
  if (number) args.push(String(number));
  if (repo) args.push('-R', repo);
  args.push('--json', 'number,url,state,headRefOid,baseRefName,comments,body');
  return JSON.parse(execFileSync('gh', args, { cwd: cwd || process.cwd(), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
}

/** The `sameChange` of judge() and judgeCheck(), wired to a checkout of the PR's repository (fetches the base and the PR head first). */
function sameChangeIn(cwd, pr) {
  return (reviewed, head) => {
    try {
      execFileSync('git', ['fetch', '-q', 'origin', `+refs/heads/${pr.baseRefName}:refs/remotes/origin/${pr.baseRefName}`, `+refs/pull/${pr.number}/head:refs/merge-guard/pr-${pr.number}`], { cwd, stdio: 'ignore' });
    } catch {
      return false;
    }
    return sameOwnChange(cwd, `origin/${pr.baseRefName}`, reviewed, head);
  };
}
const judgeIn = (cwd, pr) => judge(pr, sameChangeIn(cwd, pr));
/** The `nonText` of judgeCheck(), wired like sameChangeIn(). */
function nonTextIn(cwd, pr) {
  return (checked, head) => {
    try {
      execFileSync('git', ['fetch', '-q', 'origin', `+refs/heads/${pr.baseRefName}:refs/remotes/origin/${pr.baseRefName}`, `+refs/pull/${pr.number}/head:refs/merge-guard/pr-${pr.number}`], { cwd, stdio: 'ignore' });
    } catch {
      return null;
    }
    return nonTextSince(cwd, `origin/${pr.baseRefName}`, checked, head);
  };
}

/**
 * The answers that have a warn mode, for a PR: [{ ok, mode, reason, what }] with `what` 'check' (the check receipt) and
 * 'reviewers' (the latest verdict per reviewer, only with a reviewer list), 'body' (the PR body lines) and 'stale'. Each is logged as one line; `ok` false with
 * mode `block` refuses the merge.
 */
async function checkIn(cwd, pr) {
  const { mode, log, rmode, bmode, names, relatedBlock } = await checkSetup(cwd);
  const same = sameChangeIn(cwd, pr);
  const out = [];
  const add = (what, m, r) => {
    out.push({ ...r, mode: m, what });
    if (!log) return;
    try {
      fs.mkdirSync(path.dirname(log), { recursive: true });
      fs.appendFileSync(log, `${new Date().toISOString()} ${r.ok ? 'PASS' : m === 'block' ? 'REFUSE' : 'WARN'} #${pr.number} head ${String(pr.headRefOid || '').slice(0, 9)}: ${what === 'check' ? '' : `${what}: `}${r.reason}\n`);
    } catch { /* a log that cannot be written never stops a merge */ }
  };
  if (mode === 'off') out.push({ ok: true, mode, what: 'check', reason: 'check receipt not asked for (off)' });
  else add('check', mode, judgeCheck(pr, same, relatedBlock, nonTextIn(cwd, pr)));
  if (names.length && rmode !== 'off') add('reviewers', rmode, judgeReviewers(pr, names, same));
  // One fetch of the base and the PR head for the two questions below; without it each passes and says so.
  let fetched = false;
  if (mode !== 'off' || bmode !== 'off') {
    try {
      execFileSync('git', ['fetch', '-q', 'origin', `+refs/heads/${pr.baseRefName}:refs/remotes/origin/${pr.baseRefName}`, `+refs/pull/${pr.number}/head:refs/merge-guard/pr-${pr.number}`], { cwd, stdio: 'ignore' });
      fetched = true;
    } catch { /* no fetch */ }
  }
  if (bmode !== 'off') add('body', bmode, judgeBody(pr.body, fetched ? addedFiles(cwd, `origin/${pr.baseRefName}`, pr.headRefOid) : null));
  if (mode !== 'off') add('stale', mode, judgeStale(fetched ? upstreamOverlap(cwd, `origin/${pr.baseRefName}`, pr.headRefOid) : null, pr.baseRefName, pr.headRefOid));
  return out;
}

const repoOfUrl = (url) => (/github\.com\/([^/]+\/[^/]+)\/pull\//i.exec(url || '') || [])[1] || '';

/** The merge a tool call asks for: { number, repo } (either may be empty), or null when it is not a merge. */
function mergeTarget(input) {
  const ti = input.tool_input || {};
  if (/pull_request_merge$/.test(input.tool_name || '')) return { number: ti.number || '', repo: ti.repository || '' };
  if (input.tool_name !== 'Bash') return null;
  const cmd = String(ti.command || '');
  const api = /\bgh\s+api\b[^\n;|&]*?repos\/([^/\s]+\/[^/\s]+)\/pulls\/(\d+)\/merge\b/.exec(cmd);
  if (api) return { number: api[2], repo: api[1] };
  const m = /\bgh\s+pr\s+merge\b([^\n;|&]*)/.exec(cmd);
  if (!m) return null;
  const rest = m[1];
  const url = /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/.exec(rest);
  if (url) return { number: url[2], repo: url[1] };
  return { number: (/(?:^|\s)(\d+)(?=\s|$)/.exec(rest) || [])[1] || '', repo: (/(?:-R|--repo)[\s=]+(\S+)/.exec(rest) || [])[1] || '' };
}

function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `merge-guard: ${reason}` } }));
  process.exit(0);
}

async function main() {
  if (process.argv[2] === '--check') {
    let pr;
    try { pr = readPr(process.argv[3], process.argv[4]); } catch (err) { console.error(`merge-guard: could not read the PR: ${String(err.stderr || err.message).trim()}`); process.exit(2); }
    const r = judgeIn(process.cwd(), pr);
    console.log(`${r.ok ? 'PASS' : 'REFUSE'} #${pr.number}: ${r.reason}`);
    const cs = await checkIn(process.cwd(), pr);
    for (const c of cs) console.log(`${c.ok ? 'PASS' : c.mode === 'block' ? 'REFUSE' : 'WARN'} #${pr.number} ${c.what}: ${c.reason}`);
    process.exit(r.ok && cs.every((c) => c.ok || c.mode !== 'block') ? 0 : 1);
  }
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
  const target = mergeTarget(input);
  if (!target) process.exit(0);
  const cwd = input.cwd || process.cwd();
  const GUARDED = await guardedRepos(cwd);
  let pr;
  try {
    pr = readPr(target.number, target.repo, cwd);
  } catch (err) {
    // A named repository outside the guarded list passes without a read; otherwise a merge nobody could check is refused.
    if (target.repo && !GUARDED.includes(target.repo.toLowerCase())) process.exit(0);
    deny(`could not read the PR to check its review verdicts (${String(err.stderr || err.message).trim().slice(0, 200)}). Fix the gh call and merge again.`);
  }
  // A PR that is already merged or closed is the merge tool's own business.
  if (!GUARDED.includes(repoOfUrl(pr.url).toLowerCase()) || (pr.state && pr.state !== 'OPEN')) process.exit(0);
  const r = judgeIn(cwd, pr);
  if (!r.ok) deny(`PR #${pr.number}: ${r.reason}`);
  const bad = (await checkIn(cwd, pr)).filter((c) => !c.ok);
  const block = bad.find((c) => c.mode === 'block');
  if (block) deny(`PR #${pr.number}: ${block.reason}`);
  // Warn mode: the merge goes through and the orchestrator is told what block mode would have refused.
  if (bad.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `merge-guard (warning, merge not refused): PR #${pr.number}: ${bad.map((c) => c.reason).join(' Also: ')}` } }));
  process.exit(0);
}

if (require.main === module) main();
module.exports = { parseVerdict, parseWaiver, parseCheck, judge, judgeCheck, judgeReviewers, judgeBody, addedFiles, checkSetup, sameOwnChange, nonTextSince, upstreamOverlap, judgeStale, mergeTarget, guardedRepos };
