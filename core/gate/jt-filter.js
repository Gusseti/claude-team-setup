// jt-filter.js: the jest --filter module behind `jt.sh --files-from <file>` (learn R109).
// The list (JT_FILES_FROM) holds one test file per line, relative to the directory jest runs in or absolute; empty lines
// and lines that start with # are skipped. Jest calls the filter once per project with that project's test paths, so a
// listed file that no project has cannot be reported here: jt.sh asks afterwards with
//   node jt-filter.js --not-run <jest json result>
// which prints the listed files that did not run and exits 1 when there is one.
//   node jt-filter.js --left-out <list> [<jest options>]     (from the folder with the jest config; no test runs)
// prints the files of a list that jest would leave out: no such file, or one the jest config ignores, which some do unless an
// environment variable is set. It asks jest itself (--listTests) with the projects jt.sh would pick. Exit 2: jest did not answer.
// With JT_PROVEN_KEY it also leaves out the files that passed on the same content (jt-proven.js) and writes them to JT_PROVEN_OUT, one
// "proven\t<file>" or "control\t<file>" per line; without JT_FILES_FROM every other file runs.
const fs = require('fs');

const proven = require('./jt-proven');
const { norm } = proven;
const listed = () => [...new Set(fs.readFileSync(process.env.JT_FILES_FROM, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')))];
// Jest 30 takes the kept paths as strings, older versions as { test } objects.
const major = () => { try { return parseInt(require(require.resolve('jest/package.json', { paths: [process.cwd()] })).version, 10); } catch { return 30; } };

module.exports = async (testPaths) => {
  const want = process.env.JT_FILES_FROM && new Set(listed().map(norm));
  let kept = want ? testPaths.filter((p) => want.has(norm(p))) : testPaths;
  if (process.env.JT_PROVEN_KEY) {
    const split = proven.select(kept, process.env.JT_PROVEN_KEY);
    kept = split.run;
    fs.appendFileSync(process.env.JT_PROVEN_OUT, [...split.proven.map((f) => `proven\t${f}\n`), ...split.controls.map((f) => `control\t${f}\n`)].join(''));
  }
  return { filtered: major() >= 30 ? kept : kept.map((test) => ({ test })) };
};

if (require.main === module && process.argv[2] === '--not-run') {
  const ran = new Set((JSON.parse(fs.readFileSync(process.argv[3], 'utf8')).testResults || []).map((t) => norm(t.name)));
  const left = process.env.JT_PROVEN_OUT && fs.existsSync(process.env.JT_PROVEN_OUT) ? fs.readFileSync(process.env.JT_PROVEN_OUT, 'utf8') : '';
  for (const l of left.split('\n')) if (l.startsWith('proven\t')) ran.add(norm(l.slice(7)));
  const all = listed();
  const missing = all.filter((l) => !ran.has(norm(l)));
  if (missing.length) {
    console.log(`jt: ${missing.length} of ${all.length} listed test files did not run (no such file, or the jest config leaves it out, which can depend on an environment variable): ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', ...' : ''}`);
    process.exit(1);
  }
}

if (require.main === module && process.argv[2] === '--left-out') {
  const path = require('path');
  const { spawnSync } = require('child_process');
  const [list, ...options] = process.argv.slice(3);
  process.env.JT_FILES_FROM = path.resolve(list);
  delete process.env.JT_PROVEN_KEY;
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'jt-left-out-'));
  try {
    // A file that is not there may have no project, and then none would be picked for the others.
    const all = listed(), there = path.join(tmp, 'there.txt');
    fs.writeFileSync(there, all.filter((l) => fs.existsSync(l)).join('\n'));
    const picked = spawnSync(process.execPath, [path.join(__dirname, 'jt-projects.js'), there], { encoding: 'utf8' }).stdout.trim();
    const jest = path.join(path.dirname(require.resolve('jest/package.json', { paths: [process.cwd()] })), 'bin', 'jest.js');
    const r = spawnSync(process.execPath, [jest, '--listTests', `--filter=${__filename}`, ...options, ...(picked ? ['--selectProjects', ...picked.split(' ')] : [])], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(r.stderr || r.error || `jest --listTests ended with ${r.status}`);
    const runs = new Set(r.stdout.split(/\r?\n/).filter(Boolean).map((l) => norm(l.trim())));
    for (const l of all) if (!runs.has(norm(l))) console.log(l);
  } catch (e) { console.error(`jt: could not ask jest which files it runs: ${e.message}`); process.exitCode = 2; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
