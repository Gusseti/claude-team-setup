import test from 'node:test';
import assert from 'node:assert/strict';
import { commandKind, friendlyStep, helperTask, plainSentence, plainTitle, teamName, topicOf } from '../friendly.mjs';

test('commandKind: the real work of a command line wins', () => {
  const cases = {
    'cd "/x y" && S=/tmp/a; bash ~/x/jt.sh tests/cart.test.ts | tail -5': 'test',
    'npm test': 'test',
    'slipway test tests/cart.test.ts': 'test',
    'bash ~/.claude/gate/slipway.sh check 5': 'test',
    'npx jest --watch': 'test',
    'grep -rn "npx jest" docs | head': 'search', // only mentions a test
    'sed -n 1,40p jest.config.js': 'read',
    'git add a.ts && git commit -m "run npm test first"': 'save',
    "git commit -F - <<'EOF'\nnpm test is green\nEOF\ngit push": 'share',
    "cat > notes.md <<'EOF'\ngit push\nEOF": 'write',
    "python - <<'EOF'\nprint(1)\nEOF": 'edit',
    'gh pr merge 5 --squash': 'finish',
    'gh issue view 5': 'board',
    'git diff --stat': 'compare',
    'git fetch -q origin': 'sync',
    'curl -s https://example.test': 'online',
    'npm run build': 'build',
    'npx tsc --noEmit': 'check',
    'ls src': 'read',
    'node x.mjs': 'work',
    '': 'work',
  };
  for (const [cmd, kind] of Object.entries(cases)) assert.equal(commandKind(cmd), kind, cmd);
});

test('topicOf: the subject of a file name, never a private or dull one', () => {
  assert.equal(topicOf('src/orders/pickTask-removal.real.test.ts'), 'the pick task');
  assert.equal(topicOf('C:\\work\\repo\\src\\index.ts'), '');
  assert.equal(topicOf('/work/scratchpad/stock-dump.js'), '');
  assert.equal(topicOf('src/b12-x.ts'), '');
});

test('friendlyStep: nothing technical, short, and always the same sentence', () => {
  const raws = [
    { type: 'command_execution', text: 'cd /srv/app && npx jest tests/cart/total.test.js --runInBand', ok: true },
    { type: 'command_execution', text: 'npm test', ok: false },
    { type: 'command_execution', text: 'grep -rn "secretWord" src/cart/total.js', ok: true },
    { type: 'file_change', text: 'C:\\work\\repo\\src\\cart\\total.js', ok: true },
    { type: 'dynamic_tool', tool: 'mcp__x__preview_snapshot', text: 'mcp__x__preview_snapshot', ok: true },
    { type: 'dynamic_tool', tool: 'Read', text: 'Read /srv/app/src/cart/total.js', ok: true },
    { type: 'subagent', text: 'Opus review of PR 4755', ok: true },
    { type: 'web_search', text: 'node sqlite', ok: true },
    { type: 'reasoning', text: 'The `foo()` mutex in src/a.ts fails at 3f2a9bc.', ok: true },
    { type: 'assistant_message', text: 'Merged PR #12 into the branch.', ok: true },
    { type: 'error', text: 'ENOENT: /srv/x', ok: false },
  ];
  for (const raw of raws) {
    for (let i = 0; i < 60; i++) {
      const [kind, words] = friendlyStep(raw, ['a' + i, String(i)]);
      assert.ok(kind);
      assert.ok(words.length > 4 && words.length <= 80, words);
      assert.doesNotMatch(words, /[`\\/_{}$<>#]|\{t\}|undefined|\d|jest|npm|grep|mcp|secretWord|\.js/, words);
      assert.deepEqual(friendlyStep(raw, ['a' + i, String(i)]), [kind, words]);
    }
  }
  assert.equal(friendlyStep(raws[0], ['a', '1'])[0], 'test');
  assert.ok(new Set(Array.from({ length: 40 }, (_, i) => friendlyStep(raws[1], ['a', String(i)])[1])).size > 2); // not one line for all
});

test('friendlyStep: your message, a question and an empty message', () => {
  assert.deepEqual(friendlyStep({ type: 'user_message', text: 'Make it  blue', fromUser: true }, ['a', '1']), ['owner', 'The boss says: "Make it blue"']);
  assert.deepEqual(friendlyStep({ type: 'user_input_request', text: 'All of it is ready. May I paint it blue?' }, ['a', '1']), ['ask', 'May I paint it blue?']);
  assert.equal(friendlyStep({ type: 'assistant_message', text: ' ' }, ['a', '1']), null);
});

test('plainSentence: keeps a plain sentence, drops a technical one', () => {
  assert.equal(plainSentence('**Email works both ways now.** See `mail.ts`.'), 'Email works both ways now.');
  assert.equal(plainSentence('I merged the branch. The button is easier to reach now.'), 'The button is easier to reach now.');
  assert.equal(plainSentence('It works on the iPhone as well.'), 'It works on the iPhone as well.');
  for (const s of ['The orderId is wrong here.', 'See B949 for the rest of it.', 'It took 3f2a9bc to the end.', 'No full stop here', 'All done: next one now.']) assert.equal(plainSentence(s), '', s);
});

test('plainTitle and helperTask', () => {
  assert.equal(plainTitle('Batch B948 normal: #4671 kit switch-on during a count'), 'Kit switch-on during a count');
  assert.equal(plainTitle('fix(cart): round the total (#12)'), 'Round the total');
  assert.equal(plainTitle('Batch B942 C: #4734'), '');
  assert.equal(plainTitle('iPhone Bluetooth failure'), 'iPhone Bluetooth failure');
  assert.equal(helperTask('Build PR 12', 'builder'), 'Building the next piece');
  assert.equal(helperTask('Offline returns by scanning', 'frontend'), 'Offline returns by scanning');
  assert.doesNotMatch(helperTask('Opus review of PR 4755', 'reviewer'), /Opus|PR|\d/);
});

test('teamName: fits the work, unique, and never runs out', () => {
  assert.equal(teamName(['Returns offline, scanner page'], 'x'), 'The Returns Desk');
  assert.equal(teamName(['Returns offline, scanner page'], 'x', new Set(['The Returns Desk'])), 'The Scanner Squad');
  assert.equal(teamName(['', 'Picking cards'], 'x'), 'The Picking Crew'); // no title: the next text
  const taken = new Set();
  for (let i = 0; i < 60; i++) { const n = teamName(['Fix the stock'], 'd' + i, taken); assert.ok(!taken.has(n)); taken.add(n); }
});
