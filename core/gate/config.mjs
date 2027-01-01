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
  TEAM_RED_PROOF: v => /^(block|warn|off)$/.test(v),
  TEAM_TEST_GPU: v => /^[01]$/.test(v),
};
const validProject = (k, v) => !VALID[k] || VALID[k](v);

export function parseText(text, accept = () => true) {
  const vals = {};
  for (const l of text.split(/\r?\n/)) {
    const m = l.match(/^\s*(?:export\s+)?(TEAM_[A-Z0-9_]+)=(?:"([^"]*)"|'([^']*)'|([^\s#]*))/);
    const v = m ? m[2] ?? m[3] ?? m[4] ?? '' : '';
    if (m && accept(m[1], v)) vals[m[1]] = v;
  }
  return vals;
}

function parse(file, accept = () => true) {
  try { return parseText(fs.readFileSync(file, 'utf8'), accept); } catch { return {}; }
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

// The machine's settings for its own project, which do not apply in another one (the same list and rule as config.sh).
const OWN = new Set('TEAM_GH_REPO TEAM_INTEGRATION_BRANCH TEAM_RDB_DB_NAME TEAM_JT_FIND_HINT TEAM_TEST_CMD TEAM_TEST_GPU TEAM_TEST_FILE_RE TEAM_GOLDEN_FILE_RE TEAM_SHORTCUT_IGNORE_RE TEAM_WORKTREES_DIR TEAM_REPORTS_DIR TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_RELATED_TESTS_CMD TEAM_RELATED_RUN_DIR TEAM_CORE_PATHS_CMD TEAM_UNTESTED_CHANGES_CMD TEAM_JT_CACHE_ENV TEAM_JT_CACHE_PATHS TEAM_PACKAGES_CHECK_CMD TEAM_GATE_WIDE_CMD TEAM_VERSION_URL TEAM_LAND_RAILWAY TEAM_LAND_WAIT_MIN TEAM_LAND_HOLD_RE'.split(' '));

/** "owner/name" of a repository on a server; '' for a folder of this computer. */
export function slug(url) {
  let u = String(url || '').trim().replace(/\/+$/, '').replace(/\.git$/, '');
  if (u.includes('://')) u = u.startsWith('file://') ? '' : u.replace(/^[^:]+:\/\/[^/]*\//, '');
  else if (/^([A-Za-z]:|[/.])/.test(u) || !u.includes(':')) u = '';
  else u = u.slice(u.indexOf(':') + 1);
  return (/([^/]+\/[^/]+)$/.exec(u) || [])[1] || '';
}

function originOf(cwd) {
  try { return slug(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return ''; }
}

/** Git Bash's /c/... as Windows reads it. */
function winPath(p) {
  return process.platform === 'win32' ? p.replace(/^\/([A-Za-z])\//, '$1:/') : p;
}

/** The same folder, however it is written (Git Bash's /c/... too). */
function sameFolder(a, b) {
  const real = (p) => {
    try { const r = fs.realpathSync.native(winPath(p)); return process.platform === 'win32' ? r.toLowerCase() : r; } catch { return ''; }
  };
  return !!a && !!b && real(a) !== '' && real(a) === real(b);
}

const PROJECT_FIRST = new Set(['TEAM_GH_REPO', 'TEAM_INTEGRATION_BRANCH', 'TEAM_RDB_DB_NAME', 'TEAM_JT_FIND_HINT', 'TEAM_TEST_CMD', 'TEAM_TEST_GPU', 'TEAM_RED_PROOF']);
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
  // The machine file alone: a script that started this one exports what it read where it ran.
  const mineRepo = machine.TEAM_REPO ? expandWith(machine.TEAM_REPO, main) : '';
  const own = k => (machine[k] ? expandWith(machine[k], mineRepo || main) : '');
  const other = (() => {
    const mine = winPath(mineRepo);
    const gh = own('TEAM_GH_REPO');
    if (!main || !projFile || !fs.existsSync(projFile) || (!mine && !gh) || sameFolder(main, mine)) return false;
    const names = [gh, mine && (parse(path.join(mine, '.claude', 'team-setup.env')).TEAM_GH_REPO || originOf(mine))]
      .filter(Boolean).map(s => s.toLowerCase());
    if (!names.length) return true;
    const id = (project.TEAM_GH_REPO || originOf(cwd)).toLowerCase();
    return !!id && !names.includes(id);
  })();
  const raw = k => (other && OWN.has(k) ? project[k]
    : (PROJECT_FIRST.has(k) ? project[k] : undefined) ?? machine[k] ?? process.env[k] ?? (FILL_IN.has(k) ? project[k] : undefined));
  const repo = other ? main : (raw('TEAM_REPO') ? expandWith(raw('TEAM_REPO'), main) : '') || main;
  const team = function team(key, fallback = '') {
    if (key === 'TEAM_REPO') return repo || fallback;
    const v = raw(key);
    return v === undefined || v === '' ? fallback : expandWith(v, repo);
  };
  // The raw value of one key in each layer, not merged: { project, machine, env } (empty string when absent).
  // merge-guard.js uses it to guard the union of the project file's and the machine file's repository.
  team.other = other;
  // The machine file's own value, also where it does not apply (worktree-guard.js protects the machine's folders everywhere).
  team.own = own;
  team.raw = k => raw(k) ?? '';
  team.layers = key => ({ project: project[key] ?? '', machine: machine[key] ?? '', env: process.env[key] ?? '' });
  return team;
}

export const team = teamConfig();
