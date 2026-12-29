#!/usr/bin/env node
// Who may put code in production (owner 2026-12-16). One person owns the production branch; every other person on the team
// works as a developer: issues assigned to them, pull requests into the integration branch, no release.
//
// TEAM_ROLE in the MACHINE file says which one this computer is: `owner` or `developer`. Unset counts as developer, so a
// forgotten setting is the strict one. A project file cannot set it (gate/config.mjs ignores it there).
// Only guarded repositories are judged (TEAM_GH_REPO, the same list as merge-guard.js), by the address the push goes to: a
// fork and every other repository stay free.
//
// For everyone: a push to main, master, prod or production, and a `gh api` call that writes to it. A developer never; the
// owner's agent only with the owner's own words in the same command, OWNER_OK_MAIN="<what the owner said>" (10 characters or
// more; logged to main-push.log in the reports folder). A person at a terminal outside Claude Code (no CLAUDECODE in the
// environment) with the role owner needs no marker: the marker exists so that an agent never releases on its own.
// For a developer also: a push to the integration branch (it goes through a pull request), a version tag, a GitHub release,
// `git push --no-verify`, Railway commands that name production, the Master skill and batch threads of a Master.
//
// Runs as a Claude Code PreToolUse hook (Bash, PowerShell, Skill, t3_thread_launch; it reads the command text) and as git's
// pre-push hook (`--pre-push <remote> <url>`, refs on stdin; it sees what git really pushes). merge-guard.js asks judgeMain()
// for a merge into main. It stops mistakes and agents, not a person who edits their own computer: the real lock is on the
// server (branch protection, or a production deploy that only the owner can start). Self-check: node role-guard.selftest.js
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const MAIN = /^(main|master|prod|production)$/i;
const MARKER = /OWNER_OK_MAIN\s*=\s*(["'])(.{10,}?)\1/;

/** The owner's words, or '' when they are too short or only the placeholder of the refusal. */
const okWords = (s) => { const t = String(s || '').trim(); return t.length >= 10 && !t.startsWith('<') ? t : ''; };
/** The owner's words in a command (or '' when the marker is absent or too short). */
const markerIn = (cmd) => okWords((MARKER.exec(String(cmd || '')) || [])[2]);

/** { role, integration, prod(ref), log, ownerLogin, agent } for a directory. An unknown role counts as developer. */
async function roleSetup(cwd) {
  const s = { role: 'developer', integration: 'staging', prod: (ref) => MAIN.test(ref), log: '', ownerLogin: '', agent: !!process.env.CLAUDECODE };
  try {
    const { teamConfig } = await import(pathToFileURL(path.join(__dirname, '..', 'gate', 'config.mjs')).href);
    const team = teamConfig(cwd || process.cwd());
    if (String(team.layers('TEAM_ROLE').machine).trim().toLowerCase() === 'owner') s.role = 'owner';
    s.integration = team('TEAM_INTEGRATION_BRANCH') || 'staging';
    s.other = team.other;
    // A project whose integration branch is main has no separate production branch. Only the machine file can say so,
    // and only for its own project.
    const own = team.other ? '' : team.layers('TEAM_INTEGRATION_BRANCH').machine;
    s.prod = (ref) => MAIN.test(ref) && ref !== own;
    s.ownerLogin = team('TEAM_OWNER_LOGIN') || '';
    const dir = team('TEAM_REPORTS_DIR') || (team('TEAM_REPO') && path.join(team('TEAM_REPO'), '.claude', 'reports'));
    if (dir) s.log = path.join(dir, 'main-push.log');
  } catch { s.broken = true; /* no config: the strict defaults */ }
  return s;
}

function logOk(log, words, what) {
  if (!log) return;
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.appendFileSync(log, `${new Date().toISOString()} ${what}: ${words}\n`);
  } catch { /* a log that cannot be written never decides a push */ }
}

const ASK = 'Only the owner releases. Open a pull request into the integration branch; the owner takes it to production with the next release. (If this computer is the owner\'s: set TEAM_ROLE="owner" in ~/.claude/gate/team-setup.env.)';

/** The reason to refuse a change of the production branch, or ''. `what` names the change in a sentence. */
function judgeMain({ role, agent }, ok, what) {
  if (role !== 'owner') return `${what}, and this computer has the role developer. ${ASK}`;
  if (ok || !agent) return '';
  return `${what}. That is production: ask the owner in this conversation, then repeat the command with their answer in it, OWNER_OK_MAIN="<what the owner said and when>" (10 characters or more). Never write it without that answer.`;
}

const shortRef = (r) => String(r).replace(/^(refs\/)?heads\//, '');
/** The reason to refuse a push of these remote refs ('refs/heads/x' or 'x'), or ''. */
function judgeRefs(setup, refs, ok) {
  for (const raw of refs) {
    const ref = shortRef(raw);
    if (setup.prod(ref)) { const why = judgeMain(setup, ok, `this pushes to the branch ${ref}`); if (why) return why; }
    if (setup.role === 'owner') continue;
    if (ref === setup.integration) return `this pushes straight to ${ref}, and this computer has the role developer. Push your own branch and open a pull request into ${ref}.`;
    if (/^(refs\/)?tags\/|^v\d+\.\d+(\.\d+)*$/.test(ref)) return `this pushes the version tag ${ref}. ${ASK}`;
  }
  return '';
}

const unquote = (w) => w.replace(/"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'/g, (m, a, b) => (a === undefined ? b : a.replace(/\\(["\\$])/g, '$1')));
/** The words of one command, without their quotes. */
const words = (s) => (s.match(/(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|[^\s"']|["'])+/g) || []).map(unquote);
const SHELL = /^(?:.*[\\/])?(?:(?:ba|z|da)?sh|pwsh|powershell|cmd|eval)(?:\.exe)?$/i;
const SLIPWAY = /(?:^|[\\/])slipway(?:\.sh|\.ps1)?$/i;

/** Where the words of one command call `slipway chain`, or -1. */
const chainAt = (w) => w.findIndex((x, i) => /slipway-chain\.sh$/i.test(x) || (/^chain$/i.test(x) && SLIPWAY.test(w[i - 1] || '')));
/** The arguments of a shell that are command lines ("bash -c '...'"), from the words of one command. */
function shellLines(w) {
  const at = w.findIndex((x) => SHELL.test(x));
  if (at < 0) return [];
  // "bash slipway.sh chain ..." hands its arguments to the chain, not to that shell: only when the chain is what the shell
  // runs, right after it. Elsewhere in the command the words change nothing.
  const c = chainAt(w);
  if (c >= 0 && c - at === (/slipway-chain\.sh$/i.test(w[c]) ? 1 : 2)) return [];
  return w.slice(at + 1).filter((x) => /\s/.test(x));
}
/** The command lines that `slipway chain` runs: each of its arguments, behind an optional "name :: ". */
function chainSteps(w) {
  const at = chainAt(w);
  return at < 0 ? [] : w.slice(at + 1).filter((x) => /\s/.test(x)).map((x) => x.replace(/^.*? :: /, ''));
}
/** Every command line that a command hands to a shell or to `slipway chain`, at any depth, each still whole. */
const linesRun = (cmd) => segments(cmd).flatMap((seg) => [...shellLines(words(seg)), ...chainSteps(words(seg))]);

/**
 * The commands in a command line, each as its own text: split at ; & | ( ) { } and line ends outside quotes, with the content
 * of $( ), of backticks and of "bash -c '...'" as commands of their own. Comments and text that a heredoc or a PowerShell
 * here-string writes to a file are left out. It reads ordinary commands, not every trick of a shell: git's pre-push sees the rest.
 * The steps of `slipway chain` are commands of their own too, unless `chain` is false.
 */
function segments(cmd, chain = true) {
  const text = String(cmd || '').replace(/\r/g, '')
    .replace(/@(["'])\n[\s\S]*?\n\1@/g, "''")
    .replace(/^([^\n]*)<<-?[ \t]*(["']?)(\w+)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3(?=[ \t)]*(?:\n|$))/gm, (all, before, q, tag, after, body) => (/(?:^|[\s|;&(/])(?:ba|z|da)?sh(?:\s|$)/.test(before + ' ' + after) ? before + after + '\n' + body + '\n' : before + after))
    .replace(/(^|[^\\])[\\`]\n/g, '$1 ');
  const out = [];
  const scan = (start, close) => {
    let cur = '';
    let i = start;
    const flush = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
    const nested = () => { // at "$(" or a backtick: the content is a command, the outer text keeps a placeholder
      if (text[i] === '$') i = scan(i + 2, ')');
      else {
        const end = text.indexOf('`', i + 1);
        if (end > 0) { out.push(...segments(text.slice(i + 1, end), chain)); i = end + 1; } else i += 1;
      }
      cur += '$_';
    };
    const opens = () => (text[i] === '$' && text[i + 1] === '(') || text[i] === '`';
    while (i < text.length) {
      const c = text[i];
      const prev = text[i - 1] || ' ';
      if (c === '\\') { cur += text.slice(i, i + 2); i += 2; }
      else if (c === "'") {
        const end = text.indexOf("'", i + 1);
        if (end < 0) i += 1; else { cur += text.slice(i, end + 1); i = end + 1; }
      } else if (c === '"') {
        cur += '"'; i += 1;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === '\\') { cur += text.slice(i, i + 2); i += 2; } else if (opens()) nested(); else { cur += text[i]; i += 1; }
        }
        cur += '"'; i += 1;
      } else if (c === '#' && /\s/.test(prev)) { while (i < text.length && text[i] !== '\n') i += 1; }
      else if (opens()) nested();
      else if (c === ')') { flush(); i += 1; if (close === ')') return i; }
      else if (c === '(') { flush(); i = scan(i + 1, ')'); }
      else if (/[;|\n]/.test(c) || (c === '&' && prev !== '>') || ((c === '{' || c === '}') && prev !== '$' && /[\s;]/.test(c === '{' ? text[i + 1] || ' ' : prev))) { flush(); i += 1; }
      else { cur += c; i += 1; }
    }
    flush();
    return i;
  };
  scan(0, '');
  for (const seg of [...out]) {
    const w = words(seg);
    for (const x of shellLines(w)) out.push(...segments(x, chain));
    if (chain) for (const x of chainSteps(w)) out.push(...segments(x));
  }
  return out;
}

const QUIET = /^(echo|printf|grep|rg|cat|ls|sed|awk|head|tail|man|which|type|write-output|write-host|get-content|select-string)$/i;
/** The words after a program in a command (whatever runs it: timeout, if, env, a wrapper script), or null. */
function callOf(seg, program) {
  const w = words(seg);
  if (QUIET.test(w[0] || '')) return null;
  const i = w.findIndex((x) => program.test(x));
  return i < 0 ? null : w.slice(i + 1);
}
const GIT = /^(?:.*[\\/])?git(?:\.exe)?$/i;
const GH = /^(?:.*[\\/])?gh(?:\.exe)?$/i;

/**
 * The pushes in a command: [{ dir, remote, refs, all, noVerify }]. `dir` is the folder of `git -C` or of a `cd` before it
 * ('' = the current one), `moved` is true after a switch or checkout in the same command, `refs` the branches or tags it names on the remote side (empty = git picks the current branch).
 */
function pushesIn(cmd) {
  const out = [];
  let moved = false;
  const noCheck = segments(cmd).some((seg) => /^(?:(?:export|env)\s+)?(?:\w+=\S*\s+)*(?:\$env:)?SKIP_PREPUSH\s*=\s*['"]?1/i.test(seg));
  // A `cd` counts for the rest of its command line. A step of `slipway chain` has its own shell: it starts where the chain
  // starts, and its `cd` ends with it. A switch changes the folder itself, so it counts for every later step.
  const read = (line, start) => {
    let dir = start;
    for (const seg of segments(line, false)) {
      const cd = words(seg);
      if (/^(cd|pushd|set-location)$/i.test(cd[0] || '') && cd[1]) { dir = cd.slice(1).find((x) => !x.startsWith('-')) || dir; continue; }
      for (const step of chainSteps(cd)) read(step, dir);
      const w = callOf(seg, GIT);
      if (!w) continue;
      let i = 0;
      const p = { dir, remote: '', refs: [], all: false, noVerify: noCheck, moved };
      for (; i < w.length && w[i].startsWith('-'); i += 1) {
        if (w[i] === '-C') p.dir = w[i + 1] || dir;
        if (w[i] === '-c' && /^core\.hookspath=/i.test(w[i + 1] || '')) p.noVerify = true;
        if (/^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/.test(w[i])) i += 1;
      }
      if (/^(switch|checkout)$/.test(w[i])) moved = true;
      if (w[i] !== 'push') continue;
      const args = [];
      let tags = false;
      for (i += 1; i < w.length; i += 1) {
        if (/^\d*>/.test(w[i])) break;
        if (w[i] === '--no-verify') p.noVerify = true;
        else if (/^--(all|mirror|branches)$/.test(w[i])) p.all = true;
        else if (w[i] === '--tags') tags = true;
        else if (/^(-o|--push-option|--receive-pack|--exec)$/.test(w[i])) i += 1;
        else if (!w[i].startsWith('-')) args.push(w[i]);
      }
      p.remote = args[0] || '';
      p.refs = args.slice(1).map((r) => (r.includes(':') ? r.slice(r.lastIndexOf(':') + 1) : r).replace(/^\+/, '')).filter(Boolean);
      if (tags) p.refs.push('refs/tags/*');
      out.push(p);
    }
  };
  read(cmd, '');
  return out;
}

/** The branches that the `gh api` calls of a command write to, [{ repo, ref }]: a ref update, a merge, or a file commit. */
function apiWrites(cmd) {
  const out = [];
  for (const seg of segments(cmd)) {
    const w = callOf(seg, GH);
    if (!w || w[0] !== 'api') continue;
    const line = w.join(' ');
    const writes = /(?:-X|--method)[\s=]*(POST|PUT|PATCH|DELETE)/i.test(line) || /\s(-f|-F|--field|--raw-field|--input)\b/.test(line);
    if (!writes || /(?:-X|--method)[\s=]*GET/i.test(line)) continue;
    const repo = (/repos\/([^/\s]+\/[^/\s?]+)/.exec(line) || [])[1] || '';
    const ref = (/git\/refs\/heads\/([^\s?]+)/.exec(line) || /\bref=refs\/heads\/(\S+)/.exec(line) || [])[1]
      || (/\/merges\b/.test(line) && (/\bbase=(\S+)/.exec(line) || [])[1])
      || (/\/contents\//.test(line) && ((/\bbranch=(\S+)/.exec(line) || [])[1] || 'main')) || '';
    if (ref) out.push({ repo, ref: shortRef(ref) });
  }
  return out;
}

/** What a developer may not run at all, as a reason, or ''. */
function developerOnly(seg) {
  const gh = callOf(seg, GH);
  if (gh && gh[0] === 'release' && /^(create|edit|delete|upload)$/.test(gh[1] || '')) return `this changes a GitHub release. ${ASK}`;
  const rail = callOf(seg, /^(?:.*[\\/])?railway(?:\.exe|-read\.sh)?$/i);
  if (rail && rail.some((x) => /(^|=)prod(uction)?$/i.test(x))) return 'this Railway command names production, and this computer has the role developer. Production belongs to the owner: ask them.';
  return '';
}

const repoOf = (url) => ((/[/:]([^/:\s]+\/[^/:\s]+?)(?:\.git)?\/?$/.exec(String(url || '').trim()) || [])[1] || '').toLowerCase();
const git = (dir, args) => { try { return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

/** The folder a command part runs in, or '' when it is not known (a variable, a folder made by the same command). Git Bash paths (/c/x, ~, $HOME) are made readable for node. */
function folder(cwd, dir) {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  let d = String(dir || '').replace(/^(~|\$HOME|\$\{HOME\})(?=[\\/]|$)/, home);
  if (process.platform === 'win32') d = d.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:');
  const full = d ? path.resolve(cwd, d) : cwd;
  return fs.existsSync(full) ? full : '';
}

const BROKEN = 'the settings of the team setup (~/.claude/gate/config.mjs) cannot be read, so nobody knows who may push the production branch. Run install.sh --apply in the claude-team-setup repository.';

/** The reason to refuse a tool call, or ''. */
async function judgeCall(input) {
  const ti = input.tool_input || {};
  const cwd = input.cwd || process.cwd();
  const tool = String(input.tool_name || '');
  const { guardedRepos } = require('./merge-guard.js');
  if (tool === 'Skill' || /t3_thread_launch$/.test(tool)) {
    const master = tool === 'Skill' ? /(^|:)master-dispatch$/.test(String(ti.skill || '')) : /^\s*batch\s+b\d+/i.test(String(ti.title || ''));
    if (!master || !(await guardedRepos(cwd)).length || (await roleSetup(cwd)).role === 'owner') return '';
    return 'the Master and its batch threads belong to the owner of the project. As a developer run /orchestrate on an issue that is assigned to you (~/.claude/orchestrate/developer.md).';
  }
  const cmd = String(ti.command || '');
  if (!/\bpush\b|\bgh\b|railway/i.test(cmd)) return '';
  const words_ = markerIn(cmd);
  const setups = new Map();
  const at = async (dir) => { if (!setups.has(dir)) setups.set(dir, { s: await roleSetup(dir), g: await guardedRepos(dir) }); return setups.get(dir); };
  const done = [];
  for (const p of pushesIn(cmd)) {
    const known = folder(cwd, p.dir);
    const dir = known || cwd;
    const { s, g } = await at(dir);
    const remote = p.remote || git(dir, ['config', '--get', `branch.${git(dir, ['branch', '--show-current'])}.remote`]) || 'origin';
    const url = /[/:]/.test(remote) ? remote : git(dir, ['remote', 'get-url', '--push', remote]);
    if (!s.broken && !g.includes(repoOf(url))) continue;
    const here = git(dir, ['branch', '--show-current']);
    // In a folder that is not known, or after a switch in the same command, the current branch is not known either: only the branches the push names are judged here.
    const refs = [...(p.all ? ['main'] : []), ...(p.refs.length || p.all ? p.refs : ['HEAD'])].map((r) => (r === 'HEAD' || r === '@' ? (known && !p.moved ? here : '') : r)).filter(Boolean);
    const why = judgeRefs({ ...s, agent: true }, refs, words_);
    if (why) return s.broken ? `${BROKEN} (${why})` : why;
    if (s.role !== 'owner' && p.noVerify) return 'this push skips the push check (--no-verify, SKIP_PREPUSH or core.hooksPath), and this computer has the role developer. Push without it; a red check is fixed, not skipped.';
    if (words_ && refs.some((r) => s.prod(shortRef(r)))) done.push([s.log, `push to ${refs.join(' ')}`]);
  }
  const { s, g } = await at(cwd);
  for (const api of apiWrites(cmd)) {
    if (!s.prod(api.ref) && (s.role === 'owner' || api.ref !== s.integration)) continue;
    if (!s.broken && !g.includes(api.repo.toLowerCase()) && !(/[{:$]/.test(api.repo) && g.length)) continue;
    if (!s.prod(api.ref)) return `this gh api call writes straight to ${api.ref}, and this computer has the role developer. Open a pull request into ${api.ref}.`;
    const why = judgeMain({ ...s, agent: true }, words_, `this gh api call writes to the branch ${api.ref}`);
    if (why) return s.broken ? `${BROKEN} (${why})` : why;
    done.push([s.log, `gh api write to ${api.ref}`]);
  }
  if (s.role !== 'owner' && g.length) for (const seg of segments(cmd)) { const why = developerOnly(seg); if (why) return why; }
  for (const [log, what] of done) logOk(log, words_, what);
  return '';
}

/** git's pre-push: refs on stdin as `<local ref> <local sha> <remote ref> <remote sha>`. */
async function prePush(url) {
  const { guardedRepos } = require('./merge-guard.js');
  const cwd = process.cwd();
  const s = await roleSetup(cwd);
  if (!s.broken && !(await guardedRepos(cwd)).includes(repoOf(url))) return '';
  const refs = fs.readFileSync(0, 'utf8').split(/\r?\n/).map((l) => l.split(' ')[2]).filter(Boolean);
  if (s.broken) return refs.some((r) => MAIN.test(shortRef(r))) ? BROKEN : '';
  return judgeRefs(s, refs, okWords(process.env.OWNER_OK_MAIN));
}

/** The hook answer for a tool call, or null (also called by run-checks.js). */
async function hook(input) {
  const why = await judgeCall(input);
  return why ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `role-guard: ${why}` } } : null;
}

async function main() {
  if (process.argv[2] === '--pre-push') {
    const why = await prePush(process.argv[4] || '');
    if (why) { console.error(`role-guard: push refused: ${why}`); process.exit(1); }
    process.exit(0);
  }
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
  const out = await hook(input);
  if (out) process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

// The exports come first: merge-guard.js, which main() loads, requires this file back.
module.exports = { BROKEN, GH, segments, linesRun, callOf, okWords, markerIn, roleSetup, judgeMain, judgeRefs, pushesIn, apiWrites, developerOnly, repoOf, logOk, hook };
if (require.main === module) main();
