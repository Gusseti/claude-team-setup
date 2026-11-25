#!/usr/bin/env bash
# install.sh: copy this repo's agent-team setup into ~/.claude (or $CLAUDE_HOME).
#
#   bash install.sh [--apply] [--force] [--merge-hooks] [--only agents|commands|skills|gate|hooks|claude]
#   bash install.sh --check [--only SCOPE]
#   bash install.sh [--apply] --init-project <project folder>
#
# Default is a DRY RUN: it prints one line per file (new / changed / same) and writes nothing.
# --apply        write the files. Every file it replaces is first saved under <CLAUDE_HOME>/backup-team-setup-<UTC time>/
#                with the same relative path. It never deletes a file. Each file is written to a temp name and renamed,
#                so a script that is running right now is never overwritten in place.
# --force        --apply is refused (exit 4) while a test-queue slot is held or a gate freeze file is active; --force overrides.
# --merge-hooks  merge the hook entries of settings/hooks.template.json into <CLAUDE_HOME>/settings.json (with --apply;
#                without it only shows what would be added). Entries already present (same command, or same script name
#                under .../hooks/) are skipped, every other key stays, a backup is saved first. Without this flag the hook
#                block is only printed: settings.json is never overwritten.
# --only SCOPE   limit the run to one scope.
# --check        drift check, for a loop: print one line per file that is new or differs from this repo, then a count, and
#                exit 1 when there is any (0 when the install matches). Writes nothing, needs no queue slot.
# --init-project <folder>  write <folder>/.claude/team-setup.env (the project config) and <folder>/.claude/team/*.md (the
#                project rule overlay: orchestrate.md, agents.md, learn.md), both checked into that project, from project-template/,
#                each only when it is missing (dry run without --apply); nothing else is installed.
# Line endings are ignored when comparing, so a CRLF copy of an identical file counts as "same".
# Third-party skills: every file under vendor/skills/<name>/ is installed to <CLAUDE_HOME>/skills/<name>/ (scope "skills", same dry run,
#                backup and --check rules as the core files). When <CLAUDE_HOME>/skills/<name> is a symbolic link or a junction it is
#                never written through or replaced: one line says it is linked elsewhere and the skill is skipped. Plugins under plugins/
#                are NOT copied by this script: the repo is a plugin marketplace (see README.md).
# CLAUDE.md is special: it is installed as CLAUDE.team.md, never over your own CLAUDE.md. Add the line @CLAUDE.team.md to it.
# gate/team-setup.env (the machine config) is created from config/team-setup.env.example only when it does not exist yet.
set -u
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLAUDE_HOME="${CLAUDE_HOME:-$HOME/.claude}"
APPLY=0; FORCE=0; MERGE=0; CHECK=0; ONLY=""; INIT=""

usage() { sed -n '2,/^set -u/{/^set -u/!p}' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --force) FORCE=1 ;;
    --merge-hooks) MERGE=1 ;;
    --check) CHECK=1 ;;
    --init-project) shift; INIT="${1:-}"; [ -n "$INIT" ] || { echo "install: --init-project takes a project folder" >&2; exit 2; } ;;
    --only) shift; ONLY="${1:-}" ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install: unknown argument '$1'" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
