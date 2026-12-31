#!/usr/bin/env node
// PreToolUse hook (learn proposal G9, 2026-11-24): refuses a PR merge when the PR head has no approving review verdict.
//
// Why: the rule "every commit after the last verdict gets a delta review, posted as a PR comment" was skipped twice in
// one day (B273, S21): a fix commit landed after the verdicts and merged minutes later. A prompt rule did not hold.
//
// A merge passes when:
//   1. a PR comment is a review verdict APPROVE (or APPROVE WITH NITS) that names the current head, or
//   2. the last verdict is an APPROVE of an older commit and the head adds nothing of its own on top of it: only
//      merges of the base branch (merging the base into the older commit gives exactly the files of the head), or
//   3. a waiver comment names the head: `No-review (head <sha>): <reason>` (Master docs PRs, dependabot), or
//   4. the last waiver names an older commit without a verdict REQUEST CHANGES, and the head adds only merges of the base branch
//      on top of it (as in 2; the Master, 2026-12-23).
//   A request for changes after a waiver ends it, in a comment or in a GitHub review, whatever commit it names. `No-check`
//   below follows the same rule.
// It is refused when a verdict REQUEST CHANGES names the head or the last reviewed commit, or when nothing covers the head.
// The button "Request changes" of GitHub refuses it too, also after an APPROVE, until that review is dismissed or a newer
// APPROVE covers the head; a waiver does not answer it (the Master, 2026-12-23).
//
// A verdict comment holds the word review or verdict, a verdict word, and the reviewed commit, written as one of:
// "head <sha>", "Head SHA: <sha>", "Head reviewed: <sha>", "verdict on <sha>", "review of <sha>", or a range `a..b`.
// Recommended line: `Review: <model> (<effort>), reviewed head <sha>. Verdict: APPROVE.`
//
// Check receipt (2026-11-24): the same question for the combined check. `gate/check-receipt.sh` posts the comment
// "Check: PASS (head <sha>)" after the check passed on the PR head. A head is covered by a receipt that names it, by a
// receipt of an older commit when the head adds only merges of the base, or by the waiver "No-check (head <sha>): <reason>" of
// the head or, as in 4 above, of an older commit.
// A waiver whose reason starts with "text-only" counts only when a full receipt covers an earlier commit of the PR and every
// file the PR changed after it is a .md file (docs, release fragments; owner 2026-11-30, learn B493).
// What a missing receipt does is the machine key TEAM_MERGE_GUARD_CHECK (or the environment's MERGE_GUARD_CHECK):
// `block` (default, owner 2026-11-26) refuses the merge, `warn` lets it pass and says so, `off` skips the question.
// Every answer is one line in merge-guard-check.log in the project's reports folder.
//
// Latest verdict per reviewer (learn G16, 2026-11-24): the first question passes on ANY approving verdict on the head, so
// a PR merged while another reviewer's last verdict still asked for changes. With the machine key TEAM_REVIEWERS (comma
// list of the names the verdict comments use, e.g. "Opus,Terra") every listed reviewer that has a verdict on the PR needs
// its LATEST verdict to approve the head (or a commit the head only merges the base onto). A verdict comment belongs to
// the listed name that comes first in its text; a comment that holds both an approve and a request for changes counts as
// a request for changes. The exception is the waiver above, or a comment that names the head: `Ruling (head <sha>):
// <reason>` for the exception of orchestrate.md, "One fix round". Mode: TEAM_MERGE_GUARD_REVIEWERS (or the environment's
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
// cannot run (no fetch) is refused: a landing beside this one may just have moved the base.
//
// Production and risky files (owner 2026-12-16; no mode, the two questions below are always asked):
//   - a PR whose base is main, master, prod or production is a release: refused on a developer's computer, and on the
//     owner's without OWNER_OK_MAIN="<their words>" in the command (role-guard.js, TEAM_ROLE).
//   - a PR of somebody else than the owner that changes a file which the CODEOWNERS file on origin/<base> gives to the owner
//     needs the owner's own GitHub approval (Approve on the PR page) covering those files: on the head, or on an older
//     commit after which none of them changed. The owner's own PR with such files merges from the owner's computer only. A bot's PR (dependency updates) is not asked when the owner's computer merges
//     it. The owner is TEAM_OWNER_LOGIN of the machine file, else the owner part of the repository name.
//
// Every merge in a command is judged; one whose number is a variable is refused.
// Covers: the T3 tool `pull_request_merge`, `gh pr merge` and `gh api .../pulls/<n>/merge` in Bash and PowerShell.
// Guarded repositories: MERGE_GUARD_REPOS (comma list of owner/name), else TEAM_GH_REPO of the project file of the directory the
// hook runs in (<project root>/.claude/team-setup.env) AND of ~/.claude/gate/team-setup.env together (the union: a branch that
// edits its checked-in project file cannot switch the guard off), else the environment (gate/config.mjs).
// Any other repository passes untouched; with neither set, nothing is guarded.
// CLI: node merge-guard.js --check <pr number> [owner/repo]   (exit 0 pass, 1 refuse, 2 could not read the PR)

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { BROKEN, GH, segments, callOf, okWords, markerIn, roleSetup, judgeMain, logOk } = require('./role-guard.js');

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
/** The answer right after the word "verdict", which counts before any other word of the comment. A quoted old approval is none: APPROVE needs "Verdict:", and a REQUEST CHANGES beside it wins. */
const labelled = (body) => {
  const text = String(body || '').slice(0, 800);
  if (/\b(?:[Vv]erdict|VERDICT)\W{1,8}REQUEST(?:S|ED)?\s+CHANGES\b/.test(text)) return 'changes';
  return /\bVerdict\W{0,2}:\W{0,4}APPROVE/.test(text) ? 'approve' : null;
};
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
  return { verdict: labelled(text) || (/^REQUEST/i.test(m[1]) ? 'changes' : 'approve'), sha: sha.toLowerCase() };
}

