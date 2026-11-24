#!/usr/bin/env bash
# selftest.sh: install into a temp CLAUDE_HOME and check the result. Touches nothing outside a mktemp directory
# (the install guard reads slots under the temp TMPDIR, never the real queue). Prints one summary line.
set -u
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export CLAUDE_HOME="$T/home" TMPDIR="$T/tmp"; mkdir -p "$TMPDIR"
for v in $(compgen -v TEAM_); do unset "$v"; done
unset FREEZE_FILE
total=0; failed=0
ok() { total=$((total+1)); if [ "$2" = 0 ]; then :; else failed=$((failed+1)); echo "FAIL: $1"; fi; }
I() { bash "$R/install.sh" "$@"; }

# 1 dry run writes nothing
out="$(I)"; ok "dry run exits 0" $?
[ ! -e "$CLAUDE_HOME" ]; ok "dry run writes nothing" $?
case "$out" in *"0 changed, 0 same"*) r=0 ;; *) r=1 ;; esac; ok "dry run reports everything new" $r
out="$(I --only agents)"; echo "$out" | grep -q '^new .*gate/' && r=1 || r=0; ok "--only agents lists only agents" $r

# 2 apply: every expected file lands
I --apply >/dev/null; ok "apply exits 0" $?
missing=0
for f in agents/*.md commands/*.md skills/master-dispatch/* gate/* hooks/*; do [ -f "$CLAUDE_HOME/$f" ] || { echo "missing: $f"; missing=1; }; done
for f in CLAUDE.team.md RTK.md AGENT-TEAM.md gate/team-setup.env gate/team-setup.env.example gate/config.sh gate/config.mjs; do [ -f "$CLAUDE_HOME/$f" ] || { echo "missing: $f"; missing=1; }; done
ok "every expected file installed" $missing
[ ! -e "$CLAUDE_HOME/CLAUDE.md" ] && [ ! -e "$CLAUDE_HOME/settings.json" ]; ok "CLAUDE.md and settings.json never created" $?

# 3 syntax of everything installed
bad=0
for f in $(find "$CLAUDE_HOME" -name '*.sh'); do bash -n "$f" 2>/dev/null || { echo "bash -n: $f"; bad=1; }; done
for f in $(find "$CLAUDE_HOME" -name '*.js' -o -name '*.mjs'); do node --check "$f" 2>/dev/null || { echo "node --check: $f"; bad=1; }; done
ok "bash -n and node --check on the installed tree" $bad
node "$CLAUDE_HOME/hooks/merge-guard.selftest.js" >/dev/null 2>&1; ok "merge-guard self-check" $?

# 4 config.sh and config.mjs resolve every key of the example
bad=0
keys="$(grep -oE '^TEAM_[A-Z_]+' "$R/config/team-setup.env.example")"
for k in $keys; do
  v="$(bash -c ". '$CLAUDE_HOME/gate/config.sh'; echo \"\${$k}\"")"; [ -n "$v" ] || { echo "config.sh: $k empty"; bad=1; }
done
v="$(bash -c ". '$CLAUDE_HOME/gate/config.sh'; echo \"\$TEAM_RDB_A_MYSQL/\$TEAM_RDB_A_REDIS/\$TEAM_WORKTREES_DIR\"")"
exp="$(bash -c ". '$R/config/team-setup.env.example'; echo \"\${TEAM_RDB_LANES%%:*}\"")"
case "$v" in "$exp/"*"/.claude/worktrees") ;; *) echo "config.sh derived values wrong: $v"; bad=1 ;; esac
mjs="$CLAUDE_HOME/gate/config.mjs"; command -v cygpath >/dev/null 2>&1 && mjs="$(cygpath -m "$mjs")"
a="$(node --input-type=module -e 'import {pathToFileURL} from "node:url"; const m = await import(pathToFileURL(process.argv[1]).href); console.log(m.team("TEAM_REPO") + "|" + m.team("TEAM_GH_REPO"))' "$mjs")"
b="$(bash -c ". '$CLAUDE_HOME/gate/config.sh'; echo \"\$TEAM_REPO|\$TEAM_GH_REPO\"")"
[ "$a" = "$b" ] || { echo "config.mjs ($a) differs from config.sh ($b)"; bad=1; }
ok "config.sh and config.mjs resolve the example keys" $bad
printf 'TEAM_RDB_LANES=""\n' > "$T/empty.env"
TEAM_SETUP_ENV="$T/empty.env" bash -c ". '$CLAUDE_HOME/gate/config.sh'; team_need TEAM_RDB_LANES" 2>/dev/null; [ $? -eq 2 ]; ok "team_need stops with exit 2 on a missing key" $?

# 5 second run: everything same, env kept
out="$(I)"; case "$out" in *"0 new, 0 changed,"*) r=0 ;; *) r=1 ;; esac; ok "second run reports 0 new, 0 changed" $r
echo "$out" | grep -q '^kept .*team-setup.env'; ok "second run keeps team-setup.env" $?

# 6 apply over an edited file leaves a backup
echo "# local edit" >> "$CLAUDE_HOME/agents/quick.md"
I | grep -q '^changed .*agents/quick.md'; ok "edited file shows as changed" $?
I --apply >/dev/null; ok "apply over changed file exits 0" $?
b="$(ls -d "$CLAUDE_HOME"/backup-team-setup-*/agents/quick.md 2>/dev/null | head -1)"
[ -n "$b" ] && grep -q '# local edit' "$b"; ok "backup holds the edited copy" $?
cmp -s <(tr -d '\r' < "$R/agents/quick.md") <(tr -d '\r' < "$CLAUDE_HOME/agents/quick.md"); ok "installed file matches the repo again" $?
echo "# local edit" >> "$CLAUDE_HOME/agents/quick.md"