case "$ONLY" in ""|agents|commands|skills|gate|hooks|claude) ;; *) echo "install: --only takes agents|commands|skills|gate|hooks|claude" >&2; exit 2 ;; esac
want() { [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }
[ "$CHECK" -eq 1 ] && [ "$APPLY" -eq 1 ] && { echo "install: --check never writes; drop --apply" >&2; exit 2; }

# ---- guard (apply only): a held queue slot or an active freeze means agents are running tests on these scripts -------
guard() {
  local sd="${TMPDIR:-/tmp}/jt-slots" held="" d p ff until
  for d in "$sd"/*/; do
    [ -d "$d" ] || continue
    p="$(cat "$d/pid" 2>/dev/null)"
    [ -n "$p" ] && kill -0 "$p" 2>/dev/null && held="$held ${d%/}"
  done
  ff="${FREEZE_FILE:-$CLAUDE_HOME/gate/freeze.txt}"
  until="$(head -1 "$ff" 2>/dev/null)"
  case "$until" in ""|*[!0-9]*) until="" ;; esac
  if [ -n "$held" ]; then echo "install: refused: a test-queue slot is held:$held (agents are running). Wait, or use --force." >&2; return 4; fi
  if [ -n "$until" ] && [ "$(date +%s)" -lt "$until" ]; then echo "install: refused: a release freeze is active ($ff). Wait, or use --force." >&2; return 4; fi
  return 0
}

# ---- file list: scope|source (relative to the repo)|destination (relative to CLAUDE_HOME) ------------------------------
items() {
  local f
  # The repo keeps everything under core/; the installed paths under ~/.claude are the same as in version 0.1.0.
  for f in core/agents/*.md; do [ -f "$f" ] && echo "agents|$f|agents/${f##*/}"; done
  for f in core/commands/*.md; do [ -f "$f" ] && echo "commands|$f|commands/${f##*/}"; done
  for f in core/skills/master-dispatch/*; do [ -f "$f" ] && echo "skills|$f|skills/master-dispatch/${f##*/}"; done
  for f in core/gate/*; do [ -f "$f" ] && echo "gate|$f|gate/${f##*/}"; done
  echo "gate|config/team-setup.env.example|gate/team-setup.env.example"
  echo "gate|project-template/.claude/team-setup.env|gate/project.team-setup.env.example"
  for f in core/hooks/*; do [ -f "$f" ] && echo "hooks|$f|hooks/${f##*/}"; done
  for f in $(find vendor/skills -type f 2>/dev/null | sort); do echo "skills|$f|skills/${f#vendor/skills/}"; done
  echo "claude|core/rules/CLAUDE.md|CLAUDE.team.md"
  echo "claude|core/rules/RTK.md|RTK.md"
  echo "claude|core/rules/AGENT-TEAM.md|AGENT-TEAM.md"
  echo "claude|core/rules/builder-self-check.md|builder-self-check.md"
}
# linked_elsewhere <dir>: true when <dir> is a symbolic link or an NTFS junction (its real place differs from its path)
linked_elsewhere() {
  local d="$1" real exp
  [ -L "$d" ] && return 0
  [ -d "$d" ] || return 1
  real="$(cd -P "$d" 2>/dev/null && pwd)"; exp="$(cd -P "$(dirname "$d")" 2>/dev/null && pwd)/$(basename "$d")"
  [ -n "$real" ] && [ "$real" != "$exp" ] && return 0
  if command -v cygpath >/dev/null 2>&1 && command -v powershell.exe >/dev/null 2>&1; then
    [ -n "$(powershell.exe -NoProfile -Command "(Get-Item -LiteralPath '$(cygpath -w "$d")' -Force).LinkType" 2>/dev/null | tr -d '\r')" ] && return 0
  fi
  return 1
}
# statuses <apply 0|1>: reads scope|source|destination lines and adds |new, |same or |changed (line endings ignored) and a
# result: empty, `backupfail` or `writefail`. With 1 it writes each new or changed file (a changed one is first copied to
# $BK with its times, then the new one goes to a temp name and is renamed). One node pass for every file: starting
# `tr`, `tr`, `cmp`, `mkdir`, `cp` and `mv` per file took 50 to 150 s per install on Windows (owner answer 2026-11-25).
winpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s\n' "$1"; fi; }
statuses() {
  node -e '
const fs = require("fs"), path = require("path"), [src, home, apply, bk] = process.argv.slice(1);
const bytes = (f) => fs.readFileSync(f, "latin1").replace(/\r/g, "");
for (const line of fs.readFileSync(0, "utf8").split("\n")) {
  if (!line) continue;
  const [, rel, dest] = line.split("|"), d = path.join(home, dest);
  let st = "new";
  if (fs.existsSync(d)) { try { st = bytes(path.join(src, rel)) === bytes(d) ? "same" : "changed"; } catch { st = "changed"; } }
  let res = "";
  if (apply === "1" && st !== "same") {
    try { if (st === "changed") { fs.mkdirSync(path.dirname(path.join(bk, dest)), { recursive: true }); fs.cpSync(d, path.join(bk, dest), { preserveTimestamps: true }); } }
    catch { res = "backupfail"; }
    if (!res) {
      const tmp = d + ".new." + process.pid;
      try { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(path.join(src, rel), tmp); fs.renameSync(tmp, d); }
      catch { try { fs.rmSync(tmp, { force: true }); } catch {} res = "writefail"; }
    }
  }
  console.log(line + "|" + st + "|" + res);
}' "$(winpath "$SRC")" "$(winpath "$CLAUDE_HOME")" "$1" "$(winpath "$BK")"
}
put() { # put <source> <dest>: temp name, then rename
  local tmp="$2.new.$$"
  mkdir -p "$(dirname "$2")" && cp "$1" "$tmp" && mv -f "$tmp" "$2" || { rm -f "$tmp"; return 1; }
}

