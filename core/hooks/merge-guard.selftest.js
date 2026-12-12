// Self-check for merge-guard.js: node merge-guard.selftest.js (no network; builds one throwaway git repository).
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseVerdict, parseWaiver, parseCheck, judge, judgeCheck, judgeReviewers, judgeBody, addedFiles, checkSetup, sameOwnChange, nonTextSince, upstreamOverlap, judgeStale, mergeTarget, guardedRepos } = require('./merge-guard.js');

const HEAD = '164e178098769fd3ab0d1937a441125422ae8594';
const pr = (...bodies) => ({ headRefOid: HEAD, comments: bodies.map((body) => ({ body })) });
const v = (verdict, sha) => ({ verdict, sha });

// Verdict comment shapes seen on real PRs (2026-11-23 and 24).
assert.deepStrictEqual(parseVerdict('Review: Opus 5.5 (high), reviewed head 5186ecf97. Verdict: APPROVE WITH NITS. Blocking: none.'), v('approve', '5186ecf97'));
assert.deepStrictEqual(parseVerdict('**Delta review B276 (GPT-6.1 Terra), `6d3d9db64..7c6f63715`: APPROVE.** 0 blocking.'), v('approve', '7c6f63715'));
assert.deepStrictEqual(parseVerdict('**Review B276 (Opus 5.5, high), head `6d3d9db64`: APPROVE WITH NITS.**'), v('approve', '6d3d9db64'));
assert.deepStrictEqual(parseVerdict('**Review verdict: GPT Terra (medium), APPROVE.** Head reviewed: c819a821d. Blocking items: none.'), v('approve', 'c819a821d'));
assert.deepStrictEqual(parseVerdict('**Delta review verdict: GPT Terra (medium), APPROVE.** Reviewed `c819a821d..89c3c4d2a`. Blocking items: none'), v('approve', '89c3c4d2a'));
assert.deepStrictEqual(parseVerdict('**Terra (gpt-6.1-terra, medium) delta verdict on 7b7a4d86c: APPROVE.** Checked the delta 62d56ca93..7b7a4d86c'), v('approve', '7b7a4d86c'));
assert.deepStrictEqual(parseVerdict('**Opus 5.5 (reviewer, high) verdict on 62d56ca93: REQUEST CHANGES.** Blocking (1)'), v('changes', '62d56ca93'));
assert.deepStrictEqual(parseVerdict('Review verdict\n- Reviewer: Opus 5.5 (high)\n- Verdict: APPROVE (with nits)\n- Head SHA: 92313cc0f2534b21e96b666c5d0c7aa2a45deb2a'), v('approve', '92313cc0f2534b21e96b666c5d0c7aa2a45deb2a'));
assert.deepStrictEqual(parseVerdict('Review verdict\n- Reviewer: Terra, delta review of 92313cc0f..4af215455 (teardown)\n- Verdict: APPROVE\n- Head SHA: fec3a0646478372815a7b172cb66e8615713e04b'), v('approve', 'fec3a0646478372815a7b172cb66e8615713e04b'));
assert.deepStrictEqual(parseVerdict('### Opus delta review of 30d066614 (nit fixes): APPROVE. Nothing blocking.'), v('approve', '30d066614'));
// The reviewed head is the one the verdict names, not the "fixed in" commit after it.
assert.deepStrictEqual(parseVerdict('Review: GPT-6.1 Terra (medium), delta review of head 425cad96f. Verdict: REQUEST CHANGES.\n\nBlocking (fixed in 164e17809):'), v('changes', '425cad96f'));
// Not verdicts: a note about a review, a verdict without a commit, a check report.
assert.strictEqual(parseVerdict('Master note: commit dc4b4db2c landed after the verdicts and was merged without a delta review. No further review.'), null);
assert.strictEqual(parseVerdict('Review looks fine to me: APPROVE'), null);
assert.strictEqual(parseVerdict('Combined check on head 9f6840348 (all green): jest 145 suites'), null);

