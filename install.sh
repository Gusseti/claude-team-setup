#!/usr/bin/env bash
# install.sh: copy this repo's agent-team setup into ~/.claude (or $CLAUDE_HOME).
#
#   bash install.sh [--apply] [--force | --wait] [--merge-hooks] [--only agents|commands|skills|gate|hooks|claude]
#   bash install.sh --check [--only SCOPE]
#   bash install.sh [--apply] --init-project <project folder>
#   bash install.sh [--apply] --testdeck
#
# Default is a DRY RUN: it prints one line per file (new / changed / same) and writes nothing.
# --apply        write the files. Every file it replaces is first saved under <CLAUDE_HOME>/backup-team-setup-<UTC time>/
#                with the same relative path. A file this setup no longer has (config/removed-files.txt) is moved there. It deletes nothing. Each file is written to a temp name and renamed,
#                so a script that is running right now is never overwritten in place.
# --force        --apply is refused (exit 4) while a test-queue slot is held or a gate freeze file is active; --force overrides.
#                A held slot does not refuse an apply that would write only .md files (rule text cannot break a running
#                test): one line says so and the apply goes on. A freeze refuses every apply.
# --wait         with --apply: instead of refusing while jobs run, take a turn in the test queue as a job that runs alone
#                (the window shows it; in user mode it asks Allow like a gate), write, and give the place back. Jobs that
#                wait go on waiting and start after it. Only .md files to write: no turn is needed. A freeze still refuses
#                (exit 4). Stopped while it waits: nothing is written. A stop that comes during the write is ignored: the
#                write takes a few seconds and runs to its end. Not inside heavy.sh, a test run or the gate. With Slipway's
#                setting "A gate takes the whole PC" off, other jobs keep running beside the turn, and it refuses (exit 4).
# settings.json (owner 2026-11-29): settings/hooks.template.json is its team source. --apply merges it in (the dry run shows
#                what would change, --check lists each difference): missing hook entries are added, the plugins and the
#                keys of its "settings" block are set to the template's values, every other key and entry stays, and a
#                backup is saved first (settings/merge-settings.js). --merge-hooks is still accepted and does nothing more.
# --only SCOPE   limit the run to one scope.
# --check        drift check, for a loop: print one line per file that is new or differs from this repo, then a count, and
#                exit 1 when there is any (0 when the install matches). Writes nothing, needs no queue slot.
# --init-project <folder>  write <folder>/.claude/team-setup.env (the project config) and <folder>/.claude/team/*.md (the
#                project rule overlay: orchestrate.md, agents.md), both checked into that project, from project-template/,
#                each only when it is missing (dry run without --apply); nothing else is installed.
# --testdeck     the optional standalone Slipway app (apps/testdeck, Windows only; owner 2026-12-18): the dry run says what it would do;
#                --apply builds it with cargo (Rust must be installed: without it the run says what to install and changes nothing),
#                copies testdeck.exe to %LOCALAPPDATA%\Testdeck and makes a Start menu shortcut. Nothing under <CLAUDE_HOME> is touched.
#                It refuses to replace an exe that is running (quit Slipway from its tray icon first). A run without this flag never
#                builds it and prints one line about it.
# Line endings are ignored when comparing, so a CRLF copy of an identical file counts as "same".
# Third-party skills: every file under vendor/skills/<name>/ is installed to <CLAUDE_HOME>/skills/<name>/ (scope "skills", same dry run,
#                backup and --check rules as the core files). When <CLAUDE_HOME>/skills/<name> is a symbolic link or a junction it is
#                never written through or replaced: one line says it is linked elsewhere and the skill is skipped. Plugins under plugins/
#                are NOT copied by this script: the repo is a plugin marketplace (see README.md).
# CLAUDE.md is special: it is installed as CLAUDE.team.md, never over your own CLAUDE.md. Add the line @CLAUDE.team.md to it.
# Second accounts (owner 2026-12-16): the machine key TEAM_SECOND_HOMES in gate/team-setup.env names other config folders of the
#                same person (space-separated, e.g. "$HOME/.claude-2", another Claude account). Every run goes on there with the
#                same arguments: agents, commands, skills, rule files and the settings merge. The gate scripts and the hook
#                scripts are not copied, because rules and hook commands name them under ~/.claude; a missing CLAUDE.md is made
#                with the include line. --check counts their differences too.
# gate/team-setup.env (the machine config) is created from config/team-setup.env.example only when it does not exist yet.
set -u
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLAUDE_HOME="${CLAUDE_HOME:-$HOME/.claude}"
APPLY=0; FORCE=0; MERGE=0; CHECK=0; ONLY=""; INIT=""; TESTDECK=0; WAIT=0

