#!/usr/bin/env bash
# install.sh: copy this repo's agent-team setup into ~/.claude (or $CLAUDE_HOME).
#
#   bash install.sh [--apply] [--force] [--merge-hooks] [--only agents|commands|skills|gate|hooks|claude]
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
# Line endings are ignored when comparing, so a CRLF copy of an identical file counts as "same".
# CLAUDE.md is special: it is installed as CLAUDE.team.md, never over your own CLAUDE.md. Add the line @CLAUDE.team.md to it.
# gate/team-setup.env is created from config/team-setup.env.example only when it does not exist yet.
set -u
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLAUDE_HOME="${CLAUDE_HOME:-$HOME/.claude}"
APPLY=0; FORCE=0; MERGE=0; ONLY=""

usage() { sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --force) FORCE=1 ;;
    --merge-hooks) MERGE=1 ;;
    --only) shift; ONLY="${1:-}" ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install: unknown argument '$1'" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
case "$ONLY" in ""|agents|commands|skills|gate|hooks|claude) ;; *) echo "install: --only takes agents|commands|skills|gate|hooks|claude" >&2; exit 2 ;; esac
want() { [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }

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
  for f in agents/*.md; do [ -f "$f" ] && echo "agents|$f|$f"; done
  for f in commands/*.md; do [ -f "$f" ] && echo "commands|$f|$f"; done
  for f in skills/master-dispatch/*; do [ -f "$f" ] && echo "skills|$f|$f"; done
  for f in gate/*; do [ -f "$f" ] && echo "gate|$f|$f"; done
  echo "gate|config/team-setup.env.example|gate/team-setup.env.example"
  for f in hooks/*; do [ -f "$f" ] && echo "hooks|$f|$f"; done
  echo "claude|claude/CLAUDE.md|CLAUDE.team.md"
  echo "claude|claude/RTK.md|RTK.md"
  echo "claude|claude/AGENT-TEAM.md|AGENT-TEAM.md"
}
same() { cmp -s <(tr -d '\r' < "$1") <(tr -d '\r' < "$2"); }
put() { # put <source> <dest>: temp name, then rename
  local tmp="$2.new.$$"
  mkdir -p "$(dirname "$2")" && cp "$1" "$tmp" && mv -f "$tmp" "$2" || { rm -f "$tmp"; return 1; }
}

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"; BK="$CLAUDE_HOME/backup-team-setup-$STAMP"
nnew=0; nchg=0; nsame=0; nfail=0
mode="DRY RUN (nothing is written; add --apply)"; [ "$APPLY" -eq 1 ] && mode="APPLY"
echo "install: $mode  repo=$SRC  target=$CLAUDE_HOME${ONLY:+  only=$ONLY}"
if [ "$APPLY" -eq 1 ] && [ "$FORCE" -eq 0 ]; then guard || exit $?; fi

while IFS='|' read -r scope rel dest; do
  want "$scope" || continue
  d="$CLAUDE_HOME/$dest"
  if [ ! -e "$d" ]; then st=new; elif same "$SRC/$rel" "$d"; then st=same; else st=changed; fi
  printf '%-8s %s\n' "$st" "$dest"
  case "$st" in new) nnew=$((nnew+1)) ;; changed) nchg=$((nchg+1)) ;; same) nsame=$((nsame+1)) ;; esac
  [ "$APPLY" -eq 1 ] && [ "$st" != same ] || continue
  if [ "$st" = changed ]; then
    mkdir -p "$(dirname "$BK/$dest")" && cp -p "$d" "$BK/$dest" || { echo "install: backup of $dest failed, file left alone" >&2; nfail=$((nfail+1)); continue; }
  fi
  put "$SRC/$rel" "$d" || { echo "install: writing $dest failed" >&2; nfail=$((nfail+1)); }
done < <(items)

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
for (const [ev, groups] of Object.entries(cur.hooks)) for (const g of groups) for (const h of (g.hooks || [])) have.add(ev + "|" + key(h.command));
const added = [];
for (const [ev, groups] of Object.entries(t.hooks)) {
  for (const g of groups) {
    const fresh = (g.hooks || []).filter(h => !have.has(ev + "|" + key(h.command)));
    if (!fresh.length) continue;
    cur.hooks[ev] = cur.hooks[ev] || [];
    let dst = cur.hooks[ev].find(x => x.matcher === g.matcher);
    if (!dst) { dst = Object.assign({}, g, { hooks: [] }); cur.hooks[ev].push(dst); }
    for (const h of fresh) { dst.hooks.push(h); have.add(ev + "|" + key(h.command)); added.push(ev + " [" + (g.matcher || "") + "] " + h.command); }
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

echo "summary: $nnew new, $nchg changed, $nsame same$([ "$nfail" -gt 0 ] && echo ", $nfail failed")"
[ "$APPLY" -eq 1 ] && [ "$nchg" -gt 0 ] && echo "backup:  $BK"
[ "$APPLY" -eq 0 ] && echo "dry run: nothing was written. Run again with --apply."
[ "$nfail" -eq 0 ]