// Check receipts (the comment gate/check-receipt.sh posts) and their waiver.
const receipt = (sha) => `Check: PASS (head ${sha})\n\n- PASS: \`cd tests && bash ~/.claude/gate/jt.sh review-APPROVE-flow.test.ts\`: Tests: 12 passed, 12 total\n`;
assert.strictEqual(parseCheck(receipt(HEAD)), HEAD);
assert.strictEqual(parseCheck('Check: FAIL (head 164e17809), nothing posted'), null, 'only a pass is a receipt');
assert.strictEqual(parseCheck('Combined check on head 9f6840348 (all green): jest 145 suites'), null, 'free text is not a receipt');
assert.strictEqual(parseVerdict(receipt(HEAD)), null, 'a receipt is never a review verdict, whatever its test names say');
assert.strictEqual(judgeCheck(pr(receipt(HEAD))).ok, true);
assert.strictEqual(judgeCheck(pr(receipt('164e17809'))).ok, true, 'a short sha of the head');
assert.strictEqual(judgeCheck(pr('Review: Opus, reviewed head 164e17809. Verdict: APPROVE.')).ok, false, 'a review verdict is not a check receipt');
assert.match(judgeCheck(pr()).reason, /no check receipt names a commit of this PR \(head 164e17809\).*check-receipt\.sh/);
// A receipt of an older commit covers the head only when the head adds merges of the base and nothing else.
assert.strictEqual(judgeCheck(pr(receipt('52c5f1470'))).ok, false);
assert.match(judgeCheck(pr(receipt('52c5f1470'))).reason, /after the last checked commit 52c5f1470/);
assert.strictEqual(judgeCheck(pr(receipt('52c5f1470')), (checked, head) => checked === '52c5f1470' && head === HEAD).ok, true);
// The waiver names the head; the review waiver does not waive the check, nor the other way round.
assert.strictEqual(judgeCheck(pr(`Delta check: PASS (head ${HEAD})\n\n- PASS: fix tests`)).ok, false, 'a delta receipt is not the full check (learn R160)');
assert.strictEqual(judgeCheck(pr(`Delta check: PASS (head ${HEAD})`), () => true).ok, false, 'a delta receipt is not an older full receipt either');
// Related tests (learn R148): a receipt that ran fewer related files than the guard names does not count; a capped one does.
const fewer = `${receipt(HEAD)}\n- WARN (exit 1): related tests (guard on this head, 0 test files ran): RELATED TESTS not in the run`;
assert.strictEqual(judgeCheck(pr(fewer)).ok, false);
assert.match(judgeCheck(pr(fewer)).reason, /ran fewer related test files/);
assert.strictEqual(judgeCheck(pr(fewer), () => false, false).ok, true, 'TEAM_RELATED_TESTS_MODE warn or off');
assert.strictEqual(judgeCheck(pr(`${receipt(HEAD)}\n- CAPPED (exit 3): related tests, capped at 300 (guard on this head, 2 test files ran): over the limit`)).ok, true);
assert.strictEqual(judgeCheck(pr(fewer, 'No-check (head 164e17809): the cap, stated')).ok, true);
assert.strictEqual(judgeCheck(pr('No-check (head 164e17809): docs only, no code')).ok, true);
assert.strictEqual(judgeCheck(pr('No-check (head 52c5f1470): docs only')).ok, false, 'a waiver for another commit');
assert.strictEqual(judgeCheck(pr('No-review (head 164e17809): dependabot')).ok, false);
// A text-only waiver holds only on top of a full receipt with .md files after it (learn B493).
const textOnly = (...b) => pr(receipt('52c5f1470'), 'No-check (head 164e17809): text-only, one doc line', ...b);
assert.strictEqual(judgeCheck(textOnly(), () => false, true, () => []).ok, true, 'only .md files after the receipt');
assert.match(judgeCheck(textOnly(), () => false, true, () => ['src/a.ts']).reason, /does not hold: files other than \.md changed after the checked 52c5f1470: src\/a\.ts/);
assert.strictEqual(judgeCheck(textOnly(), () => false, true, () => null).ok, false, 'git cannot compare: no pass');
assert.match(judgeCheck(pr('No-check (head 164e17809): text-only'), () => false, true, () => []).reason, /no full receipt covers an earlier commit/);
assert.strictEqual(judgeCheck(textOnly()).ok, false, 'the default nonText cannot tell, so no pass');
assert.strictEqual(judge(pr('No-check (head 164e17809): docs only')).ok, false);

