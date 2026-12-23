// Self-check for merge-guard.js: node merge-guard.selftest.js (no network; builds one throwaway git repository).
const assert = require('assert');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { codeOwners, judgeOwner, releaseRefusal, parseVerdict, parseWaiver, parseCheck, judge, judgeCheck, judgeReviewers, judgeBody, addedFiles, checkSetup, sameOwnChange, nonTextSince, upstreamOverlap, judgeStale, fetchPr, mergeTargets, ownerIn, guardedRepos } = require('./merge-guard.js');

const HEAD = '164e178098769fd3ab0d1937a441125422ae8594';
const pr = (...bodies) => ({ headRefOid: HEAD, comments: bodies.map((body, i) => ({ body, createdAt: `2026-12-01T10:00:0${i}Z` })) });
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
assert.strictEqual(judgeCheck(pr('No-check (head 164e17809): docs only, no code')).ok, true);
assert.strictEqual(judgeCheck(pr('No-check (head 52c5f1470): docs only')).ok, false, 'a waiver for another commit');
assert.strictEqual(judgeCheck(pr('No-review (head 164e17809): dependabot')).ok, false);
// A text-only waiver holds only on top of a full receipt with .md files after it (learn B493).
const textOnly = (...b) => pr(receipt('52c5f1470'), 'No-check (head 164e17809): text-only, one doc line', ...b);
assert.strictEqual(judgeCheck(textOnly(), () => false, () => []).ok, true, 'only .md files after the receipt');
assert.match(judgeCheck(textOnly(), () => false, () => ['src/a.ts']).reason, /does not hold: files other than \.md changed after the checked 52c5f1470: src\/a\.ts/);
assert.strictEqual(judgeCheck(textOnly(), () => false, () => null).ok, false, 'git cannot compare: no pass');
assert.match(judgeCheck(pr('No-check (head 164e17809): text-only'), () => false, () => []).reason, /no full receipt covers an earlier commit/);
assert.strictEqual(judgeCheck(textOnly()).ok, false, 'the default nonText cannot tell, so no pass');
assert.strictEqual(judge(pr('No-check (head 164e17809): docs only')).ok, false);