usage() { sed -n '2,/^set -u/{/^set -u/!p}' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --force) FORCE=1 ;;
    --wait) WAIT=1 ;;
    --merge-hooks) MERGE=1 ;;
    --check) CHECK=1 ;;
    --testdeck) TESTDECK=1 ;;
    --init-project) shift; INIT="${1:-}"; [ -n "$INIT" ] || { echo "install: --init-project takes a project folder" >&2; exit 2; } ;;
    --only) shift; ONLY="${1:-}" ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install: unknown argument '$1'" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
case "$ONLY" in ""|agents|commands|skills|gate|hooks|claude) ;; *) echo "install: --only takes agents|commands|skills|gate|hooks|claude" >&2; exit 2 ;; esac
SECOND="${INSTALL_SECOND:-0}"   # 1: this run is for a second account (set by the run of the first one, see the end of the file)
want() { if [ "$SECOND" = 1 ] && [ "$1" = gate ]; then return 1; fi; [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }
# second_homes: the folders of TEAM_SECOND_HOMES, one per line (none in a second run)
second_homes() {
  [ "$SECOND" = 1 ] && return 0
  local list; list="$( . "$CLAUDE_HOME/gate/team-setup.env" 2>/dev/null; printf '%s' "${TEAM_SECOND_HOMES:-}" )"
  local h; for h in $list; do [ "$h" = "$CLAUDE_HOME" ] || printf '%s\n' "$h"; done
}
[ "$CHECK" -eq 1 ] && [ "$APPLY" -eq 1 ] && { echo "install: --check never writes; drop --apply" >&2; exit 2; }
if [ "$WAIT" -eq 1 ] && { [ "$APPLY" -eq 0 ] || [ "$FORCE" -eq 1 ] || [ "$TESTDECK" -eq 1 ] || [ -n "$INIT" ]; }; then
  echo "install: --wait goes with --apply, and not with --force, --testdeck or --init-project" >&2; exit 2
fi

# ---- guard (apply only): a held queue slot or an active freeze means agents are running tests on these scripts -------
FF="${FREEZE_FILE:-$CLAUDE_HOME/gate/freeze.txt}"
MINE=""   # the Slipway ticket of --wait
frozen() {
  local until; until="$(head -1 "$FF" 2>/dev/null)"
  case "$until" in ""|*[!0-9]*) return 1 ;; esac
  [ "$(date +%s)" -lt "$until" ]
}
freeze_refusal() { echo "install: refused: a release freeze is active ($FF). Wait, or use --force." >&2; }
# holders: who holds a place in the test queue, the place of this run (--wait) left out
holders() {
  local sd="${TMPDIR:-/tmp}/jt-slots" held="" d p st=""
  for d in "$sd"/*/; do
    [ -d "$d" ] || continue
    p="$(cat "$d/pid" 2>/dev/null)"
    [ "$p" = "$$" ] && continue
    [ -n "$p" ] && kill -0 "$p" 2>/dev/null && held="$held ${d%/}"
  done
  # T7: the slot folders above are Slipway's mirrors of its grants (1.0: up to 12), which it may stop writing; its own
  # list of running jobs is what counts, so a broker that answers is asked as well.
  if command -v curl >/dev/null 2>&1; then
    st="$(curl -s --connect-timeout 1 --max-time 3 "http://127.0.0.1:${TESTDECK_PORT:-47123}/status" 2>/dev/null)"
  fi
  case "$st" in
    *'"running":[]'*) ;;
    *'"running":['*)
      if [ -z "$MINE" ] || ! printf '%s' "$st" | node -e 'const s = JSON.parse(require("fs").readFileSync(0, "utf8")); process.exit(s.running.every((r) => String(r.ticket) === process.argv[1]) ? 0 : 1)' "$MINE" 2>/dev/null; then
        held="$held testdeck(running jobs)"
      fi ;;
  esac
  printf '%s' "$held"
}
# take_place (--wait): the whole queue, as the gate takes it (slots.sh of this repository, so an older install waits too)
take_place() {
  local i
  if [ -n "${JT_SLOT_HELD:-}${GATE_EXCL_HELD:-}" ]; then
    echo "install: refused: --wait inside heavy.sh, a test run or the gate would wait for itself. Run it on its own." >&2; return 4
  fi
  echo "install: waiting for a turn in the test queue (it runs alone)"
  FREEZE_FILE="$FF"
  . "$SRC/core/gate/slots.sh"
  export TD_LABEL="install of the team setup"
  slot_excl
  MINE="${TD_TICKET:-}"
  trap finish EXIT   # slot_excl set its own
  # The slot folder of a job that has just ended can stand for a moment.
  for i in 1 2 3 4 5 6 7 8 9 10; do [ -z "$(holders)" ] && break; sleep 1; done
}
guard() {
  local held go="" md=0
  # A set of rule text only needs no turn: see below.
  if [ "$WAIT" -eq 1 ] && ! md_only; then
    if frozen; then freeze_refusal; return 4; fi
    take_place || return 4
  fi
  held="$(holders)"
  # A held slot refuses only a set that holds a script, a hook or config: replacing rule text cannot break a running test.
  if [ -n "$held" ]; then
    if md_only; then go="install: a test-queue slot is held:$held, but every file to write is a .md file (rule text cannot break a running test): the apply goes on."
    elif [ "$WAIT" -eq 1 ]; then echo "install: refused: a test-queue slot is still held beside this turn:$held. Is \"A gate takes the whole PC\" off in Slipway?" >&2; return 4
    else echo "install: refused: a test-queue slot is held:$held (agents are running). Wait (--wait takes a turn), or use --force." >&2; return 4; fi
  fi
  if frozen; then freeze_refusal; return 4; fi
  [ -z "$go" ] || echo "$go"
  return 0
}
# md_only: true when every file this apply would write is a .md file: no new or changed script, hook or config file in the
# chosen scope, no machine config to create and no settings.json merge pending (the generated TEAM-SETUP.md is Markdown too).
# A list that cannot be read counts as not Markdown-only.
md_only() {
  local scope rel dest st res n=0
  while IFS='|' read -r scope rel dest st res; do
    n=$((n+1))
    case "$st:$dest" in same:*|*.md) ;; *) return 1 ;; esac
  done < <(cd "$SRC" && items | selected | statuses 0)
  [ "$n" -gt 0 ] || return 1
  if gone | grep -qv '\.md$'; then return 1; fi
  if want gate && [ ! -e "$CLAUDE_HOME/gate/team-setup.env" ]; then return 1; fi
  if want hooks; then
    res="$(node "$SRC/settings/merge-settings.js" "$SRC/settings/hooks.template.json" "$CLAUDE_HOME/settings.json" check 2>/dev/null)" || return 1
    [ -z "$res" ] || return 1
  fi
  return 0
}

# ---- file list: scope|source (relative to the repo)|destination (relative to CLAUDE_HOME) ------------------------------
items() {
  local f
  # The repo keeps everything under core/; the installed paths under ~/.claude are the same as in version 0.1.0.
  for f in core/commands/*.md; do [ -f "$f" ] && echo "commands|$f|commands/${f##*/}"; done
  for f in core/skills/master-dispatch/*; do [ -f "$f" ] && echo "skills|$f|skills/master-dispatch/${f##*/}"; done
  for f in core/gate/*; do [ -f "$f" ] && echo "gate|$f|gate/${f##*/}"; done
  echo "gate|config/team-setup.env.example|gate/team-setup.env.example"
  echo "gate|project-template/.claude/team-setup.env|gate/project.team-setup.env.example"
  for f in core/hooks/*; do [ -f "$f" ] && echo "hooks|$f|hooks/${f##*/}"; done
  for f in core/git-hooks/*; do [ -f "$f" ] && echo "hooks|$f|git-hooks/${f##*/}"; done
  for f in $(find vendor/skills -type f 2>/dev/null | sort); do echo "skills|$f|skills/${f#vendor/skills/}"; done
  # Playbooks: third-party guides that no session loads by itself; playbooks/INDEX.md (ours) says when to open one.
  for f in $(find vendor/playbooks -type f 2>/dev/null | sort); do echo "skills|$f|playbooks/${f#vendor/playbooks/}"; done
  echo "skills|core/playbooks/INDEX.md|playbooks/INDEX.md"
  echo "claude|core/rules/CLAUDE.md|CLAUDE.team.md"
  for f in core/orchestrate/*.md; do [ -f "$f" ] && echo "claude|$f|orchestrate/${f##*/}"; done
  # Agent Office (/office): the local website. Its tests stay in the repository.
  for f in $(find core/office -type f -not -path '*/test/*' 2>/dev/null | sort); do echo "claude|$f|office/${f#core/office/}"; done
}
# linked_skills: the names of the vendored skills whose folder under $CLAUDE_HOME/skills is a symbolic link or an NTFS junction.
# One node pass for all of them (owner 2026-12-18: one PowerShell start per skill took 11 of the 14 s of an install).
linked_skills() {
  node -e '
const fs = require("fs"), path = require("path"), [src, home] = process.argv.slice(1);
let names = []; try { names = fs.readdirSync(path.join(src, "vendor", "skills")); } catch {}
for (const n of names) { try { if (fs.lstatSync(path.join(home, "skills", n)).isSymbolicLink()) console.log(n); } catch {} }' "$(winpath "$SRC")" "$(winpath "$CLAUDE_HOME")"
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
# gone: the files of config/removed-files.txt (an earlier version installed them, this one has them no more) that are still there
gone() {
  local scope rel
  while IFS='|' read -r scope rel; do
    case "$scope" in ''|'#'*) continue ;; esac
    rel="${rel%$'\r'}"; want "$scope" || continue
    if [ "$SECOND" = 1 ] && [ "$scope" = hooks ]; then continue; fi
    [ -f "$CLAUDE_HOME/$rel" ] && printf '%s\n' "$rel"
  done < "$SRC/config/removed-files.txt"
}
put() { # put <source> <dest>: temp name, then rename
  local tmp="$2.new.$$"
  mkdir -p "$(dirname "$2")" && cp "$1" "$tmp" && mv -f "$tmp" "$2" || { rm -f "$tmp"; return 1; }
}