/** The reason of a waiver comment (`No-review`, or `No-check` for the check receipt) for this head, else null. */
function parseWaiver(body, head, word = 'No-review') {
  const m = new RegExp(`^${word}\\b[^\\n:]*?(${SHA})[^\\n:]*:\\s*(\\S.*)$`, 'mi').exec(String(body || ''));
  return m && head.startsWith(m[1].toLowerCase()) ? m[2].trim() : null;
}

/**
 * Does this text ask for changes? It needs no word "review" and no commit: to end a waiver is the safe answer. A check receipt
 * lists test names, so it never asks; a waiver line with its reason and an approving verdict ask only in capitals.
 */
const asksChanges = (text) => !/^(?:Delta c|C)heck: /.test(text)
  && (/\b(?:REQUEST(?:S|ED)?[\s_-]+CHANGES|CHANGES[\s_-]+REQUESTED)\b/.test(text)
    || (/\b(?:request[\s_-]+changes|changes[\s_-]+requested)\b|^(?:verdict\W+)?requested[\s_-]+changes\b/im.test(text)
      && !new RegExp(`^No-(?:review|check)\\b[^\\n:]*?${SHA}[^\\n:]*:`, 'i').test(text) && (parseVerdict(text) || {}).verdict !== 'approve'));

/**
 * The waiver of a PR that counts, the one of the head before one of an older commit: { ok, why, reason }, or null without one.
 * It ends when a comment or a GitHub review asked for changes after it. One of an older commit holds while the head adds
 * nothing of its own on top of that commit (`sameChange` of judge()).
 */
