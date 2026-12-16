// config.mjs: the .mjs/.js twin of config.sh. import { team } from './config.mjs'; team('TEAM_REPO').
// Same lookup per key as config.sh: the project file (<project root>/.claude/team-setup.env), then the machine file
// (~/.claude/gate/team-setup.env, or TEAM_SETUP_ENV), then the process environment, then the fallback. The project root is
// git's top level of the current directory (TEAM_REPO outside a repository); TEAM_PROJECT_ENV names another project file.
// Both files: plain KEY=value or KEY="value" lines; $HOME, ${HOME}, $USERPROFILE and $TEAM_REPO inside a value are
// expanded. TEAM_REPO defaults to the main working tree of the repository. teamConfig(cwd) reads for another directory
// (merge-guard.js uses it with the cwd of the hook input).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fwd = s => s.replaceAll(String.fromCharCode(92), '/');

// Project values that could become a git option, a refspec or a path outside the worktrees folder are dropped (same patterns as config.sh).
const wtName = v => /^[A-Za-z0-9._-]+$/.test(v) && !v.startsWith('-') && v !== '.' && v !== '..';
const VALID = {
  TEAM_INTEGRATION_BRANCH: v => /^[A-Za-z0-9._\/-]+$/.test(v) && !v.startsWith('-') && !v.includes('..'),
  TEAM_GATE_WORKTREE: wtName,
  TEAM_SHARED_INSTALL_WORKTREE: wtName,
  TEAM_RDB_LANES: v => /^[0-9: ]*$/.test(v),
  TEAM_RDB_DB_NAME: v => /^[A-Za-z0-9_]*$/.test(v),
  TEAM_RELATED_TESTS_DIRECT: v => /^[01]$/.test(v),
};
const validProject = (k, v) => !VALID[k] || VALID[k](v);

function parse(file, accept = () => true) {
  const vals = {};
  try {
    for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^\s*(?:export\s+)?(TEAM_[A-Z0-9_]+)=(?:"([^"]*)"|'([^']*)'|([^\s#]*))/);
      const v = m ? m[2] ?? m[3] ?? m[4] ?? '' : '';
      if (m && accept(m[1], v)) vals[m[1]] = v;
    }
  } catch { /* no file: the next layer answers */ }
  return vals;
}

function gitDirs(cwd) {
  try {
    const out = execFileSync('git', ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const [top = '', common = ''] = out.split(/\r?\n/);
    return { top, main: common ? fwd(path.dirname(common)) : '' };
  } catch {
    return { top: '', main: '' };
  }
}

const PROJECT_FIRST = new Set(['TEAM_GH_REPO', 'TEAM_INTEGRATION_BRANCH', 'TEAM_NITS_ISSUE', 'TEAM_PARKED_ISSUE', 'TEAM_CLAIM_LABEL', 'TEAM_CLAIM_LABEL_CLOUD', 'TEAM_RDB_DB_NAME', 'TEAM_JT_FIND_HINT', 'TEAM_RELATED_TESTS_DIRECT']);
const FILL_IN = new Set(['TEAM_GATE_WORKTREE', 'TEAM_SHARED_INSTALL_WORKTREE', 'TEAM_RDB_LANES']);

export function teamConfig(cwd = process.cwd()) {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const machine = parse(process.env.TEAM_SETUP_ENV || path.join(here, 'team-setup.env'));
  const { top, main } = gitDirs(cwd);
  const expandWith = (s, repo) => s.replace(/\$\{?(HOME|USERPROFILE|TEAM_REPO)\}?/g, (_, k) => fwd(k === 'TEAM_REPO' ? repo : home));
  const repoRaw = machine.TEAM_REPO ?? process.env.TEAM_REPO ?? main;
  const root = top || (repoRaw ? expandWith(repoRaw, main) : '');
  const projFile = process.env.TEAM_PROJECT_ENV || (root ? path.join(root, '.claude', 'team-setup.env') : '');
  const project = projFile ? parse(projFile, validProject) : {};
  // The project file is checked in to a branch: it beats the machine file only for PROJECT_FIRST keys, fills in FILL_IN keys
  // when the machine file and the environment have none, and is ignored for every other key (same rule as config.sh).
  // TEAM_CLAIM_LABEL_OWN is this person's own claim label and wins over the project's (same as config.sh).
  const own = machine.TEAM_CLAIM_LABEL_OWN ?? process.env.TEAM_CLAIM_LABEL_OWN;
  const raw = k => (k === 'TEAM_CLAIM_LABEL' && own ? own : undefined) ?? (PROJECT_FIRST.has(k) ? project[k] : undefined) ?? machine[k] ?? process.env[k] ?? (FILL_IN.has(k) ? project[k] : undefined);
  const repo = (raw('TEAM_REPO') ? expandWith(raw('TEAM_REPO'), main) : '') || main;
  const team = function team(key, fallback = '') {
    if (key === 'TEAM_REPO') return repo || fallback;
    const v = raw(key);
    return v === undefined || v === '' ? fallback : expandWith(v, repo);
  };
  // The raw value of one key in each layer, not merged: { project, machine, env } (empty string when absent).
  // merge-guard.js uses it to guard the union of the project file's and the machine file's repository.
  team.layers = key => ({ project: project[key] ?? '', machine: machine[key] ?? '', env: process.env[key] ?? '' });
  return team;
}

export const team = teamConfig();