// Head covered by an approving verdict.
assert.strictEqual(judge(pr('Review: Terra, delta review of head 164e17809 (`9c7aaa8ae..164e17809`). Verdict: APPROVE.')).ok, true);
// Verdicts only on an older head and the head has changes of its own (the S21 case).
const stale = pr('Review: Opus, reviewed head 52c5f1470. Verdict: APPROVE WITH NITS.', 'Review: Terra, reviewed head 52c5f1470. Verdict: APPROVE.');
assert.strictEqual(judge(stale).ok, false);
assert.match(judge(stale).reason, /52c5f1470\.\.164e17809/);
// The same, but the head only merged the base on top of the approved commit.
assert.strictEqual(judge(stale, (reviewed, head) => reviewed === '52c5f1470' && head === HEAD).ok, true);
// A REQUEST CHANGES on the last reviewed commit is not cleared by a merge of the base.
assert.strictEqual(judge(pr('Review: Terra, reviewed head 52c5f1470. Verdict: REQUEST CHANGES.', 'Review: Opus, reviewed head 52c5f1470. Verdict: APPROVE.'), () => true).ok, false);
// A REQUEST CHANGES on the head wins over an approve on the same head.
assert.strictEqual(judge(pr('Review: Opus, reviewed head 164e17809. Verdict: APPROVE.', 'Review: Terra, reviewed head 164e17809. Verdict: REQUEST CHANGES.')).ok, false);
// A "fixed in <head>" mention inside a REQUEST CHANGES comment does not approve the head.
assert.strictEqual(judge(pr('Review: Terra, delta review of head 425cad96f. Verdict: REQUEST CHANGES. Blocking (fixed in 164e17809)'), () => true).ok, false);
// No comments at all.
assert.strictEqual(judge(pr(), () => true).ok, false);
// Waiver must name the current head.
assert.strictEqual(parseWaiver('No-review (head 164e17809): docs only, Master', HEAD), 'docs only, Master');
assert.strictEqual(judge(pr('No-review (head 164e17809): dependabot patch bump')).ok, true);
assert.strictEqual(judge(pr('No-review (head 52c5f1470): docs only')).ok, false);
assert.strictEqual(judge(pr('No-review: docs only')).ok, false);

// Latest verdict per reviewer (learn G16). Reviewer names as the verdict comments write them.
const WHO = ['Opus', 'Terra'];
const opusOk = 'Review: Opus 5.5 (high), reviewed head 164e17809. Verdict: APPROVE.';
const terraNo = '**Review verdict: GPT Terra (medium), REQUEST CHANGES.** Head reviewed: 52c5f1470. Blocking: 1';
// The B301 case: the strong model approves the head while the second reviewer's last verdict still asks for changes.
assert.strictEqual(judge(pr(terraNo, opusOk)).ok, true, 'the first question passes on any approve of the head');
assert.strictEqual(judgeReviewers(pr(terraNo, opusOk), WHO).ok, false);
assert.match(judgeReviewers(pr(terraNo, opusOk), WHO).reason, /latest verdict of Terra \(on 52c5f1470\) is REQUEST CHANGES.*Ruling \(head 164e17809\)/);
// The B312 case: the same reviewer approves the fix afterwards.
assert.strictEqual(judgeReviewers(pr(terraNo, opusOk, '**Delta review verdict: GPT Terra (medium), APPROVE.** Reviewed `52c5f1470..164e17809`.'), WHO).ok, true);
// The order of the comments decides, not the order of the list: an approve followed by a request for changes is a request.
assert.strictEqual(judgeReviewers(pr('Review: Terra, reviewed head 164e17809. Verdict: APPROVE.', 'Review: Terra, delta review of head 164e17809. Verdict: REQUEST CHANGES.', opusOk), WHO).ok, false);
// The B304 case: one comment with two verdicts counts as a request for changes.
assert.strictEqual(judgeReviewers(pr('Review: Terra, reviewed head 164e17809. Verdict: APPROVE.\n\nSecond pass: REQUEST CHANGES, one blocking item.'), WHO).ok, false);
// The B305 case: a reviewer whose latest approve covers an older commit does not cover a head with changes of its own.
const oldOpus = 'Review: Opus, reviewed head 52c5f1470. Verdict: APPROVE.';
const newTerra = 'Review: Terra, delta review of head 164e17809. Verdict: APPROVE.';
assert.match(judgeReviewers(pr(oldOpus, newTerra), WHO).reason, /latest verdict of Opus covers 52c5f1470.*delta review of 52c5f1470\.\.164e17809/);
assert.strictEqual(judgeReviewers(pr(oldOpus, newTerra), WHO, (reviewed, head) => reviewed === '52c5f1470' && head === HEAD).ok, true, 'a head that only merges the base');
// A comment belongs to the listed name that comes first in it; a comment that names no listed reviewer is not counted.
assert.strictEqual(judgeReviewers(pr('Review: Opus (high), reviewed head 164e17809, after the Terra points were fixed. Verdict: APPROVE.'), WHO).ok, true);
assert.strictEqual(judgeReviewers(pr('Review: reviewed head 52c5f1470. Verdict: REQUEST CHANGES.', opusOk), WHO).ok, true);
// A reviewer without a verdict on the PR is not asked for one, and the name is a whole word.
assert.strictEqual(judgeReviewers(pr(opusOk), WHO).ok, true);
assert.match(judgeReviewers(pr(), WHO).reason, /no listed reviewer has a verdict/);
assert.strictEqual(judgeReviewers(pr('Review: Opussum, reviewed head 52c5f1470. Verdict: REQUEST CHANGES.'), WHO).ok, true);
// The exceptions name the head: the fix-loop ruling and the review waiver.
assert.strictEqual(judgeReviewers(pr(terraNo, opusOk, 'Ruling (head 164e17809): round 2, the open point is below the blocking bar; Opus approved the head'), WHO).ok, true);
assert.strictEqual(judgeReviewers(pr(terraNo, opusOk, 'Ruling (head 52c5f1470): round 2'), WHO).ok, false, 'a ruling for another commit');
assert.strictEqual(judgeReviewers(pr(terraNo, 'No-review (head 164e17809): docs only'), WHO).ok, true);
assert.strictEqual(judge(pr('Ruling (head 164e17809): round 2')).ok, false, 'a ruling does not replace the approving verdict of the first question');

