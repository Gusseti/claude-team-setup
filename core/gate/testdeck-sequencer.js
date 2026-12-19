// testdeck-sequencer.js: jest testSequencer that jt.sh passes (Testdeck failed-first, docs/PLAN.md). It runs the
// suites listed in $TESTDECK_FIRST_FILE (one absolute path per line: the suites that failed last time for the same
// requester and cwd) first and keeps the default order otherwise. It only sorts: which suites run, and shard(), stay
// those of the project's own @jest/test-sequencer. It also prints how many suites the run has, for Testdeck's progress
// bar: jest's default reporter prints no total before the end. The longest suites run first, also in a new worktree:
// jest knows the durations of its own cache folder only, so there the longest suite often started last and one worker
// held the whole run. The durations of every run go to one file in the temp folder.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const mod = require(require.resolve('@jest/test-sequencer', { paths: [process.cwd()] }));
const Base = mod.default || mod;

const norm = p => String(p).replace(/\\/g, '/').toLowerCase();
let first = new Set();
try {
  first = new Set(fs.readFileSync(process.env.TESTDECK_FIRST_FILE || '', 'utf8').split(/\r?\n/).filter(Boolean).map(norm));
} catch (e) {
  // No list: the default order.
}

// Suite (folder jest runs in + path below it, the same in every worktree) -> ms.
const TIMES = path.join(os.tmpdir(), 'testdeck-durations.json');
const key = p => norm(path.join(path.basename(process.cwd()), path.relative(process.cwd(), p)));
const readTimes = () => {
  try {
    return JSON.parse(fs.readFileSync(TIMES, 'utf8'));
  } catch (e) {
    return {};
  }
};
// Stable: a suite without a time counts as an average one.
const longestFirst = tests => {
  const times = readTimes();
  const known = tests.map(t => times[key(t.path)]).filter(Boolean);
  if (!known.length) return tests;
  const average = known.reduce((a, b) => a + b, 0) / known.length;
  const ms = new Map(tests.map(t => [t, times[key(t.path)] || average]));
  return [...tests].sort((a, b) => ms.get(b) - ms.get(a));
};

const failedFirst = tests => {
  if (!first.size) return tests;
  const hit = t => first.has(norm(t.path));
  return [...tests.filter(hit), ...tests.filter(t => !hit(t))];
};

class TestdeckSequencer extends Base {
  sort(tests) {
    process.stderr.write(`testdeck: suites ${tests.length}
`);
    const sorted = super.sort(tests);
    const order = list => failedFirst(longestFirst(list));
    return sorted && typeof sorted.then === 'function' ? sorted.then(order) : order(sorted);
  }

  cacheResults(tests, results) {
    super.cacheResults(tests, results);
    try {
      const times = readTimes();
      for (const r of results.testResults) if (!r.skipped && r.perfStats && r.perfStats.runtime) times[key(r.testFilePath)] = r.perfStats.runtime;
      // Two runs that end together: one of them may be lost, the file is never half written.
      fs.writeFileSync(`${TIMES}.${process.pid}`, JSON.stringify(times));
      fs.renameSync(`${TIMES}.${process.pid}`, TIMES);
    } catch (e) {
      // Only the order of the next run depends on it.
    }
  }
}

module.exports = TestdeckSequencer;
