#!/usr/bin/env node
// node-engines.mjs [dir]: prints one warning line when the major version of the running node is outside the engines.node
// range of the project, and nothing otherwise (learn B490: tests ran on one major while the deployed services ran on
// another, so a change that broke only there passed every local check). The range comes from the nearest package.json at
// or above dir (default: the current directory) that names engines.node; when none does, from the package.json files one
// level below the git top level, if they all name the same range. Silent when no range is found. Always exits 0.
// Supported range forms: "26", "26.x", "^26.1", "~26.1", ">=26 <27", ">24", "<=26", and alternatives joined by "||".
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const engines = (file) => {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'))?.engines?.node;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
};

/** [range, file] or null. */
export function findRange(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const f = path.join(d, 'package.json');
    const r = engines(f);
    if (r) return [r, f];
    if (path.dirname(d) === d) break;
  }
  let top = '';
  try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
  let found = [];
  try {
    found = fs.readdirSync(top, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.'))
      .map((e) => [engines(path.join(top, e.name, 'package.json')), path.join(top, e.name, 'package.json')]).filter(([r]) => r);
  } catch { return null; }
  const ranges = new Set(found.map(([r]) => r));
  return ranges.size === 1 ? found[0] : null;
}

/** Does the major version `m` fall inside `range` (major-level check)? null when the range has a form this does not read. */
export function majorFits(m, range) {
  return range.split('||').some((alt) => {
    const parts = alt.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return true;
    return parts.every((p) => {
      const x = /^(>=|<=|>|<|\^|~|=)?v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/.exec(p);
      if (!x) throw new Error(`unread range part ${p}`);
      const n = Number(x[2]);
      const below = Number(x[3]) > 0 || Number(x[4]) > 0;   // "<26.1" still admits 26
      switch (x[1]) {
        case '>=': return m >= n;
        case '>': return below || x[3] !== undefined ? m >= n : m > n;
        case '<': return below ? m <= n : m < n;
        case '<=': return m <= n;
        default: return m === n;
      }
    });
  });
}

if (path.basename(process.argv[1] || '') === 'node-engines.mjs') {
  const found = findRange(process.argv[2] || process.cwd());
  if (found) {
    const m = Number(process.versions.node.split('.')[0]);
    let fits = true;
    try { fits = majorFits(m, found[0]); } catch { fits = true; }
    if (!fits) console.log(`warning: node ${process.versions.node} runs this, but ${found[1]} asks for engines.node "${found[0]}"; a change that works only on this major passes here (learn B490)`);
  }
}