// PR body lines (learn B805-1): a Review path line always, a Reuse line when the diff adds a file that is not .md.
const BODY = '## What\nx\n\nReview path: S (copy only)\n';
assert.strictEqual(judgeBody(BODY, []).ok, true);
assert.strictEqual(judgeBody('**Review path:** R (stock writes)\n- Reuse: date helper -> used formatDay', ['src/a.ts']).ok, true, 'bold and list forms count');
assert.match(judgeBody('## What\nReviewed the path.', []).reason, /no `Review path:` line/);
assert.strictEqual(judgeBody('', []).ok, false);
assert.match(judgeBody(BODY, ['src/new.ts', 'src/b.ts']).reason, /adds 2 file\(s\) \(src\/new\.ts, src\/b\.ts\) and the PR body has no `Reuse:` line/);
assert.strictEqual(judgeBody(`${BODY}Reuse: a slot helper -> none found\n`, ['src/new.ts']).ok, true);
assert.strictEqual(judgeBody(BODY, null).ok, true, 'added files that git cannot list are not asked about');
assert.match(judgeBody(BODY, null).reason, /added files not checked/);

// Which tool calls are merges.
assert.deepStrictEqual(mergeTarget({ tool_name: 'mcp__t3-code__pull_request_merge', tool_input: { number: 3036, repository: 'acme/widgets', expectedHeadSha: HEAD } }), { number: 3036, repo: 'acme/widgets' });
assert.deepStrictEqual(mergeTarget({ tool_name: 'Bash', tool_input: { command: 'cd x && gh pr merge 3038 --merge --match-head-commit abc1234' } }), { number: '3038', repo: '' });
assert.deepStrictEqual(mergeTarget({ tool_name: 'Bash', tool_input: { command: 'gh pr merge https://github.com/acme/widgets/pull/3038 --merge' } }), { number: '3038', repo: 'acme/widgets' });
assert.deepStrictEqual(mergeTarget({ tool_name: 'Bash', tool_input: { command: 'gh pr merge --merge -R acme/widgets' } }), { number: '', repo: 'acme/widgets' });
assert.deepStrictEqual(mergeTarget({ tool_name: 'Bash', tool_input: { command: 'gh api -X PUT repos/acme/widgets/pulls/3038/merge -f sha=abc' } }), { number: '3038', repo: 'acme/widgets' });
assert.strictEqual(mergeTarget({ tool_name: 'Bash', tool_input: { command: 'gh pr view 3038 && gh pr list' } }), null);
assert.strictEqual(mergeTarget({ tool_name: 'Read', tool_input: {} }), null);

