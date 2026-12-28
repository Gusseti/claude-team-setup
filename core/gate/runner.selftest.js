// `slipway test` where there is no jest config (runner.mjs): TEAM_TEST_CMD, the message when nothing is known, the queue
// and `slipway why` on such a run. Throwaway repositories and a queue of its own in a private temp folder, without the
// Slipway app; no network.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slipway-runner-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };
const gate = __dirname.replace(/\\/g, '/');

const env = { ...process.env, GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(env)) if (/^(TEAM_|TD_|JT_)|^(GATE_EXCL_HELD|FREEZE_OK)$/.test(k)) delete env[k];
Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TMPDIR: fwd('tmp'), TEMP: fwd('tmp'), TMP: fwd('tmp'), TESTDECK_PORT: '0', FREEZE_FILE: fwd('none.txt') });

const sh = (file, cwd, more, args) => new Promise((done) => {
  let out = '';
  const p = spawn(file.endsWith('.mjs') ? process.execPath : 'bash', [file.startsWith('../') ? fwd(file.slice(3)) : `${gate}/${file}`, ...args], { cwd: fwd(cwd), windowsHide: true, env: { ...env, ...more } });
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (rc) => done({ rc, out }));
});
const test = (cwd, more, ...args) => sh('slipway-test.sh', cwd, more, args);
const why = (cwd, ...args) => sh('slipway-why.mjs', cwd, {}, args);
const check = (r, rc, says, what) => { assert.strictEqual(r.rc, rc, `${what}: ${r.out}`); for (const s of [].concat(says)) assert.match(r.out, s, `${what}: ${r.out}`); };

function repo(name, files) {
  write(`${name}/README.md`, 'x\n');
  for (const [file, text] of Object.entries(files)) write(`${name}/${file}`, text);
  const git = (...a) => execFileSync('git', a, { cwd: fwd(name), env });
  git('init', '-q', '-b', 'staging'); git('add', '-A'); git('commit', '-q', '-m', 'base');
}

(async () => { try {
  fs.mkdirSync(fwd('tmp'));
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');

  // Nothing is known here: the message says what to write, and where.
  repo('none', {});
  check(await test('none', {}), 2, [/no jest\.config file and no TEAM_TEST_CMD/, /TEAM_TEST_CMD="<command>"/, /none\/\.claude\/team-setup\.env/], 'no tool');

  // The project's own command: its exit code decides, its words and files go behind it, from the top of the worktree.
  repo('own', {
    '.claude/team-setup.env': 'TEAM_TEST_CMD="bash run.sh --fast"\n',
    'run.sh': 'printf "<%s>" "${PWD##*/}" "$@" "workers=$SLIPWAY_WORKERS"; echo; [ -z "${F_RED:-}" ] || { echo "planted: 2 is not 3"; exit 5; }\n',
    'sub/a.spec': '1\n',
  });
  check(await test('own', {}), 0, [/<own><--fast><workers=\d+>/, /runs as it is written, for everything/, /slipway: pass, full log .*run\.log/], 'green');
  check(await test('own/sub', {}, '-k', 'two words', 'a.spec'), 0, /<own><--fast><-k><two words><sub\/a\.spec><workers=\d+>/, 'named');
  check(await why('own'), 1, /no red test run of this worktree is on record/, 'a green run is no red run');

  const red = await test('own', { F_RED: '1' });
  check(red, 5, [/planted: 2 is not 3/, /slipway: exit 5, full log .*run\.log .*slipway why/], 'red');
  const told = [/command run, exit 5, the end of .*run\.log:/, /planted: 2 is not 3/, /RESULT: red \(exit 5\)/];
  check(await why('own/sub'), 1, told, 'why, the latest red run');
  write('red-output.txt', red.out);
  check(await why('none', fwd('red-output.txt')), 1, told, 'why, from the saved output of the run');

  // Words arrive as typed: a Git Bash that Node starts would expand or cut these.
  repo('words', { '.claude/team-setup.env': 'TEAM_TEST_CMD="bash run.sh"\n', 'run.sh': 'printf "<%s>" "$@"; echo\n', 't/a.spec': '1\n' });
  const typed = ['-t', "user's", "cart's", 't/**/*.spec', 'x[1].txt', 'a{b,c}', 'C:\\a b', 'say "hi"', '$HOME', 'two\nlines'];
  // Typed in a shell, as an agent does: the words do not pass from Node to the first bash, which would change them.
  write('typed.sh', `exec bash "${gate}/slipway-test.sh" ${typed.map((w) => `'${w.replace(/'/g, "'\\''")}'`).join(' ')}\n`);
  const got = await sh('../typed.sh', 'words', {}, []);
  assert.ok(got.out.includes(typed.map((w) => `<${w}>`).join('')), `words as typed: ${got.out}`);
  write('words.txt', got.out);
  check(await why('words', fwd('words.txt')), 0, /nothing here is red/, 'a word with a newline');

  // What else a saved output holds is shown, and is red also beside a green run.
  const fine = await test('own', {});
  write('mixed.txt', `${fine.out}src/a.ts(3,5): error TS2322: planted type error\n`);
  check(await why('own', fwd('mixed.txt')), 1, [/holds more than those runs/, /error TS2322: planted type error/], 'an error behind a green run');
  write('clean.txt', fine.out);
  check(await why('own', fwd('clean.txt')), 0, /nothing here is red/, 'a saved green run');
  // Also when the second one only waits or was cancelled, and when `tail` cut the start of the first.
  const starts = 'slipway: run jt-1-2 starts\nqueue: waiting for a free test slot (JT_SLOTS=1)\n';
  for (const [name, text] of [['waits', fine.out + starts], ['cancelled', `${fine.out}${starts}slipway: request cancelled in the Slipway queue\n`],
    ['cut', fine.out.trimEnd().split('\n').slice(-2).join('\n') + `\n${starts}`]]) {
    write(`${name}.txt`, text);
    check(await why('own', fwd(`${name}.txt`)), 1, /a run with no end line/, `a second run that ${name}`);
  }

  // A saved --full run: an indented first line, colour codes and no last newline are all its own.
  repo('full', { '.claude/team-setup.env': 'TEAM_TEST_CMD="bash run.sh"\n', 'run.sh': "printf ' RUN  v1\\n\\033[32mok 1\\033[0m\\n2\\n3\\n4\\n5\\n6\\n6 passed'\n" });
  const whole = await test('full', {}, '--full');
  check(whole, 0, [/ok 1/, /^slipway: pass, full log /m], 'full');
  write('full.txt', whole.out);
  check(await why('full', fwd('full.txt')), 0, /nothing here is red/, 'a saved --full run');

  // One queue for every project, and the second run waits for the first.
  write('mark.sh', 'echo "in" >> "$F_MARKS"; sleep 3; echo "out" >> "$F_MARKS"\n');
  repo('one', { '.claude/team-setup.env': `TEAM_TEST_CMD="bash ${fwd('mark.sh')}"\n` });
  repo('two', { '.claude/team-setup.env': `TEAM_TEST_CMD="bash ${fwd('mark.sh')}"\n` });
  const both = await Promise.all(['one', 'two'].map((name) => test(name, { JT_SLOTS: '1', F_MARKS: fwd('marks') })));
  for (const r of both) check(r, 0, /slipway: pass/, 'both ran');
  assert.strictEqual(fs.readFileSync(fwd('marks'), 'utf8'), 'in\nout\nin\nout\n', 'the runs overlap');
  assert.match(both.map((r) => r.out).join(), /queue: waiting for a free test slot/);
  console.log('runner: ok');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left in the temp folder */ }
} })();