# starters: the `slipway` command, one for Git Bash and one for PowerShell, as source|target lines. They go to ~/.local/bin (or
# SLIPWAY_BIN_DIR), outside <CLAUDE_HOME>; an install into another folder without that variable leaves the real ones alone.
starters() {
  local bin="${SLIPWAY_BIN_DIR:-}" f
  if [ -z "$bin" ]; then [ "$CLAUDE_HOME" = "$HOME/.claude" ] || return 0; bin="$HOME/.local/bin"; fi
  if [ "$SECOND" = 1 ] || ! want gate; then return 0; fi
  for f in slipway slipway.ps1; do echo "$SRC/core/bin/$f|$bin/$f"; done
}

# sweep: the temp files of a write that was cut short (a write goes to <file>.new.<pid>, then a rename)
sweep() {
  local d f
  while IFS= read -r d; do
    for f in "$d".new.[0-9]*; do [ -f "$f" ] && rm -f "$f"; done
  done < <(cd "$SRC" && items | while IFS='|' read -r _ _ d; do printf '%s\n' "$CLAUDE_HOME/$d"; done
    printf '%s\n' "$CLAUDE_HOME/settings.json" "$CLAUDE_HOME/TEAM-SETUP.md" "$CLAUDE_HOME/gate/team-setup.env"
    starters | cut -d'|' -f2)
}
# finish (EXIT of an apply): sweep, and give the place of --wait back, also when it still waits in the queue
finish() {
  local rc=$?
  [ "$WRITING" -eq 0 ] || sweep
  if declare -F td_release >/dev/null; then
    [ -z "${TD_TICKET:-}" ] || _td_post /cancel "{\"ticket\":$TD_TICKET}" 3 >/dev/null
    td_release "$rc"
  fi
  if [ -n "${SLOTDIR:-}" ] && [ "$(cat "$SLOTDIR/excl/pid" 2>/dev/null)" = "$$" ]; then rm -rf "$SLOTDIR/excl"; fi
  return 0
}

