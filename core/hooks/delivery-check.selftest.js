// Self-check for delivery-check.js: node delivery-check.selftest.js (no network; builds one throwaway git repository).
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseReport } = require('./delivery-check.js');

assert.deepStrictEqual(parseReport('STATUS: DONE\nBRANCH: fix/a-1\nHEAD: abc1234\n\n## Done'), { branch: 'fix/a-1', head: 'abc1234' });
assert.strictEqual(parseReport('STATUS: BLOCKED\nBRANCH: none\nHEAD: none'), null);
assert.strictEqual(parseReport('## Verdict\nAPPROVE - fine.\nHead reviewed: abc1234'), null, 'a review is not a builder report');
assert.strictEqual(parseReport('STATUS: DONE\nBRANCH: fix/a\nHEAD: none'), null);

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-check-'));
try {
  fs.writeFileSync(path.join(d, 'gitconfig'), '[user]\n\tname = t\n\temail = t\n[init]\n\tdefaultBranch = main\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(d, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const repo = path.join(d, 'repo');
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', path.join(d, 'origin.git')], { env });
  execFileSync('git', ['init', '-q', repo], { env });
  git('remote', 'add', 'origin', path.join(d, 'origin.git'));
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git('add', 'a.txt'); git('commit', '-q', '-m', 'one'); git('push', '-q', 'origin', 'main');
  git('worktree', 'add', '-q', '-b', 'fix/a', path.join(d, 'wt'));
  const wt = (...args) => execFileSync('git', args, { cwd: path.join(d, 'wt'), env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  fs.writeFileSync(path.join(d, 'wt', 'a.txt'), 'two\n');
  wt('commit', '-q', '-am', 'two');
  const head = wt('rev-parse', 'HEAD');

  // The hook as Claude Code calls it: the orchestrator's cwd is the main checkout, the report comes as the tool response.
  const run = (report, tool = 'Agent') => {
    const out = execFileSync('node', [path.join(__dirname, 'delivery-check.js')], { env, encoding: 'utf8', input: JSON.stringify({ tool_name: tool, cwd: repo, tool_response: { content: [{ type: 'text', text: report }] } }) });
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  const report = (sha) => `STATUS: DONE\nBRANCH: fix/a\nHEAD: ${sha.slice(0, 9)}\n\n## Done\nx`;

  assert.match(run(report(head)), /fix\/a is not delivered: not pushed \(no origin branch\)/, 'a commit that was never pushed');
  wt('push', '-q', 'origin', 'fix/a');
  assert.strictEqual(run(report(head)), '', 'pushed and clean: silent');
  assert.match(run(report('0123456789')), /report says HEAD 012345678 but the branch is at/, 'the report names another commit');
  fs.writeFileSync(path.join(d, 'wt', 'a.txt'), 'three\n');
  assert.match(run(report(head)), /1 modified tracked file\(s\) not committed/, 'an uncommitted edit in the worktree');
  wt('commit', '-q', '-am', 'three');
  assert.match(run(report(wt('rev-parse', 'HEAD'))), /not pushed \(origin is at/, 'a second commit that was not pushed');
  assert.match(run('STATUS: DONE\nBRANCH: nope\nHEAD: abc1234'), /no local branch nope/);
  assert.strictEqual(run('## Answer\nno header here'), '', 'a report without the header: silent');
  assert.strictEqual(run(report(head), 'Bash'), '', 'another tool: silent');
} finally {
  fs.rmSync(d, { recursive: true, force: true });
}
console.log('delivery-check selftest: ok');
