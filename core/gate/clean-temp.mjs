#!/usr/bin/env node
// clean-temp.mjs [--apply]: removes three kinds of leftovers from the temp folder. Dry run without --apply.
// clean-worktrees.sh runs it at its end (owner 2026-12-18: 45 GB had piled up in the temp folder, 17 GB of it from one
// session whose screenshot scripts made a new browser profile on every run).
//   1. jest-cache-jt-<hash>: the jest cache jt.sh makes per worktree, when no worktree of this repository has that hash
//      and nothing wrote to it for 6 hours. The caches of live worktrees stay; the test broker caps their total.
//   2. jest/haste-map-*: file maps in jest's shared default folder that nothing wrote for 6 hours. A run that does not go
//      through jt.sh (a related-tests search) writes about 1 to 2 MB per jest project and worktree there.
//   3. Chromium profiles in agent scratchpads (<temp>/claude/*/*/scratchpad, up to 3 folders deep) with no write for 48 hours.
// Everything else in a scratchpad stays: it can hold work nobody else has. A link is never followed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const apply = process.argv.includes('--apply');
const tmp = process.env.TEAM_TMP_DIR || os.tmpdir();
const HOUR = 36e5;
const list = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
const dirs = (d) => list(d).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)); // a link is not a directory here

/** Size and newest write of a file or folder; links are not followed. */
function measure(p) {
  const s = fs.lstatSync(p);
  let size = s.isDirectory() ? 0 : s.size;
  let newest = s.mtimeMs;
  if (s.isDirectory()) for (const e of list(p)) { const m = measure(path.join(p, e.name)); size += m.size; newest = Math.max(newest, m.newest); }
  return { size, newest };
}

const total = {};
function drop(kind, p, hours) {
  total[kind] ??= { n: 0, size: 0, failed: 0 };
  try {
    const m = measure(p);
    if (Date.now() - m.newest < hours * HOUR) return;
    if (apply) fs.rmSync(p, { recursive: true, force: true, maxRetries: 2 });
    total[kind].n++;
    total[kind].size += m.size;
  } catch { total[kind].failed++; } // in use or just gone: the next run takes it
}

// Without the list of worktrees every cache would look orphaned, so step 1 is left out when git cannot give it.
let live = null;
try {
  const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: process.env.TEAM_REPO || process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  live = new Set(out.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => createHash('sha1').update(l.slice(9)).digest('hex').slice(0, 12)));
} catch { console.log('clean-temp: no worktree list, the jest caches of worktrees stay'); }
if (live) for (const d of dirs(tmp)) { const m = /^jest-cache-jt-([0-9a-f]{12})$/.exec(path.basename(d)); if (m && !live.has(m[1])) drop('jest caches without a worktree', d, 6); }

for (const e of list(path.join(tmp, 'jest'))) if (e.isFile() && e.name.startsWith('haste-map-')) drop('old jest file maps', path.join(tmp, 'jest', e.name), 6);

function profiles(d, depth) {
  for (const x of dirs(d)) {
    if (fs.existsSync(path.join(x, 'Local State')) && fs.existsSync(path.join(x, 'Default'))) drop('browser profiles in scratchpads', x, 48);
    else if (depth > 1) profiles(x, depth - 1);
  }
}
for (const project of dirs(path.join(tmp, 'claude'))) for (const session of dirs(project)) profiles(path.join(session, 'scratchpad'), 3);

for (const [kind, t] of Object.entries(total)) console.log(`clean-temp: ${apply ? 'removed' : 'would remove'} ${t.n} ${kind}, ${(t.size / 1e9).toFixed(2)} GB${t.failed ? `, ${t.failed} in use` : ''}`);