# project files: <folder>/.claude/team-setup.env and <folder>/.claude/team/*.md from project-template/, each only when it is
# missing (never overwritten); nothing else is installed
if [ -n "$INIT" ]; then
  [ -d "$INIT" ] || { echo "install: --init-project: '$INIT' is not a folder" >&2; exit 2; }
  rc=0
  for f in "$SRC"/project-template/.claude/team-setup.env "$SRC"/project-template/.claude/team/*.md; do
    [ -f "$f" ] || continue
    tgt="$INIT/.claude/${f#"$SRC"/project-template/.claude/}"
    if [ -e "$tgt" ]; then printf '%-8s %s\n' kept "$tgt"; continue; fi
    printf '%-8s %s  (from the project template: fill it in, then commit it)\n' new "$tgt"
    [ "$APPLY" -eq 1 ] && { put "$f" "$tgt" || { echo "install: writing $tgt failed" >&2; rc=1; }; }
  done
  [ "$APPLY" -eq 1 ] || echo "dry run: nothing was written. Run again with --apply."
  exit $rc
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"; BK="$CLAUDE_HOME/backup-team-setup-$STAMP"
nnew=0; nchg=0; nsame=0; nfail=0
mode="DRY RUN (nothing is written; add --apply)"; [ "$APPLY" -eq 1 ] && mode="APPLY"
[ "$CHECK" -eq 1 ] || echo "install: $mode  repo=$SRC  target=$CLAUDE_HOME${ONLY:+  only=$ONLY}"
if [ "$APPLY" -eq 1 ] && [ "$FORCE" -eq 0 ]; then guard || exit $?; fi

# vendored skills whose target folder is a link: skipped, one line each (on stderr under --check, which prints only the count on stdout)
LINKED=" "
if want skills; then
  for sd in "$SRC"/vendor/skills/*/; do
    [ -d "$sd" ] || continue
    sn="$(basename "$sd")"
    if linked_elsewhere "$CLAUDE_HOME/skills/$sn"; then
      LINKED="$LINKED$sn "
      if [ "$CHECK" -eq 1 ]; then echo "linked   skills/$sn  (linked elsewhere, skipped)" >&2; else printf '%-8s %s  (linked elsewhere, skipped)\n' linked "skills/$sn"; fi
    fi
  done
fi

