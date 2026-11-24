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
  if (!m || !/review|verdict/i.test(text)) return null;
  const ranges = [...text.matchAll(new RegExp(`(${SHA})\\.\\.\\.?(${SHA})`, 'gi'))];
  const sha = first(new RegExp(`\\bhead(?:\\s+(?:sha|reviewed))?\\W{0,4}(${SHA})\\b(?!\\.\\.)`, 'i'), text)
    || first(new RegExp(`\\bverdict\\s+on\\W{0,3}(${SHA})\\b(?!\\.\\.)`, 'i'), text)
    || first(new RegExp(`\\breview\\s+of\\W{0,3}(${SHA})\\b(?!\\.\\.)`, 'i'), text)
    || (ranges.length ? ranges[ranges.length - 1][2] : null);
  if (!sha) return null;
  return { verdict: /^REQUEST/i.test(m[1]) ? 'changes' : 'approve', sha: sha.toLowerCase() };
}

/** The reason of a waiver comment for this head, else null. */
function parseWaiver(body, head) {
  const m = new RegExp(`^No-review\\b[^\\n:]*?(${SHA})[^\\n:]*:\\s*(\\S.*)$`, 'mi').exec(String(body || ''));
  return m && head.startsWith(m[1].toLowerCase()) ? m[2].trim() : null;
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

function readPr(number, repo, cwd) {
  const args = ['pr', 'view'];
  if (number) args.push(String(number));
  if (repo) args.push('-R', repo);
  args.push('--json', 'number,url,state,headRefOid,baseRefName,comments');
  return JSON.parse(execFileSync('gh', args, { cwd: cwd || process.cwd(), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
}

/** judge() with the git check wired to a checkout of the PR's repository (fetches the base and the PR head first). */
function judgeIn(cwd, pr) {
  return judge(pr, (reviewed, head) => {
    try {
      execFileSync('git', ['fetch', '-q', 'origin', `+refs/heads/${pr.baseRefName}:refs/remotes/origin/${pr.baseRefName}`, `+refs/pull/${pr.number}/head:refs/merge-guard/pr-${pr.number}`], { cwd, stdio: 'ignore' });
    } catch {
      return false;
    }
    return sameOwnChange(cwd, `origin/${pr.baseRefName}`, reviewed, head);
  });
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
    process.exit(r.ok ? 0 : 1);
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
  process.exit(0);
}

if (require.main === module) main();
module.exports = { parseVerdict, parseWaiver, judge, sameOwnChange, mergeTarget, guardedRepos };