// sameOwnChange on a throwaway repository: a clean merge of the base adds nothing, a new commit does.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-guard-'));
try {
  fs.writeFileSync(path.join(dir, 'gitconfig'), '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const repo = path.join(dir, 'r');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${path.join(dir, 'nohooks')}`, ...a], { cwd: repo, encoding: 'utf8', env }).trim();
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  git('init', '-q', '-b', 'base');
  write('a.txt', 'one\ntwo\nthree\n'); write('b.txt', 'b\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base 1');
  git('checkout', '-q', '-b', 'pr');
  write('a.txt', 'one\nTWO\nthree\n');
  git('add', '-A'); git('commit', '-q', '-m', 'pr change');
  const reviewed = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'base');
  write('b.txt', 'b\nmore\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base 2');
  git('checkout', '-q', 'pr');
  git('merge', '-q', '--no-edit', 'base');
  const merged = git('rev-parse', 'HEAD');
  assert.strictEqual(sameOwnChange(repo, 'base', reviewed, merged), true, 'a clean merge of the base adds nothing');
  assert.deepStrictEqual(addedFiles(repo, 'base', merged), [], 'a changed file is not an added file');
  write('a.txt', 'one\nTWO\nthree\nfour\n');
  git('add', '-A'); git('commit', '-q', '-m', 'late fix');
  const late = git('rev-parse', 'HEAD');
  assert.strictEqual(sameOwnChange(repo, 'base', reviewed, late), false, 'a commit after the verdict is seen');
  assert.strictEqual(sameOwnChange(repo, 'base', late, reviewed), false, 'the reviewed commit must be an ancestor of the head');
  assert.strictEqual(sameOwnChange(repo, 'base', 'deadbeef00', late), false, 'an unknown commit is not a pass');
  // Stale head (learn B505): base 2 changed only b.txt, which the PR does not touch; base 3 changes a.txt, which it does.
  assert.deepStrictEqual(upstreamOverlap(repo, 'base', reviewed), [], 'a base change in a file the PR does not touch is no overlap');
  git('checkout', '-q', 'base');
  write('a.txt', 'ONE\ntwo\nthree\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base 3');
  git('checkout', '-q', 'pr');
  assert.deepStrictEqual(upstreamOverlap(repo, 'base', late), ['a.txt'], 'a base change in a file of the PR is an overlap');
  const st = judgeStale(['a.txt'], 'staging', late);
  assert.ok(!st.ok && /a\.txt/.test(st.reason) && /check-receipt\.sh --delta/.test(st.reason), 'the refusal names the file and the delta check');
  git('merge', '-q', '--no-edit', '-X', 'ours', 'base');
  assert.deepStrictEqual(upstreamOverlap(repo, 'base', git('rev-parse', 'HEAD')), [], 'after a merge of the base the overlap is gone');
  assert.strictEqual(judgeStale([], 'staging', late).ok, true);
  assert.strictEqual(judgeStale(null, 'staging', late).ok, true, 'a comparison that cannot run never blocks');
  assert.strictEqual(upstreamOverlap(repo, 'base', 'deadbeef00'), null, 'an unknown head gives null');
  assert.strictEqual(judgeStale(['notes.md', 'changes/x.md'], 'staging', late).ok, true, 'an overlap of only .md files asks for no re-check');
  assert.strictEqual(judgeStale(['notes.md', 'a.txt'], 'staging', late).ok, false);
  // Text-only waiver (learn B493): the own change of a.txt differs after `reviewed`; after `late` only a .md file is added.
  assert.deepStrictEqual(nonTextSince(repo, 'base', reviewed, late), ['a.txt']);
  const top = git('rev-parse', 'HEAD');
  write('notes.md', 'a note\n');
  git('add', '-A'); git('commit', '-q', '-m', 'doc');
  assert.deepStrictEqual(nonTextSince(repo, 'base', top, git('rev-parse', 'HEAD')), [], 'a .md file after the receipt is text only');
  assert.deepStrictEqual(addedFiles(repo, 'base', git('rev-parse', 'HEAD')), [], 'an added .md file asks for no Reuse line');
  write('c.txt', 'new\n');
  git('add', '-A'); git('commit', '-q', '-m', 'new file');
  assert.deepStrictEqual(addedFiles(repo, 'base', git('rev-parse', 'HEAD')), ['c.txt'], 'a new file of the PR is an added file');
  assert.strictEqual(addedFiles(repo, 'base', 'deadbeef00'), null, 'an unknown head gives null');
  assert.deepStrictEqual(nonTextSince(repo, 'base', merged, reviewed), null, 'the receipt commit must be an ancestor of the head');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// Guarded repositories: MERGE_GUARD_REPOS, else TEAM_GH_REPO by the lookup order project file > machine file > environment.
(async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-guard-cfg-'));
  const keys = ['MERGE_GUARD_REPOS', 'TEAM_SETUP_ENV', 'TEAM_PROJECT_ENV', 'TEAM_GH_REPO'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    const proj = path.join(d, 'proj');
    const plain = path.join(d, 'plain');
    fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(d, 'gitconfig'), '');
    execFileSync('git', ['init', '-q'], { cwd: proj, env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(d, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } });
    const machine = path.join(d, 'machine.env');
    for (const k of keys) delete process.env[k];
    process.env.TEAM_SETUP_ENV = path.join(d, 'missing.env');
    assert.deepStrictEqual(await guardedRepos(proj), [], 'nothing configured: nothing guarded');
    process.env.TEAM_GH_REPO = 'env/one';
    assert.deepStrictEqual(await guardedRepos(proj), ['env/one'], 'the environment is the last layer');
    fs.writeFileSync(machine, 'TEAM_GH_REPO="mach/two"\n');
    process.env.TEAM_SETUP_ENV = machine;
    assert.deepStrictEqual(await guardedRepos(proj), ['mach/two'], 'the machine file beats the environment');
    fs.writeFileSync(path.join(proj, '.claude', 'team-setup.env'), 'TEAM_GH_REPO="Acme/Widgets"\n');
    assert.deepStrictEqual(await guardedRepos(proj), ['acme/widgets', 'mach/two'], 'the project file and the machine file are guarded together (union)');
    assert.deepStrictEqual(await guardedRepos(plain), ['mach/two'], 'a cwd outside the project does not see its file');
    fs.writeFileSync(path.join(proj, '.claude', 'team-setup.env'), 'TEAM_GH_REPO=""\n');
    assert.deepStrictEqual(await guardedRepos(proj), ['mach/two'], 'a branch that blanks its project file does not switch the guard off');
    fs.writeFileSync(path.join(proj, '.claude', 'team-setup.env'), 'TEAM_GH_REPO="other/place"\n');
    assert.deepStrictEqual(await guardedRepos(proj), ['other/place', 'mach/two'], 'a branch that repoints its project file still leaves the machine repository guarded');
    fs.writeFileSync(path.join(proj, '.claude', 'team-setup.env'), 'TEAM_GH_REPO="mach/two"\n');
    assert.deepStrictEqual(await guardedRepos(proj), ['mach/two'], 'the union has no duplicates');
    fs.writeFileSync(path.join(proj, '.claude', 'team-setup.env'), 'TEAM_GH_REPO="Acme/Widgets"\n');
    process.env.MERGE_GUARD_REPOS = 'a/b, C/d';
    assert.deepStrictEqual(await guardedRepos(proj), ['a/b', 'c/d'], 'MERGE_GUARD_REPOS beats every file');
    // The reviewer list and its mode come from the machine file; the checked-in project file cannot set them.
    let s = await checkSetup(proj);
    assert.deepStrictEqual([s.names, s.rmode], [[], 'warn'], 'no list: the reviewer question is not asked');
    assert.deepStrictEqual([s.mode, s.relatedBlock], ['block', true], 'the check receipt and the related tests block by default (owner 2026-11-26)');
    assert.strictEqual(s.bmode, 'block', 'the PR body lines block by default (learn B805-1)');
    fs.writeFileSync(machine, 'TEAM_GH_REPO="mach/two"\nTEAM_REVIEWERS="Opus, Terra"\nTEAM_MERGE_GUARD_REVIEWERS="block"\n');
    fs.writeFileSync(path.join(proj, '.claude', 'team-setup.env'), 'TEAM_GH_REPO="Acme/Widgets"\nTEAM_REVIEWERS=""\nTEAM_MERGE_GUARD_REVIEWERS="off"\nTEAM_MERGE_GUARD_BODY="off"\n');
    s = await checkSetup(proj);
    assert.deepStrictEqual([s.names, s.rmode, s.bmode], [['Opus', 'Terra'], 'block', 'block'], 'the project file cannot turn the body question off');
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    fs.rmSync(d, { recursive: true, force: true });
  }
  console.log('merge-guard selftest: ok');
})().catch((err) => { console.error(err); process.exit(1); });
