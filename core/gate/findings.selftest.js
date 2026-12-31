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

  const late = verdict('The first review:\n1. the lock: fixed\n2. the limit: fixed\n\nNew:\n1. `c.js`: the date');
  assert.strictEqual(F.blockingCount([first, late]), 3, 'the fixed points are not counted again, the new one is read');
  assert.strictEqual(F.blockingCount([first, verdict('The first review:\n- the lock\n- the limit\n\nNew:\n- `c.js`: the date')]), 3, 'an earlier list under its own title is not read');
  for (const done of ['- the lock: fixed', '- the lock - fixed in 1234567.', '- the lock — resolved (see the test)', '- fixed: the lock', '- the lock is now fixed', '- the lock: still open']) {
    assert.strictEqual(F.blockingCount([first, verdict(done)]), 2, done);
  }
  for (const done of [
    'The finding on 1111111 is fixed.', 'The finding on 1111111 is solved.', 'The lock: closed', 'The lock: done', 'the lock: fixed by 1234567', 'the lock: fixed, the test is red without it', 'The lock FIXED',
    'The finding on 1111111 is closed.', 'Finding 2 is done', 'the lock: **solved** in commit 1234567', 'CLOSED: the lock', 'The lock FIXED in `1234567`.',
  ]) assert.strictEqual(F.blockingCount([first, verdict(`- ${done}\n- Blocking: a date passes`)]), 3, done);
  for (const open of [
    'the lock: fixed, but it now deadlocks', 'the lock: fixed, it now deadlocks', 'the lock: fixed, the test is red without it but it deadlocks', 'the save runs after the file is closed', 'the sum is wrong when the count is done',
    'a cancelled order stays DONE', 'a refund leaves the status: closed', 'the lock is NOT FIXED', 'closed orders can be edited', 'the lock: done twice',
  ]) assert.strictEqual(F.blockingCount([first, verdict(`- ${open}\n- Blocking: a date passes`)]), 4, open);
  assert.strictEqual(F.blockingCount([first, verdict('- the lock: fixed, but it now deadlocks')]), 3, 'a fix that broke something counts');
  assert.strictEqual(F.blockingCount([first, verdict('- `d.js`: the date check is still missing')]), 3);
  assert.strictEqual(F.blockingCount([verdict('1. the port is fixed\n2. the save is never marked done')]), 2, 'a first verdict has nothing fixed yet');
  assert.strictEqual(F.blockingCount([first, verdict('Blocking: a date passes.')]), 3, 'one marked line in a later verdict is a new finding');
  assert.strictEqual(F.blockingCount([verdict('BLOCKING a.js one\nBLOCKING b.js two'), verdict('BLOCKING a.js one: fixed\nBLOCKING b.js two\nBLOCKING c.js three')]), 3, 'marked lines of a later verdict');
  assert.strictEqual(F.blockingCount(['', first]), 2, 'the button without a text adds none beside the verdict');
  assert.strictEqual(F.blockingCount(['']), 1, 'the button alone is one');
  for (const [body, want, what] of [
    [verdict('1. one\n\nIt breaks when two save.\n\n2. two'), 2, 'a paragraph between two numbered items'],
    [verdict('1. one\nthat wraps without indent\n2. two'), 2, 'a wrapped line without indent'],
    [verdict('- one\nthat wraps\n- two'), 2, 'the same with bullets'],
    [verdict('### 1. the lock\nTwo saves race.\n\n- a detail\n\n### 2. the limit\nIt is off by one.'), 2, 'findings as headings'],
    [verdict('## Blocking\n1. one\n#### Why\ntext\n2. two\n## Verification\n3. ran it'), 2, 'a deeper heading does not end the list, one of the same level does'],
    [verdict('1. one\n\nBoth are wrong.\n\n1. a step to see it'), 1, 'a list that starts again is not a finding'],
    [verdict('1. one\n\nWhat I ran:\n1. the tests\n2. a probe'), 1, 'nothing of a list that starts again is counted'],
    [verdict('### 1. the lock\n1. open two tabs\n2. save in both\n\n### 2. the limit\ntext'), 2, 'the steps under a heading are not findings'],
    [verdict('- a\n- b\n\nWhat I ran:\n1. x\n2. y'), 2, 'numbered steps after bullets and a paragraph'],
    [verdict('- one\n\nIt breaks when two save.\n\n- two'), 2, 'a paragraph between two bullets'],
    [verdict('- one\n\nIt breaks when two save.\n- two'), 2, 'the same without a blank line after it'],
    [verdict('- one\n\nIt breaks when two save.\n\n1. open two tabs\n2. save'), 1, 'numbered steps after a bullet and a paragraph'],
    [verdict('- one\n\nI ran the suite.\n\n- the tests pass'), 1, 'what was run is no finding'],
    [verdict('- one\n- two\n\nBoth are fixed.\n- the first fix'), 2, 'nor is what was fixed'],
    [verdict('- one\n\nWhat I ran:\n\n- the tests'), 1, 'nor a list under another title'],
    [verdict('- one\n\nWhat I ran:\n\nBoth lanes.\n\n- the tests'), 1, 'a paragraph does not open the list again'],
    [verdict('**1. one**\n**2. two**'), 2, 'findings as bold lines'],
    [verdict('**1. one**\nTwo saves race.\n\n- a detail\n\n**2.** two\nIt is off by one.'), 2, 'bold lines with details'],
    [verdict('- one\n\n**1. How I ran it**\n- the tests'), 1, 'a bold title after bullets'],
    [verdict('BLOCKING a.js - one\nBLOCKING b.js - two'), 2, 'lines that start with BLOCKING and a file'],
    [verdict('BLOCKING `src/a.js:3`: one\n- a detail\n\nBLOCKING `src/b.js`: two\n- a detail\n\nNOT BLOCKING c.js - three'), 2, 'the same with details and a note'],
    [verdict('BLOCKING: one is missing\n\nBLOCKING: two is off'), 2, 'the same without a file'],
    [verdict('* BLOCKING a.js one\n* BLOCKING b.js two'), 2, 'the same behind a star'],
    [verdict('- BLOCKING a.js one\n- NOT BLOCKING b.js a name\n- BLOCKING c.js two'), 2, 'a note between two findings'],
    [verdict('BLOCKING a.js:\n- one\n- two\nBLOCKING b.js:\n- three'), 3, 'a list under each file'],
    [verdict('Blocking findings: see below.\nBlocking: none beside the lock.'), 1, 'a title and "none" are no findings'],
    [verdict('The fix of #12 blocking: nothing was added.'), 1, 'an issue number is no count'],
    ['Review: Opus, reviewed head 1111111. Verdict: REQUEST CHANGES (3 blocking: the lock, the limit, the date).', 3, 'the stated number'],
    ['Review: Opus, reviewed head 1111111. Verdict: REQUEST CHANGES.\n\n2 blocking (both in a.js).', 2, 'the stated number on its own line'],
    [verdict('Two blocking faults in the save path.'), 2, 'the stated number as a word'],
    [verdict('Three blocking findings:\n1. one\n2. two'), 3, 'the stated number beats a shorter list'],
    [verdict('The save makes 3 blocking calls.'), 1, 'not a number of findings'],
    [verdict('1. one\n\n2 non-blocking notes follow.'), 1, 'non-blocking is not blocking'],
  ]) assert.strictEqual(F.blockingCount([body]), want, what);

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

  assert.strictEqual(F.findingLines('<!--\n## Findings\n- [aa] x -> check: a.js\n-->').length, 0, 'a comment nobody sees');
  for (const form of ['-> **check:** `a.js`', '-> **check**: `a.js`', '→ __check:__ `a.js`', '-> *one-off:* nobody can see it']) {
    const [l] = F.findingLines(`**Findings:**\n- [aa] x ${form}`);
    assert.ok(l && l.kind === 'aa' && /a\.js|nobody can see it/.test(l.value), form);
  }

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

  for (const said of [
    '**Red then green:** `tests/a.test.js`', '**Red then green**: tests/a.test.js', 'Review: Opus, reviewed head 2222222. Verdict: APPROVE. Red then green: tests/a.test.js',
    'Red then green: `tests/x.test.js` and `tests/a.test.js`.', '- red then green: [tests/a.test.js](x)', 'Red then green:\n\n- `tests/a.test.js`', 'APPROVE - Red then green: **tests/a.test.js**',
  ]) assert.strictEqual(judge(two(CHECK, ONCE), { approvals: [{ sha: '2222222', body: said }] }).ok, true, said);
  for (const said of [
    'Not red then green: tests/a.test.js', 'I did not see red then green: tests/a.test.js', 'Red then green: none, not tests/a.test.js', 'Red then green: tests/x.test.js. I did not run tests/a.test.js',
    '<!-- Red then green: tests/a.test.js -->', 'Red then green: tests/x.test.js\ntests/a.test.js',
  ]) assert.strictEqual(judge(two(CHECK, ONCE), { approvals: [{ sha: '2222222', body: said }] }).ok, false, said);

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
  for (const run of [
    './gradlew test', './gradlew', 'uv run pytest', 'bats a.bats', 'grep -c foo a.css', 'poetry run pytest -q', 'mix test', 'phpunit', 'sbt test', 'playwright test', 'ctest', 'zig build test',
    '(cd app && npm test)', '.\\gradlew.bat test', '! grep foo a', '"$BIN" --check', 'C:/x/run.sh a', '"C:/Program Files/x/run.exe" a', '"${BIN}/x" a', '.\\gradlew.bat',
    'terraform validate', 'curl -sf localhost:3000/health', '~/.claude/gate/x.sh', './run-tests', 'CI=1 make check', 'Rscript a.R', 'Invoke-Pester -CI',
  ]) assert.deepStrictEqual(bad(`E1: \`${run}\` passes`), [], run);
  for (const file of ['spec/models/user_spec.rb', 'test/a_test.exs', 'src/FooTest.php', 'a.bats', 'parser::tests::empty']) assert.deepStrictEqual(bad(`E1: ${file}`), [], file);
  for (const named of ['src/server.js', './src/server.js', 'scripts/deploy.sh', 'core/gate/x.mjs', 'server.js:12', 'git', 'node', '/api/version', 'Server::start', 'No-review (head x)', '"Saved" toast', '"saved" toast', '\\d+ foo', '!important rule', 'C:/x/data.json', '"$BIN"', '(git)']) {
    assert.deepStrictEqual(bad(`E1: it works, in \`${named}\``), ['E1'], named);
  }
  for (const [body, ids] of [
    ['**E1:**\nIt works, I looked.', ['E1']], ['**E1**\n\nIt works, I looked.', ['E1']], ['E1:\nIt works.', ['E1']], ['E1 —\nIt works.', ['E1']], ['- **E2.**\n  seen', ['E2']],
    ['### E3\n\nIt works.', ['E3']], ['| E4 | 3 |', ['E4']], ['E5', ['E5']], ['**E1:**\n\nIt works.\n\nSee tests/a.test.js', ['E1']],
    ['**E1:**\n\n`npm test`', []], ['**E1:**\n- it works\n- `npm test`', []], ['### E1 — the page\n\ntext\n\n- `npm test`', []], ['<!--\nE1: <test file>\n-->', []],
    ['<!-- E1: <test> --> \nE2: `npm test`', []], ['E1: the `<!--` marker goes\n`npm test`\nE2: it works -->', ['E2']],
  ]) assert.deepStrictEqual(bad(body), ids, body);

  assert.strictEqual(F.judgeProof('no E lines at all').ok, true);
  assert.match(F.judgeProof('E1: it works\nE2: `npm test`').reason, /E1.*automatic proof.*manual: <why/s);

  console.log('findings selftest: ok');
})().catch((err) => { console.error(err); process.exit(1); });