function waiverOf(pr, head, sameChange, word = 'No-review') {
  const said = (pr.comments || []).map((c) => ({ at: String(c.createdAt || ''), text: String(c.body || '') })).map((c) => ({ ...c, asks: asksChanges(c.text) }));
  const reviews = (pr.reviews || []).filter((r) => r.state !== 'DISMISSED' && (r.state === 'CHANGES_REQUESTED' || asksChanges(String(r.body || '')))).map((r) => ({ at: String(r.submittedAt || ''), asks: true }));
  const list = [];
  // By time; at the same second the request for changes comes last, so it counts.
  for (const c of [...said, ...reviews].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.asks - b.asks))) {
    if (c.asks) { for (const w of list) w.ended = 'a REQUEST CHANGES came after it'; continue; }
    const sha = (first(new RegExp(`^${word}\\b[^\\n:]*?(${SHA})[^\\n:]*:\\s*\\S`, 'mi'), c.text) || '').toLowerCase();
    if (sha) list.push({ sha, why: parseWaiver(c.text, sha, word), ended: '' });
  }
  const w = list.filter((x) => !x.ended && head.startsWith(x.sha)).pop() || list.pop();
  if (!w) return null;
  const at = w.sha.slice(0, 9);
  const short = head.slice(0, 9);
  if (!w.ended && head.startsWith(w.sha)) return { ok: true, why: w.why, reason: `${word === 'No-check' ? 'check waiver' : 'waiver'} for head ${short}: ${w.why}` };
  if (!w.ended && word === 'No-review' && said.map((c) => parseVerdict(c.text)).some((v) => v && v.verdict === 'changes' && (v.sha.startsWith(w.sha) || w.sha.startsWith(v.sha)))) w.ended = `a verdict REQUEST CHANGES names ${at} too`;
  if (!w.ended && sameChange(w.sha, head)) return { ok: true, why: w.why, reason: `head ${short} adds only merges of the base on top of ${at}, which has the comment ${word}: ${w.why}` };
  return { ok: false, reason: `the ${word} of ${at} does not count for the head ${short}: ${w.ended || 'the head has changes of its own after it, or it is no commit of this PR'}. ` };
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
function judgeCheck(pr, sameChange = () => false, nonText = () => null) {
  const head = String(pr.headRefOid || '').toLowerCase();
  const short = head.slice(0, 9);
  const checked = (pr.comments || []).map((c) => parseCheck(c.body)).filter(Boolean);
  if (checked.some((sha) => head.startsWith(sha))) return { ok: true, reason: `head ${short} has a check receipt` };
  const last = checked.length ? checked[checked.length - 1] : null;
  const waiver = waiverOf(pr, head, sameChange, 'No-check');
  if (waiver && waiver.ok && /^text-only\b/i.test(waiver.why)) {
    const bad = last ? nonText(last, head) : null;
    if (bad && !bad.length) return { ok: true, reason: `text-only waiver for head ${short}: only .md files changed after the checked ${last.slice(0, 9)}` };
    const what = !last ? 'no full receipt covers an earlier commit of this PR' : bad ? `files other than .md changed after the checked ${last.slice(0, 9)}: ${bad.slice(0, 5).join(', ')}` : `git could not compare ${last.slice(0, 9)} with the head`;
    return { ok: false, reason: `the text-only waiver for head ${short} does not hold: ${what}. Run the full combined check on the head: bash ~/.claude/gate/check-receipt.sh <PR> '<command>' ...` };
  }
  if (waiver && waiver.ok) return { ok: true, reason: waiver.reason };
  if (last && sameChange(last, head)) return { ok: true, reason: `head ${short} adds only merges of the base on top of the checked ${last.slice(0, 9)}` };
  const how = `${waiver ? waiver.reason : ''}`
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
  let ruling = null;
  for (const c of pr.comments || []) {
    ruling = parseWaiver(c.body, head, 'Ruling') || ruling;
    const v = parseVerdict(c.body);
    if (!v) continue;
    const text = String(c.body).slice(0, 800);
    const who = res.map(([n, re]) => [n, text.search(re)]).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1])[0];
    if (who) latest.set(who[0], { sha: v.sha, verdict: /\bREQUEST(?:S|ED)?\s+CHANGES\b/.test(text) ? 'changes' : v.verdict });
  }
  if (ruling) return { ok: true, reason: `ruling for head ${short}: ${ruling}` };
  const waiver = waiverOf(pr, head, sameChange);
  if (waiver && waiver.ok) return waiver;
  const how = `or, when the orchestrator ruled its open points below the blocking bar (orchestrate.md, "One fix round"), post the comment "Ruling (head ${short}): <reason>".`;
  for (const [n, v] of latest) {
    const at = v.sha.slice(0, 9);
    if (v.verdict === 'changes') return { ok: false, reason: `the latest verdict of ${n} (on ${at}) is REQUEST CHANGES. Get its delta review of the head ${short} as a comment with one verdict, ${how}` };
    if (!head.startsWith(v.sha) && !sameChange(v.sha, head)) return { ok: false, reason: `the latest verdict of ${n} covers ${at}, and the head ${short} has changes of its own after it. Get its delta review of ${at}..${short}, ${how}` };
  }
  return { ok: true, reason: latest.size ? `the latest verdict of ${[...latest.keys()].join(' and ')} approves the head ${short}` : `no listed reviewer has a verdict on this PR (head ${short})` };
}

/**
 * { mode, log, rmode, bmode, names } for a directory: `mode` (check receipt, default 'block'), `rmode` (latest
 * verdict per reviewer, default 'warn') and `bmode` (PR body lines, default 'block') are 'warn' | 'block' | 'off', `log` a path or '', `names` the reviewer list.
 * The checked-in project file cannot set them.
 */
async function checkSetup(cwd) {
  const pick = (m, def) => (['warn', 'block', 'off'].includes(m) ? m : def);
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
    const dir = team('TEAM_REPORTS_DIR') || (team('TEAM_REPO') && path.join(team('TEAM_REPO'), '.claude', 'reports'));
    if (dir) log = path.join(dir, 'merge-guard-check.log');
  } catch { /* no config: the default modes, no log, no reviewer list */ }
  return { mode: pick(mode, 'block'), log, rmode: pick(rmode, 'warn'), bmode: pick(bmode, 'block'), names: String(names).split(',').map((s) => s.trim()).filter(Boolean) };
}