# selected: the items of the chosen scope, without vendored skills whose folder is linked elsewhere
selected() {
  while IFS='|' read -r scope rel dest; do
    want "$scope" || continue
    case "$dest" in skills/*) sn="${dest#skills/}"; sn="${sn%%/*}"; case "$LINKED" in *" $sn "*) continue ;; esac ;; esac
    printf '%s|%s|%s\n' "$scope" "$rel" "$dest"
  done
}
while IFS='|' read -r scope rel dest st res; do
  if [ "$CHECK" -eq 0 ] || [ "$st" != same ]; then printf '%-8s %s\n' "$st" "$dest"; fi
  case "$st" in new) nnew=$((nnew+1)) ;; changed) nchg=$((nchg+1)) ;; same) nsame=$((nsame+1)) ;; esac
  case "$res" in
    backupfail) echo "install: backup of $dest failed, file left alone" >&2; nfail=$((nfail+1)) ;;
    writefail) echo "install: writing $dest failed" >&2; nfail=$((nfail+1)) ;;
  esac
done < <(cd "$SRC" && items | selected | statuses "$APPLY")

if [ "$CHECK" -eq 1 ]; then
  echo "$((nnew+nchg)) file(s) differ"
  [ $((nnew+nchg)) -eq 0 ]; exit
fi

# config: create gate/team-setup.env from the example, never overwrite it
if want gate; then
  envf="$CLAUDE_HOME/gate/team-setup.env"
  if [ -e "$envf" ]; then printf '%-8s %s\n' kept gate/team-setup.env
  else
    printf '%-8s %s  (from the example: edit it)\n' new gate/team-setup.env; nnew=$((nnew+1))
    [ "$APPLY" -eq 1 ] && { put "$SRC/config/team-setup.env.example" "$envf" || nfail=$((nfail+1)); }
  fi
fi

# settings: hooks
if want hooks; then
  tpl="$SRC/settings/hooks.template.json"; sj="$CLAUDE_HOME/settings.json"
  if [ "$MERGE" -eq 1 ]; then
    node -e '
const fs = require("fs");
const [tpl, target, apply, bk] = process.argv.slice(1);
const t = JSON.parse(fs.readFileSync(tpl, "utf8"));
let cur = {};
if (fs.existsSync(target)) { try { cur = JSON.parse(fs.readFileSync(target, "utf8")); } catch (e) { console.error("install: settings.json is not valid JSON; not touching it"); process.exit(3); } }
const bs = String.fromCharCode(92);
const key = c => { const x = String(c).split(bs).join("/"); const i = x.indexOf("/hooks/"); return i < 0 ? x : "hooks:" + x.slice(i + 7).replace(/["\x27]/g, "").trim(); };
cur.hooks = cur.hooks || {};
const have = new Set();
for (const [ev, groups] of Object.entries(cur.hooks)) for (const g of groups) for (const h of (g.hooks || [])) have.add(ev + "|" + (g.matcher || "") + "|" + key(h.command));
const added = [];
for (const [ev, groups] of Object.entries(t.hooks)) {
  for (const g of groups) {
    const fresh = (g.hooks || []).filter(h => !have.has(ev + "|" + (g.matcher || "") + "|" + key(h.command)));
    if (!fresh.length) continue;
    cur.hooks[ev] = cur.hooks[ev] || [];
    let dst = cur.hooks[ev].find(x => x.matcher === g.matcher);
    if (!dst) { dst = Object.assign({}, g, { hooks: [] }); cur.hooks[ev].push(dst); }
    for (const h of fresh) { dst.hooks.push(h); have.add(ev + "|" + (g.matcher || "") + "|" + key(h.command)); added.push(ev + " [" + (g.matcher || "") + "] " + h.command); }
  }
}
if (!added.length) { console.log("hooks:    nothing to add, settings.json already wires every hook"); process.exit(0); }
console.log((apply === "1" ? "hooks:    merged " : "hooks:    would add ") + added.length + " entr" + (added.length === 1 ? "y" : "ies") + " to settings.json");
for (const a of added) console.log("          + " + a);
if (apply !== "1") process.exit(0);
if (fs.existsSync(target)) { fs.mkdirSync(require("path").dirname(bk + "/settings.json"), { recursive: true }); fs.copyFileSync(target, bk + "/settings.json"); }
const tmp = target + ".new." + process.pid;
fs.writeFileSync(tmp, JSON.stringify(cur, null, 2) + "\n");
fs.renameSync(tmp, target);
' "$tpl" "$sj" "$APPLY" "$BK" || nfail=$((nfail+1))
  else
    echo "hooks:    settings.json is never overwritten. Add this block to $sj (or rerun with --apply --merge-hooks):"
    node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(JSON.stringify({hooks:t.hooks},null,2))' "$tpl" | sed 's/^/          /'
    echo "          Plugins (enabledPlugins, extraKnownMarketplaces) are listed in settings/hooks.template.json; add the ones you want yourself."
  fi
fi
if want claude; then
  echo "claude:   CLAUDE.md is installed as CLAUDE.team.md. Add this one line to your own $CLAUDE_HOME/CLAUDE.md:   @CLAUDE.team.md"
fi

# TEAM-SETUP.md: a generated note that tells an agent these files are copies and where they came from. It is not in the
# file list, so --check ignores it and --apply rewrites it every time.
if [ "$APPLY" -eq 1 ]; then
  ver="$(tr -d '
' < "$SRC/VERSION" 2>/dev/null)"
  sha="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  git -C "$SRC" diff --quiet HEAD 2>/dev/null || sha="$sha (with uncommitted changes)"
  tsf="$CLAUDE_HOME/TEAM-SETUP.md"; mkdir -p "$CLAUDE_HOME" && {
    printf '# TEAM-SETUP (generated by install.sh; do not edit)

Installed version: %s
Repo commit: %s
Repo path: %s
Installed at: %s (scope: %s)

' "${ver:-unknown}" "$sha" "$SRC" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${ONLY:-all}"
    printf -- '- The agents, commands, skills, gate scripts, hooks and rule files in this folder are COPIES installed from that repository.
'
    printf -- '- Change them in the repository, then install (edit, run its checks, commit, bash install.sh --apply). Do not edit a copy and leave it.
'
    printf -- '- Rules for agents that work on the setup: the CLAUDE.md at the root of that repository.
'
  } > "$tsf.new.$$" && mv -f "$tsf.new.$$" "$tsf" && printf '%-8s %s
' wrote TEAM-SETUP.md || nfail=$((nfail+1))
fi

echo "summary: $nnew new, $nchg changed, $nsame same$([ "$nfail" -gt 0 ] && echo ", $nfail failed")"
[ "$APPLY" -eq 1 ] && [ "$nchg" -gt 0 ] && echo "backup:  $BK"
[ "$APPLY" -eq 0 ] && echo "dry run: nothing was written. Run again with --apply."
[ "$nfail" -eq 0 ]