// A waiver of an older commit holds for a head that only merges the base on top of it (the Master, 2026-12-23).
const on = (sha) => (from, head) => from === sha && head === HEAD;
const WAIVED = '52c5f1470';
const NO_REVIEW = `No-review (head ${WAIVED}): self (no critical area)`;
const NO_CHECK = `No-check (head ${WAIVED}): docs only`;
const NO = 'Review: Opus, reviewed head 1111111. Verdict: REQUEST CHANGES.';
for (const [ask, text, word] of [[judge, NO_REVIEW, 'No-review'], [judgeCheck, NO_CHECK, 'No-check']]) {
  assert.match(ask(pr(text), on(WAIVED)).reason, new RegExp(`only merges of the base on top of 52c5f1470, which has the comment ${word}: `));
  assert.strictEqual(ask(pr(text), on(WAIVED)).ok, true);
  const own = ask(pr(text), () => false);
  assert.strictEqual(own.ok, false, 'a head with changes of its own');
  assert.match(own.reason, new RegExp(`the ${word} of 52c5f1470 does not count for the head 164e17809: .*${word} \\(head 164e17809\\): <reason>`));
  assert.strictEqual(ask(pr(NO, text), on(WAIVED)).ok, true, 'a request for changes before the waiver was answered by it');
  const ended = ask(pr(text, NO), on(WAIVED));
  assert.strictEqual(ended.ok, false, 'a request for changes after it, on any commit, ends it');
  assert.match(ended.reason, /REQUEST CHANGES came after it/);
  assert.strictEqual(ask(pr(text, 'Review: Opus. Verdict: REQUEST CHANGES, the lock is missing.'), on(WAIVED)).ok, false, 'also one that names no commit');
  assert.strictEqual(ask(pr(text, NO, text), on(WAIVED)).ok, true, 'a new waiver after it counts again');
  assert.strictEqual(ask(pr(`${NO}\n${text}`), on(WAIVED)).ok, false, 'a request for changes that holds the line is no waiver');
  // The words of a request for changes, and the ones that are none.
  for (const no of ['REQUEST CHANGES: the lock is missing', 'CHANGES REQUESTED', 'REQUEST_CHANGES', 'Request changes', 'Verdict: changes requested.', 'REQUEST-CHANGES', 'Requested changes: the lock', 'No-review is not enough here, this touches stock: REQUEST CHANGES.', 'No-review is wrong here, request changes: the lock is missing', 'No-check (head 164e17809): docs\n\nVerdict: REQUEST CHANGES, the lock is missing']) assert.strictEqual(ask(pr(text, no), on(WAIVED)).ok, false, no);
  for (const other of ['Review: Opus, reviewed head 164e17809. All changes requested are in. Verdict: APPROVE.', 'The user requested changes to the colours, for another PR', 'Delta check: PASS (head 164e17809)\n- PASS: request changes flow.test.ts']) assert.strictEqual(ask(pr(text, other), on(WAIVED)).ok, true, other);
  // A request for changes given as a GitHub review ends it too, by time; at the same second it counts as later.
  const gh = (state, body, submittedAt) => ({ ...pr('an older comment', text), reviews: [{ author: { login: 'x' }, state, body, submittedAt, commit: { oid: HEAD } }] });
  for (const [state, body] of [['CHANGES_REQUESTED', ''], ['COMMENTED', 'Verdict: REQUEST CHANGES']]) {
    // A waiver answers words, not the button: that one waits for a dismissal or an APPROVE.
    for (const [at, ok] of [['2026-12-01T10:00:00Z', ask === judgeCheck || state === 'COMMENTED'], ['2026-12-01T10:00:01Z', false], ['2026-12-01T10:00:02Z', false]]) assert.strictEqual(ask(gh(state, body, at), on(WAIVED)).ok, ok, `${state} at ${at}`);
  }
  for (const [state, body] of [['APPROVED', ''], ['COMMENTED', 'a question'], ['DISMISSED', 'Verdict: REQUEST CHANGES']]) assert.strictEqual(ask(gh(state, body, '2026-12-01T10:00:02Z'), on(WAIVED)).ok, true, state);
  // The rule is the same for a waiver of the head itself.
  const onHead = text.replace(WAIVED, '164e17809');
  assert.strictEqual(ask(pr(`${word} (head 164e17809): test-only, the changes requested in the review`), () => false).ok, true, 'the reason of a waiver asks for nothing');
  assert.strictEqual(ask(pr(NO, onHead)).ok, true);
  assert.strictEqual(ask(pr(onHead, NO)).ok, false, 'a request for changes on an older commit after it');
  assert.match(ask(pr(onHead, 'Verdict: REQUEST CHANGES')).reason, new RegExp(`${word} of 164e17809 does not count .*REQUEST CHANGES came after it`));
  assert.strictEqual(ask(pr(onHead, NO, onHead)).ok, true);
  assert.strictEqual(ask(pr(onHead, text), () => false).ok, true, 'the waiver of the head counts before a later one of an older commit');
}
// The button "Request changes" on GitHub stops the merge until that review is dismissed or a newer APPROVE covers the head (the Master, 2026-12-23).
const APPROVE = 'Review: Opus, reviewed head 164e17809. Verdict: APPROVE.';
const button = (state, submittedAt, oid = HEAD) => ({ author: { login: 'x' }, state, body: '', submittedAt, commit: { oid } });
const pressed = (comments, ...reviews) => judge({ ...pr(...comments), reviews }, on(WAIVED));
assert.match(pressed([APPROVE], button('CHANGES_REQUESTED', '2026-12-01T10:00:05Z')).reason, /asked for changes on GitHub.*dismiss/s);
assert.strictEqual(pressed([APPROVE], button('CHANGES_REQUESTED', '2026-12-01T10:00:00Z')).ok, false, 'at the same second it counts as later');
assert.strictEqual(pressed([APPROVE], button('CHANGES_REQUESTED', '2026-12-01T10:00:05Z', '1111111')).ok, false, 'also one given on an older commit');
assert.strictEqual(pressed([APPROVE], button('CHANGES_REQUESTED', undefined)).ok, false, 'one without a time');
assert.strictEqual(pressed([APPROVE], button('DISMISSED', '2026-12-01T10:00:05Z')).ok, true);
assert.strictEqual(pressed(['a comment', APPROVE], button('CHANGES_REQUESTED', '2026-12-01T10:00:00Z')).ok, true, 'a newer APPROVE');
assert.strictEqual(pressed([APPROVE, APPROVE.replace('164e17809', '1111111')], button('CHANGES_REQUESTED', '2026-12-01T10:00:00Z')).ok, false, 'a newer APPROVE of a commit that is not the head');
assert.strictEqual(pressed(['a comment', APPROVE.replace('164e17809', WAIVED)], button('CHANGES_REQUESTED', '2026-12-01T10:00:00Z')).ok, true, 'the head only merges the base on top of the approved commit');
assert.strictEqual(pressed([APPROVE], button('CHANGES_REQUESTED', '2026-12-01T10:00:05Z'), button('APPROVED', '2026-12-01T10:00:06Z')).ok, true, 'the button Approve after it');
assert.strictEqual(pressed([APPROVE], button('APPROVED', '2026-12-01T10:00:05Z'), button('CHANGES_REQUESTED', '2026-12-01T10:00:06Z')).ok, false);
assert.strictEqual(pressed([APPROVE], button('CHANGES_REQUESTED', '2026-12-01T10:00:05Z'), button('COMMENTED', '2026-12-01T10:00:06Z')).ok, false, 'a later comment does not take it back');