/**
 * Is the PR stopped by the button "Request changes" of GitHub? Until that review is dismissed, or a newer APPROVE (a verdict
 * comment or the button) covers the head. At the same second the request counts as later.
 */
function buttonStops(pr, head, sameChange) {
  const reviews = pr.reviews || [];
  const asked = reviews.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => r.submittedAt || '9').sort().pop();
  if (!asked) return false;
  const yes = [
    ...reviews.filter((r) => r.state === 'APPROVED').map((r) => ({ at: r.submittedAt, sha: String((r.commit || {}).oid || '').toLowerCase() })),
    ...(pr.comments || []).filter((c) => !asksChanges(c.body) || labelled(c.body) === 'approve').map((c) => ({ at: c.createdAt, ...parseVerdict(c.body) })).filter((c) => c.verdict === 'approve'),
  ];
  return !yes.some((y) => y.sha && y.at > asked && (head.startsWith(y.sha) || sameChange(y.sha, head)));
}

/**
 * { ok, reason } for a PR as `gh pr view --json headRefOid,comments,reviews` returns it.
 * `sameChange(reviewedSha, head)` answers whether the head adds nothing of its own on top of the reviewed commit.
 */
function judge(pr, sameChange = () => false) {
  const head = String(pr.headRefOid || '').toLowerCase();
  const short = head.slice(0, 9);
  if (buttonStops(pr, head, sameChange)) return { ok: false, reason: `somebody asked for changes on GitHub (the button "Request changes"). The merge waits until that person dismisses it, or until a newer review verdict APPROVE covers the head ${short}` };
  const verdicts = (pr.comments || []).map((c) => parseVerdict(c.body)).filter(Boolean);
  const onHead = verdicts.filter((v) => head.startsWith(v.sha));
  if (onHead.some((v) => v.verdict === 'changes')) return { ok: false, reason: `a review verdict REQUEST CHANGES names the head ${short}: fix it and get a delta review of the new head` };
  if (onHead.length) return { ok: true, reason: `head ${short} has an approving verdict` };
  const waiver = waiverOf(pr, head, sameChange);
  if (waiver && waiver.ok) return waiver;
  const last = verdicts.length ? verdicts[verdicts.length - 1].sha : null;
  const lastShort = last ? last.slice(0, 9) : 'none';
  const how = `${waiver ? waiver.reason : ''}Get a delta review of ${last ? `${lastShort}..${short}` : short} and post its verdict as a PR comment `
    + `("Review: <model>, reviewed head ${short}. Verdict: APPROVE."), or, for a PR that needs no review, post the comment `
    + `"No-review (head ${short}): <reason>". Then merge again.`;
  if (!last) return { ok: false, reason: `no review verdict comment names a commit of this PR (head ${short}). ${how}` };
  if (verdicts.some((v) => v.sha === last && v.verdict === 'changes')) {
    return { ok: false, reason: `the last reviewed commit ${lastShort} has a verdict REQUEST CHANGES and no verdict covers the head ${short}. ${how}` };
  }
  if (sameChange(last, head)) return { ok: true, reason: `head ${short} adds only merges of the base on top of the approved ${lastShort}` };
  return { ok: false, reason: `no review verdict covers the head ${short}: it has changes of its own after the last reviewed commit ${lastShort}. ${how}` };
}

/**
 * True when `head` adds only clean merges of `baseRef` on top of `reviewed`: merging the base into the reviewed commit gives
 * exactly the files of the head. Compared as trees, so nothing that changes how git shows a diff can hide a change.
 */
function sameOwnChange(cwd, baseRef, reviewed, head) {
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    git(['merge-base', '--is-ancestor', reviewed, head]);
    return git(['merge-tree', '--write-tree', reviewed, git(['merge-base', baseRef, head])]) === git(['rev-parse', `${head}^{tree}`]);
  } catch {
    return false; // also a conflict: somebody solved it by hand
  }
}

/**
 * The files that differ between `head` and a merge of the base into `checked`, so whose own change is not the same, and that
 * `keep` asks for (default: not .md files). A file with a conflict counts too: somebody solved it by hand, and for a binary or
 * a deleted file the tree of git holds one of the two sides, without marks. null when git cannot tell or `checked` is not an ancestor of `head`.
 */