# testdeck_install: build apps/testdeck with cargo and install it for this user (dry run unless --apply). TESTDECK_INSTALL_DIR and
# TESTDECK_SHORTCUT_DIR move the two targets (the selftest uses them). Never touches <CLAUDE_HOME>, a running queue or any data folder.
testdeck_install() {
  local app="$SRC/apps/testdeck" dest="${TESTDECK_INSTALL_DIR:-}" lnkdir="${TESTDECK_SHORTCUT_DIR:-}" tmp exe lnk
  case "$(uname -s 2>/dev/null)" in MINGW*|MSYS*|CYGWIN*) ;; *) echo "slipway: Slipway is a Windows app; nothing was changed." >&2; return 1 ;; esac
  if [ -z "$dest" ]; then
    [ -n "${LOCALAPPDATA:-}" ] || { echo "slipway: LOCALAPPDATA is not set, so there is no place to install to; nothing was changed." >&2; return 1; }
    dest="$(cygpath -u "$LOCALAPPDATA")/Testdeck"
  fi
  if [ -z "$lnkdir" ]; then
    [ -n "${APPDATA:-}" ] || { echo "slipway: APPDATA is not set, so there is no Start menu folder; nothing was changed." >&2; return 1; }
    lnkdir="$(cygpath -u "$APPDATA")/Microsoft/Windows/Start Menu/Programs"
  fi
  [ -d "$HOME/.cargo/bin" ] && PATH="$PATH:$HOME/.cargo/bin"
  if ! command -v cargo >/dev/null 2>&1; then
    {
      echo "slipway: Rust is not installed, so Slipway cannot be built. Nothing was changed."
      echo "  1. Install Rust: open https://rustup.rs and run rustup-init.exe. Accept the defaults; when it offers the Visual Studio C++ Build Tools, let it install them."
      echo "  2. Open a new terminal and run this again: bash install.sh --testdeck --apply"
    } >&2
    return 1
  fi
  [ -f "$app/Cargo.toml" ] || { echo "slipway: $app/Cargo.toml is missing; nothing was changed." >&2; return 1; }
  exe="$dest/testdeck.exe"; lnk="$lnkdir/Slipway.lnk"
  if [ "$APPLY" -ne 1 ]; then
    echo "slipway: DRY RUN (nothing is built or written; add --apply)"
    printf '%-9s %s\n' build "cargo build --release in apps/testdeck (several minutes the first time)"
    printf '%-9s %s\n' install "$(winpath "$exe")  (quit Slipway from its tray icon first if it runs from there)"
    printf '%-9s %s\n' shortcut "$(winpath "$lnk")"
    echo "slipway: only one queue can use port 47123: turn off the Testdeck add-on in Toolboks before you start this one (README.md, section Slipway)."
    return 0
  fi
  echo "slipway: building (this takes several minutes the first time)..."
  ( cd "$app" && cargo build --release --locked --target-dir target ) || { echo "slipway: the build failed; nothing was installed." >&2; return 1; }
  [ -f "$app/target/release/testdeck.exe" ] || { echo "slipway: the build made no testdeck.exe; nothing was installed." >&2; return 1; }
  mkdir -p "$dest" "$lnkdir" || { echo "slipway: cannot create $dest or $lnkdir." >&2; return 1; }
  tmp="$exe.new.$$"
  if ! cp "$app/target/release/testdeck.exe" "$tmp" || ! mv -f "$tmp" "$exe"; then
    rm -f "$tmp"
    echo "slipway: cannot replace $exe. If Slipway is running, quit it from its tray icon (right-click, Quit) and run this again." >&2
    return 1
  fi
  printf '%-9s %s\n' installed "$exe"
  rm -f "$lnkdir/Testdeck.lnk"   # its name before 2026-12-23
  if command -v powershell.exe >/dev/null 2>&1; then
    TD_LNK="$(winpath "$lnk")" TD_EXE="$(winpath "$exe")" powershell.exe -NoProfile -NonInteractive -Command \
      '$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TD_LNK); $s.TargetPath=$env:TD_EXE; $s.WorkingDirectory=Split-Path $env:TD_EXE; $s.Description="Slipway"; $s.Save()' \
      && printf '%-9s %s\n' shortcut "$lnk" || echo "slipway: the exe is installed, but the Start menu shortcut could not be made." >&2
  else
    echo "slipway: the exe is installed; powershell.exe was not found, so no Start menu shortcut was made." >&2
  fi
  echo "slipway: start it from the Start menu. It uses port 47123: turn off the Testdeck add-on in Toolboks first. Start with Windows stays off until you turn it on in Settings."
}
if [ "$TESTDECK" -eq 1 ]; then testdeck_install; exit $?; fi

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