assert.strictEqual(pressed(['a comment', 'Review: Opus, reviewed head 164e17809. My earlier APPROVED is withdrawn. Verdict: REQUEST CHANGES.'], button('CHANGES_REQUESTED', '2026-12-01T10:00:00Z')).ok, false, 'a later comment that asks for changes is no APPROVE');
// The word after "Verdict:" counts, not the first one in the text.
const WITHDRAWN = 'Review: Sonnet, reviewed head 164e17809. My earlier APPROVED is withdrawn. Verdict: REQUEST CHANGES.';
const REPAIRED = 'Review: Opus, reviewed head 164e17809. The findings of the earlier REQUEST CHANGES are fixed. Verdict: APPROVE.';
assert.deepStrictEqual(parseVerdict(WITHDRAWN), v('changes', '164e17809'));
assert.deepStrictEqual(parseVerdict(REPAIRED), v('approve', '164e17809'));
assert.deepStrictEqual(parseVerdict('Review of 164e17809. Verdict: APPROVE. Later the same day, verdict: REQUEST CHANGES.'), v('changes', '164e17809'));
assert.strictEqual(judge(pr(WITHDRAWN)).ok, false);
for (const old of ['This replaces my earlier verdict: APPROVE.', 'My verdict "APPROVE" of yesterday is withdrawn.']) {
  const again = `Review: Sonnet, reviewed head 164e17809. REQUEST CHANGES. ${old}`;
  assert.strictEqual(judge(pr(again)).ok, false, old);
  assert.strictEqual(pressed(['a comment', again], button('CHANGES_REQUESTED', '2026-12-01T10:00:00Z')).ok, false, old);
}
assert.strictEqual(pressed(['a comment', REPAIRED], button('CHANGES_REQUESTED', '2026-12-01T10:00:00Z')).ok, true, 'an APPROVE that names the old request answers the button');

