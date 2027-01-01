const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

exports.run = (name, base, scenario) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
  const write = (file, text) => { fs.mkdirSync(path.dirname(fwd('repo', file)), { recursive: true }); fs.writeFileSync(fwd('repo', file), text); };
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('TEAM_') || k.startsWith('GIT_')) delete env[k];
  Object.assign(env, { GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1', TESTDECK_PORT: '0' });
  Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TEAM_GH_REPO: 'o/r', TEAM_INTEGRATION_BRANCH: 'main' });
  const git = (...a) => execFileSync('git', a, { cwd: fwd('repo'), encoding: 'utf8', env }).trim();
  const commit = (files) => {
    for (const [file, text] of Object.entries(files)) {
      if (text === null) fs.rmSync(fwd('repo', file)); else write(file, text);
    }
    git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'c');
  };
  try {
    fs.mkdirSync(fwd('repo'), { recursive: true });
    fs.writeFileSync(fwd('gitconfig'), '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');
    git('init', '-q', '-b', 'main');
    commit({ 'README.md': 'x\n', ...base });
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const pr = (files) => { git('checkout', '-q', '-B', 'pr', 'origin/main'); commit(files); };
    const guard = ({ body, more = {} } = {}) => {
      if (body !== undefined) fs.writeFileSync(fwd('body.md'), body);
      const args = [path.join(__dirname, 'diff-guard.mjs'), ...(body === undefined ? [] : ['--body-file', fwd('body.md')])];
      const r = spawnSync('node', args, { cwd: fwd('repo'), encoding: 'utf8', env: { ...env, ...more } });
      return { rc: r.status, out: r.stdout + r.stderr };
    };
    const red = (lines, options) => {
      const r = guard(options);
      assert.strictEqual(r.rc, 1, r.out);
      for (const line of lines) assert.match(r.out, line);
      return r.out;
    };
    const green = (options) => {
      const r = guard(options);
      assert.strictEqual(r.rc, 0, r.out);
      return r.out;
    };
    scenario({ pr, guard, red, green, git, commit, write, fwd, env, dir });
    console.log(`${name}: PASS`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
};
