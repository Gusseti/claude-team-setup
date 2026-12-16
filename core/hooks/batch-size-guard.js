// PreToolUse hook for the T3 tool t3_thread_launch (owner 2026-12-16): a batch thread carries 2 to 3 related issues, and
// small leftovers get no thread of their own. Measured 2 to 16 December: 199 of 320 batches held one issue at 5.80 USD per
// issue against 3.39 USD in a pair, and 43 batches of parked nits cost 354 USD. The rule text alone did not hold.
// Refused:
//   - a thread titled "Sweep S<n>: ...";
//   - a thread titled "Batch B<n> ..." that names exactly one issue, unless its message has a line "ALONE: <reason>".
// Reasons that count are in the master-dispatch skill (step 4): an urgent bug, a migration, over the file cap, or no
// related issue is ready. Every other launch passes. Exit code 2 blocks the call and shows stderr to the caller.
'use strict';

/** The reason to refuse a launch with this title and message, or ''. */
function judgeLaunch(title, message) {
  const t = String(title || '').trim();
  if (/^sweep\s+s?\d+/i.test(t)) {
    return 'sweep threads are retired: a small leftover is fixed when a batch touches its file (master-dispatch skill, "Thread or inline").';
  }
  if (!/^batch\s+b?\d+/i.test(t)) return '';
  const issues = new Set(t.match(/#\d+/g) || []);
  if (issues.size !== 1 || /(^|\n)[ \t>*_-]*ALONE:\s*\S/.test(String(message || ''))) return '';
  return `this batch holds one issue (${[...issues][0]}). Add one or two ready issues of the same area, or put a line "ALONE: <reason>" in the message (an urgent bug, a migration, over the file cap, or no related issue is ready; master-dispatch skill, step 4).`;
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    let input;
    try { input = JSON.parse(raw); } catch { process.exit(0); }
    const ti = (input && input.tool_input) || {};
    const why = judgeLaunch(ti.title, ti.message);
    if (!why) process.exit(0);
    process.stderr.write(`batch-size-guard: ${why}\n`);
    process.exit(2);
  });
}
module.exports = { judgeLaunch };