// A waiver never replaces a review of the same commit that asked for changes: refused on that commit, so also after a merge of the base.
const NO_SAME = `Review: Opus, reviewed head ${WAIVED}. Verdict: REQUEST CHANGES.`;
assert.match(judge(pr(NO_SAME, NO_REVIEW), on(WAIVED)).reason, /does not count .*REQUEST CHANGES names 52c5f1470 too/);
assert.strictEqual(judge(pr(NO_SAME.replace(WAIVED, '164e17809'), NO_REVIEW.replace(WAIVED, '164e17809'))).ok, false);
assert.strictEqual(judge(pr(NO_CHECK), () => true).ok, false, 'one waiver does not stand for the other');
assert.strictEqual(judgeCheck(pr(NO_REVIEW), () => true).ok, false);
assert.strictEqual(judgeCheck(pr(receipt('1111111'), `No-check (head ${WAIVED}): text-only`), on(WAIVED), () => ['src/a.ts']).ok, false, 'an older text-only waiver is asked the same question');
assert.strictEqual(judgeCheck(pr(receipt('1111111'), `No-check (head ${WAIVED}): text-only`), on(WAIVED), () => []).ok, true);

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
assert.strictEqual(judgeReviewers(pr(terraNo.replace(WAIVED, '1111111'), NO_REVIEW), WHO, on(WAIVED)).ok, true, 'the waiver of an older commit counts here too');
assert.strictEqual(judgeReviewers(pr(NO_REVIEW, terraNo), WHO, on(WAIVED)).ok, false);
assert.strictEqual(judgeReviewers(pr(terraNo, 'Ruling (head 52c5f1470): round 2'), WHO, on(WAIVED)).ok, false, 'a ruling names the head');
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
const one = (input) => { const t = mergeTargets(input); assert.strictEqual(t.length, 1); return t[0]; };
const targets = (command) => mergeTargets({ tool_name: 'Bash', tool_input: { command } });
assert.deepStrictEqual(one({ tool_name: 'mcp__t3-code__pull_request_merge', tool_input: { number: 3036, repository: 'acme/widgets', expectedHeadSha: HEAD } }), { number: 3036, repo: 'acme/widgets' });
assert.deepStrictEqual(one({ tool_name: 'Bash', tool_input: { command: 'cd x && gh pr merge 3038 --merge --match-head-commit abc1234' } }), { number: '3038', repo: '' });
assert.deepStrictEqual(one({ tool_name: 'Bash', tool_input: { command: 'gh pr merge https://github.com/acme/widgets/pull/3038 --merge' } }), { number: '3038', repo: 'acme/widgets' });
assert.deepStrictEqual(one({ tool_name: 'Bash', tool_input: { command: 'gh pr merge --merge -R acme/widgets' } }), { number: '', repo: 'acme/widgets' });
assert.deepStrictEqual(one({ tool_name: 'Bash', tool_input: { command: 'gh api -X PUT repos/acme/widgets/pulls/3038/merge -f sha=abc' } }), { number: '3038', repo: 'acme/widgets' });
assert.deepStrictEqual(targets('gh pr view 3038 && gh pr list'), []);
// Every merge of a command is judged; one whose number only the shell knows is refused.
const ask = { number: '', repo: '', unknown: true };
for (const [command, want] of [
  ['gh pr merge 11 --merge && gh pr merge 12 --merge', [{ number: '11', repo: '' }, { number: '12', repo: '' }]],
  ['gh pr merge 11\ngh pr merge 12 -R o/r', [{ number: '11', repo: '' }, { number: '12', repo: 'o/r' }]],
  ['for n in 11 12; do gh pr merge $n --merge; done', [ask]],
  ['gh pr merge $N -R o/r', [{ number: '', repo: 'o/r', unknown: true }]],
  ['gh pr -R o/r merge 12', [{ number: '12', repo: 'o/r' }]],
  ['gh pr merge "12" --merge', [{ number: '12', repo: '' }]],
  ['gh pr merge --match-head-commit 1234567 12 2>&1 | tail -3', [{ number: '12', repo: '' }]],
  ['gh pr merge my-branch --repo=o/r', [{ number: 'my-branch', repo: 'o/r' }]],
  ['out=$(timeout 60 gh pr merge 12)', [{ number: '12', repo: '' }]],
  ['gh api -X PUT repos/{owner}/{repo}/pulls/12/merge', [{ number: '12', repo: '' }]],
  ['gh api -X PUT repos/o/r/pulls/$N/merge', [{ ...ask, repo: 'o/r' }]],
  ["gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'", [ask]],
  ['git commit -m "docs: gh pr merge 12"', []],
  ["cat > a.md <<'EOF'\ngh pr merge 12\nEOF", []],
]) assert.deepStrictEqual(targets(command), want, command);
assert.deepStrictEqual(mergeTargets({ tool_name: 'Read', tool_input: {} }), []);
assert.deepStrictEqual(one({ tool_name: 'PowerShell', tool_input: { command: 'gh pr merge 3038 --merge' } }), { number: '3038', repo: '' }, 'PowerShell is guarded too');

// CODEOWNERS (owner 2026-12-16): the last matching line wins, a line without an owner takes the file out again.
const CO = '# risky files\n/db/migrations/ @Boss\n/src/auth/ @Boss @helper\n/src/auth/README.md\n/docs/* @Boss\n*.sql @Boss # queries\ndeploy/ @Boss\n/src/**/money.ts @Boss\nDockerfile @Boss\n';
for (const [file, want] of [
  ['db/migrations/1/up.txt', ['boss']], ['x/db/migrations/up.txt', []], ['src/auth/login.ts', ['boss', 'helper']], ['src/auth/README.md', []],
  ['docs/a.md', ['boss']], ['docs/sub/a.md', []], ['a/b/q.sql', ['boss']], ['a/deploy/run.sh', ['boss']], ['src/money.ts', ['boss']],
  ['src/a/b/money.ts', ['boss']], ['api/Dockerfile', ['boss']], ['api/Dockerfile.old', []], ['src/authx/login.ts', []], ['src/page.tsx', []],
]) assert.deepStrictEqual(codeOwners(CO, file), want, file);
assert.deepStrictEqual(codeOwners('* @Boss\n', 'any/where.ts'), ['boss']);
assert.deepStrictEqual(codeOwners('', 'a.ts'), []);

