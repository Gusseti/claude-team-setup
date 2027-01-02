const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

if (spawnSync('cargo', ['nextest', '--version']).status !== 0) {
  console.log('cargo-test: no cargo-nextest here, so nothing ran');
  process.exit(0);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
const fwd = (...p) => path.join(dir, ...p).replace(/\\/g, '/');
const write = (name, text) => { fs.mkdirSync(path.dirname(fwd(name)), { recursive: true }); fs.writeFileSync(fwd(name), text); };
const gate = __dirname.replace(/\\/g, '/');

const env = { ...process.env, GIT_CONFIG_GLOBAL: fwd('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(env)) if (/^(TEAM_|TD_|JT_|SLIPWAY_|VITEST_|NEXTEST_)|^(GATE_EXCL_HELD|FREEZE_OK|CARGO_BUILD_JOBS|RUST_TEST_THREADS|CARGO_TARGET_DIR)$/.test(k)) delete env[k];
Object.assign(env, { TEAM_SETUP_ENV: fwd('none.env'), TMPDIR: fwd('tmp'), TEMP: fwd('tmp'), TMP: fwd('tmp'), TESTDECK_PORT: '0', FREEZE_FILE: fwd('none.txt'), TEAM_HEAVY_MIN_FREE_GB: '0' });

function withoutNextest() {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const real = spawnSync('rustup', ['which', 'cargo'], { encoding: 'utf8' });
  const own = real.status === 0 ? [path.dirname(real.stdout.trim())] : [];
  const rest = env[key].split(path.delimiter).filter((d) => !['cargo-nextest', 'cargo-nextest.exe'].some((n) => fs.existsSync(path.join(d, n))));
  return { [key]: [...own, ...rest].join(path.delimiter), CARGO_HOME: fwd('cargohome') };
}

async function fakeSlipway(workers) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url === '/health') return res.end('{"app":"testdeck"}');
      res.end(req.url === '/acquire' ? `{"status":"granted","ticket":1,"workers":${workers}}` : '{}');
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  server.unref();
  return { TESTDECK_PORT: String(server.address().port) };
}

const check = (r, rc, said, what) => {
  assert.strictEqual(r.rc, rc, `${what}: exit ${r.rc}, not ${rc}\n${r.out}`);
  for (const s of [said].flat()) assert.match(r.out, s, `${what}\n${r.out}`);
};
const failed = (out) => [...new Set([...out.matchAll(/^FAIL .*$|^SUITE FAIL .*$|^Tests: .*$/gm)].map((m) => m[0].replace(/ \(\d+\) panicked/, ' panicked')))].sort();

const LIB = `/// \`\`\`
/// assert_eq!(a::two(), 2);
/// \`\`\`
pub fn two() -> u32 { 2 }

pub fn probe(me: &str) {
    let Ok(dir) = std::env::var("PROBE_DIR") else { return };
    let dir = std::path::PathBuf::from(dir);
    let mine = dir.join(format!("run-{me}"));
    std::fs::write(&mine, "").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(900));
    let now = std::fs::read_dir(&dir).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with("run-")).count();
    use std::io::Write;
    std::fs::OpenOptions::new().create(true).append(true).open(dir.join("seen")).unwrap().write_all(format!("{now}\\n").as_bytes()).unwrap();
    std::fs::remove_file(mine).unwrap();
}

#[cfg(test)]
mod tests {
    #[test]
    fn unit_two() { super::probe("unit"); assert_eq!(super::two(), 2); }
}
`;
const program = (name) => `#[test]\nfn ${name}() { a::probe("${name}"); }\n`;
const manifest = (name, more = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${more}`;

function workspace(name) {
  const ws = (file) => `${name}/ws/${file}`;
  const cwd = fwd(name, 'ws');
  write(ws('.gitignore'), 'target\n');
  write(ws('Cargo.toml'), '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n');
  write(ws('crates/a/Cargo.toml'), manifest('a'));
  write(ws('crates/a/build.rs'), 'fn main() {\n    println!("cargo:rerun-if-changed=always");\n    if let Ok(dir) = std::env::var("PROBE_DIR") {\n        std::fs::write(format!("{dir}/jobs"), std::env::var("NUM_JOBS").unwrap()).unwrap();\n    }\n}\n');
  write(ws('crates/a/src/lib.rs'), LIB);
  for (const test of ['one', 'two', 'three']) write(ws(`crates/a/tests/${test}.rs`), program(test));
  write(ws('crates/a/tests/red.rs'), '#[test]\nfn planted() {\n    if std::env::var("RED").is_ok() { assert_eq!(a::two(), 3, "two is not three"); }\n}\n');
  write(ws('crates/b/Cargo.toml'), manifest('b'));
  write(ws('crates/b/src/main.rs'), 'fn main() {}\n#[test]\nfn in_a_bin() {}\n');
  execFileSync('cargo', ['generate-lockfile', '--quiet'], { cwd, env });
  for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'first']]) execFileSync('git', a, { cwd, env });

  const run = (file, args, more = {}) => new Promise((done) => {
    let out = '';
    const p = spawn(file.endsWith('.mjs') ? process.execPath : 'bash', [`${gate}/${file}`, ...args], { cwd, windowsHide: true, env: { ...env, ...more } });
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (rc) => done({ rc, out }));
  });
  const typed = async (command, more = {}) => {
    const probe = fwd(name, 'probe');
    fs.rmSync(probe, { recursive: true, force: true });
    fs.mkdirSync(probe);
    const r = await run('heavy.sh', Array.isArray(command) ? command : ['bash', '-c', command], { PROBE_DIR: probe, ...more });
    const read = (file) => { try { return fs.readFileSync(`${probe}/${file}`, 'utf8').trim().split('\n').map(Number); } catch { return []; } };
    return { ...r, peak: Math.max(0, ...read('seen')), ran: read('seen').length, jobs: read('jobs')[0] };
  };
  return { run, typed, write: (file, text) => write(ws(file), text), remove: (file) => fs.rmSync(fwd(name, 'ws', file), { recursive: true }), file: (file) => fwd(name, file) };
}

const HAND = 'cargo test -p a --release --no-fail-fast --test one --test two --test three';
const ALL = 'cargo test -p a -p b --no-fail-fast';

async function sideBySide(ws, app, none) {
  let r = await ws.typed(HAND.split(' '), app);
  check(r, 0, /^nextest: cargo nextest run -p a --release --test one --test two --test three --no-fail-fast .*--test-threads 3$/m, 'the typed command');
  assert.deepStrictEqual([r.peak, r.ran, r.jobs], [3, 3, 3], `side by side\n${r.out}`);
  r = await ws.typed(HAND, { ...app, ...none });
  check(r, 0, /test result: ok/, 'without nextest');
  assert.deepStrictEqual([r.peak, r.ran, r.jobs, /nextest/.test(r.out)], [1, 3, 3, false], `without nextest, one program after the other\n${r.out}`);
}

async function grant(ws, app, two) {
  let r = await ws.typed('cargo test -p a --no-fail-fast -j 64 -- --test-threads=64', { ...two, CARGO_BUILD_JOBS: '64', RUST_TEST_THREADS: '64', NEXTEST_TEST_THREADS: '64' });
  check(r, 0, /--test-threads 2 /, 'more asked than granted');
  assert.deepStrictEqual([r.peak, r.ran, r.jobs], [2, 4, 2], `held to the grant\n${r.out}`);
  r = await ws.typed('cargo test -p a -j1 --test one --test two --test three -- --test-threads 2', app);
  assert.deepStrictEqual([r.rc, r.peak, r.jobs], [0, 2, 1], `the caller's smaller numbers stay\n${r.out}`);
  ws.write('.config/nextest.toml', '[profile.default]\ntest-threads = 2\n');
  r = await ws.typed(HAND, app);
  assert.deepStrictEqual([r.rc, r.peak], [0, 2], `the project's smaller number stays\n${r.out}`);

  ws.write('.config/nextest.toml', '[test-groups]\nshared = { max-threads = 1 }\n\n[[profile.default.overrides]]\nfilter = \'binary(one) | binary(two) | binary(three)\'\ntest-group = \'shared\'\n');
  r = await ws.typed(HAND, app);
  assert.deepStrictEqual([r.rc, r.peak, r.ran], [0, 1, 3], `a test group\n${r.out}`);
  ws.remove('.config');
}

async function verdict(ws, app) {
  let r = await ws.typed(ALL, app);
  check(r, 0, [/6 tests run: 6 passed/, /Doc-tests a[\s\S]*1 passed/], 'all green, and the doc test ran');
  r = await ws.typed(ALL, { ...app, RED: '1' });
  check(r, 101, [/FAIL .*a::red planted/, /two is not three/, /6 tests run: 5 passed, 1 failed/, /Doc-tests a/], 'one red');
  r = await ws.typed('cargo test -p a', { ...app, RED: '1' });
  assert.ok(r.rc === 101 && !/Doc-tests/.test(r.out), `without --no-fail-fast a red run stops before the doc tests, as cargo test does\n${r.out}`);
  r = await ws.typed('cargo test -p b', app);
  check(r, 0, /1 tests? run: 1 passed/, 'a package without a library');
  assert.doesNotMatch(r.out, /Doc-tests|no library targets/);
  r = await ws.typed('cargo test -p a --no-fail-fast unit_two -- --exact', app);
  check(r, 0, /0 tests run/, 'an exact name that matches nothing passes, as under cargo test');
  r = await ws.typed('cargo test -p a tests::unit_two -- --exact', app);
  assert.deepStrictEqual([r.rc, r.ran], [0, 1], `one test by its whole name\n${r.out}`);
  ws.write('crates/a/src/lib.rs', LIB.replace('assert_eq!(a::two(), 2);', 'assert_eq!(a::two(), 9);'));
  check(await ws.typed(ALL, app), 101, [/6 tests run: 6 passed/, /src.lib\.rs - two \(line 1\)/], 'a red doc test');
  ws.write('crates/a/src/lib.rs', LIB.replace('{ 2 }', '{ "no" }'));
  r = await ws.typed(ALL, app);
  check(r, 101, /mismatched types/, 'does not compile');
  ws.write('crates/a/src/lib.rs', LIB);
}

async function asCargo(ws, app) {
  let r = await ws.typed('cargo test -p a --test one -- --nocapture', app);
  check(r, 0, [/nextest: not used, it does not take --nocapture/, /test result: ok/], '--nocapture');
  r = await ws.typed('cargo test -p a --test one -- --test-threads=1', app);
  check(r, 0, [/nextest: not used, one test thread was asked for/, /test result: ok/], 'one thread');
  ws.write('crates/b/Cargo.toml', manifest('b', '\n[[test]]\nname = "own"\nharness = false\n'));
  ws.write('crates/b/tests/own.rs', 'fn main() { assert!(std::env::var("RED").is_err(), "its own harness ran"); }\n');
  check(await ws.typed('cargo test -p b', { ...app, RED: '1' }), 101, [/nextest: not used, a target has its own harness/, /its own harness ran/], 'harness = false');
  ws.write('crates/b/Cargo.toml', manifest('b'));
  ws.write('crates/b/Cargo.toml', manifest('b', '\n[[test]]\nname = "own"\n"harness" = false\n'));
  ws.write('crates/b/tests/own.rs', 'fn main() { assert!(!std::env::args().any(|a| a == "--list"), "it cannot list its tests"); println!("ran without a list"); }\n');
  check(await ws.typed('cargo test -p b', app), 0, [/nextest: it could not run these tests \(exit 104\)/, /ran without a list/], 'tests nextest cannot list');
  ws.write('crates/b/Cargo.toml', manifest('b'));
  ws.remove('crates/b/tests');
}

async function slipwayRun(ws, app, none) {
  ws.write('crates/a/src/lib.rs', LIB.replace('assert_eq!(a::two(), 2);', 'assert_eq!(a::two(), 9);'));
  const slipway = await ws.run('slipway-test.sh', ['--all'], { ...app, RED: '1' });
  check(slipway, 101, [/FAIL crates\/a\/tests\/red\.rs > planted: .*two is not three/, /FAIL doc tests of a > \S*src.lib\.rs - two \(line 1\): /, /Tests: +2 failed, 5 passed, 7 total/], 'slipway test');
  const log = /full log (\S+run\.log)/.exec(slipway.out)[1];
  assert.match(fs.readFileSync(log, 'utf8'), /^nextest: cargo nextest run --workspace /m);
  check(await ws.run('slipway-why.mjs', []), 1, [/crates\/a\/tests\/red\.rs > planted/, /got: .*two is not three/, /at crates\/a\/tests\/red\.rs:3 /], 'slipway why');
  const plain = await ws.run('slipway-test.sh', ['--all'], { ...app, ...none, RED: '1' });
  assert.strictEqual(plain.rc, slipway.rc);
  assert.deepStrictEqual(failed(slipway.out), failed(plain.out), `the same verdict\n${slipway.out}\n${plain.out}`);

  ws.write('crates/a/src/lib.rs', LIB);
  const saved = ws.file('saved.log');
  fs.writeFileSync(saved, (await ws.typed(ALL, { ...app, RED: '1' })).out);
  check(await ws.run('slipway-why.mjs', [saved]), 1, [/a::red planted/, /panicked at crates.a.tests.red\.rs:3/, /two is not three/], 'why on a saved output');
}

// A workspace whose root is itself a package without a library: cargo takes its default-members there.
async function rootPackage(ws, app) {
  ws.write('Cargo.toml', manifest('app', '\n[workspace]\nmembers = ["crates/*"]\ndefault-members = [".", "crates/a"]\nresolver = "2"\n'));
  ws.write('src/main.rs', 'fn main() {}\n#[test]\nfn in_app() {}\n#[test]\n#[ignore]\nfn later() {}\n');
  ws.write('crates/a/src/lib.rs', LIB.replace('assert_eq!(a::two(), 2);', 'assert_eq!(a::two(), 9);'));
  check(await ws.typed('cargo test --no-fail-fast', app), 101, [/6 tests run: 6 passed/, /src.lib\.rs - two \(line 1\)/], 'the doc test of a default member');
  for (const left of ["--workspace --exclude '?'", "-p 'ap*'"]) {
    const r = await ws.typed(`cargo test ${left} --no-fail-fast`, app);
    check(r, 0, /1 tests? run: 1 passed/, `a pattern that leaves no library: ${left}`);
    assert.doesNotMatch(r.out, /Doc-tests|no library targets/);
  }
  check(await ws.typed('cargo test -p app 2>&1 | grep "test result"', app), 0, /^test result: ok\. 1 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out;/m, 'an ignored test');
  check(await ws.typed('cargo test -p app in_app 2>&1 | grep "test result"', app), 0, /^test result: ok\. 1 passed; 0 failed; 0 ignored; 0 measured; 1 filtered out;/m, 'a name filter');
}

// Agents filter for the `test result:` line, and the pipe's exit code is the filter's.
async function filtered(ws, app) {
  const programs = 'cargo test -p a --no-fail-fast --test one --test two --test three';
  for (const command of [programs, `${programs} -q`]) {
    check(await ws.typed(`${command} 2>&1 | grep 'test result: ok'`, app), 0, /^test result: ok\. 3 passed; 0 failed; 0 ignored; /m, command);
  }
  check(await ws.typed(`${programs} | grep 'test result: ok'`, app), 0, /^test result: ok\. 3 passed;/m, 'on stdout, as cargo prints it');
  check(await ws.typed("cargo test -p a --no-fail-fast --test one --test red 2>&1 | grep 'test result'", { ...app, RED: '1' }), 0, /^test result: FAILED\. 1 passed; 1 failed; /m, 'a red run');

  const { default: runner } = await import(pathToFileURL(`${gate}/runner-cargo.mjs`).href);
  const log = ['     Running tests/one.rs (target/debug/deps/one-0123456789abcdef.exe)', '     Summary [   0.500s] 3 tests run: 3 passed, 0 skipped', 'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.500s'];
  assert.strictEqual(runner.read({ top: dir, cwd: dir, targets: [] }, log.join('\n')).passed, 3, 'the total line is not counted a second time');
}

async function typedNextest(ws, two) {
  const run = 'cargo nextest run -p a --no-fail-fast';
  const peak = async (command, more, most, jobs = 2) => {
    const r = await ws.typed(command, { ...two, ...more });
    assert.deepStrictEqual([r.rc, r.peak, r.ran, r.jobs], [0, most, 4, jobs], `${command} ${JSON.stringify(more)}\n${r.out}`);
  };
  await peak(run, {}, 2);
  await peak(`${run} -j 64 --build-jobs=64`, {}, 2);
  await peak(`${run} --test-threads=num-cpus`, { NEXTEST_TEST_THREADS: '64' }, 2);
  await peak(`${run} -j1 --build-jobs 1`, {}, 1, 1);
  await peak(run, { NEXTEST_TEST_THREADS: '1' }, 1);
  ws.write('.config/nextest.toml', '[profile.solo]\ntest-threads = 1\n');
  await peak(`${run} -P solo`, {}, 1);
  await peak(run, {}, 2);
  ws.write('.config/nextest.toml', '[profile.default]\ntest-threads = 1\n');
  await peak(run, { NEXTEST_TEST_THREADS: '64' }, 1);
  ws.remove('.config');
}

(async () => { try {
  fs.mkdirSync(fwd('tmp'));
  write('gitconfig', '[user]\n name = t\n email = t@t\n[core]\n autocrlf = false\n');
  const [app, two, none] = [await fakeSlipway(3), await fakeSlipway(2), withoutNextest()];
  await Promise.all([
    sideBySide(workspace('side'), app, none),
    grant(workspace('grant'), app, two),
    verdict(workspace('verdict'), app),
    asCargo(workspace('plain'), app),
    slipwayRun(workspace('slipway'), app, none),
    rootPackage(workspace('root'), app),
    filtered(workspace('filtered'), app),
    typedNextest(workspace('nextest'), two),
  ]);
  console.log('cargo-test: ok');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
} })();
