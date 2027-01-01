const assert = require('assert');
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { blockingVerdicts } = require('./merge-guard.js');

const fwd = (p) => p.replace(/\\/g, '/');
const said = (body, at, state) => ({ body, createdAt: at, submittedAt: at, state });
const no = (sha) => `Review: Opus, reviewed head ${sha}. Verdict: REQUEST CHANGES.\n\n1. the lock is missing`;
const yes = (sha, more = '') => `Review: Opus, reviewed head ${sha}. Verdict: APPROVE.\n${more}`;

const found = (comments, reviews = []) => blockingVerdicts({ comments, reviews });
assert.deepStrictEqual(found([said(yes('1111111'), '1'), said('the user requested changes to the colours', '2'), said('Check: PASS (head 1111111)\n- review request changes', '3')]).asked, []);
assert.strictEqual(found([said('Review: Opus. Verdict: REQUEST CHANGES, the lock is missing.', '1')]).asked.length, 1, 'also without a commit');
assert.strictEqual(found([], [said('', '1', 'CHANGES_REQUESTED')]).asked.length, 1, 'the button on GitHub');
assert.strictEqual(found([], [said(no('1111111'), '1', 'COMMENTED')]).asked.length, 1, 'a verdict posted as a review');
assert.strictEqual(found([], [said(no('1111111'), '1', 'DISMISSED')]).asked.length, 0);
const answered = 'The verdict REQUEST CHANGES is answered in 2222222:\n- lock added\n- test added';
assert.strictEqual(found([said(no('1111111'), '1'), said(answered, '2')]).asked.length, 1, 'the answer of the lead is no new verdict');
assert.strictEqual(found([said('## Verdict\nREQUEST CHANGES - the lock is missing', '1')]).asked.length, 1, 'the report shape without a commit');
assert.strictEqual(found([said('**Verdict: REQUEST CHANGES**', '1')]).asked.length, 1);
assert.deepStrictEqual(found([said(yes('2222222'), '3'), said(yes('1111111'), '1'), said(no('1111111'), '2')]).approvals.map((a) => a.sha), ['2222222'], 'only an approval after the request counts');