// The owner's approval of risky files in somebody else's PR.
const rv = (login, state, oid = HEAD) => ({ author: { login }, state, commit: { oid } });
const byDev = (...reviews) => ({ headRefOid: HEAD, reviews });
const OLD = '52c5f1470000000000000000000000000000000a';
assert.strictEqual(judgeOwner(byDev(), 'boss', []).ok, true, 'no risky file: no question');
assert.strictEqual(judgeOwner(byDev(), 'boss', null).ok, false, 'an unknown file list is not a pass');
assert.match(judgeOwner(byDev(), 'boss', ['db/a']).reason, /need the approval of boss \(db\/a\), and they have not approved it/);
assert.strictEqual(judgeOwner(byDev(rv('Boss', 'APPROVED')), 'boss', ['db/a']).ok, true);
assert.strictEqual(judgeOwner(byDev(rv('dev', 'APPROVED')), 'boss', ['db/a']).ok, false, 'another person cannot approve in their place');
assert.strictEqual(judgeOwner(byDev(rv('Boss', 'APPROVED'), rv('Boss', 'COMMENTED')), 'boss', ['db/a']).ok, true, 'a later comment keeps the approval');
assert.match(judgeOwner(byDev(rv('Boss', 'APPROVED'), rv('Boss', 'CHANGES_REQUESTED')), 'boss', ['db/a']).reason, /CHANGES_REQUESTED/);
assert.strictEqual(judgeOwner(byDev(rv('Boss', 'DISMISSED')), 'boss', ['db/a']).ok, false);
assert.strictEqual(judgeOwner(byDev(rv('Boss', 'APPROVED', OLD)), 'boss', ['db/a'], () => []).ok, true, 'only other files changed after the approval');
assert.match(judgeOwner(byDev(rv('Boss', 'APPROVED', OLD)), 'boss', ['db/a'], () => ['db/a']).reason, /changed after it/);
assert.strictEqual(judgeOwner(byDev(rv('Boss', 'APPROVED', OLD)), 'boss', ['db/a'], () => null).ok, false, 'git cannot compare: refused');