# 7 guard: held slot and freeze file
mkdir -p "$TMPDIR/jt-slots/1"; echo $$ > "$TMPDIR/jt-slots/1/pid"
I --apply >/dev/null 2>&1; [ $? -eq 4 ]; ok "apply refused while a slot is held" $?
I --apply --force >/dev/null 2>&1; ok "--force overrides the held slot" $?
rm -rf "$TMPDIR/jt-slots"; echo "# local edit" >> "$CLAUDE_HOME/agents/quick.md"
printf '%s\nselftest\n' "$(( $(date +%s) + 600 ))" > "$CLAUDE_HOME/gate/freeze.txt"
I --apply >/dev/null 2>&1; [ $? -eq 4 ]; ok "apply refused during a freeze" $?
rm -f "$CLAUDE_HOME/gate/freeze.txt"

# 8 hook merge keeps other keys, dedupes, backs up
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({theme:"dark",hooks:{Stop:[{matcher:"*",hooks:[{type:"command",command:"node \"C:/old/.claude/hooks/checks.js\""}]}]}}))' "$CLAUDE_HOME/settings.json"
I --apply --merge-hooks --only hooks >/dev/null; ok "hook merge exits 0" $?
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const all = JSON.stringify(s.hooks);
const n = (all.match(/checks\.js/g) || []).length;
process.exit(s.theme === "dark" && n === 1 && all.includes("test-queue-wrap.js") && all.includes("agent-model-announce.js") ? 0 : 1);' "$CLAUDE_HOME/settings.json"; ok "merged settings.json is valid, keeps theme, no duplicate hook" $?
ls "$CLAUDE_HOME"/backup-team-setup-*/settings.json >/dev/null 2>&1; ok "settings.json backed up before the merge" $?
I --apply --merge-hooks --only hooks | grep -q 'nothing to add'; ok "second merge adds nothing" $?

# 9 byte budgets
sz1="$(wc -c < "$CLAUDE_HOME/commands/orchestrate.md")"; sz2="$(wc -c < "$CLAUDE_HOME/skills/master-dispatch/SKILL.md")"
[ "$sz1" -lt 28672 ]; ok "orchestrate.md under 28672 bytes ($sz1)" $?
[ "$sz2" -lt 16384 ]; ok "master-dispatch/SKILL.md under 16384 bytes ($sz2)" $?

if [ "$failed" -eq 0 ]; then echo "selftest: PASS ($total checks, 0 failed; orchestrate.md=$sz1 B, SKILL.md=$sz2 B)"; else echo "selftest: FAIL ($failed of $total checks failed)"; exit 1; fi
