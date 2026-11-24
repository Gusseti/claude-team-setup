// config.mjs: the .mjs/.js twin of config.sh. import { team } from './config.mjs'; team('TEAM_REPO').
// Reads ~/.claude/gate/team-setup.env (or TEAM_SETUP_ENV): plain KEY=value or KEY="value" lines; $HOME, ${HOME},
// $USERPROFILE and $TEAM_REPO inside a value are expanded. A key set in the file beats the environment, like config.sh.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.env.TEAM_SETUP_ENV || path.join(here, 'team-setup.env');
const vals = {};
try {
  for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*(?:export\s+)?(TEAM_[A-Z0-9_]+)=(?:"([^"]*)"|'([^']*)'|([^\s#]*))/);
    if (m) vals[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  }
} catch { /* no file: only the environment is read */ }

const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
const expand = s => s.replace(/\$\{?(HOME|USERPROFILE|TEAM_REPO)\}?/g, (_, k) => (k === 'TEAM_REPO' ? (vals.TEAM_REPO || '') : home).replaceAll(String.fromCharCode(92), '/'));
export function team(key, fallback = '') {
  const v = vals[key] ?? process.env[key];
  return v === undefined || v === '' ? fallback : expand(v);
}