const w = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-guard-findings-'));
try {
  const bare = path.join(w, 'origin.git');
  const repo = path.join(w, 'work');
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(w, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  fs.writeFileSync(path.join(w, 'gitconfig'), '[user]\n name = t\n email = t@t\n');
  execFileSync('git', ['init', '-q', '--bare', bare], { env: gitEnv });
  execFileSync('git', ['init', '-q', repo], { env: gitEnv });
  const git = (...a) => execFileSync('git', a, { cwd: repo, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'x'); git('push', '-q', 'origin', 'HEAD:refs/pull/5/head'); return git('rev-parse', 'HEAD'); };
  git('remote', 'add', 'origin', bare);
  put('a.js', 'one\n'); put('tests/old.test.js', 'old\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base'); git('push', '-q', 'origin', 'HEAD:refs/heads/staging');
  const base = git('rev-parse', 'HEAD');
  put('a.js', 'two\n'); put('rules.md', 'a rule\n');
  const faulty = commit();
  put('tests/lock.test.js', 'the check\n');
  const fixed = commit();

  fs.writeFileSync(path.join(w, 'gh.js'), `const cp = require('child_process'); const fs = require('fs'); const real = cp.execFileSync;
cp.execFileSync = (c, a, o) => {
  if (c !== 'gh') return real(c, a, o);
  const world = JSON.parse(fs.readFileSync(process.env.GH_WORLD, 'utf8'));
  if (a[1] === 'list') {
    fs.appendFileSync(process.env.GH_WORLD + '.calls', JSON.stringify(a) + '\\n');
    if (world.listFails) throw new Error('gh: rate limit');
    return JSON.stringify(world.merged);
  }
  return JSON.stringify(world.pr);
};
require('module').syncBuiltinESMExports();
`);
  const machine = path.join(w, 'machine.env');
  const settings = `TEAM_GH_REPO="o/r"\nTEAM_ROLE="owner"\nTEAM_REPORTS_DIR="${fwd(path.join(w, 'reports'))}"\n`;
  fs.writeFileSync(machine, settings);
  const env = { ...gitEnv, TEAM_SETUP_ENV: machine, NODE_OPTIONS: `--require "${fwd(path.join(w, 'gh.js'))}"`, GH_WORLD: path.join(w, 'world.json') };
  for (const k of Object.keys(env)) if (/^(TEAM_(?!SETUP_ENV)|MERGE_GUARD_|OWNER_OK)/.test(k)) delete env[k];

  const RECEIPT = (head) => `Check: PASS (head ${head})`;
  const CHECK = '- [race] two saves at once -> check: `tests/lock.test.js`';
  const SEEN = 'Red then green: tests/lock.test.js';
  const BODY = `Review path: R (locks)\nReuse: a lock helper -> none found\n\nE1: \`node tests/lock.test.js\`\n`;
  const world = ({ findings = [CHECK], head = fixed, comments, body, merged = [], listFails } = {}) => {
    const list = comments || [no(faulty), yes(head, SEEN)];
    fs.writeFileSync(path.join(w, 'world.json'), JSON.stringify({ merged, listFails, pr: {
      number: 5, url: 'https://github.com/o/r/pull/5', state: 'OPEN', headRefOid: head, baseRefName: 'staging', author: { login: 'o' }, reviews: [],
      body: body ?? `${BODY}\n## Findings\n${findings.join('\n')}\n`,
      comments: [...list, RECEIPT(head)].map((text, i) => ({ body: text, createdAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z` })),
    } }));
    fs.rmSync(path.join(w, 'world.json.calls'), { force: true });
  };
  const run = (more = {}) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'merge-guard.js'), '--check', '5', 'o/r'], { cwd: repo, env: { ...env, ...more }, encoding: 'utf8', input: '' });
    return { rc: r.status, out: r.stdout + r.stderr };
  };
  const passes = (spec, what, more) => { world(spec); const r = run(more); assert.strictEqual(r.rc, 0, `${what}\n${r.out}`); return r.out; };
  const refused = (spec, want, what, more) => { world(spec); const r = run(more); assert.strictEqual(r.rc, 1, `${what || want}\n${r.out}`); assert.match(r.out, want); return r.out; };
  const calls = () => { try { return fs.readFileSync(path.join(w, 'world.json.calls'), 'utf8').trim().split('\n'); } catch { return []; } };

  passes({}, 'a blocking finding with a named check that the delta review saw red and green');
  assert.deepStrictEqual(calls(), [], 'no one-off: the merged PRs are not asked for');
  passes({ comments: [yes(fixed)], findings: [] }, 'no blocking finding: no Findings line is asked for');
  passes({ comments: [yes(fixed)], body: `${BODY}\n## Findings\nThe page was slow, see below.\n` }, 'a Findings section of prose on a PR without a blocking finding');
  passes({ comments: [`No-review (head ${fixed}): text only`], body: 'Review path: S (text)\nReuse: nothing\n' }, 'a PR without verdicts, E lines and findings');

  passes({ findings: [CHECK.replace('check:', '**check:**')], comments: [no(faulty), 'The verdict REQUEST CHANGES is answered in 2222222:\n- lock added\n- test added', yes(fixed, 'The first review:\n1. the lock: fixed\n**Red then green:** `tests/lock.test.js`')] }, 'the answer of the lead and the fixed points add no finding, and bold forms are read');
  const TWO = [CHECK, CHECK.replace('two saves at once', 'a date passes')];
  for (const done of ['The finding on 1111111 is fixed.', 'The finding on 1111111 is solved.', 'The lock: closed', 'The lock: done', 'the lock: fixed by 1234567', 'the lock: fixed, the test is red without it', 'The lock FIXED']) {
    passes({ findings: TWO, comments: [no(faulty), `Review: Opus, reviewed head ${faulty}. Verdict: REQUEST CHANGES.\n\n- ${done}\n- Blocking: a date passes`, yes(fixed, SEEN)] }, done);
  }
  refused({ findings: [CHECK], comments: [`Review: Opus, reviewed head ${faulty}. Verdict: REQUEST CHANGES.\n\nBLOCKING a.js one\nBLOCKING b.js two`, yes(fixed, SEEN)] }, /2 blocking finding\(s\) in the review and 1 line/);
  refused({ findings: [] }, /REFUSE #5 findings: .*1 blocking finding\(s\) in the review and 0 line\(s\)/);
  refused({ findings: [CHECK.replace('tests/lock.test.js', 'rules.md')] }, /rules\.md is a document: a rule file is no check/);
  refused({ findings: [CHECK.replace('lock.test', 'old.test')] }, /tests\/old\.test\.js is not a file this PR adds or changes/);
  refused({ comments: [no(faulty), yes(fixed)] }, /no delta review says "Red then green: tests\/lock\.test\.js"/);
  refused({ comments: [yes(faulty, SEEN), no(faulty), yes(fixed)] }, /no delta review says/, 'a confirmation before the request is none');
  put('a.js', 'three\n');
  const later = commit();
  passes({ head: later, comments: [no(faulty), yes(fixed, SEEN), yes(later)] }, 'another file changed after the confirmation');
  put('tests/lock.test.js', 'weaker\n');
  const weaker = commit();
  refused({ head: weaker, comments: [no(faulty), yes(fixed, SEEN), yes(weaker)] }, /tests\/lock\.test\.js changed after the delta review saw it/);
  git('push', '-q', '-f', 'origin', `${fixed}:refs/pull/5/head`);

  const once = ['- [naming] a word misleads -> one-off: only a reader can see that'];
  passes({ findings: once, merged: [{ number: 3, body: '## Findings\n- [race] x -> check: a.js' }] }, 'a one-off of a new kind');
  assert.strictEqual(calls().length, 1);
  assert.deepStrictEqual(JSON.parse(calls()[0]), ['pr', 'list', '-R', 'o/r', '--state', 'merged', '--search', 'Findings in:body', '--limit', '1000', '--json', 'number,body']);
  refused({ findings: once, merged: [{ number: 3, body: '## Findings\n- [naming] x -> one-off: nobody can check words' }] }, /the kind "naming" was seen before \(PR #3\): "one-off" is refused/);
  const old = [{ number: 3, body: '## Findings\n- [naming] x -> one-off: nobody can check words' }];
  passes({ findings: ['- [naming] a count in the body was wrong -> pr-text: nine stood there, now ten'], merged: old }, 'a PR-text finding of a kind seen before');
  refused({ findings: ['- [naming] a count in the body was wrong -> pr-text: fixed'], merged: old }, /pr-text needs what was wrong/);
  passes({ findings: [`${once[0]} (OWNER-OK: 2027-01-01 "land it")`], merged: old }, "the owner's yes lets a one-off of a seen kind through");
  refused({ findings: [`${once[0]} (OWNER-OK: )`], merged: old }, /the kind "naming" was seen before/);
  passes({ findings: once, merged: [{ number: 3, body: '## Findings\n- [naming] a count was wrong -> pr-text: nine stood there' }] }, 'a pr-text line does not count as seen');
  refused({ findings: once, listFails: true }, /could not read the Findings lines of the merged PRs.*rate limit/s);

  refused({ body: 'Review path: S (text)\nReuse: nothing\n\nE1: it works\n', comments: [yes(fixed)] }, /REFUSE #5 proof: E1 in the PR body without an automatic proof/);

  for (const line of ['E1: it works, in `a.js`', 'E1: it works, not tested (`git`)', '**E1:**\nIt works, I looked.']) {
    refused({ body: `Review path: S (text)\nReuse: nothing\n\n${line}\n`, comments: [yes(fixed)] }, /REFUSE #5 proof: E1/, line);
  }
  passes({ body: 'Review path: S (text)\nReuse: nothing\n\n<!--\nE9: <test file>\n-->\nE1: `./gradlew test` passes\nE2: `grep -c two a.js` prints 1\n', comments: [yes(fixed)] }, 'any command is a proof');

  passes({ body: 'Review path: S (text)\nReuse: nothing\n\nE1: `(cd app && npm test)`\nE2: `.\\gradlew.bat test`\n', comments: [yes(fixed)] }, 'a subshell and a Windows path');

  const bad = { findings: [], body:'Review path: S (text)\nReuse: nothing\n\nE1: it works\n' };
  assert.doesNotMatch(passes(bad, 'both keys off', { MERGE_GUARD_FINDINGS: 'off', MERGE_GUARD_PROOF: 'off' }), / (findings|proof): /);
  assert.match(passes(bad, 'both keys warn', { MERGE_GUARD_FINDINGS: 'warn', MERGE_GUARD_PROOF: 'warn' }), /WARN #5 findings: .*\n.*WARN #5 proof: /s);
  fs.writeFileSync(machine, `${settings}TEAM_MERGE_GUARD_FINDINGS="off"\nTEAM_MERGE_GUARD_PROOF="off"\n`);
  passes(bad, 'the machine file');
  fs.writeFileSync(machine, settings);

  put('.claude/team-setup.env', 'TEAM_MERGE_GUARD_FINDINGS="off"\nTEAM_MERGE_GUARD_PROOF="off"\n');
  const own = commit();
  refused({ ...bad, head: own, comments: [no(faulty), yes(own)] }, /REFUSE #5 findings:/, 'a PR cannot switch its own guard off');
  git('checkout', '-q', base);
  put('.claude/team-setup.env', 'TEAM_MERGE_GUARD_FINDINGS="warn"\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base key'); git('push', '-q', 'origin', 'HEAD:refs/heads/staging');
  git('push', '-q', '-f', 'origin', `${fixed}:refs/pull/5/head`);
  const out = refused(bad, /WARN #5 findings:/, 'the project file on the base branch sets the mode of one guard');
  assert.match(out, /REFUSE #5 proof:/);

  world({ findings: [] });
  git('push', '-q', '-f', 'origin', `${base}:refs/heads/staging`);
  const hook = spawnSync(process.execPath, [path.join(__dirname, 'merge-guard.js')], { cwd: repo, env, encoding: 'utf8', input: JSON.stringify({ tool_name: 'Bash', cwd: repo, tool_input: { command: 'gh pr merge 5 --merge' } }) });
  const answer = JSON.parse(hook.stdout).hookSpecificOutput;
  assert.strictEqual(answer.permissionDecision, 'deny');
  assert.match(answer.permissionDecisionReason, /merge-guard: PR #5: blocking findings without their line or proof/);

  world({ merged: [{ number: 3, body: '## Findings\n- [race] x -> check: a.js' }, { number: 4, body: '## Findings\n- [race] y -> check: a.js\n- [auth] z -> one-off: cannot be seen' }] });
  const kinds = spawnSync(process.execPath, [path.join(__dirname, '..', 'gate', 'findings.mjs'), 'kinds', '--repo', 'o/r'], { cwd: repo, env, encoding: 'utf8' });
  assert.strictEqual(kinds.stdout, 'auth  PR #4\nrace  PR #3, #4\n', kinds.stderr);
  console.log('merge-guard findings selftest: ok');
} finally {
  fs.rmSync(w, { recursive: true, force: true });
}