# vendored skills whose target folder is a link: skipped, one line each (on stderr under --check, which prints only the count on stdout)
LINKED=" "
if want skills; then
  while IFS= read -r sn; do
    sn="${sn%$'\r'}"; [ -n "$sn" ] || continue
    LINKED="$LINKED$sn "
    if [ "$CHECK" -eq 1 ]; then echo "linked   skills/$sn  (linked elsewhere, skipped)" >&2; else printf '%-8s %s  (linked elsewhere, skipped)\n' linked "skills/$sn"; fi
  done < <(linked_skills)
fi

# selected: the items of the chosen scope, without vendored skills whose folder is linked elsewhere
selected() {
  while IFS='|' read -r scope rel dest; do
    want "$scope" || continue
    if [ "$SECOND" = 1 ] && [ "$scope" = hooks ]; then continue; fi
    case "$dest" in skills/*) sn="${dest#skills/}"; sn="${sn%%/*}"; case "$LINKED" in *" $sn "*) continue ;; esac ;; esac
    printf '%s|%s|%s\n' "$scope" "$rel" "$dest"
  done
}
# the guard runs here, before the first write, because it reads the list of files to write (md_only uses `selected`)
WRITING=0
if [ "$APPLY" -eq 1 ]; then
  trap finish EXIT
  trap 'exit 130' INT; trap 'exit 143' TERM HUP
  if [ "$FORCE" -eq 0 ]; then guard || exit $?; fi
  # From here a stop would leave old and new files mixed, so the write runs to its end.
  trap '' INT TERM HUP
  WRITING=1
fi
while IFS='|' read -r scope rel dest st res; do
  if [ "$CHECK" -eq 0 ] || [ "$st" != same ]; then printf '%-8s %s\n' "$st" "$dest"; fi
  case "$st" in new) nnew=$((nnew+1)) ;; changed) nchg=$((nchg+1)) ;; same) nsame=$((nsame+1)) ;; esac
  case "$res" in
    backupfail) echo "install: backup of $dest failed, file left alone" >&2; nfail=$((nfail+1)) ;;
    # Windows refuses node's rename over a script that a waiting bash holds open; mv can, and the running copy keeps its text.
    writefail) put "$SRC/$rel" "$CLAUDE_HOME/$dest" || { echo "install: writing $dest failed" >&2; nfail=$((nfail+1)); } ;;
  esac
done < <(cd "$SRC" && items | selected | statuses "$APPLY")
wait $! || { echo "install: the pass over the files did not finish; run it again" >&2; nfail=$((nfail+1)); }
while IFS= read -r rel; do
  printf '%-8s %s\n' gone "$rel"; nchg=$((nchg+1))
  if [ "$APPLY" -eq 1 ]; then mkdir -p "$BK/$(dirname "$rel")" && mv -f "$CLAUDE_HOME/$rel" "$BK/$rel" || { echo "install: moving $rel to the backup failed" >&2; nfail=$((nfail+1)); }; fi
done < <(gone)

while IFS='|' read -r src tgt; do
  if [ ! -e "$tgt" ]; then st=new; nnew=$((nnew+1))
  elif diff -q --strip-trailing-cr "$src" "$tgt" >/dev/null 2>&1; then st=same; nsame=$((nsame+1))
  else st=changed; nchg=$((nchg+1)); fi
  if [ "$CHECK" -eq 0 ] || [ "$st" != same ]; then printf '%-8s %s\n' "$st" "$tgt"; fi
  if [ "$APPLY" -eq 1 ] && [ "$st" != same ]; then { put "$src" "$tgt" && chmod +x "$tgt"; } || { echo "install: writing $tgt failed" >&2; nfail=$((nfail+1)); }; fi
  case ":$PATH:" in *":${tgt%/*}:"*) ;; *) [ "$CHECK" -eq 1 ] || echo "install: ${tgt%/*} is not on PATH; add it, or the command slipway is not found" ;; esac
done < <(starters)

if [ "$CHECK" -eq 1 ]; then
  if want hooks; then
    sd="$(node "$SRC/settings/merge-settings.js" "$SRC/settings/hooks.template.json" "$CLAUDE_HOME/settings.json" check)" || sd="settings settings.json: not valid JSON"
    [ -n "$sd" ] && { printf '%s\n' "$sd"; nchg=$((nchg + $(printf '%s\n' "$sd" | grep -c .))); }
  fi
  if [ "$SECOND" = 1 ] && want claude && [ ! -e "$CLAUDE_HOME/CLAUDE.md" ]; then echo "new      CLAUDE.md"; nnew=$((nnew+1)); fi
  while IFS= read -r h; do
    [ -n "$h" ] || continue
    so="$(INSTALL_SECOND=1 CLAUDE_HOME="$h" bash "$SRC/install.sh" --check ${ONLY:+--only "$ONLY"})"
    printf '%s\n' "$so" | sed '$d' | sed "s|^|[$(basename "$h")] |"
    sn="$(printf '%s\n' "$so" | tail -1)"; sn="${sn%% *}"; case "$sn" in ""|*[!0-9]*) sn=1 ;; esac
    nchg=$((nchg+sn))
  done < <(second_homes)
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

# settings: settings.json from the team template (owner 2026-11-29): hooks, plugins and the team values, see settings/merge-settings.js
if want hooks; then
  node "$SRC/settings/merge-settings.js" "$SRC/settings/hooks.template.json" "$CLAUDE_HOME/settings.json" "$([ "$APPLY" -eq 1 ] && echo apply || echo dry)" "$BK" || nfail=$((nfail+1))
fi
if [ "$SECOND" = 1 ] && want claude; then
  if [ ! -e "$CLAUDE_HOME/CLAUDE.md" ]; then
    printf '%-8s %s\n' new CLAUDE.md; nnew=$((nnew+1))
    [ "$APPLY" -eq 0 ] || printf '# Global instructions\n\nThe team rules are installed as `CLAUDE.team.md` (see `TEAM-SETUP.md`). Personal rules go below the include.\n\n%s\n' '@CLAUDE.team.md' > "$CLAUDE_HOME/CLAUDE.md" || nfail=$((nfail+1))
  fi
elif want claude; then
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
# The optional standalone Slipway app is never built here; one line says how (not for a scoped run or a second account).
[ "$SECOND" = 1 ] || [ -n "$ONLY" ] || echo "slipway: the optional standalone Slipway app (Windows) is not part of this run. To build and install it: bash install.sh --testdeck (dry run), then --testdeck --apply."
while IFS= read -r h; do
  [ -n "$h" ] || continue
  echo
  # --force: the guard of this run already passed, and no script or hook is copied there
  INSTALL_SECOND=1 CLAUDE_HOME="$h" bash "$SRC/install.sh" $([ "$APPLY" -eq 1 ] && echo --apply --force) ${ONLY:+--only "$ONLY"} || nfail=$((nfail+1))
done < <(second_homes)
[ "$nfail" -eq 0 ]
