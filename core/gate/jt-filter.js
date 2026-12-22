// jt-filter.js: the jest --filter module behind `jt.sh --files-from <file>` (learn R109).
// The list (JT_FILES_FROM) holds one test file per line, relative to the directory jest runs in or absolute; empty lines
// and lines that start with # are skipped. Jest calls the filter once per project with that project's test paths, so a
// listed file that no project has cannot be reported here: jt.sh asks afterwards with
//   node jt-filter.js --not-run <jest json result>
// which prints the listed files that did not run and exits 1 when there is one.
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
    console.log(`jt: ${missing.length} of ${all.length} listed test files did not run (no such file, or not a test of this config): ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', ...' : ''}`);
    process.exit(1);
  }
}
