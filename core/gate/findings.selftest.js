const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const F = await import(pathToFileURL(path.join(__dirname, 'findings.mjs')).href);

  const verdict = (rest) => `Review: Opus, reviewed head 1111111. Verdict: REQUEST CHANGES.\n\n${rest}`;
  for (const [body, want, what] of [
    [verdict('The lock is missing.'), 1, 'prose is one finding'],
    [verdict(''), 1, 'a verdict without a word about it is still one'],
    [verdict('1. `a.js:3`: the first.\n2. `b.js:9`: the second.'), 2, 'a numbered list'],
    [verdict('- `a.js`: one.\n- `a.js`: two.\n\nSmall fixes:\n- a name\n- a word'), 2, 'small fixes are not blocking'],
    [verdict('Blocking:\n1. one\n   with more words\n2. two\n\nBoth are fixed.\n- the first fix\n- the second fix'), 2, 'the fixes listed afterwards are not findings'],
    [verdict('## Blocking\n- `a.js:1` - x\n  - a detail of x\n## Small fixes (in this diff)\n- y'), 1, 'the report shape of review.md, details are not findings'],
    [verdict('Not blocking:\n- a\n- b'), 1, 'a list after "not blocking" does not count, the verdict still asks for changes'],
    [verdict('```\n- this is output\n- not a list\n```\n- `a.js` real'), 1, 'a fenced block is not read'],
  ]) assert.strictEqual(F.blockingCount([body]), want, what);

  const first = verdict('1. `src/a.js:3`: the lock\n2. `b.js:9`: the limit');
  assert.strictEqual(F.blockingCount([first, verdict('1. `src/a.js:7`: the lock')]), 2, 'the same item again, at another line, counts once');
  assert.strictEqual(F.blockingCount([first, verdict('1. `src/a.js:3`: the fix broke this')]), 3, 'a new item in the same file is a new finding');
  assert.strictEqual(F.blockingCount([first, verdict('The lock is still missing.')]), 2, 'a later verdict without a list adds none');
  assert.strictEqual(F.blockingCount([verdict('The lock is missing.'), verdict('1. `c.js`: new')]), 2, 'the first without a list holds one');
  assert.strictEqual(F.blockingCount([]), 0);

  const lines = F.findingLines([
    'Refs #1', '', '## Findings', '- [Race Condition] two users save at once -> check: `tests/a.test.js` > saves once',
    '- [docs] the sentence said "a -> b" -> one-off: a check cannot judge a sentence', '- [auth] no arrow here check: x', '',
    '```', '- [data] in a fence -> check: a.js', '```', '## Other', '- [data] outside the section -> check: a.js',
  ].join('\n'));
  assert.deepStrictEqual(lines.map((l) => [l.kind, l.type, l.value]), [
    ['race-condition', 'check', '`tests/a.test.js` > saves once'],
    ['docs', 'one-off', 'a check cannot judge a sentence'],
  ]);
  assert.strictEqual(F.findingLines('## Findings\nnone').length, 0);
  assert.strictEqual(F.findingLines('Findings: [data] x -> check: a.js').length, 1, 'on the title line too');
  assert.strictEqual(F.findingLines('## Findings\n| [data] x → check: a.js |')[0].value, 'a.js');
  assert.strictEqual(F.findingLines('## Findings\n- x without a kind -> check: a.js')[0].kind, '');

  const ok = { asked: [first], approvals: [{ sha: '2222222', body: 'Red then green: `tests/a.test.js`, lint.config.js' }], changed: ['tests/a.test.js', 'lint.config.js', 'docs/rules.md', 'src/a.js'], unchanged: () => true, history: () => [] };
  const two = (a, b) => `## Findings\n- ${a}\n- ${b}`;
  const CHECK = '[race] x -> check: tests/a.test.js:12';
  const ONCE = '[naming] y -> one-off: only a reader can see that';
  const judge = (body, more = {}) => F.judgeFindings({ ...ok, body, ...more });

  assert.strictEqual(judge('', { asked: [] }).ok, true, 'no blocking finding: nothing is asked');
  assert.strictEqual(judge('## Findings\n- anything at all', { asked: [], changed: null, history: () => { throw new Error('never asked'); } }).ok, true);
  assert.strictEqual(judge(two(CHECK, ONCE)).ok, true, judge(two(CHECK, ONCE)).reason);
  assert.match(judge('').reason, /2 blocking finding\(s\).*0 line\(s\).*-> check: .*-> one-off:/s);
  assert.match(judge(`## Findings\n- ${CHECK}`).reason, /2 blocking finding\(s\).*1 line\(s\)/s);
  assert.match(judge(two(CHECK, CHECK)).reason, /1 line\(s\)/, 'the same line twice is one line');
  assert.match(judge(two(CHECK, 'y -> one-off: only a reader can see that')).reason, /no \[kind\]/);
  assert.match(judge(two(CHECK, '[naming] y -> one-off: later')).reason, /at least three words/);

  assert.match(judge(two(CHECK, '[naming] y -> check: docs/rules.md')).reason, /docs\/rules\.md is a document: a rule file is no check/);
  assert.match(judge(two(CHECK, '[naming] y -> check: tests/old.test.js')).reason, /tests\/old\.test\.js is not a file this PR adds or changes/);
  assert.match(judge(two(CHECK, '[naming] y -> check: the reviewer')).reason, /is not a file this PR adds or changes/);
  assert.match(judge(two(CHECK, '[naming] y -> check: src/a.js')).reason, /no delta review says "Red then green: src\/a\.js"/);
  assert.match(judge(two(CHECK, ONCE), { approvals: [] }).reason, /Red then green: tests\/a\.test\.js/);
  assert.match(judge(two(CHECK, ONCE), { unchanged: () => false }).reason, /tests\/a\.test\.js changed after/);
  const seen = [];
  judge(two(CHECK, ONCE), { unchanged: (sha, file) => seen.push([sha, file]) > 0 });
  assert.deepStrictEqual(seen, [['2222222', 'tests/a.test.js']]);
  assert.match(judge(two(CHECK, ONCE), { changed: null }).reason, /git could not list the files of this PR/);

  const earlier = () => [{ number: 7, body: '## Findings\n- [Naming] z -> check: a.js' }, { number: 9, body: 'Findings in prose, no line' }];
  assert.match(judge(two(CHECK, ONCE), { history: earlier }).reason, /the kind "naming" was seen before \(PR #7\): "one-off" is refused/);
  assert.strictEqual(judge(two(CHECK, ONCE.replace('naming', 'wording')), { history: earlier }).ok, true, 'a new kind');
  assert.strictEqual(judge(two(CHECK, ONCE), { history: earlier, number: 7 }).ok, true, 'the PR itself is not its own past');
  assert.match(judge(two(ONCE, ONCE.replace('y ->', 'z ->'))).reason, /the kind "naming" stands on two lines of this PR/);
  assert.match(judge(two('[race] x -> one-off: no test can hold it', CHECK)).reason, /the kind "race" stands on two lines of this PR/);
  assert.match(judge(two(CHECK, ONCE), { history: () => { throw new Error('rate limit'); } }).reason, /could not read the Findings lines of the merged PRs.*rate limit/);
  assert.strictEqual(judge(`## Findings\n- ${CHECK}\n- ${CHECK.replace('x ->', 'w ->')}`, { history: () => { throw new Error('never asked without a one-off'); } }).ok, true);

  assert.deepStrictEqual([...F.kindsOf([{ number: 7, body: '## Findings\n- [aa] x -> check: f.js\n- [aa] y -> check: g.js' }, { number: 8, body: '## Findings\n- [b c] x -> one-off: cannot be seen' }])], [['aa', [7]], ['b-c', [8]]]);

  const bad = (body) => F.unprovenLines(body);
  for (const body of [
    'E1: tests/auth.py > test_login', 'E1: `src/a.test.ts` > saves once', '- E1: the new case in `core/x.selftest.js`', 'E1: `node scripts/check.mjs` exits 0',
    'E1: `cd server && npm run typecheck`', '- **E1** the guard holds. Test: `projects::tests::a_followed`', '| E1-E3 | a comment fails | `gate/x.selftest.js` |',
    '- E1 (only what changes):\n  `slipway test`', 'E1: the button is there\nTest: client/a.spec.tsx', '- E1: proof below\n\n  - tests/e1.sh runs it',
    'E1: manual: no test can press a phone button', 'E1. state -> outcome. `pytest -q`', 'E1: app/FooTest.java', 'E1: `./scripts/probe.sh --once`', '| E4, E5 | the lines pass | `guard-shortcut`, `-old-comment` selftests |',
    'E7-E10, E12, E13.', '- E15 reads JavaScript tests only.', 'E1 and E2 are done.', 'Not in this PR: E7.', '```\nE1: an example in a fence\n```', '## Findings\nno E line',
  ]) assert.deepStrictEqual(bad(body), [], body);
  for (const [body, ids] of [
    ['E1: it works', ['E1']], ['- E2: done, the reviewer looked', ['E2']], ['| E3 | the page loads | checked |', ['E3']], ['- **E4** built', ['E4']],
    ['E5: manual:', ['E5']], ['E6: manual: clicked', ['E6']], ['E7: not run (no time)', ['E7']], ['E8: the `TEAM_X` key', ['E8']], ['E9: the comment `No-review (head x)`', ['E9']],
    ['E1: ok\nE2: `npm test`', ['E1']], ['- E1: nothing here\n- E2: `npm test`', ['E1']], ['E1: nothing\n\nThe suite is tests/a.test.js', ['E1']],
    ['E1: nothing\n## Tests\n`npm test`', ['E1']], ['### E1 — the page\ntext', ['E1']], ['E1, E2: by eye', ['E1, E2']], ['| E11, R4 | a guard is read at the base | checked |', ['E11, R4']], ['| E14, R1-R3 | a new test fails without the change | the real runs |', ['E14, R1-R3']],
  ]) assert.deepStrictEqual(bad(body), ids, body);
  assert.strictEqual(F.judgeProof('no E lines at all').ok, true);
  assert.match(F.judgeProof('E1: it works\nE2: `npm test`').reason, /E1.*automatic proof.*manual: <why/s);

  console.log('findings selftest: ok');
})().catch((err) => { console.error(err); process.exit(1); });