// A merge into the production branch is a release.
const mainPr = { number: 7, baseRefName: 'main' };
const setupOf = (role) => ({ role, agent: true, log: '', prod: (r) => r === 'main' });
assert.strictEqual(releaseRefusal({ number: 7, baseRefName: 'staging' }, setupOf('developer'), ''), '', 'the integration branch is not a release');
assert.notStrictEqual(releaseRefusal(mainPr, setupOf('developer'), 'release 1.2 is approved'), '', 'a developer never releases, whatever the marker says');
assert.notStrictEqual(releaseRefusal(mainPr, setupOf('owner'), ''), '', 'the owner is asked for their words');
assert.strictEqual(releaseRefusal(mainPr, setupOf('owner'), 'release 1.2 is approved'), '');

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
  // The waiver of an older commit, asked with the real comparison: a clean merge keeps it, one changed byte ends it.
  const waived = (from, head) => ['No-review', 'No-check'].map((word, i) => [judge, judgeCheck][i]({ headRefOid: head, comments: [{ body: `${word} (head ${from}): why` }] }, (a, b) => sameOwnChange(repo, 'base', a, b)).ok);
  assert.deepStrictEqual(waived(reviewed, merged), [true, true]);
  assert.deepStrictEqual(waived(reviewed.slice(0, 9), merged), [true, true], 'a short commit id');
  assert.deepStrictEqual(waived(git('rev-parse', 'base'), merged), [false, false], 'a commit of the base is not one of this PR');
  assert.deepStrictEqual(waived('deadbeef00', merged), [false, false], 'an unknown commit');
  write('a.txt', 'one\nTWO \nthree\n');
  git('add', '-A'); git('commit', '-q', '-m', 'one space');
  assert.deepStrictEqual(waived(merged, git('rev-parse', 'HEAD')), [false, false], 'one space is a change');
  // A commit that is on a branch beside this PR, and a conflict solved by hand.
  git('checkout', '-q', '-b', 'beside', reviewed);
  git('commit', '-q', '--allow-empty', '-m', 'beside');
  assert.deepStrictEqual(waived(git('rev-parse', 'HEAD'), merged), [false, false], 'a commit of another branch');
  git('checkout', '-q', '-b', 'base-b', 'base');
  write('a.txt', 'one\ntwo!\nthree\n');
  git('add', '-A'); git('commit', '-q', '-m', 'the same line');
  git('checkout', '-q', '-b', 'pr-b', merged);
  assert.throws(() => git('merge', '-q', '--no-edit', 'base-b'), 'a conflict');
  write('a.txt', 'one\nTWO!\nthree\n');
  git('add', '-A'); git('commit', '-q', '-m', 'solved by hand');
  assert.strictEqual(sameOwnChange(repo, 'base-b', merged, git('rev-parse', 'HEAD')), false, 'a conflict solved by hand');
  assert.deepStrictEqual(nonTextSince(repo, 'base-b', merged, git('rev-parse', 'HEAD')), ['a.txt'], 'only the file of the conflict');
  git('checkout', '-q', 'pr'); write('a.txt', 'one\nTWO\nthree\n');
  git('add', '-A'); git('commit', '-q', '-m', 'the space away');
  write('a.txt', 'one\nTWO\nthree\nfour\n');
  git('add', '-A'); git('commit', '-q', '-m', 'late fix');
  const late = git('rev-parse', 'HEAD');
  assert.strictEqual(sameOwnChange(repo, 'base', reviewed, late), false, 'a commit after the verdict is seen');
  assert.strictEqual(sameOwnChange(repo, 'base', late, reviewed), false, 'the reviewed commit must be an ancestor of the head');
  assert.strictEqual(sameOwnChange(repo, 'base', 'deadbeef00', late), false, 'an unknown commit is not a pass');
  // Changes that a diff read as text does not show, and merges as land.sh makes them (merge-tree, then commit-tree).
  git('checkout', '-q', '-b', 'base-c', 'base');
  const lines = (at) => Array.from({ length: 40 }, (_, i) => (i === at ? '  check();\n' : '') + (i % 20 ? `  line${i}\n` : 'function f() {\n')).join('');
  write('code.js', lines(-1)); write('old.txt', lines(-1)); fs.writeFileSync(path.join(repo, 'latin.txt'), Buffer.from([0x61, 0x0a]));
  git('add', '-A'); git('commit', '-q', '-m', 'base c');
  git('checkout', '-q', '-b', 'pr-c');
  write('code.js', lines(5)); fs.writeFileSync(path.join(repo, 'latin.txt'), Buffer.from([0x61, 0xe6, 0x0a])); git('mv', 'old.txt', 'new.txt');
  git('add', '-A'); git('commit', '-q', '-m', 'pr c');
  const c1 = git('rev-parse', 'HEAD');
  write('code.js', lines(25)); git('add', '-A'); git('commit', '-q', '-m', 'the added line in another function');
  assert.strictEqual(sameOwnChange(repo, 'base-c', c1, git('rev-parse', 'HEAD')), false, 'an added line that moved');
  assert.deepStrictEqual(nonTextSince(repo, 'base-c', c1, git('rev-parse', 'HEAD')), ['code.js'], 'the same for the text-only waiver and the approval of the owner');
  write('code.js', lines(5)); fs.writeFileSync(path.join(repo, 'latin.txt'), Buffer.from([0x61, 0xf8, 0x0a])); git('add', '-A'); git('commit', '-q', '-m', 'one byte');
  assert.strictEqual(sameOwnChange(repo, 'base-c', c1, git('rev-parse', 'HEAD')), false, 'one byte of a file that is not UTF-8');
  assert.deepStrictEqual(nonTextSince(repo, 'base-c', c1, git('rev-parse', 'HEAD')), ['latin.txt']);
  let top3 = c1;
  for (const n of [1, 2, 3]) {
    git('checkout', '-q', 'base-c'); write('old.txt', `${lines(-1)}end ${n}\n`); git('add', '-A'); git('commit', '-q', '-m', `base c${n}`);
    top3 = git('commit-tree', git('merge-tree', '--write-tree', top3, 'base-c'), '-p', top3, '-p', 'base-c', '-m', 'm');
    assert.strictEqual(sameOwnChange(repo, 'base-c', c1, top3), true, `${n} clean merge(s), with a base change in a file the PR renamed`);
  }
  git('checkout', '-q', 'pr');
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
  assert.match(judgeStale(null, 'staging', late).reason, /stale head not checked/);
  assert.strictEqual(judgeStale(null, 'staging', late).ok, false, 'a comparison that cannot run is no pass');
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
  // An approval does not cover what came later into an owned folder: a moved file, a name git quotes, a changed binary.
  const owned = (f) => f.startsWith('owned/');
  fs.mkdirSync(path.join(repo, 'owned'));
  write('owned/pic.bin', Buffer.from([0, 1, 2]));
  git('add', '-A'); git('commit', '-q', '-m', 'approved here');
  const approved = git('rev-parse', 'HEAD');
  const after = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); return nonTextSince(repo, 'base', approved, git('rev-parse', 'HEAD'), owned); };
  write('free.txt', 'free\n');
  assert.deepStrictEqual(after('a free file'), [], 'a change outside the folder keeps the approval');
  git('mv', 'b.txt', 'owned/b.txt');
  assert.deepStrictEqual(after('move in'), ['owned/b.txt']);
  write('owned/ø.md', 'x\n');
  assert.deepStrictEqual(after('a name git quotes'), ['owned/b.txt', 'owned/ø.md']);
  write('owned/pic.bin', Buffer.from([0, 1, 3]));
  assert.ok(after('binary').includes('owned/pic.bin'), 'a changed binary file is seen');
  // A conflict solved by hand by keeping one whole side: git's own tree may hold that same side, so the names must count.
  write('owned/gone.txt', 'one\n'); write('owned/kept.txt', 'one\n'); write('src.bin', Buffer.from([0, 1]));
  git('add', '-A'); git('commit', '-q', '-m', 'three more files');
  git('checkout', '-q', '-B', 'base2'); git('checkout', '-q', '-B', 'pr2');
  write('owned/pic.bin', Buffer.from([0, 7])); write('owned/gone.txt', 'two\n'); write('src.bin', Buffer.from([0, 7])); git('rm', '-q', 'owned/kept.txt');
  git('add', '-A'); git('commit', '-q', '-m', 'the PR');
  const seen = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'base2');
  write('owned/pic.bin', Buffer.from([0, 8])); write('owned/kept.txt', 'two\n'); write('src.bin', Buffer.from([0, 8])); write('owned/clean.txt', 'x\n'); git('rm', '-q', 'owned/gone.txt');
  git('add', '-A'); git('commit', '-q', '-m', 'the base');
  git('checkout', '-q', 'pr2');
  assert.throws(() => git('merge', '-q', '--no-edit', 'base2'));
  write('owned/pic.bin', Buffer.from([0, 7])); write('owned/gone.txt', 'two\n'); write('src.bin', Buffer.from([0, 7])); write('owned/kept.txt', 'two\n');
  git('add', '-A'); git('commit', '-q', '-m', 'solved by hand');
  assert.deepStrictEqual(nonTextSince(repo, 'base2', seen, git('rev-parse', 'HEAD'), owned).sort(), ['owned/gone.txt', 'owned/kept.txt', 'owned/pic.bin'], 'a binary and a deleted file that somebody solved by hand end the approval');
  assert.ok(nonTextSince(repo, 'base2', seen, git('rev-parse', 'HEAD')).includes('src.bin'), 'and the text-only waiver');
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
    assert.deepStrictEqual(s.mode, 'block', 'the check receipt blocks by default (owner 2026-11-26)');
    assert.strictEqual(s.bmode, 'block', 'the PR body lines block by default (learn B805-1)');
    fs.writeFileSync(machine, 'TEAM_GH_REPO="mach/two"\nTEAM_REVIEWERS="Opus, Terra"\nTEAM_MERGE_GUARD_REVIEWERS="block"\n');
    fs.writeFileSync(path.join(proj, '.claude', 'team-setup.env'), 'TEAM_GH_REPO="Acme/Widgets"\nTEAM_REVIEWERS=""\nTEAM_MERGE_GUARD_REVIEWERS="off"\nTEAM_MERGE_GUARD_BODY="off"\n');
    s = await checkSetup(proj);
    assert.deepStrictEqual([s.names, s.rmode, s.bmode], [['Opus', 'Terra'], 'block', 'block'], 'the project file cannot turn the body question off');
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    fs.rmSync(d, { recursive: true, force: true });
  }
  // The owner's approval as a whole: CODEOWNERS comes from the base branch, the files from git, the skip only for the owner's computer.
  const w = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-guard-owner-'));
  try {
    const bare = path.join(w, 'origin.git');
    const repo = path.join(w, 'work');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    execFileSync('git', ['init', '-q', repo]);
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
    const commit = (n) => { git('add', '-A'); git('commit', '-q', '-m', 'x'); git('push', '-q', 'origin', 'HEAD:refs/pull/' + n + '/head'); return git('rev-parse', 'HEAD'); };
    git('remote', 'add', 'origin', bare);
    put('.github/CODEOWNERS', '/db/ @Boss\n');
    put('db/a.sql', 'one\n');
    commit(1);
    git('push', '-q', 'origin', 'HEAD:refs/heads/staging');
    put('src/a.ts', 'free\n');
    const free = commit(1);
    put('db/a.sql', 'two\n');
    put('.github/CODEOWNERS', '# nothing is owned\n');
    const risky = commit(2);
    const ask = (number, headRefOid, login, role, reviews = []) => ownerIn(repo, { number, headRefOid, baseRefName: 'staging', url: 'https://github.com/boss/app/pull/' + number, author: { login }, reviews }, { role, ownerLogin: '' });
    const ok = (sha) => [{ author: { login: 'Boss' }, state: 'APPROVED', commit: { oid: sha } }];
    assert.strictEqual(ask(1, free, 'kim', 'developer').ok, true, 'no owned file');
    assert.match(ask(2, risky, 'kim', 'developer').reason, /db\/a\.sql.*not approved/, 'the PR cannot free itself by changing CODEOWNERS');
    assert.strictEqual(ask(2, risky, 'kim', 'owner').ok, false, 'the same question on the owner\'s computer');
    assert.strictEqual(ask(2, risky, 'kim', 'developer', ok(risky)).ok, true);
    assert.strictEqual(ask(2, risky, 'kim', 'developer', ok(free)).ok, false, 'approved before the risky change');
    assert.strictEqual(ask(2, risky, 'boss', 'owner'), null, 'the owner merges their own PR from their own computer');
    assert.match(ask(2, risky, 'boss', 'developer').reason, /own computer/);
    assert.strictEqual(ask(1, free, 'boss', 'developer').ok, true);
    assert.strictEqual(ask(99, risky, 'kim', 'developer', ok(risky)).ok, false, 'a fetch that fails is no pass');
    // Another fetch holds the lock of the shared ref for a second: tried again. One fetch per PR: the second question needs no remote.
    git('push', '-q', 'origin', `${risky}:refs/heads/staging`); git('update-ref', 'refs/remotes/origin/staging', free);
    const lock = path.join(repo, '.git/refs/remotes/origin/staging.lock');
    fs.writeFileSync(lock, '');
    spawn(process.execPath, ['-e', 'setTimeout(() => require("fs").unlinkSync(process.argv[1]), 1000)', lock], { stdio: 'ignore' });
    const locked = { number: 2, baseRefName: 'staging' };
    assert.strictEqual(fetchPr(repo, locked), true, 'a locked ref is tried again');
    assert.strictEqual(git('rev-parse', 'origin/staging'), risky);
    git('remote', 'set-url', 'origin', path.join(w, 'gone'));
    assert.strictEqual(fetchPr(repo, locked), true, 'one fetch per PR');
    assert.strictEqual(fetchPr(repo, { number: 2, baseRefName: 'staging' }), false);
    // A server that takes the connection and never answers: every try ends, and all together too. In a process of its own, so a hang is a red.
    const deaf = net.createServer(() => {});
    await new Promise((done) => { deaf.listen(0, '127.0.0.1', done); });
    git('remote', 'set-url', 'origin', `git://127.0.0.1:${deaf.address().port}/x`);
    const t0 = Date.now();
    const said = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(require(process.argv[1]).fetchPr(process.argv[2], { number: 2, baseRefName: "staging" }, 300, 1000)))', path.join(__dirname, 'merge-guard.js'), repo], { encoding: 'utf8', timeout: 20000 });
    deaf.close();
    assert.strictEqual(said, 'false', 'out of time is no pass');
    assert.ok(Date.now() - t0 < 15000);
    assert.ok(/each = 10000, whole = 25000/.test(fetchPr.toString()), 'far below the 60 seconds of the hook');
  } finally {
    fs.rmSync(w, { recursive: true, force: true });
  }
  console.log('merge-guard selftest: ok');
})().catch((err) => { console.error(err); process.exit(1); });