function nonTextSince(cwd, baseRef, checked, head, keep = (f) => !/\.md$/i.test(f)) {
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const merge = (base) => {
    try { return git(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', checked, base]); } catch (err) {
      if (err.status !== 1) throw err; // 1: a conflict
      return err.stdout;
    }
  };
  try {
    git(['merge-base', '--is-ancestor', checked, head]);
    const [tree, ...conflicts] = merge(git(['merge-base', baseRef, head])).split('\0');
    // No renames: a file moved into an owned folder is a new file there.
    const differ = git(['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--ignore-submodules=none', tree, `${head}^{tree}`]).split('\0');
    return [...new Set([...differ, ...conflicts])].filter((f) => f && keep(f));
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

/** The owners of a path in a CODEOWNERS text (lower case, without @): the last matching line wins, as on GitHub. */
function codeOwners(text, file) {
  let owners = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const [pat, ...who] = line.replace(/(^|\s)#.*$/, '').trim().split(/\s+/);
    if (!pat) continue;
    const dir = pat.endsWith('/');
    const body = pat.replace(/^\/|\/$/g, '');
    const anchored = pat.startsWith('/') || body.includes('/');
    const re = body.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m]);
    // `docs/*` covers the files of that folder only; any other pattern covers a folder's content too.
    const tail = dir ? '/.*' : /\/\*$/.test(body) ? '' : '(?:/.*)?';
    if (new RegExp(`^${anchored ? '' : '(?:.*/)?'}${re}${tail}$`).test(file)) owners = who.map((w) => w.replace(/^@/, '').toLowerCase());
  }
  return owners;
}

/**
 * { ok, reason }: has the owner approved the risky files of somebody else's PR? `files` are the changed files CODEOWNERS
 * gives to the owner (null: git could not tell), `since(sha)` those of them that changed after a commit (null: cannot tell).
 */
function judgeOwner(pr, owner, files, since = () => null) {
  const short = String(pr.headRefOid || '').slice(0, 9);
  if (files && !files.length) return { ok: true, reason: `no changed file belongs to the owner in CODEOWNERS (head ${short})` };
  if (!files) return { ok: false, reason: `git could not list the changed files of head ${short}, so nobody knows whether they need the approval of ${owner}. Fix the fetch and merge again.` };
  const list = files.slice(0, 5).join(', ') + (files.length > 5 ? `, and ${files.length - 5} more` : '');
  const ask = `Ask ${owner} to press Approve on the PR page on GitHub, then merge again; only they do that, no agent in their name.`;
  const last = (pr.reviews || []).filter((r) => String((r.author || {}).login).toLowerCase() === owner && /^(APPROVED|CHANGES_REQUESTED|DISMISSED)$/.test(r.state)).pop();
  if (!last || last.state !== 'APPROVED') return { ok: false, reason: `this PR changes files that need the approval of ${owner} (${list}), and ${last ? `their last review is ${last.state}` : 'they have not approved it'}. ${ask}` };
  const sha = String((last.commit || {}).oid || '');
  if (sha && (sha === pr.headRefOid || (since(sha) || ['?']).length === 0)) return { ok: true, reason: `${owner} approved the risky files (on ${sha.slice(0, 9)})` };
  return { ok: false, reason: `${owner} approved ${sha.slice(0, 9) || 'an unknown commit'}, and files that need their approval changed after it, or git could not compare (${list}). ${ask}` };
}

/** The answer of judgeOwner() for a PR in a checkout, or null when the question does not apply. */
function ownerIn(cwd, pr, setup) {
  const owner = (setup.ownerLogin || repoOfUrl(pr.url).split('/')[0]).toLowerCase();
  const author = pr.author || {};
  const byOwner = String(author.login).toLowerCase() === owner;
  if (!owner || ((byOwner || author.is_bot) && setup.role === 'owner')) return null;
  if (!fetchPr(cwd, pr)) return judgeOwner(pr, owner, null);
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  const base = `origin/${pr.baseRefName}`;
  let text = '';
  for (const f of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) { try { text = git(['show', `${base}:${f}`]); break; } catch { /* the next place */ } }
  const mine = (f) => codeOwners(text, f).includes(owner);
  let files = null;
  try { files = git(['diff', '--name-only', '--no-renames', '-z', `${base}...${pr.headRefOid}`]).split('\0').filter((f) => f && mine(f)); } catch { /* null: refused */ }
  // GitHub lets nobody approve their own pull request, so the owner merges theirs from their own computer.
  if (byOwner && files && files.length) return { ok: false, reason: `this is a PR of ${owner} with files that need their approval (${files.slice(0, 5).join(', ')}): they merge it from their own computer.` };
  return judgeOwner(pr, owner, files, (sha) => nonTextSince(cwd, base, sha, pr.headRefOid, mine));
}

/** The reason to refuse a merge into the production branch, or ''. `ok` holds the owner's words. */
function releaseRefusal(pr, setup, ok) {
  if (!setup.prod(pr.baseRefName)) return '';
  const what = `merge of PR #${pr.number} into ${pr.baseRefName}`;
  const why = judgeMain(setup, ok, `this is the ${what}`);
  if (!why && ok) logOk(setup.log, ok, what);
  return why;
}

/** { ok, reason } for the stale-head question, from upstreamOverlap(). */
function judgeStale(files, base, head) {
  const short = String(head || '').slice(0, 9);
  if (files === null) return { ok: false, reason: `stale head not checked: git could not fetch or compare ${short} with origin/${base}. Run the merge again from a checkout of the repository.` };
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
  args.push('--json', 'number,url,state,headRefOid,baseRefName,comments,body,author,reviews');
  return JSON.parse(execFileSync('gh', args, { cwd: cwd || process.cwd(), encoding: 'utf8', timeout: 15000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
}

/**
 * Fetches the base branch and the PR head, once per PR; false when it cannot. All worktrees share the ref of the base, and two
 * fetches at the same moment fail with "cannot lock ref", so it tries again. The hook has 60 seconds and one that runs out of
 * time stops nothing, so `each` try and the `whole` have a limit (milliseconds).
 */
function fetchPr(cwd, pr, each = 10000, whole = 25000) {
  const end = Date.now() + whole;
  for (let i = 0; pr.fetched === undefined; i += 1) {
    try {
      execFileSync('git', ['fetch', '-q', 'origin', `+refs/heads/${pr.baseRefName}:refs/remotes/origin/${pr.baseRefName}`, `+refs/pull/${pr.number}/head:refs/merge-guard/pr-${pr.number}`], { cwd, stdio: 'ignore', timeout: Math.max(1, Math.min(each, end - Date.now())) });
      pr.fetched = true;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 + Math.random() * 500);
      if (i >= 4 || Date.now() >= end) pr.fetched = false;
    }
  }
  return pr.fetched;
}

/** The `sameChange` of judge() and judgeCheck(), wired to a checkout of the PR's repository (fetches the base and the PR head first). */
function sameChangeIn(cwd, pr) {
  return (reviewed, head) => {
    if (!fetchPr(cwd, pr)) return false;
    return sameOwnChange(cwd, `origin/${pr.baseRefName}`, reviewed, head);
  };
}
const judgeIn = (cwd, pr) => judge(pr, sameChangeIn(cwd, pr));
/** The `nonText` of judgeCheck(), wired like sameChangeIn(). */
function nonTextIn(cwd, pr) {
  return (checked, head) => {
    if (!fetchPr(cwd, pr)) return null;
    return nonTextSince(cwd, `origin/${pr.baseRefName}`, checked, head);
  };
}

const VERDICT_LINE = /^[\s>#*_-]*(?:review\b[^\n]*?\bverdict[*_]*\s*:|verdict\b[*_]*\s*:?)[*_\s]*REQUEST(?:S|ED)?\s+CHANGES\b/im;

function blockingVerdicts(pr) {
  const said = [
    ...(pr.comments || []).map((c) => ({ at: String(c.createdAt || ''), body: String(c.body || '') })),
    ...(pr.reviews || []).filter((r) => r.state !== 'DISMISSED').map((r) => ({ at: String(r.submittedAt || ''), body: String(r.body || ''), state: r.state })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const asked = [];
  const approvals = [];
  for (const { body, state } of said) {
    const v = parseVerdict(body);
    const no = state === 'CHANGES_REQUESTED' || (v && v.verdict === 'changes')
      || (VERDICT_LINE.test(body.slice(0, 800)) && !/^(?:Delta c|C)heck: /.test(body));
    if (no) asked.push(body);
    else if (asked.length && v) approvals.push({ sha: v.sha, body });
  }
  return { asked, approvals };
}

async function findingModes(cwd, base) {
  let team = () => '';
  let project = {};
  try {
    const config = await import(pathToFileURL(path.join(__dirname, '..', 'gate', 'config.mjs')).href);
    team = config.teamConfig(cwd || process.cwd());
    project = config.parseText(execFileSync('git', ['show', `origin/${base}:.claude/team-setup.env`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    project = {};
  }
  const mode = (key) => {
    const v = process.env[key.slice('TEAM_'.length)] || project[key] || team(key);
    return v === 'warn' || v === 'off' ? v : 'block';
  };
  return { findings: mode('TEAM_MERGE_GUARD_FINDINGS'), proof: mode('TEAM_MERGE_GUARD_PROOF') };
}

function changedFiles(cwd, baseRef, head) {
  try {
    return execFileSync('git', ['diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', `${baseRef}...${head}`], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

async function findingsIn(cwd, pr, add) {
  const modes = await findingModes(cwd, pr.baseRefName);
  const { asked, approvals } = blockingVerdicts(pr);
  let F;
  try {
    F = await import(pathToFileURL(path.join(__dirname, '..', 'gate', 'findings.mjs')).href);
  } catch {
    if (asked.length && modes.findings !== 'off') add('findings', modes.findings, { ok: false, reason: 'gate/findings.mjs cannot be loaded, so the blocking findings cannot be judged: run bash install.sh --apply' });
    return;
  }
  if (modes.findings !== 'off') {
    const fetched = asked.length > 0 && fetchPr(cwd, pr);
    const base = `origin/${pr.baseRefName}`;
    add('findings', modes.findings, F.judgeFindings({
      asked, approvals, body: pr.body, number: pr.number,
      changed: fetched ? changedFiles(cwd, base, pr.headRefOid) : null,
      unchanged: (sha, file) => {
        const differ = fetched ? nonTextSince(cwd, base, sha, pr.headRefOid, (f) => f === file) : null;
        return !!differ && !differ.length;
      },
      history: () => F.mergedWithFindings(repoOfUrl(pr.url), cwd),
    }));
  }
  if (modes.proof !== 'off') add('proof', modes.proof, F.judgeProof(pr.body));
}

async function checkIn(cwd, pr) {
  const { mode, log, rmode, bmode, names } = await checkSetup(cwd);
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
  else add('check', mode, judgeCheck(pr, same, nonTextIn(cwd, pr)));
  if (names.length && rmode !== 'off') add('reviewers', rmode, judgeReviewers(pr, names, same));
  // Without a fetch the question about added files passes and says so; the one about a stale head is then refused.
  const fetched = (mode !== 'off' || bmode !== 'off') && fetchPr(cwd, pr);
  if (bmode !== 'off') add('body', bmode, judgeBody(pr.body, fetched ? addedFiles(cwd, `origin/${pr.baseRefName}`, pr.headRefOid) : null));
  if (mode !== 'off') add('stale', mode, judgeStale(fetched ? upstreamOverlap(cwd, `origin/${pr.baseRefName}`, pr.headRefOid) : null, pr.baseRefName, pr.headRefOid));
  await findingsIn(cwd, pr, add);
  const owner = ownerIn(cwd, pr, await roleSetup(cwd));
  if (owner) add('owner', 'block', owner);
  return out;
}

const repoOfUrl = (url) => (/github\.com\/([^/]+\/[^/]+)\/pull\//i.exec(url || '') || [])[1] || '';

/**
 * The merges a tool call asks for: [{ number, repo }]. An empty number is the current branch's PR; unknown: true is a merge
 * whose number only the shell knows (a variable, a loop) or that names none (graphql), so nobody can judge it.
 */
function mergeTargets(input) {
  const ti = input.tool_input || {};
  if (/pull_request_merge$/.test(input.tool_name || '')) return [{ number: ti.number || '', repo: ti.repository || '' }];
  if (!['Bash', 'PowerShell'].includes(input.tool_name)) return [];
  const out = [];
  const add = (number, repo) => out.push(/[$%*]/.test(number + repo) ? { number: '', repo: /[$%*]/.test(repo) ? '' : repo, unknown: true } : { number, repo });
  for (const seg of segments(ti.command)) {
    let w = callOf(seg, GH);
    if (!w) continue;
    let repo = '';
    const flag = (i) => { // the words that the repository flag at i takes, or 0
      if (/^(-R|--repo)$/.test(w[i])) { repo = w[i + 1] || ''; return 2; }
      const m = /^(?:--repo=|-R=?)(.+)$/.exec(w[i]);
      if (m) repo = m[1];
      return m ? 1 : 0;
    };
    w = w.filter((x) => x !== '--');
    while (w.length && flag(0)) w = w.slice(flag(0));
    if (w[0] === 'api') {
      const line = w.join(' ');
      const api = /repos\/([^/\s]+\/[^/\s]+)\/pulls\/([^/\s]+)\/merge\b/.exec(line);
      if (api) add(api[2], /^[:{]/.test(api[1]) ? '' : api[1]);
      else if (/mergePullRequest|enablePullRequestAutoMerge/.test(line)) out.push({ number: '', repo: '', unknown: true });
      continue;
    }
    if (w[0] !== 'pr') continue;
    w = w.slice(1);
    while (w.length && flag(0)) w = w.slice(flag(0));
    if (w[0] !== 'merge') continue;
    let number = '';
    for (let i = 1; i < w.length; i += 1) {
      if (/^\d*>/.test(w[i])) break;
      const n = flag(i);
      if (n) i += n - 1;
      else if (/^(-b|--body|-F|--body-file|-t|--subject|-A|--author-email|--match-head-commit)$/.test(w[i])) i += 1;
      else if (!w[i].startsWith('-') && !number) number = w[i];
    }
    const url = /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/.exec(number);
    if (url) add(url[2], url[1]); else add(number, repo);
  }
  return out;
}

function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `merge-guard: ${reason}` } }));
  process.exit(0);
}

async function main() {
  if (process.argv[2] === '--check') {
    let pr;
    try { pr = readPr(process.argv[3], process.argv[4]); } catch (err) { console.error(`merge-guard: could not read the PR: ${String(err.stderr || err.message).trim()}`); process.exit(2); }
    const setup = await roleSetup(process.cwd());
    // land.sh, for the default branch of another project whose own file allows it: the owner's computer only, whatever that
    // branch is called. This path only judges; the hook's does not ask.
    const asks = process.env.TEAM_LAND_DEFAULT_OK === pr.baseRefName;
    const no = !asks ? releaseRefusal(pr, setup, okWords(process.env.OWNER_OK_MAIN))
      : setup.other && setup.role === 'owner' ? ''
        : `${pr.baseRefName} is the default branch of this project, and only the owner lands there (this computer has the role ${setup.role}).`;
    if (no) { console.log(`REFUSE #${pr.number} release: ${no}`); process.exit(1); }
    const r = judgeIn(process.cwd(), pr);
    console.log(`${r.ok ? 'PASS' : 'REFUSE'} #${pr.number}: ${r.reason}`);
    const cs = await checkIn(process.cwd(), pr);
    for (const c of cs) console.log(`${c.ok ? 'PASS' : c.mode === 'block' ? 'REFUSE' : 'WARN'} #${pr.number} ${c.what}: ${c.reason}`);
    process.exit(r.ok && cs.every((c) => c.ok || c.mode !== 'block') ? 0 : 1);
  }
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
  const out = await hook(input);
  if (out) process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

/** The hook answer for a tool call that refuses nothing, or null (also called by run-checks.js). A refusal is printed by deny(), which ends the process. */
async function hook(input) {
  const targets = mergeTargets(input);
  if (!targets.length) return null;
  const cwd = input.cwd || process.cwd();
  if ((await roleSetup(cwd)).broken) deny(BROKEN);
  const GUARDED = await guardedRepos(cwd);
  const warnings = [];
  for (const target of targets) {
    if (target.unknown && target.repo && !GUARDED.includes(target.repo.toLowerCase())) continue;
    if (target.unknown && GUARDED.length) deny('this merge does not name its pull request (a variable, a loop or a graphql call), so nobody can check it. Run one `gh pr merge <number>` per pull request, with the number written out.');
    if (!target.unknown) warnings.push(...await judgeTarget(target, input, cwd, GUARDED));
  }
  // Warn mode: the merge goes through and the orchestrator is told what block mode would have refused.
  return warnings.length ? { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `merge-guard (warning, merge not refused): ${warnings.join(' Also: ')}` } } : null;
}

/** Refuses (and exits) when this merge may not happen; else the warnings, as a list of reasons. */
async function judgeTarget(target, input, cwd, GUARDED) {
  let pr;
  try {
    pr = readPr(target.number, target.repo, cwd);
  } catch (err) {
    // A named repository outside the guarded list passes without a read; otherwise a merge nobody could check is refused.
    if (target.repo && !GUARDED.includes(target.repo.toLowerCase())) return [];
    deny(`could not read the PR to check its review verdicts (${String(err.stderr || err.message).trim().slice(0, 200)}). Fix the gh call and merge again.`);
  }
  // A PR that is already merged or closed is the merge tool's own business.
  if (!GUARDED.includes(repoOfUrl(pr.url).toLowerCase()) || (pr.state && pr.state !== 'OPEN')) return [];
  const no = releaseRefusal(pr, { ...(await roleSetup(cwd)), agent: true }, markerIn((input.tool_input || {}).command));
  if (no) deny(`${no}${/pull_request_merge$/.test(input.tool_name) ? ' (The merge tool has no place for it: use the gh command.)' : ''}`);
  const r = judgeIn(cwd, pr);
  if (!r.ok) deny(`PR #${pr.number}: ${r.reason}`);
  const bad = (await checkIn(cwd, pr)).filter((c) => !c.ok);
  const block = bad.find((c) => c.mode === 'block');
  if (block) deny(`PR #${pr.number}: ${block.reason}`);
  return bad.map((c) => `PR #${pr.number}: ${c.reason}`);
}

if (require.main === module) main();
module.exports = { blockingVerdicts, codeOwners, judgeOwner, releaseRefusal, parseVerdict, parseWaiver, parseCheck, judge, judgeCheck, judgeReviewers, judgeBody, addedFiles, checkSetup, sameOwnChange, nonTextSince, upstreamOverlap, judgeStale, fetchPr, mergeTargets, ownerIn, guardedRepos, hook };
