#!/usr/bin/env bash
# selftest.sh: install into a temp CLAUDE_HOME and check the result. Touches nothing outside a mktemp directory
# (the install guard reads slots under the temp TMPDIR, never the real queue). Prints one summary line.
# usage: bash scripts/selftest.sh            the parts that cover the files changed against origin/main (none changed: all)
#        bash scripts/selftest.sh --all      every part
#        bash scripts/selftest.sh <part>...  install, tools, receipt, split, keep, jt, td
# Fast selftest (owner 2026-12-15: one run took 10 to 15 minutes): the parts run at the same time, each as its own
# process with its own temp folder and install. A new section goes inside one `if part <name>` block.
set -u
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PARTS="install tools receipt split keep jt td"
# parts_of: the parts that cover the changed files on stdin. A file with no rule here means every part.
parts_of() {
  local f p=""
  while IFS= read -r f; do
    case "$f" in
      core/gate/check-receipt.sh|core/gate/diff-guard.mjs|core/gate/symbol-tests.mjs) p="$p receipt split keep" ;;
      core/gate/heavy.sh|core/gate/slots.sh|core/gate/testdeck-*|core/gate/jt-runlog.mjs) p="$p receipt split keep jt td" ;;
      core/gate/jt*|core/gate/rdb-lock*|core/gate/lanes-idle.sh) p="$p jt td" ;;
      core/gate/nit*|core/gate/issue-*|core/gate/late-log.sh|core/gate/own-prisma-client.sh|core/gate/gate.sh) p="$p tools" ;;
      core/gate/land.sh|core/gate/railway-read.sh|core/gate/sentry-read.sh|scripts/land-selftest.sh) p="$p install" ;;
      core/gate/merge-queue.*|scripts/queue-selftest.sh|core/gate/new-worktree.sh) p="$p install" ;;
      apps/testdeck/*) p="$p install" ;;   # its Rust code is tested by cargo test; the install part runs the --testdeck cases
      *.md|config/team-setup.env.example) p="$p install" ;;
      *) echo "$PARTS"; return ;;
    esac
  done
  [ -n "$p" ] || { echo "$PARTS"; return; }
  printf '%s\n' $p | sort -u | tr '\n' ' '
}
if [ -z "${SELFTEST_PART:-}" ]; then
  case "${1:-}" in
    --all) run="$PARTS" ;;
    "") run="$({ git -C "$R" diff --name-only origin/main -- && git -C "$R" ls-files --others --exclude-standard; } 2>/dev/null | parts_of)" ;;
    *) run="$*" ;;
  esac
  for p in $run; do case " $PARTS " in *" $p "*) ;; *) echo "selftest: no part '$p' (parts: $PARTS)"; exit 2 ;; esac; done
  out="$(mktemp -d)"; trap 'rm -rf "$out"' EXIT
  for p in $run; do SELFTEST_PART="$p" bash "${BASH_SOURCE[0]}" > "$out/$p" 2>&1 & done
  wait
  total=0; failed=0; sizes=""
  for p in $run; do
    grep -vE '^(part-result|part-sizes) ' "$out/$p"
    r="$(grep "^part-result $p " "$out/$p")" || { echo "FAIL: part $p ended without a result"; failed=$((failed+1)); continue; }
    read -r _ _ t f secs <<<"$r"; total=$((total+t)); failed=$((failed+f)); echo "part $p: $t checks, $f failed, $secs s"
    sizes="$sizes$(sed -n 's/^part-sizes /; /p' "$out/$p")"
  done
  if [ "$failed" -eq 0 ]; then echo "selftest: PASS ($total checks, 0 failed; parts: $(echo $run)$sizes)"; else echo "selftest: FAIL ($failed of $total checks failed; parts: $(echo $run))"; exit 1; fi
  exit 0
fi
part() { [ "$SELFTEST_PART" = "$1" ]; }
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export CLAUDE_HOME="$T/home" TMPDIR="$T/tmp"; mkdir -p "$TMPDIR"
for v in $(compgen -v TEAM_); do unset "$v"; done
unset FREEZE_FILE
export TEAM_FAKE_FREE_MB=999999   # #3462: worker counts and queue waits must not follow this PC's free RAM
export TESTDECK_PORT=9   # never the Testdeck broker of this PC: the install guard and the clients ask it
export TEAM_DIFF_GUARDS=off   # the receipt cases below have no base branch; the diff-guard cases turn it on
: > "$T/gitconfig"; export GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1   # no user git config, hooks or autocrlf in the temp repositories
total=0; failed=0
ok() { total=$((total+1)); if [ "$2" = 0 ]; then :; else failed=$((failed+1)); echo "FAIL: $1"; fi; }
I() { bash "$R/install.sh" "$@"; }

W() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
TW="$(W "$T")"
G() { git -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath="$TW/nohooks" "$@"; }

# Fixtures that more than one part uses.
export TEAM_RECEIPT_RESUME=0
mkdir -p "$T/bin" "$T/cr"; printf '[user]\n\tname = t\n\temail = t\n' > "$T/cr.gitconfig"
cat > "$T/bin/gh" <<'EOF'
#!/usr/bin/env bash
case "$1 $2" in "pr view") echo "$FAKE_PR_HEAD" ;; "pr comment") cat > "$FAKE_GH_OUT" ;; esac
EOF
chmod +x "$T/bin/gh"
crg() { GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 git -C "$T/cr" "$@"; }
crg init -q; echo one > "$T/cr/a.txt"; crg add a.txt; crg commit -q -m one; crh="$(crg rev-parse HEAD)"
cr() { ( cd "$T/cr" && PATH="$T/bin:$PATH" JT_SLOTS=8 TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r FAKE_GH_OUT="$T/cr.posted" TESTDECK_DISABLE="${TESTDECK_DISABLE-1}" GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$CLAUDE_HOME/gate/check-receipt.sh" "$@" 2>/dev/null ); }
mkdir -p "$T/cr/hd" "$T/tdbin" "$T/fjt"
printf 'a1.test.ts\na2.test.ts\n# a note\n\na3.test.ts\na4.test.ts\na5.test.ts\na6.test.ts\n' > "$T/cr/hd/big.txt"; printf 's1.test.ts\n' > "$T/cr/hd/small.txt"
cat > "$T/fakejt.sh" <<'EOF'
l=""; w=""; while [ "$#" -gt 0 ]; do case "$1" in --files-from) l="$2"; shift ;; --maxWorkers=*) w="${1#*=}" ;; esac; shift; done
d="$(mktemp -d "$FAKEJT_DIR/r.XXXX")"; n="$(grep -cvE '^[[:space:]]*(#|$)' "$l")"
echo "start $(date +%s) w=${w:-none} n=$n" >> "$FAKEJT_DIR/log"
grep -vE '^[[:space:]]*(#|$)' "$l" | awk 'BEGIN { printf "{\"testResults\":[" } { printf "%s{\"name\":\"/w/%s\"}", (NR > 1 ? "," : ""), $0 } END { print "]}" }' > "$d/result.json"
sleep 2; echo "jt: pass, full log $d/jest.log"; echo "Tests:       $n passed, $n total"
EOF
printf '#!/usr/bin/env bash\nprintf "%%s" "$FAKE_TD_STATUS"; [ -n "$FAKE_TD_STATUS" ]\n' > "$T/tdbin/curl"; chmod +x "$T/tdbin/curl"
printf 'while [ "$#" -gt 0 ]; do [ "$1" = --ran-list ] && list="$2"; shift; done\necho "ran $(grep -c . "$list")"\n' > "$T/relall.sh"
tdq='{"running":[],"queue":[],"gates_held":false,"paused":false,"user_mode":false,"foreign_busy":0,"load":{"ram_free_gb":12}}'
tdb='{"running":[{"kind":"jest"}],"queue":[],"gates_held":false,"paused":false,"user_mode":false,"foreign_busy":0,"load":{"ram_free_gb":12}}'
bigc="cd hd && bash $T/fakejt.sh --rdb --files-from big.txt"; smallc="cd hd && bash $T/fakejt.sh --rdb --files-from small.txt"
jone='{"numTotalTestSuites":1,"numPassedTestSuites":1,"numFailedTestSuites":0,"numPendingTestSuites":0,"numTotalTests":4,"numPassedTests":1,"numFailedTests":0,"numPendingTests":3,"numTodoTests":0,"testResults":[]}'
mkdir -p "$T/jtbin" "$T/jtrun"
cat > "$T/jtbin/npx" <<'EOF'
#!/usr/bin/env bash
for a in "$@"; do case "$a" in --outputFile=*) f="${a#--outputFile=}" ;; esac; done
[ -n "${FAKE_ARGS:-}" ] && printf '%s\n' "$@" > "$FAKE_ARGS"
[ -n "${FAKE_COUNT:-}" ] && echo run >> "$FAKE_COUNT"
[ -n "${FAKE_GITCFG:-}" ] && { git config --get core.fsmonitor; git config --get core.jtcaller; } > "$FAKE_GITCFG"
[ -n "${FAKE_LOG:-}" ] && printf '%s\n' "$FAKE_LOG"
[ -n "${FAKE_SLEEP:-}" ] && sleep "$FAKE_SLEEP"
printf "%s" "$FAKE_JSON" > "$f"
if [ -n "${FAKE_HANG:-}" ]; then sleep "$FAKE_HANG"; fi
exit "${FAKE_RC:-0}"
EOF
chmod +x "$T/jtbin/npx"
jt() { ( cd "$T/jtrun" && PATH="$T/jtbin:$PATH" TESTDECK_DISABLE=1 TEAM_SETUP_ENV="$T/none.env" bash "$CLAUDE_HOME/gate/jt.sh" "$@" 2>/dev/null ); }
printf 'a.test.js\n# a note\n\nsub/b.test.js\n' > "$T/jtrun/list.txt"; : > "$T/jtrun/empty.txt"

if part install; then
# 1 dry run writes nothing
out="$(I)"; ok "dry run exits 0" $?
[ ! -e "$CLAUDE_HOME" ]; ok "dry run writes nothing" $?
case "$out" in *"0 changed, 0 same"*) r=0 ;; *) r=1 ;; esac; ok "dry run reports everything new" $r
out="$(I --only agents)"; echo "$out" | grep -q '^new .*gate/' && r=1 || r=0; ok "--only agents lists only agents" $r

# 2 apply: every expected file lands
I --apply >/dev/null; ok "apply exits 0" $?
missing=0
for f in core/agents/*.md core/commands/*.md core/skills/master-dispatch/* core/gate/* core/hooks/*; do g="${f#core/}"; [ -f "$CLAUDE_HOME/$g" ] || { echo "missing: $g"; missing=1; }; done
for f in CLAUDE.team.md AGENT-TEAM.md gate/team-setup.env gate/team-setup.env.example gate/config.sh gate/config.mjs gate/project.team-setup.env.example; do [ -f "$CLAUDE_HOME/$f" ] || { echo "missing: $f"; missing=1; }; done
ok "every expected file installed" $missing
[ ! -e "$CLAUDE_HOME/CLAUDE.md" ]; ok "CLAUDE.md never created" $?
# a fresh settings.json holds only the team part of the template (hooks, plugins, marketplaces, the settings block)
node -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const t=JSON.parse(fs.readFileSync(process.argv[2],"utf8"));const allowed=new Set(["hooks","enabledPlugins","extraKnownMarketplaces",...Object.keys(t.settings||{})]);process.exit(Object.keys(s).every(k=>allowed.has(k))&&s.hooks?0:1)' "$CLAUDE_HOME/settings.json" "$R/settings/hooks.template.json"; ok "a fresh settings.json holds only the team part" $?
# the repo's own rule files for agents are never installed; --apply writes the generated TEAM-SETUP.md
[ ! -e "$CLAUDE_HOME/AGENTS.md" ] && ! I | grep -qE '(^| )(CLAUDE|AGENTS).md$' && [ -f "$R/CLAUDE.md" ] && [ -f "$R/AGENTS.md" ]; ok "the root CLAUDE.md and AGENTS.md are not installed" $?
head -1 "$R/CLAUDE.md" | grep -q 'never installs this file'; ok "the root CLAUDE.md says in its first line that it is not installed" $?
[ -f "$CLAUDE_HOME/TEAM-SETUP.md" ] && grep -q "^Installed version: $(tr -d '
' < "$R/VERSION")$" "$CLAUDE_HOME/TEAM-SETUP.md" && grep -q '^Repo commit: ' "$CLAUDE_HOME/TEAM-SETUP.md" && grep -q "^Repo path: " "$CLAUDE_HOME/TEAM-SETUP.md" && grep -q '^Installed at: .*(scope: all)' "$CLAUDE_HOME/TEAM-SETUP.md" && grep -q 'COPIES' "$CLAUDE_HOME/TEAM-SETUP.md"; ok "--apply writes TEAM-SETUP.md (version, commit, repo path, time, the copies rule)" $?
grep -q 'TEAM-SETUP.md' "$CLAUDE_HOME/CLAUDE.team.md"; ok "CLAUDE.team.md points agents to TEAM-SETUP.md" $?

# 3 syntax of everything installed
bad=0
for f in $(find "$CLAUDE_HOME" -name '*.sh'); do bash -n "$f" 2>/dev/null || { echo "bash -n: $f"; bad=1; }; done
for f in $(find "$CLAUDE_HOME" -name '*.js' -o -name '*.mjs'); do node --check "$f" 2>/dev/null || { echo "node --check: $f"; bad=1; }; done
ok "bash -n and node --check on the installed tree" $bad
node "$CLAUDE_HOME/hooks/merge-guard.selftest.js" >/dev/null 2>&1; ok "merge-guard self-check (incl. the project file, the check receipt, the latest verdict per reviewer and the PR body lines)" $?
node "$CLAUDE_HOME/gate/jt-projects.selftest.js" >/dev/null 2>&1; ok "jt-projects self-check (owners of the listed test files, none when a file has no named owner)" $?
node "$CLAUDE_HOME/hooks/secret-print-guard.selftest.js" >/dev/null 2>&1; ok "secret-print-guard self-check (a reader of a secrets file is refused, a substitution or an input redirect is not)" $?
node "$CLAUDE_HOME/hooks/worktree-guard.selftest.js" >/dev/null 2>&1; ok "worktree-guard self-check (git worktree remove and a recursive delete under the worktrees folder are refused, clean-worktrees.sh is not; learn S49-3)" $?
node -e 'const h=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).hooks.PreToolUse;process.exit(["Bash","PowerShell"].every(m=>JSON.stringify(h.filter(g=>g.matcher===m)).includes("worktree-guard.js"))?0:1)' "$CLAUDE_HOME/settings.json"; ok "worktree-guard is wired for Bash and PowerShell in a fresh settings.json" $?
node "$CLAUDE_HOME/hooks/role-guard.selftest.js" >/dev/null 2>&1; ok "role-guard self-check (no push, merge or release to the production branch on a developer's computer, the owner's needs their words; owner 2026-12-16)" $?
node -e 'const h=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).hooks.PreToolUse;const w=(m,f)=>JSON.stringify(h.filter(g=>g.matcher===m)).includes(f);process.exit(["Bash","PowerShell","Skill"].every(m=>w(m,"role-guard.js"))&&w("PowerShell","merge-guard.js")&&h.some(g=>/thread_launch/.test(g.matcher)&&JSON.stringify(g).includes("role-guard.js"))?0:1)' "$CLAUDE_HOME/settings.json"; ok "role-guard is wired for Bash, PowerShell, Skill and the thread launch, merge-guard for PowerShell, in a fresh settings.json" $?
node "$CLAUDE_HOME/hooks/batch-size-guard.selftest.js" >/dev/null 2>&1; ok "batch-size-guard self-check (a one-issue batch needs an ALONE line, a sweep thread is refused; owner 2026-12-16)" $?
node "$CLAUDE_HOME/hooks/helper-only.selftest.js" >/dev/null 2>&1; ok "helper-only self-check (a read helper runs its one script and text filters, nothing else; owner 2026-12-16)" $?
for a in railway sentry; do grep -q "hooks/helper-only.js.* $a-read.sh" "$CLAUDE_HOME/agents/$a.md" && grep -qx 'tools: Bash' "$CLAUDE_HOME/agents/$a.md" && grep -q 'OWNER-OK' "$CLAUDE_HOME/agents/$a.md"; ok "the $a helper is locked to its read script and asks for the owner's yes on production" $?; done
out="$(bash "$R/scripts/land-selftest.sh" 2>&1)"; rc=$?; [ $rc = 0 ] || echo "$out"; ok "land.sh, railway-read.sh and sentry-read.sh self-check (owner 2026-12-16)" $rc
out="$(bash "$R/scripts/queue-selftest.sh" 2>&1)"; rc=$?; [ $rc = 0 ] || echo "$out"; ok "merge-queue.sh self-check: a green group, a conflict, a red group that bisects, a migration PR refused, a dry run, ready (owner 2026-12-18)" $rc
node "$CLAUDE_HOME/hooks/group-lookups.selftest.js" >/dev/null 2>&1; ok "group-lookups self-check (two single look-ups in a row get the note, grouped ones do not; owner 2026-12-11)" $?
node "$CLAUDE_HOME/hooks/delivery-check.selftest.js" >/dev/null 2>&1; ok "delivery-check self-check (unpushed, wrong head, uncommitted edit)" $?
: > "$T/empty.gitconfig"; GIT_CONFIG_GLOBAL="$T/empty.gitconfig" GIT_CONFIG_NOSYSTEM=1 node "$CLAUDE_HOME/gate/clean-worktrees.selftest.js" >/dev/null 2>&1; ok "clean-worktrees self-check (locked and held worktrees are skipped whole; Windows only)" $?

# 4 config: two layers (project file > machine file > environment > default), bash and node agree
cfg_sh() { local d="$1"; shift; (cd "$d" && bash -c '. "$1"; shift; o=""; for k in "$@"; do o="$o${!k}|"; done; echo "$o"' _ "$CLAUDE_HOME/gate/config.sh" "$@"); }
cfg_mjs() { local d="$1"; shift; (cd "$d" && node --input-type=module -e 'import {pathToFileURL} from "node:url"; const m = await import(pathToFileURL(process.argv[1]).href); console.log(process.argv.slice(2).map(k => m.team(k)).join("|") + "|")' "$(W "$CLAUDE_HOME/gate/config.mjs")" "$@"); }
same_cfg() { # same_cfg <label> <expected> <cwd> <keys...>: config.sh and config.mjs both print <expected>
  local label="$1" exp="$2" d="$3" a b; shift 3
  a="$(cfg_sh "$d" "$@")"; b="$(cfg_mjs "$d" "$@")"
  if [ "$a" = "$exp" ] && [ "$b" = "$exp" ]; then ok "$label" 0; else ok "$label" 1; echo "  expected: $exp"; echo "  config.sh : $a"; echo "  config.mjs: $b"; fi
}
mkdir -p "$T/plain" "$T/proj/.claude"; git init -q -b main "$T/proj"
cat > "$T/old.env" <<'X'
TEAM_REPO="C:/old/repo"
TEAM_GH_REPO="old/repo"
TEAM_INTEGRATION_BRANCH="staging"
TEAM_SHARED_INSTALL_WORKTREE="wShared"
TEAM_GATE_WORKTREE="wGate"
TEAM_NITS_ISSUE="7"
TEAM_RDB_LANES="3308:6380 3309:6381 3310:6382 3311:6383"
X
# a machine that has only the old machine file: every key keeps working, derived values and new defaults are filled in
export TEAM_SETUP_ENV="$TW/old.env"
same_cfg "old machine file alone: every key resolves as before" "C:/old/repo|old/repo|staging|wShared|wGate|7|3308:6380 3309:6381 3310:6382 3311:6383|" "$T/plain" TEAM_REPO TEAM_GH_REPO TEAM_INTEGRATION_BRANCH TEAM_SHARED_INSTALL_WORKTREE TEAM_GATE_WORKTREE TEAM_NITS_ISSUE TEAM_RDB_LANES
[ "$(cfg_sh "$T/plain" TEAM_RDB_A_MYSQL TEAM_WORKTREES_DIR TEAM_REPORTS_DIR TEAM_CLAIM_LABEL TEAM_RDB_DB_NAME)" = "3308|C:/old/repo/.claude/worktrees|C:/old/repo/.claude/reports||app_test|" ]; ok "old machine file alone: derived values and new defaults" $?
# no file at all: defaults only
export TEAM_SETUP_ENV="$TW/missing.env"
[ "$(cfg_sh "$T/plain" TEAM_CLAIM_LABEL TEAM_INTEGRATION_BRANCH TEAM_RDB_DB_NAME TEAM_NITS_ISSUE TEAM_SETUP_REPO)" = "|staging|app_test|||" ]; ok "no file: defaults (no claim label, TEAM_SETUP_REPO empty)" $?
# layers: project beats machine beats environment
printf 'TEAM_CLAIM_LABEL="mach"\nTEAM_NITS_ISSUE="2"\nTEAM_GH_REPO="mach/repo"\n' > "$T/m.env"
cat > "$T/proj/.claude/team-setup.env" <<'X'
# project file: checked in
TEAM_CLAIM_LABEL="proj"
export TEAM_INTEGRATION_BRANCH=develop # trailing comment
TEAM_RDB_DB_NAME="projdb"
TEAM_JT_FIND_HINT="$(touch pwned-marker)"
TEAM_GATE_WORKTREE="wp"
TEAM_PARKED_ISSUE="9"
X
printf 'TEAM_GATE_WORKTREE="wp"\r\n' >> "$T/proj/.claude/team-setup.env"
export TEAM_SETUP_ENV="$TW/m.env" TEAM_CLAIM_LABEL=env TEAM_NITS_ISSUE=env TEAM_GH_REPO=env TEAM_RDB_START_DB=envcmd
same_cfg "project beats machine beats environment beats default (bash and node)" 'proj|2|mach/repo|envcmd|develop|projdb|wp|$(touch pwned-marker)|' "$T/proj" TEAM_CLAIM_LABEL TEAM_NITS_ISSUE TEAM_GH_REPO TEAM_RDB_START_DB TEAM_INTEGRATION_BRANCH TEAM_RDB_DB_NAME TEAM_GATE_WORKTREE TEAM_JT_FIND_HINT
[ ! -e "$T/proj/pwned-marker" ]; ok "the project file is parsed, never run" $?
printf 'TEAM_PARKED_ISSUE="8"\n' >> "$T/m.env"; same_cfg "the parked list is a project key: project 9 beats machine 8, the machine file answers outside" "9|" "$T/proj" TEAM_PARKED_ISSUE; same_cfg "the parked list outside the project" "8|" "$T/plain" TEAM_PARKED_ISSUE
TEAM_CLAIM_LABEL_OWN="agent: me" same_cfg "a person's own claim label beats the project's" "agent: me|" "$T/proj" TEAM_CLAIM_LABEL
same_cfg "outside the project the machine file answers" "mach|2|mach/repo|envcmd|" "$T/plain" TEAM_CLAIM_LABEL TEAM_NITS_ISSUE TEAM_GH_REPO TEAM_RDB_START_DB
TEAM_REPO="$TW/proj" same_cfg "outside a repository the project file is found through TEAM_REPO" "proj|" "$T/plain" TEAM_CLAIM_LABEL
unset TEAM_CLAIM_LABEL TEAM_NITS_ISSUE TEAM_GH_REPO TEAM_RDB_START_DB
# TEAM_REPO defaults to the main working tree; a linked worktree reads the checked-in project file
echo x > "$T/proj/f"; G -C "$T/proj" add -A >/dev/null 2>&1; G -C "$T/proj" commit -q -m init >/dev/null 2>&1
G -C "$T/proj" worktree add -q -b wtb "$T/wt" >/dev/null 2>&1
exp="$(git -C "$T/proj" rev-parse --show-toplevel)"
same_cfg "TEAM_REPO defaults to the main working tree (from the repository)" "$exp|" "$T/proj" TEAM_REPO
same_cfg "TEAM_REPO defaults to the main working tree (from a linked worktree)" "$exp|proj|wp|" "$T/wt" TEAM_REPO TEAM_CLAIM_LABEL TEAM_GATE_WORKTREE
[ "$(cfg_sh "$T/wt" TEAM_WORKTREES_DIR)" = "$exp/.claude/worktrees|" ]; ok "TEAM_WORKTREES_DIR follows the defaulted TEAM_REPO" $?
# a branch's project file cannot move machine keys, and a fill-in key yields to the machine file
printf 'TEAM_SETUP_ENV="%s/evil.env"
TEAM_PROJECT_ENV="%s/evil.env"
TEAM_REPO="/evil"
TEAM_WORKTREES_DIR="/evil/wt"
TEAM_RDB_START_DB="evilcmd"
TEAM_INTEGRATION_BRANCH="+a:refs/heads/main"
TEAM_SHARED_INSTALL_WORKTREE=".."
' "$TW" "$TW" >> "$T/proj/.claude/team-setup.env"
printf 'TEAM_GATE_WORKTREE="wm"
' > "$T/m2.env"; export TEAM_SETUP_ENV="$TW/m2.env"
same_cfg "the project file cannot set machine keys; a fill-in key yields to the machine file" "$exp||wm|proj|" "$T/proj" TEAM_REPO TEAM_RDB_START_DB TEAM_GATE_WORKTREE TEAM_CLAIM_LABEL
same_cfg "a project value shaped like a refspec or a parent folder is dropped (the earlier valid line stays)" "develop||" "$T/proj" TEAM_INTEGRATION_BRANCH TEAM_SHARED_INSTALL_WORKTREE
[ "$(cfg_sh "$T/proj" TEAM_SETUP_ENV TEAM_WORKTREES_DIR)" = "$TW/m2.env|$exp/.claude/worktrees|" ]; ok "TEAM_SETUP_ENV and TEAM_WORKTREES_DIR ignore the project file" $?
unset TEAM_SETUP_ENV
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
cmp -s <(tr -d '\r' < "$R/core/agents/quick.md") <(tr -d '\r' < "$CLAUDE_HOME/agents/quick.md"); ok "installed file matches the repo again" $?
echo "# local edit" >> "$CLAUDE_HOME/agents/quick.md"

# 7 guard: held slot and freeze file. A held slot lets a set of only .md files through (rule text cannot break a running
# test) and refuses a set that holds a script; a freeze refuses both.
mkdir -p "$TMPDIR/jt-slots/1"; echo $$ > "$TMPDIR/jt-slots/1/pid"
out="$(I --apply 2>&1)"; rc=$?
[ $rc -eq 0 ] && echo "$out" | grep -q 'a test-queue slot is held.*every file to write is a .md file' && ! grep -q '# local edit' "$CLAUDE_HOME/agents/quick.md"; ok "a Markdown-only apply goes on while a slot is held, says why and writes the file" $?
echo "# local edit" >> "$CLAUDE_HOME/agents/quick.md"; echo "# local edit" >> "$CLAUDE_HOME/gate/slots.sh"
I --apply >/dev/null 2>&1; [ $? -eq 4 ] && grep -q '# local edit' "$CLAUDE_HOME/agents/quick.md"; ok "apply refused while a slot is held and the set holds a script, nothing written" $?
I --apply --force >/dev/null 2>&1; ok "--force overrides the held slot" $?
echo "# local edit" >> "$CLAUDE_HOME/agents/quick.md"
printf '%s\nselftest\n' "$(( $(date +%s) + 600 ))" > "$CLAUDE_HOME/gate/freeze.txt"
out="$(I --apply 2>&1)"; rc=$?
[ $rc -eq 4 ] && echo "$out" | grep -q 'a release freeze is active' && ! echo "$out" | grep -q 'the apply goes on' && grep -q '# local edit' "$CLAUDE_HOME/agents/quick.md"; ok "a Markdown-only apply is refused during a freeze, also while a slot is held" $?
rm -rf "$TMPDIR/jt-slots"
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
node -e 'const f=process.argv[1],s=JSON.parse(require("fs").readFileSync(f,"utf8"));s.hooks.PreToolUse=s.hooks.PreToolUse.filter(g=>g.matcher!=="PowerShell");require("fs").writeFileSync(f,JSON.stringify(s))' "$CLAUDE_HOME/settings.json"
I --apply --merge-hooks --only hooks >/dev/null
node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const ps=s.hooks.PreToolUse.filter(g=>g.matcher==="PowerShell");const bash=s.hooks.PreToolUse.filter(g=>g.matcher==="Bash");process.exit(ps.length===1&&JSON.stringify(ps).includes("secret-print-guard.js")&&JSON.stringify(bash).split("secret-print-guard.js").length===2?0:1)' "$CLAUDE_HOME/settings.json"; ok "hook merge adds a matcher block that is missing, although its hook already sits under another matcher" $?
# settings.json from the team template (owner 2026-11-29): --apply sets the team values and keeps the machine's own keys and entries
node -e 'const f=process.argv[1],s=JSON.parse(require("fs").readFileSync(f,"utf8"));Object.assign(s,{autoMode:{environment:["own"]},enabledPlugins:{"mine@local":true},extraKnownMarketplaces:{local:{source:{source:"directory",path:"x"}}},env:{OWN:"1",CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH:"9"},autoCompactWindow:1});require("fs").writeFileSync(f,JSON.stringify(s))' "$CLAUDE_HOME/settings.json"
out="$(I --apply --only hooks)"; rc=$?
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const ok = s.theme === "dark" && s.autoMode.environment[0] === "own" && s.enabledPlugins["mine@local"] === true && s.enabledPlugins["caveman@caveman"] === false
  && s.extraKnownMarketplaces.local && s.extraKnownMarketplaces["claude-kit"] && s.env.OWN === "1" && s.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH === "2"
  && s.permissions.defaultMode === "auto" && s.autoCompactWindow === 400000 && s.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW === "400000" && s.enableWorkflows === true;
process.exit(ok ? 0 : 1);' "$CLAUDE_HOME/settings.json" && [ "$rc" = 0 ] && echo "$out" | grep -q '^settings: merged '
ok "--apply sets the team values of settings.json and keeps the machine's own keys and entries (owner 2026-11-29)" $?
node -e 'const f=process.argv[1],s=JSON.parse(require("fs").readFileSync(f,"utf8"));s.autoCompactWindow=5;require("fs").writeFileSync(f,JSON.stringify(s))' "$CLAUDE_HOME/settings.json"
out="$(I --check --only hooks)"; rc=$?
I --apply --only hooks >/dev/null; out2="$(I --check --only hooks)"; rc2=$?
[ "$rc" = 1 ] && echo "$out" | grep -qx 'settings settings.json: set autoCompactWindow = 400000' && [ "$(echo "$out" | tail -1)" = "1 file(s) differ" ] && [ "$rc2" = 0 ] && [ "$out2" = "0 file(s) differ" ]
ok "--check lists a team value that drifted in settings.json, and --apply clears it (owner 2026-11-29)" $?

# 8a2 second accounts (owner 2026-12-16): TEAM_SECOND_HOMES gets the same agents, commands, skills, rules and settings from one run
printf 'TEAM_SECOND_HOMES="%s"\n' "$T/home2" >> "$CLAUDE_HOME/gate/team-setup.env"; mkdir -p "$T/home2"; echo '{"theme":"light"}' > "$T/home2/settings.json"
out="$(I --check)"; [ $? = 1 ] && echo "$out" | grep -q '^\[home2\] new .*commands/orchestrate.md' && [ "$(echo "$out" | grep -c 'file(s) differ')" = 1 ]; ok "--check counts the differences of a second account" $?
I | grep -q 'target=.*home2'; [ ! -e "$T/home2/commands" ]; ok "a dry run writes nothing to a second account" $?
I --apply >/dev/null; rc=$?
[ $rc = 0 ] && cmp -s "$CLAUDE_HOME/commands/orchestrate.md" "$T/home2/commands/orchestrate.md" && [ -f "$T/home2/agents/reviewer.md" ] && [ -f "$T/home2/skills/master-dispatch/SKILL.md" ] && grep -qx '@CLAUDE.team.md' "$T/home2/CLAUDE.md" && [ -f "$T/home2/CLAUDE.team.md" ] && [ ! -e "$T/home2/gate" ] && [ ! -e "$T/home2/hooks" ]; ok "--apply installs a second account without a second copy of the gate and hook scripts" $?
node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const c=s.hooks.PreToolUse.flatMap(g=>g.hooks.map(h=>h.command));process.exit(s.theme==="light"&&c.some(x=>x.includes("merge-guard.js"))&&c.every(x=>x.includes("$HOME/.claude/hooks/"))&&s.enabledPlugins["caveman@caveman"]===false?0:1)' "$T/home2/settings.json"; ok "a second account gets the same guards, from the one hooks folder, and keeps its own keys" $?
echo "# mine" >> "$T/home2/CLAUDE.md"; I --apply >/dev/null; grep -qx '# mine' "$T/home2/CLAUDE.md" && [ "$(I --check)" = "0 file(s) differ" ]; ok "a second run keeps the CLAUDE.md of a second account and reports no drift" $?
sed -i '/^TEAM_SECOND_HOMES=/d' "$CLAUDE_HOME/gate/team-setup.env"

# 8b --init-project: the project config from the example, only when missing
mkdir -p "$T/newproj"
I --init-project "$T/newproj" >/dev/null; ok "--init-project dry run exits 0" $?
[ ! -e "$T/newproj/.claude" ]; ok "--init-project dry run writes nothing" $?
I --apply --init-project "$T/newproj" >/dev/null; ok "--init-project --apply exits 0" $?
cmp -s <(tr -d '\r' < "$R/project-template/.claude/team-setup.env") <(tr -d '\r' < "$T/newproj/.claude/team-setup.env"); ok "--init-project writes the project example" $?
echo "TEAM_NITS_ISSUE=5" >> "$T/newproj/.claude/team-setup.env"
I --apply --init-project "$T/newproj" | grep -q '^kept'; ok "--init-project keeps an existing file" $?
grep -q 'TEAM_NITS_ISSUE=5' "$T/newproj/.claude/team-setup.env"; ok "--init-project never overwrites" $?
I --init-project "$T/no-such-folder" >/dev/null 2>&1; [ $? -eq 2 ]; ok "--init-project refuses a missing folder" $?

# 8c --check: drift list and count only, no queue slot needed, never writes
I --apply >/dev/null 2>&1; ok "apply before the drift check exits 0" $?
out="$(I --check)"; rc=$?
[ $rc -eq 0 ] && [ "$out" = "0 file(s) differ" ]; ok "--check on a matching install: exit 0, only the count" $?
echo "# drift" >> "$CLAUDE_HOME/agents/quick.md"; rm -f "$CLAUDE_HOME/hooks/checks.js"
mkdir -p "$TMPDIR/jt-slots/1"; echo $$ > "$TMPDIR/jt-slots/1/pid"
out="$(I --check)"; rc=$?
rm -rf "$TMPDIR/jt-slots"
[ $rc -eq 1 ] && [ "$(echo "$out" | wc -l | tr -d ' ')" = 3 ] && echo "$out" | grep -q '^changed .*agents/quick.md$' && echo "$out" | grep -q '^new .*hooks/checks.js$' && [ "$(echo "$out" | tail -1)" = "2 file(s) differ" ]; ok "--check lists changed and new files and a count, exit 1, even while a slot is held" $?
I --check --apply >/dev/null 2>&1; [ $? -eq 2 ]; ok "--check refuses --apply" $?
I --apply >/dev/null 2>&1; I --check >/dev/null; ok "apply clears the drift" $?
rm -f "$CLAUDE_HOME/TEAM-SETUP.md"; I --check >/dev/null; ok "--check ignores the generated TEAM-SETUP.md" $?
I --apply >/dev/null 2>&1; [ -f "$CLAUDE_HOME/TEAM-SETUP.md" ]; ok "--apply rewrites TEAM-SETUP.md" $?

# 8d check-generic.sh: no project names in tracked files
bash "$R/scripts/check-generic.sh" >/dev/null; ok "check-generic passes on this repo" $?
grep -q 'check-generic.sh' "$R/.githooks/pre-commit" && grep -q 'check-generic.sh' "$R/scripts/selftest.sh"; ok "check-generic runs from the pre-commit hook and the selftest" $?
word="$(grep -v -E '^[[:space:]]*(#|$)' "$R/scripts/generic-deny.txt" | head -1 | tr -d '\r')"
mkdir -p "$T/gen/scripts"; git init -q -b main "$T/gen"; cp "$R/scripts/check-generic.sh" "$R/scripts/generic-deny.txt" "$T/gen/scripts/"
printf 'mentions %s here\n' "$(echo "$word" | tr a-z A-Z)" > "$T/gen/a.txt"; printf 'history of %s\n' "$word" > "$T/gen/CHANGELOG.md"
out="$(bash "$T/gen/scripts/check-generic.sh")"; rc=$?
[ $rc -eq 1 ] && echo "$out" | grep -q "^a.txt:1: $word\$" && ! echo "$out" | grep -q '^CHANGELOG'; ok "check-generic flags a project name (any case) and skips CHANGELOG.md" $?
echo clean > "$T/gen/a.txt"; bash "$T/gen/scripts/check-generic.sh" >/dev/null; ok "check-generic passes when the name is gone" $?

# 8e project overlay: templates are copied once, every generic rule file names its overlay, the split map is complete
ov=0; for f in orchestrate agents; do [ -f "$T/newproj/.claude/team/$f.md" ] || { echo "missing overlay template: $f.md"; ov=1; }; done; [ "$ov" = 0 ]; ok "--init-project copies the overlay templates (orchestrate, agents)" $?
echo "# mine" >> "$T/newproj/.claude/team/agents.md"; I --apply --init-project "$T/newproj" | grep -q '^kept .*team/agents.md'; ok "--init-project keeps an existing overlay file" $?
grep -q '# mine' "$T/newproj/.claude/team/agents.md"; ok "--init-project never overwrites an overlay file" $?
bad=0
grep -q '.claude/team/orchestrate.md' "$R/core/commands/orchestrate.md" || bad=1
grep -q '.claude/team/orchestrate.md' "$R/core/skills/master-dispatch/SKILL.md" || bad=1
grep -q '.claude/team/agents.md' "$R/core/rules/CLAUDE.md" || bad=1
for a in "$R"/core/agents/*.md; do grep -q '.claude/team/agents.md' "$a" || { echo "no overlay pointer: $a"; bad=1; }; done
ok "orchestrate, SKILL, house rules and all agents point to the project overlay" $bad
# The learn step was retired on 2026-12-12 (owner decision): its files and settings are gone, the learned rules and their tags stay.
[ ! -e "$R/core/agents/learn.md" ] && [ ! -e "$R/core/skills/master-dispatch/learn.md" ] && [ ! -e "$R/core/gate/learn-ledger.mjs" ] && [ ! -e "$R/core/gate/learn-metrics.mjs" ] && [ ! -e "$R/project-template/.claude/team/learn.md" ] \
  && ! grep -rqiE 'learn step|learn-queue|learn-ledger|learn-metrics|learning-ledger|nit-ledger|learn-proposals|TEAM_SETUP_THREAD|TEAM_LEARN_LABEL|subagent_type: "learn"' "$R/core" "$R/config" "$R/project-template" "$R/settings" "$R/install.sh" \
  && grep -q '(learn B' "$R/core/commands/orchestrate.md" && grep -q '(learn R' "$R/core/rules/CLAUDE.md"; ok "the learn step is retired: no file, setting or instruction of it is left, and the learned rules keep their tags" $?
! grep -rqiE 'setup thread|weekly review|learn row|weekly question|learn-weekly' "$R/core/commands" "$R/core/orchestrate" "$R/core/skills" "$R/core/rules" "$R/core/agents" "$R/project-template"; ok "no instruction file names the setup thread, the weekly review or a learn row (prompt audit 2, NM1)" $?
bash "$R/scripts/check-split-map.sh" >/dev/null; ok "check-split-map: every old rule line has a row in docs/split-map.md" $?
grep -q 'check-split-map.sh' "$R/scripts/selftest.sh"; ok "selftest runs check-split-map" $?

# 8f third-party copies: marketplace file, notices rows, licence files, vendored skills and the link guard
node -e '
const fs = require("fs"), path = require("path");
const root = process.argv[1];
const m = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin/marketplace.json"), "utf8"));
const bad = [];
if (!m.name) bad.push("name");
if (!m.owner || !m.owner.name) bad.push("owner.name");
if (!Array.isArray(m.plugins) || !m.plugins.length) bad.push("plugins[]");
const listed = new Set();
for (const p of (m.plugins || [])) {
  if (!p.name || typeof p.source !== "string" || !p.source.startsWith("./")) { bad.push("plugin entry " + JSON.stringify(p.name)); continue; }
  listed.add(path.basename(p.source));
  const pj = path.join(root, p.source, ".claude-plugin/plugin.json");
  if (!fs.existsSync(pj)) { bad.push(p.source + " has no .claude-plugin/plugin.json"); continue; }
  const j = JSON.parse(fs.readFileSync(pj, "utf8"));
  if (j.name !== p.name) bad.push(p.name + " differs from plugin.json name " + j.name);
  if (p.version && j.version && p.version !== j.version) bad.push(p.name + " version " + p.version + " differs from plugin.json " + j.version);
}
for (const d of fs.readdirSync(path.join(root, "plugins"))) if (!listed.has(d)) bad.push("plugins/" + d + " is not in marketplace.json");
if (bad.length) { console.log(bad.join("\n")); process.exit(1); }' "$R"; ok "marketplace.json parses, has the required fields, every source holds a matching plugin.json and every plugins/ folder is listed" $?
bad=0
for d in "$R"/plugins/*/ "$R"/vendor/skills/*/ "$R"/vendor/playbooks/*/; do
  [ -d "$d" ] || continue
  n="$(basename "$d")"; rel="${d#"$R"/}"; rel="${rel%/}"
  grep -qF "\`$rel/\`" "$R/THIRD-PARTY-NOTICES.md" || { echo "no row in THIRD-PARTY-NOTICES.md: $rel"; bad=1; }
  ls "$d" | grep -qiE '^(licen[cs]e|copying)' || { echo "no licence file: $rel"; bad=1; }
done
ok "every folder under plugins/, vendor/skills/ and vendor/playbooks/ has a THIRD-PARTY-NOTICES.md row and a licence file" $bad
bad=0
for d in "$R"/vendor/skills/*/; do n="$(basename "$d")"; [ -f "$CLAUDE_HOME/skills/$n/SKILL.md" ] && [ -f "$CLAUDE_HOME/skills/$n/LICENSE" ] || { echo "not installed: skills/$n"; bad=1; }; done
ok "--apply installs every vendored skill to skills/<name>/ (SKILL.md and LICENSE)" $bad
bad=0; for d in "$R"/vendor/playbooks/*/; do n="$(basename "$d")"; diff -r "$d" "$CLAUDE_HOME/playbooks/$n" >/dev/null || { echo "not installed: playbooks/$n"; bad=1; }; grep -q "\`$n/" "$CLAUDE_HOME/playbooks/INDEX.md" || { echo "not in the index: playbooks/$n"; bad=1; }; done
ok "--apply installs every playbook, and playbooks/INDEX.md says when to open it" $bad
[ ! -e "$CLAUDE_HOME/plugins" ]; ok "the installer never copies plugins" $?
# a skill folder that is a link is never written through or replaced
vs="$(basename "$(ls -d "$R"/vendor/skills/*/ | head -1)")"
mkdir -p "$T/elsewhere"; echo keep > "$T/elsewhere/SKILL.md"
mv "$CLAUDE_HOME/skills/$vs" "$T/moved-$vs"
if MSYS=winsymlinks:nativestrict ln -s "$T/elsewhere" "$CLAUDE_HOME/skills/$vs" 2>/dev/null && [ -L "$CLAUDE_HOME/skills/$vs" ]; then
  out="$(I --apply --only skills)"; rc=$?
  [ $rc -eq 0 ] && echo "$out" | grep -q "^linked .*skills/$vs  (linked elsewhere, skipped)" && [ -L "$CLAUDE_HOME/skills/$vs" ] && [ "$(cat "$T/elsewhere/SKILL.md")" = keep ] && [ "$(ls "$T/elsewhere" | wc -l | tr -d ' ')" = 1 ]
  ok "a vendored skill whose target is a link is skipped with one line, never written through or replaced" $?
  [ "$(I --check 2>/dev/null | tail -1)" = "0 file(s) differ" ]; ok "--check skips a linked skill and still counts 0" $?
  rm -f "$CLAUDE_HOME/skills/$vs"
else
  rm -rf "$CLAUDE_HOME/skills/$vs"   # ln -s fell back to a plain copy here (no symlink right): drop it and try a junction, which needs no right
  if command -v powershell.exe >/dev/null 2>&1 && command -v cygpath >/dev/null 2>&1 \
     && powershell.exe -NoProfile -Command "New-Item -ItemType Junction -Path '$(cygpath -w "$CLAUDE_HOME/skills/$vs")' -Target '$(cygpath -w "$T/elsewhere")'" >/dev/null 2>&1; then
    out="$(I --apply --only skills)"; rc=$?
    [ $rc -eq 0 ] && echo "$out" | grep -q "^linked .*skills/$vs  (linked elsewhere, skipped)" && [ -d "$CLAUDE_HOME/skills/$vs" ] && [ "$(cat "$T/elsewhere/SKILL.md")" = keep ] && [ "$(ls "$T/elsewhere" | wc -l | tr -d ' ')" = 1 ]
    ok "a vendored skill whose target is a junction is skipped with one line, never written through or replaced" $?
    [ "$(I --check 2>/dev/null | tail -1)" = "0 file(s) differ" ]; ok "--check skips a junction skill and still counts 0" $?
    cmd //c rmdir "$(cygpath -w "$CLAUDE_HOME/skills/$vs")" >/dev/null 2>&1   # removes the junction only, never rm -rf through it
    [ ! -e "$CLAUDE_HOME/skills/$vs" ] && [ "$(cat "$T/elsewhere/SKILL.md")" = keep ]; ok "the junction is removed and its target is untouched" $?
  else
    echo "SKIP: link guard not tested (no symbolic link and no junction can be made here)"
  fi
fi
mv "$T/moved-$vs" "$CLAUDE_HOME/skills/$vs"
I --check >/dev/null; ok "the install matches the repo again after the link test" $?
fi

if part tools; then
I --apply >/dev/null
# 8b1 diff-guard.mjs (owner decisions 2026-11-29): test weakening and shortcuts on the added lines of a branch. Each
# guard has a fixture diff that must fail and one that must pass; a line that existed on the base is never flagged.
dg_repo() {  # dg_repo <dir>: a repository with branch main (the base) and a test file, a snapshot and a source file
  rm -rf "$1"; mkdir -p "$1/src/__snapshots__" && cd "$1" && git init -q -b main . && git config user.email t@t && git config user.name t
  printf '%s\n' "it('adds', () => {" '  expect(add(1, 2)).toEqual(3);' '  expect(add(0, 0)).toEqual(0);' '  expect(add(-1, 1)).toEqual(0);' '});' > src/a.test.ts
  printf '%s\n' 'exports[`a 1`] = `"old"`;' > src/__snapshots__/a.test.ts.snap
  printf '%s\n' 'export const x = y as unknown as number;' 'export function f() {' '  return 1;' '}' > src/x.ts
  git add -A && git commit -qm base && git checkout -qb feat
}
dg() { ( cd "$1" && TEAM_SETUP_ENV="$T/dg-none.env" node "$CLAUDE_HOME/gate/diff-guard.mjs" --base main "${@:2}" 2>&1 ); }
: > "$T/dg-none.env"
( dg_repo "$T/dg1"
  printf '%s\n' "it('adds', () => {" '  expect(add(1, 2)).toBeDefined();' '  expect(add(0, 0)).toEqual(0);' '});' "it.skip('later', () => {});" 'jest.setTimeout(60000);' > src/a.test.ts
  printf '%s\n' 'exports[`a 1`] = `"new"`;' > src/__snapshots__/a.test.ts.snap
  git commit -qam weaken ) >/dev/null 2>&1
out="$(dg "$T/dg1")"; rc=$?
( [ "$rc" = 1 ] || exit 1; for k in 'TEST-EXPECT src/a.test.ts: 1 fewer' 'TEST-LOOSE src/a.test.ts:2:' 'TEST-SKIP src/a.test.ts:5: added it.skip' 'TEST-TIMEOUT src/a.test.ts:6: timeout 60000 added' 'TEST-GOLDEN src/__snapshots__/a.test.ts.snap'; do echo "$out" | grep -qF "$k" || exit 1; done ); ok "diff-guard fails fewer expects, a loosened matcher, a new skip, a new timeout and a changed snapshot" $?
printf '%s\n' 'Summary.' '' '## Test changes' '- `src/a.test.ts`: the zero case moved to the sum table test, same asserts' '- `a.test.ts.snap`: the label text changed on purpose' '' '## Other' > "$T/dg1-body.md"
out="$(dg "$T/dg1" --body-file "$T/dg1-body.md")"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^NAMED TEST-EXPECT src/a.test.ts' && echo "$out" | grep -q '^NAMED TEST-GOLDEN' && echo "$out" | grep -q 'PASS.*5 named in Test changes'; ok "diff-guard passes test changes the PR body names with a reason in its Test changes section" $?
printf '%s\n' '## Test changes' '- src/a.test.ts' > "$T/dg1-bare.md"
out="$(dg "$T/dg1" --body-file "$T/dg1-bare.md")"; rc=$?; [ "$rc" = 1 ] && echo "$out" | grep -q "^TEST-EXPECT src/a.test.ts"; ok "diff-guard does not count a Test changes line that names the file without a reason" $?
( dg_repo "$T/dg2"
  printf '%s\n' "it('adds', () => {" '  expect(add(1, 2)).toEqual(3);' '  expect(add(0, 0)).toEqual(0);' '  expect(add(-1, 1)).toEqual(0);' '  expect(add(2, 2)).toEqual(4);' '});' > src/a.test.ts
  git commit -qam more ) >/dev/null 2>&1
out="$(dg "$T/dg2")"; rc=$?; [ "$rc" = 0 ] && echo "$out" | grep -q '^diff-guard: PASS (1 test files'; ok "diff-guard passes a test file that only gains expects" $?
( dg_repo "$T/dg3"
  printf '%s\n' 'export const x = y as unknown as number;' 'export function f() {' '  try { g(); } catch {}' '  const z = w as unknown as string;' '  // eslint-disable-next-line no-console' '  console.log(z);' '  try {' '    h();' '  } catch (e) {' '  }' '  p.catch(() => {});' '  return 1;' '}' > src/x.ts
  git commit -qam shortcuts ) >/dev/null 2>&1
out="$(dg "$T/dg3")"; rc=$?
[ "$rc" = 1 ] && [ "$(echo "$out" | grep -c '^SHORTCUT src/x.ts:')" = 5 ] && echo "$out" | grep -q '^SHORTCUT src/x.ts:4: `as unknown as`' && ! echo "$out" | grep -q '^SHORTCUT src/x.ts:1:'; ok "diff-guard fails added empty catches, as unknown as and eslint-disable, never a line the base had" $?
( dg_repo "$T/dg4"
  printf '%s\n' 'export const x = y as unknown as number;' 'export function f() {' '  // shortcut: g throws only on a closed socket, nothing to do' '  try { g(); } catch {}' '  const z = w as unknown as string; // shortcut: the lib types are wrong, upgrade at v3' '  // shortcut: debug output for the import run' '  // eslint-disable-next-line no-console' '  console.log(z);' '  return 1;' '}' > src/x.ts
  git commit -qam marked ) >/dev/null 2>&1
out="$(dg "$T/dg4")"; rc=$?; [ "$rc" = 0 ] && ! echo "$out" | grep -q '^SHORTCUT'; ok "diff-guard passes a shortcut with a shortcut: comment on the line or the line above" $?
rm -rf "$T/dg1" "$T/dg2" "$T/dg3" "$T/dg4" "$T/dg1-body.md" "$T/dg1-bare.md" "$T/dg-none.env"
# 8b0 nit-triage.mjs (owner decision 2026-11-29): extract takes only the open lines, merge ticks a medium, high or risky
# line only on a Sonnet verdict and refuses a malformed verdict, apply is a dry run until --apply and skips a changed line.
mkdir -p "$T/ntr"; : > "$T/ntr/none.env"
node -e '
const fs = require("fs"), d = process.argv[1];
fs.writeFileSync(d + "/issue7.json", JSON.stringify({ body: "intro\n- [ ] a.ts:3 - body line - fix - low - reasoned\n- [x] done line\n" }));
const c11 = { id: 11, body: "### From B1\r\n- [ ] b.ts:9 - wrong total - fix - medium - reproduced\r\n- [ ] c.ts:1 - naming - rename - low - reasoned [reason: risky: stock]\r\n- [ ] moved to #12 d.ts - x\r\n" };
fs.writeFileSync(d + "/comments7.json", JSON.stringify([[c11, { id: 12, body: "- [ ] e.ts:2 - style - x - low - reasoned" }]]));
fs.writeFileSync(d + "/comment11.json", JSON.stringify(c11));
fs.writeFileSync(d + "/comment12.json", JSON.stringify({ id: 12, body: "- [ ] e.ts:2 - style - x - low - reasoned (edited)" }));
' "$T/ntr"
cat > "$T/ntr/gh" <<'EOF'
d="$(dirname "$0")"
case "$*" in
  "api repos/o/r/issues/7") cat "$d/issue7.json" ;;
  "api --paginate --slurp repos/o/r/issues/7/comments?per_page=100") cat "$d/comments7.json" ;;
  "api repos/o/r/issues/comments/11") cat "$d/comment11.json" ;;
  "api repos/o/r/issues/comments/12") cat "$d/comment12.json" ;;
  "api -X PATCH repos/o/r/issues/7 --input -") cat > "$d/patch7.json" ;;
  "api -X PATCH repos/o/r/issues/comments/11 --input -") cat > "$d/patch11.json" ;;
  *) echo "gh: unexpected $*" >&2; exit 1 ;;
esac
EOF
nt() { ( cd "$T/ntr" && NIT_TRIAGE_GH="$T/ntr/gh" TEAM_SETUP_ENV="$T/ntr/none.env" node "$CLAUDE_HOME/gate/nit-triage.mjs" "$@" 2>&1 ); }
out="$(nt extract 7 --repo o/r --out t --chunk 2)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^#7: 4 open lines in 3 sources' && [ "$(wc -l < "$T/ntr/t-lines.jsonl")" = 4 ] && [ -s "$T/ntr/t-chunk-2.jsonl" ] && ! grep -q 'moved to\|done line\|\\r' "$T/ntr/t-lines.jsonl" && grep -q '"key":"7-11-1","repo":"o/r".*"risky":true' "$T/ntr/t-lines.jsonl"; ok "nit-triage extract takes the open lines of the body and every comment, not ticked or moved ones, without CR" $?
printf '%s\n' '{"key":"7-11-0","verdict":"worth","reason":"real","by":"haiku"}' '{"key":"7-11-1","verdict":"not-worth","reason":"cosmetic","by":"haiku"}' '{"key":"7-12-0","verdict":"not-worth","reason":"style","by":"haiku"}' > "$T/ntr/v1.jsonl"
out="$(nt sample --lines t-lines.jsonl --verdicts v1.jsonl --min 1)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^3 lines to re-check (2 medium, high or risky, 1 sampled)' && grep -q '"key":"7-11-1".*"first":{"verdict":"not-worth"' "$T/ntr/t-recheck.jsonl"; ok "nit-triage sample re-checks every medium, high or risky line plus a sample, with the first verdict" $?
printf '%s\n' '{"key":"7-body-0","verdict":"void","reason":"gone: file deleted","by":"sonnet"}' > "$T/ntr/v2.jsonl"
out="$(nt merge --lines t-lines.jsonl --verdicts v1.jsonl --verdicts v2.jsonl)"; rc=$?
[ "$rc" = 0 ] && grep -q '1 waiting for the Sonnet re-check' "$T/ntr/t-report.md" && grep -q '\*\*issue+batch\*\*' "$T/ntr/t-report.md" && ! grep -q '"key": "7-11-1"' "$T/ntr/t-plan.json" && [ "$(grep -c '"key"' "$T/ntr/t-plan.json")" = 2 ]; ok "nit-triage merge keeps a risky line open on a Haiku verdict alone and flags a medium reproduced line for an issue" $?
printf '%s\n' '{"key":"7-11-0","verdict":"maybe","reason":"x"}' > "$T/ntr/bad.jsonl"; rm -f "$T/ntr/t-report.md"
out="$(nt merge --lines t-lines.jsonl --verdicts bad.jsonl)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q 'verdict "maybe" is not void' && [ ! -e "$T/ntr/t-report.md" ]; ok "nit-triage merge refuses a malformed verdict and writes no report" $?
printf '%s\n' '{"key":"7-11-1","verdict":"not-worth","reason":"cosmetic","by":"sonnet"}' >> "$T/ntr/v2.jsonl"
nt merge --lines t-lines.jsonl --verdicts v1.jsonl --verdicts v2.jsonl >/dev/null
out="$(nt apply --plan t-plan.json)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^dry run: would tick 2 of 3; skipped 1' && [ ! -e "$T/ntr/patch7.json" ] && [ ! -e "$T/ntr/patch11.json" ]; ok "nit-triage apply without --apply is a dry run and writes nothing" $?
out="$(nt apply --plan t-plan.json --apply)"; rc=$?
node -e '
const fs = require("fs"), d = process.argv[1];
const b7 = JSON.parse(fs.readFileSync(d + "/patch7.json", "utf8")).body, b11 = JSON.parse(fs.readFileSync(d + "/patch11.json", "utf8")).body;
const ok = /^- \[x\] void: gone: file deleted \(triage \d{4}-\d\d-\d\d\) a\.ts:3 - body line/m.test(b7) && b7.includes("- [x] done line")
  && /\r\n- \[x\] won.t fix: cosmetic \(triage \d{4}-\d\d-\d\d\) c\.ts:1 - naming/.test(b11) && b11.includes("\r\n- [ ] b.ts:9 - wrong total") && b11.includes("- [ ] moved to #12");
process.exit(ok ? 0 : 1);
' "$T/ntr" && [ "$rc" = 0 ] && echo "$out" | grep -q '^skipped 7-12-0 (changed or ticked since extract)'; ok "nit-triage apply --apply ticks void and won't-fix lines with the reason, keeps CRLF and skips a line changed since extract" $?
printf '%s\n' '- [ ] f.ts:1 - same rule as g.ts in other words - merge them - medium - reasoned' '- [ ] h.ts:2 - long name - shorten - low - reasoned' > "$T/ntr/audit.md"
out="$(nt extract --file audit.md --repo o/r --out a)"; rc=$?
printf '%s\n' '{"key":"file-0","verdict":"worth","reason":"real duplicate","by":"sonnet"}' '{"key":"file-1","verdict":"not-worth","reason":"cosmetic","by":"haiku"}' > "$T/ntr/va.jsonl"
nt merge --lines a-lines.jsonl --verdicts va.jsonl >/dev/null
out2="$(nt extract --file audit.md --repo o/r --out s --skip 'h\.ts')"; rc2=$?
[ "$rc2" = 0 ] && echo "$out2" | grep -q '^skipped 1 lines that match --skip' && [ "$(wc -l < "$T/ntr/s-lines.jsonl" | tr -d ' ')" = 1 ] && grep -q '"text":"f.ts:1' "$T/ntr/s-lines.jsonl" && ! grep -q 'h.ts' "$T/ntr/s-chunk-1.jsonl"; ok "nit-triage extract --skip leaves out the lines a running batch holds (learn B504)" $?
[ "$rc" = 0 ] && echo "$out" | grep -q '^audit.md: 2 open lines' && [ "$(cat "$T/ntr/a-worth.md")" = '- [ ] f.ts:1 - same rule as g.ts in other words - merge them - medium - reasoned' ] && grep -q '"ticks": \[\]' "$T/ntr/a-plan.json"; ok "nit-triage extract --file triages a findings file, never ticks it, and writes the worth-it lines to post" $?
rm -rf "$T/ntr"
# 8b nits-lint.sh: an open line needs a reason tag and a cited place that exists (ref HEAD of this repository)
nl() { ( cd "$R" && unset TEAM_SETUP_ENV && NITS_LINT_REF=HEAD bash "$CLAUDE_HOME/gate/nits-lint.sh" --stdin ); }
out="$(printf '%s\n' '- [ ] `README.md:3` - fine [reason: big: 60 lines]' '- [ ] README.md:999999 - past the end [reason: risky: auth]' '- [ ] `nope/missing.ts:4` - gone [reason: other-batch]' '- [ ] README.md:5 - no tag' '- [x] README.md:1 - ticked' '- [ ] old - moved to #12' '- [ ] no path at all [reason: big: 60 lines]' | nl)"; rc=$?
[ "$rc" = 1 ] && [ "$(echo "$out" | grep -c '^NO-TAG ')" = 1 ] && [ "$(echo "$out" | grep -c '^NO-FILE ')" = 1 ] && [ "$(echo "$out" | grep -c '^PAST-END ')" = 1 ]; ok "nits-lint flags a missing tag, a missing file and a line past the end, and nothing else" $?
printf '%s\n' '- [ ] `README.md:3` - fine [reason: big: 60 lines]' | nl >/dev/null; ok "nits-lint exits 0 on clean open lines" $?
printf '%s\n' '- [ ] `README.md:3` - a low live-check line, no open PR touches it [reason: open]' | nl >/dev/null; ok "nits-lint accepts the open reason tag (learn B713-1)" $?
out="$(printf '%s\n' '- [ ] `README.md:3` - x [reason: risky: auth]' '- [ ] `install.sh:3` - x [reason: risky]' '- [ ] `install.sh:3` - x [reason: risky: stock]' | nl)"; rc=$?
[ "$rc" = 1 ] && [ "$(echo "$out" | grep -c '^RISKY ')" = 2 ] && ! echo "$out" | grep -q 'stock'; ok "nits-lint lists a bare risky tag and a risky tag on a Markdown line (learn R171)" $?
# 8b2 nits-lint.sh --pr / --base (learn R192, #3335): a line on a file the PR changes goes back to the batch
mkdir -p "$T/nlr/bin"; printf 'x\nx\nx\n' > "$T/nlr/a.ts"; printf 'x\nx\nx\n' > "$T/nlr/b.ts"
( cd "$T/nlr" && G init -q -b main && G add a.ts b.ts && G commit -q -m base && G tag base && echo y >> a.ts && G commit -q -am change ) >/dev/null 2>&1
printf '#!/usr/bin/env bash\n[ "$1 $2" = "pr diff" ] && printf "a.ts\\r\\n"\n' > "$T/nlr/bin/gh"; chmod +x "$T/nlr/bin/gh"
nld() { ( cd "$T/nlr" && PATH="$T/nlr/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r NITS_LINT_REF=HEAD bash "$CLAUDE_HOME/gate/nits-lint.sh" --stdin "$@" 2>&1 ); }
out="$(printf '%s\n' '- [ ] `a.ts:2` - x - y - low - reasoned [reason: other-batch]' | nld --pr 42)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^IN-DIFF   `a.ts:2`.* - in-diff: fix it in this PR (PR #42)$'; ok "nits-lint --pr fails a line on a file the PR changes and names the PR (#3335 E1)" $?
out="$(printf '%s\n' '- [ ] a.ts:1 - x - y - low - reasoned' | nld --base base)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^IN-DIFF   a.ts:1 .*in-diff: fix it in this PR (diff base...HEAD)$'; ok "nits-lint --base fails an untagged line from git diff <ref>...HEAD (#3335 E1)" $?
out="$(printf '%s\n' '- [ ] `a.ts:2` - x - y - low - reasoned [reason: big: 60 lines, lock order of two services]' '- [ ] a.ts:1 - x - y - low - reasoned [reason: risky: migration]' | nld --pr 42)"; rc=$?
[ "$rc" = 0 ] && [ "$(echo "$out" | grep -c '^IN-DIFF-TAGGED ')" = 2 ] && echo "$out" | grep -q '^IN-DIFF-TAGGED \[reason: risky: migration\] a.ts:1 .*(PR #42)$' && ! echo "$out" | grep -q '^IN-DIFF   '; ok "nits-lint --pr passes an in-diff line whose risky or big tag names a lock-order or migration change and lists it with its tag (learn R193)" $?
out="$(printf '%s\n' '- [ ] `a.ts:2` - x - y - low - reasoned [reason: big: 60 lines]' '- [ ] a.ts:1 - x - y - low - reasoned [reason: risky: stock]' '- [ ] a.ts:3 - x - y - low - reasoned [reason: open]' | nld --pr 42)"; rc=$?
[ "$rc" = 1 ] && [ "$(echo "$out" | grep -c '^IN-DIFF   ')" = 3 ] && ! echo "$out" | grep -q '^IN-DIFF-TAGGED '; ok "nits-lint --pr refuses every in-diff line, low included, whose tag names no lock-order or migration change (learn B748-2)" $?
out="$(printf '%s\n' '- [ ] `b.ts:2` - x - y - low - reasoned [reason: other-batch]' | nld --pr 42)"; rc=$?
[ "$rc" = 0 ] && ! echo "$out" | grep -q 'IN-DIFF'; ok "nits-lint --pr passes a line outside the PR's files (#3335 E2)" $?
a="$(printf '%s\n' 'NITS: none' | nld --pr 42)"; ra=$?; b="$(printf '%s\n' 'NITS: none' | nld)"; rb=$?
c="$(printf '%s\n' '- [ ] `b.ts:9` - x [reason: big: 60 lines]' '- [ ] b.ts:1 - no tag' | nld --base base)"; rcc=$?; d="$(printf '%s\n' '- [ ] `b.ts:9` - x [reason: big: 60 lines]' '- [ ] b.ts:1 - no tag' | nld)"; rd=$?
out="$(printf '%s\n' '- [ ] a.ts:1 - x - y - medium - reasoned [reason: risky: stock]' '- [ ] `a.ts:2` - x - y - high - reproduced [reason: big: 60 lines]' | nld --pr 42)"; rc=$?
[ "$rc" = 1 ] && [ "$(echo "$out" | grep -c '^IN-DIFF-SEV ')" = 2 ] && echo "$out" | grep -q '^IN-DIFF-SEV \[reason: risky: stock\] a.ts:1 .*medium or high: fix it in this PR (PR #42)$'; ok "nits-lint --pr refuses a medium or high line in a file the PR changes, also when tagged risky or big (learn B486)" $?
[ "$ra" = 0 ] && [ "$rb" = 0 ] && [ "$rcc" = 1 ] && [ "$rd" = 1 ] && [ "$(echo "$c" | grep -v '^nits-lint:')" = "$(echo "$d" | grep -v '^nits-lint:')" ]; ok "nits-lint: NITS: none and out-of-diff lines give the same result with and without --pr or --base (#3335 E3, regression guard)" $?
nld --pr x </dev/null >/dev/null; [ "$?" = 2 ]; ok "nits-lint refuses a PR number that is not a number" $?
# learn R248: a new comment states the size of a big park
out="$(printf '%s\n' '- [ ] b.ts:1 - x - y - low - reasoned [reason: big]' '- [ ] b.ts:1 - x - y - low - reasoned [reason: big: 1 line]' '- [ ] b.ts:1 - x - y - low - reasoned [reason: big: 30 lines]' '- [ ] b.ts:1 - x - y - low - reasoned [reason: big: 31 lines]' '- [ ] b.ts:1 - x - y - low - reasoned [reason: big: 4 files]' '- [ ] b.ts:1 - x - y - low - reasoned [reason: big: 1 files]' | nld)"; rc=$?
[ "$rc" = 1 ] && [ "$(echo "$out" | grep -c '^BIG-SIZE ')" = 4 ] && ! echo "$out" | grep '^BIG-SIZE ' | grep -q '31 lines\|4 files'; ok "nits-lint --stdin refuses a big park with no size or at most 30 lines in one file (learn R248)" $?
# learn R255: on a file the PR changes, the files that import it are no size
out="$(printf '%s\n' '- [ ] a.ts:1 - x - y - low - reasoned [reason: big: 191 files]' '- [ ] a.ts:1 - x - y - low - reasoned [reason: big: 191 files, 1 line]' '- [ ] a.ts:1 - x - y - low - reasoned [reason: big: 3 files, 60 lines, a migration]' '- [ ] b.ts:1 - x - y - low - reasoned [reason: big: 192 files]' | nld --pr 42)"; rc=$?
[ "$rc" = 1 ] && [ "$(echo "$out" | grep -c '^BIG-SIZE ')" = 2 ] && [ "$(echo "$out" | grep -c '^BIG-SIZE  a.ts:1 .*191 files.*the PR changes this file')" = 2 ]; ok "nits-lint --stdin --pr refuses a big park on a changed file with no line count over 30 (learn R255)" $?
fi

if part receipt; then
I --apply >/dev/null
# 8c check-receipt.sh: a receipt only for the pushed PR head, only when every command passes (a stand-in gh, no network)
# Receipt resume (owner 2026-12-13) is off for the cases below: they call the script many times on one head with the
# same commands, and every call must run them. The resume cases (8c-resume) turn it on with a state folder of their own.
out="$(FAKE_PR_HEAD="$crh" cr --dry-run 7 'echo "Tests:       3 passed, 3 total"' 'true')"; rc=$?
[ "$rc" = 0 ] && [ "$(echo "$out" | head -1)" = "Check: PASS (head $crh)" ] && echo "$out" | grep -q '^- PASS: `echo .*Tests:       3 passed' && [ ! -e "$T/cr.posted" ]; ok "check-receipt --dry-run prints the receipt and posts nothing" $?
FAKE_PR_HEAD="$crh" cr 7 'true' >/dev/null; rc=$?
[ "$rc" = 0 ] && [ "$(head -1 "$T/cr.posted")" = "Check: PASS (head $crh)" ]; ok "check-receipt posts the receipt when every command passes" $?
rm -f "$T/cr.posted"; out="$(FAKE_PR_HEAD="$crh" cr 7 'true' 'exit 3')"; rc=$?
[ "$rc" = 1 ] && [ ! -e "$T/cr.posted" ] && echo "$out" | grep -q '^- FAIL (exit 3): `exit 3`'; ok "check-receipt posts nothing when a command fails" $?
# 8c-group --group (owner 2026-12-18, the merge queue): HEAD is no PR head, no PR is read, nothing is posted, the receipt goes to stdout
rm -f "$T/cr.posted"; out="$(FAKE_PR_HEAD="not-the-head" cr --group 7,8 'echo "Tests:       3 passed, 3 total"')"; rc=$?
[ "$rc" = 0 ] && [ "$(echo "$out" | head -1)" = "Check: PASS (head $crh)" ] && echo "$out" | grep -q '^- PASS: `echo .*Tests:       3 passed' && [ ! -e "$T/cr.posted" ]; ok "check-receipt --group prints the group receipt for the worktree HEAD, reads no PR and posts nothing" $?
out="$(FAKE_PR_HEAD="not-the-head" cr --group 7,8 'true' 'exit 3')"; rc=$?
[ "$rc" = 1 ] && [ ! -e "$T/cr.posted" ] && echo "$out" | grep -q '^Check: FAIL' && echo "$out" | grep -q '^- FAIL (exit 3): `exit 3`'; ok "check-receipt --group fails the group receipt when a command fails" $?
out="$(cr --group 7,x 'true')"; rc=$?; [ "$rc" = 2 ]; ok "check-receipt --group refuses a group that is no list of PR numbers" $?
# 8c2 the receipt's diff guard line (owner 2026-11-29): a shortcut on an added line fails it, warn only reports it
crdg() { GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 git -C "$T/crd" "$@"; }
mkdir -p "$T/crd"; crdg init -q -b main; printf 'export const a = 1;\n' > "$T/crd/a.ts"; crdg add a.ts; crdg commit -q -m base; crdg update-ref refs/remotes/origin/main HEAD
printf 'export const a = b as unknown as number;\n' > "$T/crd/a.ts"; crdg commit -q -am shortcut; crdh="$(crdg rev-parse HEAD)"
crd() { ( cd "$T/crd" && PATH="$T/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r TEAM_INTEGRATION_BRANCH=main FAKE_PR_HEAD="$crdh" FAKE_GH_OUT="$T/crd.posted" GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$CLAUDE_HOME/gate/check-receipt.sh" --dry-run 7 "${1:-true}" 2>/dev/null ); }
out="$(TEAM_DIFF_GUARDS=block crd)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^- FAIL (exit 1): diff guards (test weakening, shortcuts): diff-guard: FAIL, 1 finding' && echo "$out" | grep -q '^  - SHORTCUT a.ts:1: `as unknown as`'; ok "check-receipt fails the receipt on a diff guard finding and lists it" $?
out="$(TEAM_DIFF_GUARDS=block crd 'touch ran.txt')"; rc=$?
[ "$rc" = 1 ] && [ ! -e "$T/crd/ran.txt" ] && echo "$out" | grep -q '^- FAIL (exit 1): diff guards'; ok "check-receipt runs the diff guard before any command: a finding ends the call with no command run (learn B562-1)" $?
out="$(TEAM_DIFF_GUARDS=warn crd)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^- WARN (exit 1): diff guards'; ok "check-receipt with TEAM_DIFF_GUARDS=warn reports a diff guard finding and still passes" $?
rm -rf "$T/crd"
# learn B653-1: the receipt runs the red-first check on the test files of the branch
crrg() { GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 git -C "$T/crr" "$@"; }
mkdir -p "$T/crr/tests"; crrg init -q -b main; printf 'export const a = 1;\n' > "$T/crr/a.ts"; crrg add a.ts; crrg commit -q -m base; crrg update-ref refs/remotes/origin/main HEAD
printf 'export const a = 2;\n' > "$T/crr/a.ts"; printf 'it("a", () => 1);\n' > "$T/crr/tests/a.test.ts"; crrg add -A; crrg commit -q -m "source and test together"; crrh="$(crrg rev-parse HEAD)"
crr() { ( cd "$T/crr" && PATH="$T/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r TEAM_INTEGRATION_BRANCH=main FAKE_PR_HEAD="$crrh" FAKE_GH_OUT="$T/crr.posted" GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$CLAUDE_HOME/gate/check-receipt.sh" --dry-run 7 'true' 2>/dev/null ); }
out="$(crr)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^- WARN (exit 1): red-first check: no failing run before the source change of tests/a.test.ts'; ok "check-receipt warns when a test file has no failing run before its source change (learn B653-1)" $?
out="$(TEAM_RED_FIRST_MODE=block crr)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^- FAIL (exit 1): red-first check'; ok "check-receipt TEAM_RED_FIRST_MODE=block fails the receipt on NO-RED (learn B653-1)" $?
out="$(TEAM_RED_FIRST_MODE=off crr)"; rc=$?
[ "$rc" = 0 ] && ! echo "$out" | grep -q 'red-first'; ok "check-receipt TEAM_RED_FIRST_MODE=off adds no red-first line (learn B653-1)" $?
rm -rf "$T/crr"
FAKE_PR_HEAD="0000000000000000000000000000000000000000" cr 7 'touch ran.txt' >/dev/null; rc=$?
[ "$rc" = 2 ] && [ ! -e "$T/cr/ran.txt" ] && [ ! -e "$T/cr.posted" ]; ok "check-receipt refuses, and runs nothing, when HEAD is not the PR head" $?
echo two > "$T/cr/a.txt"; FAKE_PR_HEAD="$crh" cr 7 'touch ran.txt' >/dev/null; rc=$?
[ "$rc" = 2 ] && [ ! -e "$T/cr/ran.txt" ]; ok "check-receipt refuses a modified tracked file" $?
crg checkout -q -- a.txt; FAKE_PR_HEAD="$crh" cr 7 'echo changed > a.txt' >/dev/null; rc=$?
[ "$rc" = 2 ] && [ ! -e "$T/cr.posted" ]; ok "check-receipt gives no receipt when the check changed a tracked file" $?
crg checkout -q -- a.txt; mkdir -p "$T/crrun"; printf '{"testResults":[{"name":"/w/tests/a.test.js"}]}' > "$T/crrun/result.json"
cat > "$T/relguard.sh" <<'EOF'
while [ "$#" -gt 0 ]; do [ "$1" = --ran-list ] && list="$2"; shift; done
echo "related 1, ran $(grep -c . "$list")"; grep -q 'a.test.js$' "$list"
EOF
jtline="echo 'jt: pass, full log $T/crrun/jest.log (run folder with result.json)'"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relguard.sh" cr --dry-run 7 "$jtline")"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^- PASS: related tests (guard on this head, 1 test files ran): related 1, ran 1$'; ok "check-receipt adds the related-tests line from the guard, fed with the files jt.sh ran" $?
printf '%s\n' 'echo "check-related-tests: route walkers run (2 of 2: a.walker, b.walker)"' 'echo "related 1, ran 0"' > "$T/relwalk.sh"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relwalk.sh" cr --dry-run 7 'true')"
echo "$out" | grep -A1 '^- PASS: related tests (guard on this head, 0 test files ran): related 1, ran 0$' | grep -q '^- INFO: check-related-tests: route walkers run (2 of 2: a.walker, b.walker)$'; ok "check-receipt prints the guard's route-walkers line under the related line (learn B718, #4059)" $?
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relguard.sh" TEAM_RELATED_TESTS_MODE=warn cr --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^Check: PASS' && echo "$out" | grep -q '^- WARN (exit 1): related tests (guard on this head, 0 test files ran)'; ok "check-receipt warns, in warn mode, when a related test did not run" $?
printf '%s\n' 'echo "capped: 1483 related files over $TEAM_RELATED_TESTS_CAP, checked direct importers and own area"' > "$T/relcap.sh"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relcap.sh" cr --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^- PASS: related tests, capped at 300 (guard on this head, 0 test files ran): capped: 1483 related files over 300'; ok "check-receipt hands the guard the cap (300) and marks a capped related-tests line" $?
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CAP=lots TEAM_RELATED_TESTS_CMD="bash $T/relcap.sh" cr --dry-run 7 'true')"
echo "$out" | grep -q '^- PASS: related tests, capped at 300 (' && ! echo "$out" | grep -q 'lots'; ok "check-receipt counts a cap that is no positive integer as 300 (learn B654)" $?
# owner 2026-12-14, the light per-PR check: TEAM_RELATED_TESTS_DIRECT=1 passes --direct to the guard
printf '%s\n' '[ "$1" = --direct ] && echo "all 0 direct related test file(s) were run" || echo "all 0 related test file(s) were run"' > "$T/reldirect.sh"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_DIRECT=1 TEAM_RELATED_TESTS_CMD="bash $T/reldirect.sh" cr --dry-run 7 'true')"
echo "$out" | grep -q '^- PASS: related tests, direct set (guard on this head, 0 test files ran): all 0 direct related'; ok "check-receipt passes --direct to the guard with TEAM_RELATED_TESTS_DIRECT=1" $?
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/reldirect.sh" cr --dry-run 7 'true')"
echo "$out" | grep -q '^- PASS: related tests (guard on this head, 0 test files ran): all 0 related'; ok "check-receipt calls the guard without --direct by default" $?
# learn R261: --with-related adds the files the guard names as not in the run
mkdir -p "$T/cr/tests"
cat > "$T/relwith.sh" <<'EOF'
while [ "$#" -gt 0 ]; do [ "$1" = --ran-list ] && list="$2"; shift; done
if grep -q "a.test.ts" "$list"; then echo "check-related-tests: all 2 related test file(s) were run"; exit 0; fi
echo "related set: 2"; printf 'RELATED TESTS not in the run (2 of 2):\n  tests/a.test.ts  (reads x as text)\n  tests/b.real.test.ts\nTip: add them\n' >&2; exit 1
EOF
cat > "$T/relrun.sh" <<'EOF'
while [ "$#" -gt 0 ]; do case "$1" in --files-from) f="$2" ;; --rdb) r=rdb ;; esac; shift; done
echo "Tests: ${r:-plain} $(tr '\n' ' ' < "$f")1 total"
EOF
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relwith.sh" TEAM_RELATED_RUN_CMD="bash $T/relrun.sh" TEAM_RELATED_RUN_DIR=tests TEAM_RELATED_RDB_PATTERN='\.real\.' TEAM_RELATED_TESTS_MODE=warn cr --with-related --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q 'Tests: plain a.test.ts 1 total' && echo "$out" | grep -q 'Tests: rdb b.real.test.ts 1 total'; ok "check-receipt --with-related adds the related files the guard lists, real-DB ones with --rdb, under the run folder (learn R261)" $?
FAKE_PR_HEAD="$crh" cr --with-related --dry-run 7 'true' >/dev/null; rc=$?
[ "$rc" = 2 ]; ok "check-receipt --with-related is refused without TEAM_RELATED_TESTS_CMD (learn R261)" $?
# a file that a --files-from command of the call already runs is not added again; a real-DB file in a plain list still runs with --rdb
mkdir -p "$T/listed"; cp "$T/relrun.sh" "$T/listed/jt.sh"; printf 'a.test.ts\nb.real.test.ts\n' > "$T/listed/l.txt"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relwith.sh" TEAM_RELATED_RUN_CMD="bash $T/relrun.sh" TEAM_RELATED_RUN_DIR=tests TEAM_RELATED_RDB_PATTERN='\.real\.' TEAM_RELATED_TESTS_MODE=warn cr --with-related --dry-run 7 "cd tests && bash $T/listed/jt.sh --files-from $T/listed/l.txt" 2>&1)"
echo "$out" | grep -q 'Tests: plain a.test.ts b.real.test.ts 1 total' && ! echo "$out" | grep -q 'Tests: plain a.test.ts 1 total' && echo "$out" | grep -q 'Tests: rdb b.real.test.ts 1 total'; ok "check-receipt --with-related does not add a file the call already runs from a list" $?
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relwith.sh" TEAM_RELATED_RUN_CMD="bash $T/relrun.sh" TEAM_RELATED_RUN_DIR=tests TEAM_RELATED_RDB_PATTERN='\.real\.' TEAM_RELATED_TESTS_MODE=warn cr --with-related --dry-run 7 "cd tests && bash $T/listed/jt.sh --files-from $T/listed/l.txt -t one" 2>&1)"
echo "$out" | grep -q 'Tests: plain a.test.ts 1 total' && echo "$out" | grep -q 'Tests: rdb b.real.test.ts 1 total'; ok "check-receipt --with-related still adds every file when the listed run is filtered" $?
# learn B794-3, B807-1: a related file that holds the real-database marker runs with --rdb although its path matches no pattern
printf 'import { db } from "../support/real-db";\n' > "$T/cr/tests/c.test.ts"; printf 'it("p", () => 1);\n' > "$T/cr/tests/a.test.ts"
printf '%s\n' 'printf "RELATED TESTS not in the run (2 of 2):\n  tests/a.test.ts\n  tests/c.test.ts\n" >&2; exit 1' > "$T/relwith2.sh"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relwith2.sh" TEAM_RELATED_RUN_CMD="bash $T/relrun.sh" TEAM_RELATED_RUN_DIR=tests TEAM_RELATED_RDB_GREP='support/real-db|TEST_DB_URL' TEAM_RELATED_TESTS_MODE=warn cr --with-related --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q 'Tests: plain a.test.ts 1 total' && echo "$out" | grep -q 'Tests: rdb c.test.ts 1 total'; ok "check-receipt --with-related runs a related file with --rdb when it holds the TEAM_RELATED_RDB_GREP marker (learn B794-3)" $?
rm -f "$T/cr/tests/c.test.ts" "$T/cr/tests/a.test.ts"
# learn B754-1, B794-2: a capped related set still runs the test files that name a changed file by its path, and the receipt names them
printf '%s\n' 'echo "related set of 900 is over the limit 300"; exit 3' > "$T/relcapw.sh"
crwg() { GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 git -C "$T/crw" "$@"; }
mkdir -p "$T/crw/tests" "$T/crw/src/svc"; crwg init -q -b main; printf 'export const a = 1;\n' > "$T/crw/src/svc/a.ts"
printf 'import { a } from "../src/svc/a";\nit("x", () => a);\n' > "$T/crw/tests/x.test.ts"; printf 'it("y", () => 1);\n' > "$T/crw/tests/y.test.ts"
crwg add -A; crwg commit -q -m base; crwg update-ref refs/remotes/origin/main HEAD
printf 'export const a = 2;\n' > "$T/crw/src/svc/a.ts"; crwg commit -q -am change; crwh="$(crwg rev-parse HEAD)"
out="$(cd "$T/crw" && PATH="$T/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r TEAM_INTEGRATION_BRANCH=main FAKE_PR_HEAD="$crwh" TESTDECK_DISABLE=1 TEAM_RED_FIRST_MODE=off TEAM_SYMBOL_TESTS_MODE=off GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 TEAM_RELATED_TESTS_CMD="bash $T/relcapw.sh" TEAM_RELATED_RUN_CMD="bash $T/relrun.sh" TEAM_RELATED_RUN_DIR=tests bash "$CLAUDE_HOME/gate/check-receipt.sh" --with-related --dry-run 7 'true' 2>/dev/null)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q 'Tests: plain x.test.ts 1 total' && echo "$out" | grep -q '^- INFO: related tests capped: 1 test file(s) that name a changed file by its path were added to the run: x.test.ts$' && ! echo "$out" | grep -q 'y.test.ts'; ok "check-receipt --with-related: a capped guard still runs the tests that name a changed file by its path and names them (learn B754-1)" $?
rm -rf "$T/crw"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relguard.sh" TEAM_RELATED_TESTS_MODE=block cr --delta --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && [ "$(echo "$out" | head -1)" = "Delta check: PASS (head $crh)" ] && ! echo "$out" | grep -q 'related tests'; ok "check-receipt --delta posts a delta receipt and runs no related-tests guard" $?
# learn B739-1: mask-secrets.sh masks the values of a folder of dummy key=value files, and key=value pairs of its input
mkdir -p "$T/ms"; printf 'user=demo-user\npassword=Dummy-Pass-123\nAPI_KEY="dummykey9876"\nnote=plain\n' > "$T/ms/a.txt"; printf 'dummytoken-abcdef\n' > "$T/ms/b.txt"
out="$(printf '%s\n' 'login as demo-user with Dummy-Pass-123' 'header x-api-key: dummykey9876' 'bare dummytoken-abcdef end' 'new_token=zzz999 other=1' '{"accessToken": "qqq777", "id": 5}' 'plain line, token count: 3' | MASK_SECRETS_DIR="$T/ms" bash "$CLAUDE_HOME/gate/mask-secrets.sh")"
[ "$out" = "$(printf '%s\n' 'login as demo-user with ***' 'header x-api-key: ***' 'bare *** end' 'new_token=*** other=1' '{"accessToken": "***", "id": 5}' 'plain line, token count: 3')" ]; ok "mask-secrets masks the secret values of the folder and key=value pairs of the input, and leaves other text (dummy values; learn B739-1)" $?
out="$(printf 'a\npassword=abc12345\n' | MASK_SECRETS_DIR="$T/no-such-dir" bash "$CLAUDE_HOME/gate/mask-secrets.sh")"; [ "$out" = "$(printf 'a\npassword=***')" ]; ok "mask-secrets masks by key when the secrets folder is missing" $?
# learn B835-1: the WARN line of the project's untested-changes command is part of the receipt and never blocks it
out="$(FAKE_PR_HEAD="$crh" TEAM_UNTESTED_CHANGES_CMD="echo 'checked 3 files'; echo 'WARN: 2 changed source file(s) have no test in this PR: a.ts, b.ts'; echo done" cr --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^Check: PASS' && echo "$out" | grep -q '^- WARN (exit 0): untested changes: 2 changed source file(s) have no test in this PR: a.ts, b.ts$'; ok "check-receipt adds the WARN line of TEAM_UNTESTED_CHANGES_CMD and still passes (learn B835-1)" $?
out="$(FAKE_PR_HEAD="$crh" TEAM_UNTESTED_CHANGES_CMD="echo 'every changed file has a test'" cr --dry-run 7 'true')"; out2="$(FAKE_PR_HEAD="$crh" cr --dry-run 7 'true')"; out3="$(FAKE_PR_HEAD="$crh" TEAM_UNTESTED_CHANGES_CMD="echo 'WARN: x'" cr --delta --dry-run 7 'true')"
echo "$out" | grep -q '^- PASS: untested changes: every changed file has a test$' && ! echo "$out2$out3" | grep -q 'untested changes'; ok "check-receipt: a clean untested-changes run is a PASS line; no key or a delta check adds no line (learn B835-1)" $?
# learn R263: the project's core-paths line is part of the receipt and never blocks it
out="$(FAKE_PR_HEAD="$crh" TEAM_CORE_PATHS_CMD="echo '  a.ts'; echo 'core: TOUCHED 1 file(s): a.ts'" cr --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^- INFO: core paths: core: TOUCHED 1 file(s): a.ts$'; ok "check-receipt adds the last line of TEAM_CORE_PATHS_CMD (learn R263)" $?
out="$(FAKE_PR_HEAD="$crh" TEAM_CORE_PATHS_CMD="echo no-such-ref; exit 2" cr --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^Check: PASS' && echo "$out" | grep -q '^- WARN (exit 2): core paths: no-such-ref$'; ok "check-receipt passes with a WARN line when TEAM_CORE_PATHS_CMD fails (learn R263)" $?
# Parallel lanes (owner 2026-11-26): a jt.sh, a heavy.sh and a plain command overlap; the receipt keeps the given order.
# Overlap is read from the start times (spread at most 2 s; serial would be 6 s or more), not the wall clock, which a
# loaded machine stretched past a fixed limit for the old and the new script alike (learn R196).
rm -f "$T/crpar.log"
out="$(FAKE_PR_HEAD="$crh" cr --dry-run 7 "date +%s >> $T/crpar.log; echo jt.sh-a; echo 'Tests:       1 passed, 1 total'; sleep 3" "date +%s >> $T/crpar.log; echo heavy.sh-b; sleep 3" "date +%s >> $T/crpar.log; sleep 3; echo plain-c")"; rc=$?
took="$(sort -n "$T/crpar.log" | awk 'NR == 1 { a = $1 } { b = $1 } END { print (NR == 3 ? b - a : 99) }')"
[ "$rc" = 0 ] && [ "$took" -le 2 ] && [ "$(echo "$out" | grep '^- PASS' | grep -o 'jt.sh-a\|heavy.sh-b\|plain-c' | uniq | tr "
" " ")" = "jt.sh-a heavy.sh-b plain-c " ]; ok "check-receipt runs jt.sh, heavy.sh and other commands at the same time, receipt lines in the given order (starts ${took}s apart)" $?
SECONDS=0; out="$(FAKE_PR_HEAD="$crh" cr --dry-run --serial 7 'echo jt.sh-a; echo "Tests:       1 passed, 1 total"; sleep 3' 'echo heavy.sh-b; sleep 3')"; rc=$?; took=$SECONDS
[ "$rc" = 0 ] && [ "$took" -ge 6 ]; ok "check-receipt --serial runs the commands one after the other" $?
out="$(FAKE_PR_HEAD="$crh" cr --dry-run 7 'echo heavy.sh; sleep 1; exit 3' 'echo fine')"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^- FAIL (exit 3): `echo heavy.sh; sleep 1; exit 3`' && echo "$out" | grep -q '^- PASS: `echo fine`'; ok "check-receipt in parallel: a failed command still fails the call and posts nothing" $?
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relguard.sh" cr --dry-run 7 'true')"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^Check: FAIL' && echo "$out" | grep -q '^- FAIL (exit 1): related tests'; ok "check-receipt fails by default (block mode) when a related test did not run" $?
printf '%s\n' 'echo "related set of 900 is over the limit 300: narrowed to the 304 test(s) that import a changed file"; echo "related set of 900 is over the limit 300"; exit 3' > "$T/relover.sh"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relover.sh" cr --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^- CAPPED (exit 3): related tests, capped at 300, none compared (guard on this head, 0 test files ran): related set of 900 is over the limit 300$'; ok "check-receipt passes a guard that is over the cap (exit 3), states why and says none was compared" $?
printf '%s\n' 'echo "related set of 490 is over the limit 300: narrowed to the 138 test(s) that import a changed file" >&2; echo "all 138 ran"' > "$T/relnar.sh"
out="$(FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relnar.sh" cr --dry-run 7 'true')"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^- PASS: related tests, capped at 300, 490 related narrowed to 138 (guard on this head, 0 test files ran): all 138 ran$'; ok "check-receipt names the cap and both counts when the guard narrowed the set itself" $?
echo "earlier line" > "$T/cr-err.log"
( cd "$T/cr" && PATH="$T/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 FAKE_PR_HEAD="$crh" TEAM_RELATED_TESTS_CMD="bash $T/relover.sh" bash "$CLAUDE_HOME/gate/check-receipt.sh" --dry-run 7 'true' >/dev/null 2>>"$T/cr-err.log" )
grep -q '^earlier line$' "$T/cr-err.log" && grep -q 'related set of 900 is over the limit 300' "$T/cr-err.log"; ok "check-receipt keeps a log file that its stderr is appended to (no tee /dev/stderr)" $?
out="$(FAKE_PR_HEAD="$crh" cr --dry-run 7 'echo jt.sh; echo "jt: --maxWorkers=1"')"; rc1=$?
out2="$(FAKE_PR_HEAD="$crh" cr --dry-run 7 'echo jt.sh; echo "Tests:       0 passed, 0 total"')"; rc2=$?
[ "$rc1" = 1 ] && echo "$out" | grep -q '^- FAIL (no jest totals, learn R169)' && [ "$rc2" = 1 ] && echo "$out2" | grep -q '^Check: FAIL'; ok "check-receipt fails a jt.sh command with no jest totals or 0 tests (learn R169)" $?
# Fail fast (owner 2026-11-27): the real-DB set starts only after every cheap command passed; a red stops the rest.
rm -f "$T/ff.log"; out="$(FAKE_PR_HEAD="$crh" cr --dry-run 7 "echo jt.sh --rdb; echo \"Tests:       1 passed, 1 total\"; echo rdb >> $T/ff.log" "sleep 1; echo cheap >> $T/ff.log")"; rc=$?
[ "$rc" = 0 ] && [ "$(tr "\n" " " < "$T/ff.log")" = "cheap rdb " ]; ok "check-receipt runs the real-DB set (jt.sh --rdb) only after the cheap commands" $?
rm -f "$T/ff.log"; out="$(FAKE_PR_HEAD="$crh" cr --dry-run 7 "echo jt.sh --rdb; echo rdb >> $T/ff.log" 'exit 4' "sleep 1; echo later >> $T/ff.log")"; rc=$?
[ "$rc" = 1 ] && [ ! -e "$T/ff.log" ] && echo "$out" | grep -q '^- FAIL (exit 4): `exit 4`' && echo "$out" | grep -q '^- NOT RUN (fail fast: an earlier command failed): `echo jt.sh --rdb' && echo "$out" | grep -q '^- NOT RUN (fail fast: stopped, another command failed): `sleep 1; echo later'; ok "check-receipt stops at the first red: no later cheap command and no real-DB set starts" $?
rm -f "$T/ff.log"; out="$(FAKE_PR_HEAD="$crh" cr --dry-run --serial 7 "echo jt.sh --rdb; echo rdb >> $T/ff.log" 'echo jt.sh; echo "jt: --maxWorkers=1"')"; rc=$?
[ "$rc" = 1 ] && [ ! -e "$T/ff.log" ] && echo "$out" | grep -q '^- FAIL (no jest totals'; ok "check-receipt --serial: a jt.sh run with no totals also stops the real-DB set" $?
# learn R196: heavy.sh commands of the same `cd <dir>` run one after the other (a type check and next build raced).
mkdir -p "$T/cr/hd"; rm -f "$T/hd.log"
FAKE_PR_HEAD="$crh" cr --dry-run 7 "cd hd && echo heavy.sh; echo s1 >> $T/hd.log; sleep 2; echo e1 >> $T/hd.log" "cd hd && echo heavy.sh; echo s2 >> $T/hd.log; sleep 2; echo e2 >> $T/hd.log" >/dev/null; rc=$?
[ "$rc" = 0 ] && [ "$(tr '\n' ' ' < "$T/hd.log")" = "s1 e1 s2 e2 " ]; ok "check-receipt runs heavy.sh commands of the same cd folder one after the other (learn R196)" $?
# learn B482: the folder also counts inside `heavy.sh sh -c "cd <dir> && ..."`, with or without a trailing slash
rm -f "$T/hd.log"
FAKE_PR_HEAD="$crh" cr --dry-run 7 "echo heavy.sh; sh -c \"cd hd/ && echo s1 >> $T/hd.log; sleep 2; echo e1 >> $T/hd.log\"" "echo heavy.sh; sh -c \"cd hd && echo s2 >> $T/hd.log; sleep 2; echo e2 >> $T/hd.log\"" >/dev/null; rc=$?
[ "$rc" = 0 ] && [ "$(tr '\n' ' ' < "$T/hd.log")" = "s1 e1 s2 e2 " ]; ok "check-receipt runs heavy.sh sh -c \"cd <dir> && ...\" commands of one folder one after the other (learn B482)" $?
# learn R196: a stopped call ends the process trees of its commands, after a TERM (traps) and after a hard kill (watchdog).
crk() {  # crk <kill mode>: 0 when the command's process is gone within 20 s after the call's shell is stopped
  rm -f "$T/crk.pid"
  ( cd "$T/cr" && PATH="$T/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 FAKE_PR_HEAD="$crh" exec bash "$CLAUDE_HOME/gate/check-receipt.sh" --dry-run 7 "echo \$\$ > $T/crk.pid; sleep 45; true" ) >/dev/null 2>&1 &
  local crp=$! w="" c _
  for _ in $(seq 1 50); do [ -s "$T/crk.pid" ] && break; sleep 0.2; done
  c="$(cat "$T/crk.pid" 2>/dev/null)"; [ -n "$c" ] || return 1
  if [ "$1" = term ]; then kill -TERM "$crp"
  else { read -r w < "/proc/$crp/winpid"; } 2>/dev/null; MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' taskkill /PID "$w" /F >/dev/null 2>&1; fi
  for _ in $(seq 1 40); do kill -0 "$c" 2>/dev/null || break; sleep 0.5; done
  kill -0 "$c" 2>/dev/null && { kill "$c" 2>/dev/null; return 1; }
  wait "$crp" 2>/dev/null
  # The receipt shell itself ends too: after a hard kill it spun forever on a lock in the removed run folder (one leftover
  # per selftest run). Its arguments name this run's own temp folder, so the match finds only its processes.
  local m="$(basename "$T")/crk.pid" left
  for _ in $(seq 1 40); do left="$(ps -ef | grep -F "$m" | grep -v grep | awk '{print $2}')"; [ -z "$left" ] && return 0; sleep 0.5; done
  kill $left 2>/dev/null; return 1
}
if command -v taskkill >/dev/null 2>&1; then
  crk term; ok "check-receipt ends its commands' process trees when it is stopped with a signal (learn R196)" $?
  crk hard; ok "check-receipt's watchdog ends its commands' process trees when its shell is killed without traps (learn R196)" $?
fi
fi

if part split; then
I --apply >/dev/null
# owner decision 234: on a quiet machine the largest --files-from real-DB list runs as 2 shards of 4 workers at once,
# with the other real-DB commands in a third lane beside them; a busy machine or a silent broker keeps the serial order.
crs() {  # crs <broker status>: one call with the big and the small real-DB list
  rm -f "$T/fjt/log"
  FAKE_TD_STATUS="$1" PATH="$T/tdbin:$PATH" TESTDECK_DISABLE= FAKEJT_DIR="$T/fjt" TEAM_RDB_SPLIT_MIN=6 FAKE_PR_HEAD="$crh" \
    TEAM_RELATED_TESTS_CMD="bash $T/relall.sh" cr --dry-run 7 "$bigc" "$smallc"
}
spread() { awk '{ print $2 }' "$T/fjt/log" | sort -n | awk 'NR == 1 { a = $1 } { b = $1 } END { print b - a }'; }
out="$(crs "$tdq")"; rc=$?
[ "$rc" = 0 ] && [ "$(echo "$out" | grep -v ': symbol tests: ' | grep -c '^- PASS: ')" = 4 ] \
  && [ "$(echo "$out" | sed -n 3p)" = "- PASS: \`$bigc\` (shard 1/2: 3 of 6 files, 4 workers): Tests:       3 passed, 3 total" ] \
  && [ "$(echo "$out" | sed -n 4p)" = "- PASS: \`$bigc\` (shard 2/2: 3 of 6 files, 4 workers): Tests:       3 passed, 3 total" ] \
  && [ "$(echo "$out" | sed -n 5p)" = "- PASS: \`$smallc\`: Tests:       1 passed, 1 total" ] \
  && echo "$out" | grep -q '^- PASS: related tests (guard on this head, 7 test files ran)' \
  && [ "$(grep -c 'w=4 n=3' "$T/fjt/log")" = 2 ] && grep -q 'w=none n=1' "$T/fjt/log" && [ "$(spread)" -le 1 ]
ok "check-receipt splits a large real-DB list into 2 shards of 4 workers on a quiet machine, one receipt line each, the related guard reads both (owner decision 234)" $?
out="$(crs "$tdb")"; rc1=$?; s1="$(spread)"; l1="$(grep -c 'w=none n=6' "$T/fjt/log")"
out2="$(crs "")"; rc2=$?; s2="$(spread)"; l2="$(grep -c 'w=none n=6' "$T/fjt/log")"
[ "$rc1" = 0 ] && [ "$rc2" = 0 ] && [ "$l1" = 1 ] && [ "$l2" = 1 ] && ! echo "$out$out2" | grep -q shard
ok "check-receipt does not split the real-DB list on a busy machine or when the broker does not answer (owner decision 234)" $?
# owner order 2026-12-07 (setup P4b): on a quiet machine the real-DB set starts together with the cheap commands; a red in
# either phase stops the running commands of the other one; a busy machine keeps the two phases in order.
pq() {  # pq <broker status> <cheap command> <real-DB command>: one call, both phases
  rm -f "$T/pp.log"
  FAKE_TD_STATUS="$1" PATH="$T/tdbin:$PATH" TESTDECK_DISABLE= FAKE_PR_HEAD="$crh" cr --dry-run 7 "$2" "$3"
}
ppc="echo cheap-start \$(date +%s) >> $T/pp.log; sleep 3; echo cheap-end >> $T/pp.log"
ppr="echo jt.sh --rdb; echo rdb-start \$(date +%s) >> $T/pp.log; sleep 3; echo rdb-end >> $T/pp.log; echo \"Tests:       1 passed, 1 total\""
t0=$SECONDS; out="$(pq "$tdq" "$ppc" "$ppr")"; rc=$?; el=$((SECONDS-t0))
[ "$rc" = 0 ] && [ "$(echo "$out" | head -1)" = "Check: PASS (head $crh)" ] && [ "$(echo "$out" | grep -c '^Check: ')" = 1 ] && [ "$(echo "$out" | grep -v ': symbol tests: ' | grep -c '^- PASS: ')" = 2 ]   && [ "$(head -2 "$T/pp.log" | grep -c -- -start)" = 2 ]
ok "check-receipt starts the real-DB set together with the cheap commands on a quiet machine, with one receipt (setup P4b)" $?
t0=$SECONDS; out="$(pq "$tdq" "sleep 2; exit 4" "echo jt.sh --rdb; echo rdb-start >> $T/pp.log; sleep 40; echo rdb-end >> $T/pp.log; echo \"Tests:       1 passed, 1 total\"")"; rc=$?; el=$((SECONDS-t0))
sleep 1
[ "$rc" = 1 ] && [ "$el" -lt 20 ] && grep -q '^rdb-start$' "$T/pp.log" && ! grep -q 'rdb-end' "$T/pp.log" && echo "$out" | grep -q '^Check: FAIL' && [ ! -e "$T/cr.posted" ]   && echo "$out" | grep -q '^- FAIL (exit 4): `sleep 2; exit 4`' && echo "$out" | grep -q '^- NOT RUN (fail fast: stopped, a command of the other phase failed): `echo jt.sh --rdb'
ok "check-receipt: a cheap red stops the running real-DB command and posts no receipt (setup P4b)" $?
t0=$SECONDS; out="$(pq "$tdq" "sleep 40; echo cheap-end >> $T/pp.log" "echo jt.sh --rdb; sleep 2; exit 5")"; rc=$?; el=$((SECONDS-t0))
[ "$rc" = 1 ] && [ "$el" -lt 20 ] && ! grep -q 'cheap-end' "$T/pp.log" 2>/dev/null && echo "$out" | grep -q '^- FAIL (exit 5): `echo jt.sh --rdb' && echo "$out" | grep -q '^- NOT RUN (fail fast: stopped, a command of the other phase failed): `sleep 40'
ok "check-receipt: a real-DB red stops the running cheap command (setup P4b)" $?
out="$(pq "$tdb" "$ppc" "$ppr")"; rc1=$?; g1="$(awk '/-start/ { print $2 }' "$T/pp.log" | sort -n | awk 'NR == 1 { a = $1 } { b = $1 } END { print b - a }')"
out2="$(TEAM_PARALLEL_PHASES=0 pq "$tdq" "$ppc" "$ppr")"; rc2=$?; g2="$(awk '/-start/ { print $2 }' "$T/pp.log" | sort -n | awk 'NR == 1 { a = $1 } { b = $1 } END { print b - a }')"
[ "$rc1" = 0 ] && [ "$rc2" = 0 ] && [ "$g1" -ge 3 ] && [ "$g2" -ge 3 ]
ok "check-receipt keeps the cheap-then-real-DB order on a busy machine and with TEAM_PARALLEL_PHASES=0 (setup P4b)" $?

# Setup T4 (owner 2026-12-15): every command of a phase starts at once; a plain command (no jt.sh, no heavy.sh) is admitted
# through the test broker like a heavy.sh command. A stand-in broker records every admission request.
mkdir -p "$T/adm" "$T/cr/hd"
cat > "$T/adm/curl" <<'EOF'
#!/usr/bin/env bash
body=""; url=""
while [ "$#" -gt 0 ]; do case "$1" in --data-binary) body="$2"; shift ;; http*) url="$1" ;; esac; shift; done
case "$url" in
  */acquire) printf '%s\n' "$body" >> "$ADM_LOG"; echo '{"status":"granted","ticket":1,"workers":2}' ;;
  */status) printf '%s' "${FAKE_TD_STATUS:-}" ;;
  */heartbeat) printf 200 ;;
esac
EOF
chmod +x "$T/adm/curl"
adm() { rm -f "$T/adm.log" "$T/t4.log"; ADM_LOG="$T/adm.log" PATH="$T/adm:$PATH" TESTDECK_DISABLE= FAKE_PR_HEAD="$crh" cr --dry-run "$@"; }
starts() { awk '{ print $2 }' "$T/t4.log" | sort -n | awk 'NR == 1 { a = $1 } { b = $1 } END { print (NR == '"$1"' ? b - a : 99) }'; }
mark() { printf 'echo %s $(date +%%s) >> %s; sleep 3' "$1" "$T/t4.log"; }
out="$(adm 7 "$(mark one)" "$(mark two)" "$(mark three)")"; rc=$?; sp="$(starts 3)"
[ "$rc" = 0 ] && [ "$sp" -le 2 ] && [ "$(grep -c . "$T/adm.log" 2>/dev/null)" = 3 ]; ok "check-receipt E1: plain commands start at once, each with its own broker admission (starts ${sp}s apart)" $?
chain() { printf 'cd hd && echo %s >> %s; sleep 2; echo e%s >> %s' "s$1" "$T/t4.log" "$1" "$T/t4.log"; }
out="$(adm 7 "$(chain 1)" "$(chain 2) # heavy.sh" "$(chain 3)")"; rc=$?
[ "$rc" = 0 ] && [ "$(tr '\n' ' ' < "$T/t4.log")" = "s1 e1 s2 e2 s3 e3 " ]; ok "check-receipt E2: plain and heavy.sh commands of one cd folder run one after the other in the given order" $?
jtc() { printf '%s; echo "Tests:       1 passed, 1 total" # jt.sh' "$(mark "$1")"; }
out="$(FAKE_TD_STATUS="$tdb" adm 7 "$(jtc one)" "$(jtc two)")"; rc=$?; sp="$(starts 2)"
[ "$rc" = 0 ] && [ "$sp" -le 2 ]; ok "check-receipt E3: the jt.sh commands of a phase start at once, also on a busy PC (starts ${sp}s apart)" $?
[ ! -s "$T/adm.log" ]; ok "check-receipt E3: a jt.sh command gets no admission from check-receipt (jt.sh takes its own)" $?
# E4: the admission of a plain command says what it needs (the broker keeps the promise: tsc and build flat, the other
# kinds per worker, so their RAM estimate is sent as the most workers).
out="$(adm 7 'echo npm run typecheck' 'echo npm run lint' 'echo node scripts/check-x.mjs')"; rc=$?
[ "$rc" = 0 ] && grep 'run typecheck' "$T/adm.log" | grep -q '"kind":"tsc"' && ! grep 'run typecheck' "$T/adm.log" | grep -q max_workers \
  && grep 'run lint' "$T/adm.log" | grep -q '"kind":"lint".*"max_workers":2}' && grep 'check-x' "$T/adm.log" | grep -q '"kind":"lint".*"max_workers":1}'
ok "check-receipt E4: a type check asks as tsc, a lint for 2 workers of RAM, any other plain command for 1" $?
out="$(TEAM_PLAIN_LINT_RAM_MB=2304 TEAM_PLAIN_RAM_MB=1500 adm 7 'echo npm run lint' 'echo node scripts/check-x.mjs')"
grep -q 'run lint.*"max_workers":3}' "$T/adm.log" && grep -q 'check-x.*"max_workers":2}' "$T/adm.log"; ok "check-receipt E4: TEAM_PLAIN_LINT_RAM_MB and TEAM_PLAIN_RAM_MB set the estimates" $?
t0=$SECONDS; out="$(adm 7 "sleep 2; exit 4" "sleep 30; echo late >> $T/t4.log")"; rc=$?; el=$((SECONDS-t0))
[ "$rc" = 1 ] && [ "$el" -lt 20 ] && [ ! -e "$T/t4.log" ] && [ ! -e "$T/cr.posted.t4" ] && echo "$out" | grep -q '^- FAIL (exit 4): `sleep 2; exit 4`' && echo "$out" | grep -q '^- NOT RUN (fail fast.*`sleep 30'
ok "check-receipt E5: the first red ends the call and the other command of the phase never finishes (regression guard)" $?
out="$(adm --serial 7 "$(chain 1)" "echo s2 >> $T/t4.log" "echo s3 >> $T/t4.log")"; rc=$?
[ "$rc" = 0 ] && [ "$(tr '\n' ' ' < "$T/t4.log")" = "s1 e1 s2 s3 " ]; ok "check-receipt E6: --serial runs plain commands one after the other in the given order (regression guard)" $?

fi

if part keep; then
I --apply >/dev/null
# 8c-resume check-receipt.sh receipt resume (owner 2026-12-13): a later call for the same PR on the same head keeps the
# commands that passed there and runs the rest. Every command appends a letter to a log, which shows what ran.
crkg() { GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 git -C "$T/crkeep" "$@"; }
mkdir -p "$T/crkeep/hd" "$T/crkrun" "$T/crkfjt"; crkg init -q; echo one > "$T/crkeep/a.txt"; crkg add a.txt; crkg commit -q -m one; crkh="$(crkg rev-parse HEAD)"
crkeep() { ( cd "$T/crkeep" && PATH="$T/bin:$PATH" JT_SLOTS=8 TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r TEAM_RECEIPT_RESUME="${CRK_RESUME:-1}" TEAM_TMP_DIR="$T/crktmp" FAKE_PR_HEAD="$(git rev-parse HEAD)" FAKE_GH_OUT="$T/crk.posted" TESTDECK_DISABLE="${TESTDECK_DISABLE-1}" GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$CLAUDE_HOME/gate/check-receipt.sh" "$@" 2>/dev/null ); }
krun() { tr '\n' ' ' < "$T/crk.log"; }
printf '{"testResults":[{"name":"/w/tests/a.test.js"}]}' > "$T/crkrun/result.json"
printf '%s\n' 'while [ "$#" -gt 0 ]; do [ "$1" = --ran-list ] && list="$2"; shift; done' 'echo "related 1, ran $(grep -c . "$list")"; grep -q "a.test.js$" "$list"' > "$T/crkguard.sh"
ka="echo a >> $T/crk.log; echo 'jt: pass, full log $T/crkrun/jest.log'"; kb="echo b >/dev/null; sleep 2; echo b >> $T/crk.log; exit 3"; kc="echo c >/dev/null; sleep 2; echo c >> $T/crk.log"
out1="$(crkeep --dry-run 7 "$ka" "$kb")"; rc1=$?; out="$(crkeep --dry-run 7 "$ka" "$kb")"; rc=$?
[ "$rc1" = 1 ] && ! echo "$out1" | grep -q '(kept:' && [ "$rc" = 1 ] && [ "$(krun)" = "a b b " ] \
  && echo "$out" | grep -qE '^- PASS \(kept: passed on this head at [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC, not run in this call\): `echo a ' \
  && echo "$out" | grep -q '^- FAIL (exit 3): `echo b '; ok "check-receipt on the same head keeps a command that passed and runs the failed one again (owner 2026-12-13)" $?
# The posted receipt: the result.json of the kept run is gone, so the related guard can only have its file from the state.
rm -f "$T/crkrun/result.json" "$T/crk.posted"; TEAM_RELATED_TESTS_CMD="bash $T/crkguard.sh" crkeep 7 "$ka" "$kc" >/dev/null; rc=$?
[ "$rc" = 0 ] && [ "$(krun)" = "a b b c " ] && [ "$(head -1 "$T/crk.posted")" = "Check: PASS (head $crkh)" ] \
  && grep -q '^- INFO: 1 of 2 command lines are passes kept from an earlier call on this head (marked "kept", with the time each passed); the other 1 ran in this call$' "$T/crk.posted" \
  && grep -q '^- PASS (kept: passed on this head at .* UTC, not run in this call): `echo a ' "$T/crk.posted" && grep -q '^- PASS: `echo c ' "$T/crk.posted" \
  && grep -q '^- PASS: related tests (guard on this head, 1 test files ran): related 1, ran 1$' "$T/crk.posted"
ok "check-receipt posts a receipt that names the kept and the fresh lines, and the related guard gets the test files of a kept command (owner 2026-12-13)" $?
: > "$T/crk.log"; out="$(crkeep --dry-run 7 "$ka; true" "$kc")"; rc=$?
[ "$rc" = 0 ] && [ "$(krun)" = "a " ] && echo "$out" | grep -q '^- PASS: `echo a ' && echo "$out" | grep -q '^- PASS (kept: .*`echo c '; ok "check-receipt runs a command whose text changed and keeps the unchanged one (owner 2026-12-13)" $?
echo x.test.js > "$T/crk.list"; kl="echo l >> $T/crk.log; : --files-from $T/crk.list"; ku="echo u >/dev/null; sleep 2; echo u >> $T/crk.log; : --files-from $T/crk.none"
: > "$T/crk.log"; crkeep --dry-run 7 "$kl" "$ku" >/dev/null; out1="$(crkeep --dry-run 7 "$kl" "$ku")"; r1="$(krun)"; echo y.test.js >> "$T/crk.list"; out="$(crkeep --dry-run 7 "$kl")"
[ "$r1" = "l u u " ] && echo "$out1" | grep -q '^- PASS (kept: .*`echo l ' && [ "$(krun)" = "l u u l " ] && ! echo "$out" | grep -q '(kept:'; ok "check-receipt keeps a --files-from command only while its list file holds the same lines, and never one whose list cannot be read (owner 2026-12-13)" $?
: > "$T/crk.log"; out="$(crkeep --fresh --dry-run 7 "$ka" "$kc")"; rc=$?; r1="$(krun)"; out2="$(crkeep --dry-run 7 "$ka" "$kc")"
[ "$rc" = 0 ] && [ "$r1" = "a c " ] && ! echo "$out" | grep -q '(kept:' && [ "$(krun)" = "a c " ] && [ "$(echo "$out2" | grep -c '^- PASS (kept: ')" = 2 ]; ok "check-receipt --fresh runs everything, and its passes are kept by the next call (owner 2026-12-13)" $?
: > "$T/crk.log"; out="$(CRK_RESUME=0 crkeep --dry-run 7 "$ka" "$kc")"; rc=$?
[ "$rc" = 0 ] && [ "$(krun)" = "a c " ] && ! echo "$out" | grep -q '(kept:'; ok "check-receipt TEAM_RECEIPT_RESUME=0 keeps nothing (owner 2026-12-13)" $?
kd="echo d >> $T/crk.log"; : > "$T/crk.log"; crkeep --dry-run 7 "$kd" 'echo changed > a.txt' >/dev/null; rc1=$?; echo one > "$T/crkeep/a.txt"
out="$(crkeep --dry-run 7 "$kd")"; rc=$?
[ "$rc1" = 2 ] && [ "$rc" = 0 ] && [ "$(krun)" = "d d " ] && ! echo "$out" | grep -q '(kept:'; ok "check-receipt keeps nothing from a call that left a modified tracked file (owner 2026-12-13)" $?
# A split real-DB list is kept as one line, with the totals of both shards and the test files of both.
printf 'a1.test.ts\na2.test.ts\na3.test.ts\na4.test.ts\na5.test.ts\na6.test.ts\n' > "$T/crkeep/hd/big.txt"; kbig="cd hd && bash $T/fakejt.sh --rdb --files-from big.txt"
crksplit() { FAKE_TD_STATUS="$tdq" PATH="$T/tdbin:$PATH" TESTDECK_DISABLE= FAKEJT_DIR="$T/crkfjt" TEAM_RDB_SPLIT_MIN=6 TEAM_RELATED_TESTS_CMD="bash $T/relall.sh" crkeep --dry-run 7 "$kbig"; }
out1="$(crksplit)"; n1="$(grep -c start "$T/crkfjt/log")"; rm -rf "$T/crkfjt"/r.*; out="$(crksplit)"; rc=$?
[ "$(echo "$out1" | grep -c '(shard [12]/2: 3 of 6 files, 4 workers)')" = 2 ] && [ "$n1" = 2 ] && [ "$rc" = 0 ] && [ "$(grep -c start "$T/crkfjt/log")" = 2 ] \
  && echo "$out" | grep -q "^- PASS (kept: .*, not run in this call): \`$kbig\`: Tests:       3 passed, 3 total + Tests:       3 passed, 3 total$" \
  && echo "$out" | grep -q '^- PASS: related tests (guard on this head, 6 test files ran)'
ok "check-receipt keeps a split real-DB list as one line with the totals and the test files of both shards (owner 2026-12-13)" $?
# A new head: everything runs and the state of the old head is dropped. A pass of a --delta call is kept by a full call.
: > "$T/crk.log"; crkg commit -q --allow-empty -m two; crkh2="$(crkg rev-parse HEAD)"; out="$(crkeep --dry-run 7 "$ka" "$kc")"; rc=$?
[ "$rc" = 0 ] && [ "$(krun)" = "a c " ] && ! echo "$out" | grep -q '(kept:' && [ ! -e "$T/crktmp/check-receipt-state/o_r/pr-7/$crkh" ] && [ -d "$T/crktmp/check-receipt-state/o_r/pr-7/$crkh2" ]; ok "check-receipt on a new head runs everything and drops the state of the old head (owner 2026-12-13)" $?
ke="echo e >> $T/crk.log"; : > "$T/crk.log"; out1="$(crkeep --delta --dry-run 7 "$ke")"; out="$(crkeep --dry-run 7 "$ke" "$kc")"; rc=$?
[ "$(echo "$out1" | head -1)" = "Delta check: PASS (head $crkh2)" ] && [ "$rc" = 0 ] && [ "$(echo "$out" | head -1)" = "Check: PASS (head $crkh2)" ] && [ "$(krun)" = "e " ] && [ "$(echo "$out" | grep -c '^- PASS (kept: ')" = 2 ]; ok "check-receipt: a full call keeps a pass of a --delta call on the same head (owner 2026-12-13)" $?
rm -rf "$T/crkeep" "$T/crktmp"
fi

if part tools; then
I --apply >/dev/null
# 8c2 backlog.sh: no third batch on an unsplit issue (owner 2026-11-26; a stand-in gh prints the rows jq would print)
mkdir -p "$T/bl/bin" "$T/bl/tmp"
cat > "$T/bl/bin/gh" <<'EOF'
#!/usr/bin/env bash
case "$1 $2" in
"repo view") echo x ;;
"api graphql") for r in '1 0' '2 0' '3 4' '9 0'; do set -- $r; printf '#%s\tGO\tN\t-\ta:x\ttitle\t%s\n' "$1" "$2"; done ;;
esac
EOF
chmod +x "$T/bl/bin/gh"
printf '%s\r\n' '2026-11-01T10:00Z PARTIAL B1 #1 #2 #3 #9' '2026-11-02T10:00Z PARTIAL B2 #1 #3 #9 (left open)' > "$T/bl/two.md"
printf '%s\n' '2026-11-01T10:00Z PARTIAL B1 #1 #2' '2026-11-02T12:00Z PARTIAL B1 #2' > "$T/bl/one.md"
bl() { ( cd "$R" && PATH="$T/bl/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_CLAIM_LABEL=a TEAM_CLAIM_LABEL_CLOUD=b TEAM_NITS_ISSUE=9 TEAM_TMP_DIR="$T/bl/tmp" HOME="$T/bl" bash "$CLAUDE_HOME/skills/master-dispatch/backlog.sh" "$1" 2>/dev/null ); }
route() { echo "$out" | awk -F'\t' -v i="$1" '$1==i{print $2 " " NF}'; }
out="$(bl "$T/bl/two.md")"
[ "$(route '#1')" = "SKIP:split 6" ] && [ "$(route '#2')" = "GO 6" ] && [ "$(route '#3')" = "GO 6" ] && [ "$(route '#9')" = "GO 6" ]; ok "backlog refuses a third batch on an unsplit issue; one partial batch, sub-issues and the nits list stay GO" $?
out="$(bl "$T/bl/one.md")"
[ "$(route '#1')" = "GO 6" ] && [ "$(route '#2')" = "GO 6" ]; ok "backlog counts one batch once, however often it is logged" $?

# 8d late-log.sh (learn G32): a jest log with "Cannot log after tests are done" fails, and the place is printed
printf 'PASS a.test.ts\nTests: 2 passed, 2 total\n' > "$T/clean.log"
printf 'PASS a.test.ts\n\n  \033[1m●  Cannot log after tests are done. Did you forget to wait for something async in your test?\033[22m\n    Attempted to log "mail sent".\n\n      at console.log (node_modules/@jest/console/build/index.js:311:10)\n      at sendMail (../server/src/mail/send.ts:42:13)\n      at Object.<anonymous> (mail/outbox.test.ts:88:5)\n' > "$T/late.log"
bash "$CLAUDE_HOME/gate/late-log.sh" "$T/clean.log" >/dev/null && bash "$CLAUDE_HOME/gate/late-log.sh" "$T/missing.log" >/dev/null; ok "late-log passes a clean log and a missing one" $?
out="$(bash "$CLAUDE_HOME/gate/late-log.sh" "$T/late.log")"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^FAIL: a test logged after it was done' && echo "$out" | grep -q 'mail/outbox.test.ts:88' && ! echo "$out" | grep -q node_modules; ok "late-log fails the log and names the test file, without the node_modules frames" $?
grep -q 'late-log.sh' "$CLAUDE_HOME/gate/jt.sh" && [ "$(grep -c 'late_log "' "$CLAUDE_HOME/gate/gate.sh")" = 3 ]; ok "jt.sh and the three jest lanes of gate.sh call late-log" $?

# 8g issue-lint.sh: an issue states a goal and numbered expected results (a stand-in gh, no network)
mkdir -p "$T/il/bin" "$T/il/rep"
printf '#!/usr/bin/env bash\n[ -r "$FAKE_ISSUES/$3.md" ] && cat "$FAKE_ISSUES/$3.md"\n' > "$T/il/bin/gh"; chmod +x "$T/il/bin/gh"
il() { ( cd "$T" && PATH="$T/il/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r TEAM_REPORTS_DIR="$T/il/rep" FAKE_ISSUES="$T/il/rep" bash "$CLAUDE_HOME/gate/issue-lint.sh" "$@" 2>/dev/null ); }
printf '### Goal\r\n\r\nNo over-pick.\r\n\r\n### Expected results\r\n\r\nE1. 5 of 5 -> 200\r\n- **E2.** 6 of 5\r\n  -> 400\r\n' > "$T/il/rep/1.md"
printf '## Problem\nx\n## Acceptance\nrun the tests\n' > "$T/il/rep/2.md"
printf 'No-results: epic, the sub-issues carry the work\n' > "$T/il/rep/3.md"
out="$(TEAM_ISSUE_LINT=block il --stdin < "$T/il/rep/1.md")"; rc=$?
[ "$rc" = 0 ] && [ -z "$out" ]; ok "issue-lint passes a goal with numbered results (form headings, CRLF, a wrapped line)" $?
out="$(printf '## Goal\n_No response_\n## Expected results\nE1. works\nE1. a -> b\n' | TEAM_ISSUE_LINT=block il --stdin)"; rc=$?
[ "$rc" = 1 ] && [ "$(echo "$out" | tr '\n' ' ')" = "NO-OUTCOME E1 DUP E1 NO-GOAL " ]; ok "issue-lint names an empty goal, a result with no outcome and a number used twice" $?
out="$(printf '## Goal\nx\n## Expected results\nE1 (regression guard). old import -> still 200\n- **E2 (regression guard).** no arrow\n' | TEAM_ISSUE_LINT=block il --stdin)"; rc=$?
[ "$rc" = 1 ] && [ "$out" = "NO-OUTCOME E2" ]; ok "issue-lint reads a result marked (regression guard) as a numbered result" $?
il --template | TEAM_ISSUE_LINT=block il --stdin | grep -qx TEMPLATE; ok "issue-lint flags the unfilled template" $?
# learn R240: a body that cites an older line needs a Premise line before it is filed
ilp=$'## Goal\nx\n## Expected results\nE1. a -> b\n## Problem\nFrom the weekly learning review (nit #2).\n'
out="$(printf '%s' "$ilp" | TEAM_ISSUE_LINT=block il --stdin)"; rc1=$?
out2="$(printf '%sPremise: git grep bound origin/main -> 0 hits\n' "$ilp" | TEAM_ISSUE_LINT=block il --stdin)"; rc2=$?
out3="$(printf '%sPremise:\n' "$ilp" | TEAM_ISSUE_LINT=block il --stdin)"; rc3=$?
[ "$rc1" = 1 ] && [ "$out" = NO-PREMISE ] && [ "$rc2" = 0 ] && [ -z "$out2" ] && [ "$rc3" = 1 ] && [ "$out3" = NO-PREMISE ]; ok "issue-lint --stdin asks a body that cites an older line for its Premise line (learn R240)" $?
# learn B554-2: a backticked path or identifier that is not on the integration branch is named
mkdir -p "$T/ilgit/src" && ( cd "$T/ilgit" && git init -q . && printf 'export const FooBarBaz = 1;\n' > src/a.ts && git add -A && git -c user.email=t@t -c user.name=t commit -q -m c )
ilg=$'## Goal\nx\n## Expected results\nE1. `src/a.ts:3` and `src/gone.ts` and `FooBarBaz` and `GoneThingHere` -> ok\nE2. creates `src/fresh.ts` and `BrandNewThing` -> ok\n'
out="$(cd "$T/ilgit" && printf '%s' "$ilg" | ISSUE_LINT_REF=HEAD PATH="$T/il/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_ISSUE_LINT=block bash "$CLAUDE_HOME/gate/issue-lint.sh" --stdin 2>/dev/null)"; rc=$?
[ "$rc" = 1 ] && [ "$out" = $'NO-PATH src/gone.ts\nNO-SYMBOL GoneThingHere' ]; ok "issue-lint names a backticked path and identifier that are not on the branch, and skips a line that creates them (learn B554-2)" $?
out="$(il 1 2 3)"; rc=$?
[ "$rc" = 0 ] && [ "$out" = $'PASS #1\nWARN #2: NO-GOAL, NO-RESULTS\nWAIVED #3: epic, the sub-issues carry the work' ] && [ "$(wc -l < "$T/il/rep/issue-lint.log" | tr -d ' ')" = 3 ]; ok "issue-lint in warn mode: PASS, WARN and WAIVED, exit 0, one log line each" $?
TEAM_ISSUE_LINT=block il 2 >/dev/null; rc1=$?; TEAM_ISSUE_LINT=off il 2 >/dev/null; rc2=$?; il 404 >/dev/null; rc3=$?
[ "$rc1" = 1 ] && [ "$rc2" = 0 ] && [ "$rc3" = 2 ]; ok "issue-lint: block mode exits 1, off exits 0, an unreadable issue exits 2" $?
! grep -qE '^(  - code-review-and-quality|memory: project|skills:)' "$CLAUDE_HOME/agents/reviewer.md" && ! grep -E '^tools:' "$CLAUDE_HOME/agents/reviewer.md" | grep -q 'Agent' && grep -E '^tools:' "$CLAUDE_HOME/agents/reviewer.md" | grep -q 'Write' && [ -f "$CLAUDE_HOME/skills/code-review-and-quality/references/shared/security-checklist.md" ]; ok "the reviewer has no preloaded skill, no memory and no Agent tool (owner 2026-12-07), keeps Write for its report, and the skill is installed with its checklists" $?
fi

if part jt; then
I --apply >/dev/null
# 8h jt.sh (learn R23): a name filter that matches no test is a red run (a stand-in npx, no test runner)
jskip='{"numTotalTestSuites":1,"numPassedTestSuites":0,"numFailedTestSuites":0,"numPendingTestSuites":1,"numTotalTests":4,"numPassedTests":0,"numFailedTests":0,"numPendingTests":4,"numTodoTests":0,"testResults":[]}'
out="$(FAKE_JSON="$jskip" jt a.test.js -t 'x (y)')"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^jt: the name filter matched no test'; ok "jt.sh fails a -t run in which every test was skipped, and says why" $?
out="$(FAKE_JSON="$jone" jt a.test.js -t x)"; rc1=$?; FAKE_JSON="$jskip" jt a.test.js >/dev/null; rc2=$?
[ "$rc1" = 0 ] && ! echo "$out" | grep -q 'name filter' && [ "$rc2" = 0 ]; ok "jt.sh keeps a matching -t run, and an all-skipped run without -t, green" $?
out="$(FAKE_JSON="$jone" jt a.test.js)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q "^jt: pass, full log .*jest.log "; ok "jt.sh names the log of a green run too" $?
printf '[core]\n\tfsmonitor = true\n' > "$T/fsm.gitconfig"
GIT_CONFIG_GLOBAL="$T/fsm.gitconfig" GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.jtcaller GIT_CONFIG_VALUE_0=kept FAKE_GITCFG="$T/jt.gitcfg" FAKE_JSON="$jone" jt a.test.js >/dev/null
[ "$(tr -d '\r' < "$T/jt.gitcfg")" = $'false\nkept' ]; ok "jt.sh runs the tests with core.fsmonitor off under a user config that turns it on, and keeps the caller's GIT_CONFIG_* entries" $?
# learn R196: with the caller's own --maxWorkers the line names it, not a JT_WORKERS value from the environment
err="$( ( cd "$T/jtrun" && PATH="$T/jtbin:$PATH" TESTDECK_DISABLE=1 TEAM_SETUP_ENV="$T/none.env" JT_WORKERS=10 FAKE_JSON="$jone" FAKE_ARGS="$T/jtw.args" bash "$CLAUDE_HOME/gate/jt.sh" a.test.js --maxWorkers=2 2>&1 >/dev/null ) )"
echo "$err" | grep -q '^jt: workers from the caller (--maxWorkers=2)$' && ! echo "$err" | grep -q 'maxWorkers=10' && [ "$(grep -c '^--maxWorkers' "$T/jtw.args")" = 1 ] && grep -q '^--maxWorkers=2$' "$T/jtw.args"; ok "jt.sh names the caller's worker count, not JT_WORKERS from the environment (learn R196)" $?
out="$(FAKE_JSON="" jt a.test.js)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q "^jt: jest wrote no JSON result (exit 0), so the run counts as failed"; ok "jt.sh fails a run in which jest exits 0 without a JSON result (learn B381)" $?
jzero='{"numTotalTestSuites":1,"numPassedTestSuites":1,"numFailedTestSuites":0,"numPendingTestSuites":0,"numTotalTests":0,"numPassedTests":0,"numFailedTests":0,"numPendingTests":0,"numTodoTests":0,"testResults":[]}'
out="$(FAKE_JSON="$jzero" jt a.test.js)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q "^jt: the run printed no jest totals with at least 1 test, so it counts as failed (learn R169)"; ok "jt.sh fails a run that exits 0 with 0 tests or no jest totals (learn R169)" $?

# 8i jt.sh --files-from (learn R109): the test files come from a file; a listed file that did not run is a red run
jran() { ( cd "$T/jtrun" && node -e 'const p=require("path");console.log(JSON.stringify({numTotalTestSuites:2,numPassedTestSuites:2,numFailedTestSuites:0,numPendingTestSuites:0,numTotalTests:2,numPassedTests:2,numFailedTests:0,numPendingTests:0,numTodoTests:0,testResults:process.argv.slice(1).map(f=>({name:p.resolve(f),status:"passed",assertionResults:[]}))}))' "$@" ); }
FAKE_JSON="$(jran a.test.js sub/b.test.js)" FAKE_ARGS="$T/jt.args" jt --files-from list.txt >/dev/null; rc=$?
[ "$rc" = 0 ] && grep -q '^--filter=.*jt-filter\.js$' "$T/jt.args" && ! grep -q 'files-from\|list\.txt' "$T/jt.args"; ok "jt.sh --files-from hands the runner a filter module instead of the file names" $?
grep -q '^--cacheDirectory=.*/jest-cache-jt-[0-9a-f]\{12\}$' "$T/jt.args" && [ -d "$(sed -n 's/^--cacheDirectory=//p' "$T/jt.args")" ] \
  && FAKE_JSON="$(jran a.test.js)" FAKE_ARGS="$T/jt.args2" jt a.test.js --cacheDirectory="$T/own-cache" >/dev/null \
  && [ "$(grep -c '^--cacheDirectory=' "$T/jt.args2")" = 1 ] && grep -q "^--cacheDirectory=$T/own-cache$" "$T/jt.args2"; ok "jt.sh gives jest a cache folder of its own per worktree and keeps the caller's --cacheDirectory" $?
FAKE_JSON="$(jran a.test.js)" FAKE_ARGS="$T/jt.args" TD_WORKERS=21 jt a.test.js >/dev/null; rc1=$?; w1="$(grep '^--maxWorkers=' "$T/jt.args")"
FAKE_JSON="$(jran a.test.js)" FAKE_ARGS="$T/jt.args" TD_WORKERS=21 TEAM_JT_MAX_WORKERS=5 jt a.test.js >/dev/null; w2="$(grep '^--maxWorkers=' "$T/jt.args")"
FAKE_JSON="$(jran a.test.js)" FAKE_ARGS="$T/jt.args" TD_WORKERS=3 jt a.test.js >/dev/null; w3="$(grep '^--maxWorkers=' "$T/jt.args")"
[ "$rc1" = 0 ] && [ "$w1" = --maxWorkers=8 ] && [ "$w2" = --maxWorkers=5 ] && [ "$w3" = --maxWorkers=3 ]; ok "jt.sh without a broker ticket caps 21 workers at 8 (TEAM_JT_MAX_WORKERS), and keeps a smaller count" $?
# #3462 E2: never more workers than the free RAM carries: (free MB - 2048) / 700, at least 1; 0 MB per worker = off
jtram() { ( cd "$T/jtrun" && PATH="$T/jtbin:$PATH" TESTDECK_DISABLE=1 TEAM_SETUP_ENV="$T/none.env" TD_WORKERS=8 FAKE_JSON="$(jran a.test.js)" FAKE_ARGS="$T/jtr.args" "$@" bash "$CLAUDE_HOME/gate/jt.sh" a.test.js 2>&1 >/dev/null; grep '^--maxWorkers=' "$T/jtr.args" ); }
r1="$(jtram env TEAM_FAKE_FREE_MB=3448)"; r2="$(jtram env TEAM_FAKE_FREE_MB=500)"; r3="$(jtram env TEAM_FAKE_FREE_MB=8765)"; r4="$(jtram env TEAM_FAKE_FREE_MB=500 TEAM_JT_WORKER_MB=0)"
echo "$r1" | grep -q '^jt: 3448 MB free RAM carries 2 worker(s), not 8 ' && echo "$r1" | grep -qx -- '--maxWorkers=2' && echo "$r2" | grep -qx -- '--maxWorkers=1' \
  && echo "$r3" | grep -qx -- '--maxWorkers=8' && ! echo "$r3" | grep -q 'free RAM carries' && echo "$r4" | grep -qx -- '--maxWorkers=8'
ok "jt.sh cuts the workers to what the free RAM carries, never below 1, keeps a quiet PC's grant, and TEAM_JT_WORKER_MB=0 turns it off (#3462)" $?
# #3462 E3: a second heavy job waits for RAM while another holds a slot; the first job never waits
# sltake VAR=value...: one slot_take in a fresh shell on the temp queue $T/slram, then "took"
sltake() { ( cd "$T" && env TESTDECK_DISABLE=1 TEAM_SETUP_ENV="$T/none.env" TMPDIR="$T/slram" "$@" timeout 30 bash -c '. "$CLAUDE_HOME/gate/slots.sh"; slot_take; echo took' 2>&1 ); }
rm -rf "$T/slram"; mkdir -p "$T/slram"
s1="$(sltake TEAM_FAKE_FREE_MB=1000)"; rc1=$?
mkdir -p "$T/slram/jt-slots/1"; sleep 30 & bp=$!; echo "$bp" > "$T/slram/jt-slots/1/pid"
# The holder dies only once slot_take says it waits: a fixed 3 s timer lost the race to a slow shell start (9 to 13 s here).
sltake TEAM_FAKE_FREE_MB=1000 > "$T/slram.s2" & s2p=$!
for _ in $(seq 1 200); do grep -q 'waiting for RAM' "$T/slram.s2" 2>/dev/null && break; sleep 0.3; done
kill "$bp" 2>/dev/null; wait "$s2p"; rc2=$?; s2="$(cat "$T/slram.s2")"; rm -f "$T/slram.s2"
mkdir -p "$T/slram/jt-slots/1"; sleep 30 & bp=$!; echo "$bp" > "$T/slram/jt-slots/1/pid"
s3="$(sltake TEAM_FAKE_FREE_MB=8000)"; rc3=$?
s4="$(sltake TEAM_FAKE_FREE_MB=1000 TEAM_HEAVY_MIN_FREE_GB=0)"; rc4=$?
kill "$bp" 2>/dev/null; rm -rf "$T/slram"
[ "$rc1" = 0 ] && echo "$s1" | grep -qx took && ! echo "$s1" | grep -q 'waiting for RAM' \
  && [ "$rc2" = 0 ] && echo "$s2" | grep -q '^queue: waiting for RAM (1000 MB free; a second heavy job starts at 4 GB free' && echo "$s2" | grep -qx took \
  && [ "$rc3" = 0 ] && ! echo "$s3" | grep -q 'waiting for RAM' && [ "$rc4" = 0 ] && ! echo "$s4" | grep -q 'waiting for RAM'
ok "slots.sh holds a second heavy job while under TEAM_HEAVY_MIN_FREE_GB is free, never the first, and 0 turns it off (#3462)" $?
# jt.sh selects the jest projects that own the test files (a stand-in picomatch: "**/<dir>/**" matches /<dir>/)
mkdir -p "$T/jtrun/alpha" "$T/jtrun/node_modules/picomatch"; : > "$T/jtrun/alpha/a.test.js"
printf '%s\n' 'module.exports = (g) => (f) => f.includes("/" + g.split("/")[1] + "/");' > "$T/jtrun/node_modules/picomatch/index.js"
printf '%s\n' 'module.exports = { projects: [{ displayName: "alpha", testMatch: ["**/alpha/**/*.test.js"] }, { displayName: "beta", testMatch: ["**/beta/**/*.test.js"] }] };' > "$T/jtrun/jest.config.js"
FAKE_JSON="$(jran alpha/a.test.js)" FAKE_ARGS="$T/jt.args" jt alpha/a.test.js >/dev/null; rc1=$?; s1="$(grep -A1 '^--selectProjects$' "$T/jt.args" | tail -1)"
FAKE_JSON="$(jran alpha/a.test.js)" FAKE_ARGS="$T/jt.args" jt alpha >/dev/null; s2="$(grep -c '^--selectProjects' "$T/jt.args")"
FAKE_JSON="$(jran alpha/a.test.js)" FAKE_ARGS="$T/jt.args" JT_NO_SELECT=1 jt alpha/a.test.js >/dev/null; s3="$(grep -c '^--selectProjects' "$T/jt.args")"
rm -rf "$T/jtrun/jest.config.js" "$T/jtrun/node_modules" "$T/jtrun/alpha"
[ "$rc1" = 0 ] && [ "$s1" = alpha ] && [ "$s2" = 0 ] && [ "$s3" = 0 ]; ok "jt.sh adds --selectProjects for the owning project, not for a path pattern or with JT_NO_SELECT=1" $?
out="$(FAKE_JSON="$(jran a.test.js)" jt /tests/meta/ a.test.js)"; rc1=$?
FAKE_JSON="$(jran a.test.js)" jt a.test -c x.config.js --selectProjects p1 p2 --maxWorkers 2 >/dev/null; rc2=$?
[ "$rc1" = 1 ] && echo "$out" | grep -q '^jt: the pattern ".*tests/meta/" matched no test file, so the run counts as failed: Git Bash rewrites a leading slash to a Windows path before jest sees it, so write it without the slash (tests/meta/)' && [ "$rc2" = 0 ]; ok "jt.sh fails a run in which a path pattern matched no test file, and says why for a leading slash (learn B383)" $?
out="$(FAKE_JSON="$(jran a.test.js)" jt --files-from=list.txt)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^jt: 1 of 2 listed test files did not run .*: sub/b.test.js$'; ok "jt.sh fails a --files-from run in which a listed file did not run, and names it" $?
jt --files-from empty.txt >/dev/null; rc1=$?; jt --files-from missing.txt >/dev/null; rc2=$?; jt --files-from >/dev/null; rc3=$?
[ "$rc1" = 2 ] && [ "$rc2" = 2 ] && [ "$rc3" = 2 ]; ok "jt.sh refuses an empty, a missing and an unnamed --files-from list" $?
case "${OSTYPE:-}" in msys*|cygwin*)
  rm -f "$T/jt.long"; SECONDS=0
  out="$(cd "$T/jtrun" && PATH="$T/jtbin:$PATH" TESTDECK_DISABLE=1 TEAM_SETUP_ENV="$T/none.env" FAKE_ARGS="$T/jt.long" bash "$CLAUDE_HOME/gate/jt.sh" $(seq -f 'tests/integration/some-area/a-long-test-file-name-%03g.test.ts' 1 190) 2>&1)"; rc=$?
  [ "$rc" = 2 ] && echo "$out" | grep -q '^jt: refused: the arguments are [0-9]* characters.*--files-from <file>$' && [ ! -e "$T/jt.long" ] && [ "$SECONDS" -lt 30 ]; ok "jt.sh refuses about 190 test paths before the queue and names --files-from (learn B496)" $?
  out="$(cd "$T/jtrun" && PATH="$T/jtbin:$PATH" TESTDECK_DISABLE=1 TEAM_SETUP_ENV="$T/none.env" FAKE_JSON="$(jran a.test.js)" bash "$CLAUDE_HOME/gate/jt.sh" a.test.js 2>&1)"; rc=$?
  [ "$rc" = 0 ] && ! echo "$out" | grep -q 'refused'; ok "jt.sh still runs a short list of test paths (learn B496, regression guard)" $?
  ;;
esac
out="$(cd "$T/jtrun" && JT_FILES_FROM=list.txt node -e 'const p=require("path");require(process.argv[1])(["a.test.js","c.test.js","sub/b.test.js"].map(f=>p.resolve(f))).then(r=>console.log(r.filtered.map(f=>p.basename(f)).join(",")))' "$CLAUDE_HOME/gate/jt-filter.js")"
[ "$out" = "a.test.js,b.test.js" ]; ok "jt-filter keeps the listed files of the paths the runner found" $?

# learn B654: a switch the repo's own files read is part of the result-cache key
mkdir -p "$T/ck" && ( cd "$T/ck" && git init -q . && printf '%s\n' 'const a = process.env.WIDE_SWITCH, b = process.env["OTHER_SWITCH"];' > jest.config.js && git add jest.config.js && git -c user.name=t -c user.email=t commit -qm x )
ck() { ( cd "$T/ck" && . "$CLAUDE_HOME/gate/testdeck-client.sh" && { [ -z "${1:-}" ] || export "$1"; } && td_cache_key a.test.js ); }
k0="$(ck)"; [ -n "$k0" ] && [ "$(ck)" = "$k0" ] && [ "$(ck WIDE_SWITCH=1)" != "$k0" ] && [ "$(ck OTHER_SWITCH=1)" != "$k0" ] && [ "$(ck UNREAD_SWITCH=1)" = "$k0" ]; ok "the result-cache key holds the env switches the repo reads (learn B654)" $?

# learn G37: named ignored paths and extra variable patterns are part of the key, off until set
ckx() { ( cd "$T/ck" && . "$CLAUDE_HOME/gate/testdeck-client.sh" && export "$@" && td_cache_key a.test.js ); }
( cd "$T/ck" && printf 'gen/\n' > .gitignore && mkdir -p gen && printf 'one\n' > gen/g.txt )
k1="$(ckx X=1)"; k2="$(ckx SEED_A=7)"; k3="$(ckx SEED_A=7 TEAM_JT_CACHE_ENV='SEED_[A-Z]+')"; k4="$(ckx X=1 TEAM_JT_CACHE_ENV='SEED_[A-Z]+')"
[ "$k1" = "$k2" ] && [ "$k3" != "$k4" ]; ok "the result-cache key holds the extra variable patterns of TEAM_JT_CACHE_ENV and ignores them when unset (learn G37)" $?
p1="$(ckx X=1)"; p2="$(ckx TEAM_JT_CACHE_PATHS=gen)"; ( cd "$T/ck" && printf 'two\n' > gen/g.txt ); p3="$(ckx X=1)"; p4="$(ckx TEAM_JT_CACHE_PATHS=gen)"; p5="$(ckx TEAM_JT_CACHE_PATHS=nope)"
[ "$p1" = "$p3" ] && [ "$p2" != "$p4" ] && [ "$p4" != "$p5" ] && [ "$p2" != "$p1" ]; ok "the result-cache key hashes the files of TEAM_JT_CACHE_PATHS although git ignores them, and only then (learn G37)" $?

# 8j jt.sh with TESTDECK_NO_CACHE=1 (learn G44, R96): an identical run in progress is joined, a stored result is not read
# (a stand-in broker on its own port: the queue grants at once, the cache routes answer like the real ones)
cat > "$T/broker.js" <<'EOF'
const http = require('http');
const res = new Map(), run = new Set();
http.createServer((q, s) => {
  let b = '';
  q.on('data', (d) => { b += d; });
  q.on('end', () => {
    let j = {};
    try { j = JSON.parse(b || '{}'); } catch { s.statusCode = 400; return s.end(); }
    const k = j.key;
    const hit = () => (res.has(k) ? `hit ${res.get(k).code} ${Math.floor((Date.now() - res.get(k).at) / 1000)}\n${res.get(k).sum}` : '');
    if (q.url === '/acquire') return s.end('{"status":"granted","ticket":1,"workers":2}');
    if (q.url === '/cache/lookup') return s.end(hit() || (run.has(k) ? 'running' : (run.add(k), 'miss')));
    if (q.url === '/cache/wait') {
      const t = Date.now();
      const poll = () => { const h = hit(); if (h) return s.end(h); if (!run.has(k)) return s.end('gone'); if (Date.now() - t > 20000) return s.end('running'); setTimeout(poll, 100); };
      return poll();
    }
    if (q.url === '/cache/store') { if (j.summary != null) res.set(k, { code: j.exit_code, sum: j.summary, at: Date.now() }); run.delete(k); return s.end('{"status":"ok"}'); }
    if (['/heartbeat', '/started', '/release'].includes(q.url)) return s.end('{}');
    s.statusCode = 404; s.end();
  });
}).listen(0, '127.0.0.1', function () { console.log(this.address().port); });
EOF
node "$T/broker.js" > "$T/broker.port" 2>/dev/null & bpid=$!
for n in $(seq 1 50); do [ -s "$T/broker.port" ] && break; sleep 0.2; done
bport="$(tr -d '\r\n' < "$T/broker.port")"
jtd() { ( cd "$T/cr" && PATH="$T/jtbin:$PATH" TESTDECK_PORT="$bport" TESTDECK_REQUESTER=selftest TEAM_SETUP_ENV="$T/none.env" FAKE_JSON="$jone" FAKE_COUNT="$T/jt.count" bash "$CLAUDE_HOME/gate/jt.sh" "$@" 2>/dev/null ); }
# 25 s, not 8: under load the second jt.sh takes 9 to 13 s to start, and it found the first run already ended.
FAKE_SLEEP=25 TESTDECK_NO_CACHE=1 jtd a.test.js > "$T/jt.first" & jpid=$!
for n in $(seq 1 150); do [ -s "$T/jt.count" ] && break; sleep 0.2; done
out="$(TESTDECK_NO_CACHE=1 jtd a.test.js)"; rc=$?; wait "$jpid"
[ "$rc" = 0 ] && echo "$out" | grep -q '^jt: (joined an identical run)$' && echo "$out" | grep -q '^Tests:' && grep -q '^Tests:' "$T/jt.first" && [ "$(wc -l < "$T/jt.count" | tr -d ' ')" = 1 ]; ok "jt.sh: a second identical no-cache run joins the first, and the runner starts once" $?
out="$(TESTDECK_NO_CACHE=1 jtd a.test.js)"; n2="$(wc -l < "$T/jt.count" | tr -d ' ')"; out2="$(jtd a.test.js)"
! echo "$out" | grep -q 'cached\|joined' && [ "$n2" = 2 ] && echo "$out2" | grep -q '^jt: (cached ' && [ "$(wc -l < "$T/jt.count" | tr -d ' ')" = 2 ]; ok "jt.sh: a no-cache run does not read the stored result, and stores its own for later cached runs" $?
# A failing run is never stored (learn R187): the identical rerun of a flaky suite runs again instead of getting the FAIL back.
jfail='{"numTotalTestSuites":1,"numPassedTestSuites":0,"numFailedTestSuites":1,"numPendingTestSuites":0,"numTotalTests":1,"numPassedTests":0,"numFailedTests":1,"numPendingTests":0,"numTodoTests":0,"testResults":[]}'
jtf() { ( cd "$T/cr" && PATH="$T/jtbin:$PATH" TESTDECK_PORT="$bport" TESTDECK_REQUESTER=selftest TEAM_SETUP_ENV="$T/none.env" FAKE_JSON="$jfail" FAKE_RC=1 FAKE_COUNT="$T/jt.count" bash "$CLAUDE_HOME/gate/jt.sh" "$@" 2>/dev/null ); }
c0="$(wc -l < "$T/jt.count" | tr -d ' ')"; jtf b.test.js >/dev/null; out="$(jtf b.test.js)"; rc=$?
[ "$rc" != 0 ] && ! echo "$out" | grep -qE 'cached|joined' && [ "$(wc -l < "$T/jt.count" | tr -d ' ')" = $((c0 + 2)) ]; ok "jt.sh: a failing run is not stored, so its identical rerun runs again" $?
kill "$bpid" 2>/dev/null

# 8l jt.sh (learn G47): a runner that stays alive after it wrote its result is stopped, and the run keeps its own result
jhung='{"success":true,"numTotalTestSuites":1,"numPassedTestSuites":1,"numFailedTestSuites":0,"numPendingTestSuites":0,"numTotalTests":1,"numPassedTests":1,"numFailedTests":0,"numPendingTests":0,"numTodoTests":0,"testResults":[]}'
SECONDS=0; out="$(JT_EXIT_WAIT=2 FAKE_HANG=120 FAKE_JSON="$jhung" jt a.test.js --runInBand)"; rc=$?; took=$SECONDS
[ "$rc" = 0 ] && [ "$took" -lt 60 ] && echo "$out" | grep -q '^jt: jest did not exit after the run .* stopped after 2 s' && echo "$out" | grep -q '^Tests:       1 passed'; ok "jt.sh stops a runner that does not exit after its run, keeps the green result and says so (${took}s)" $?
out="$(JT_EXIT_WAIT=2 FAKE_HANG=120 FAKE_JSON="${jhung/\"success\":true/\"success\":false}" jt a.test.js --runInBand)"; rc=$?
[ "$rc" = 1 ] && echo "$out" | grep -q '^jt: jest did not exit after the run'; ok "jt.sh: a stopped runner whose result is a failure stays red" $?
out="$(FAKE_JSON="$jhung" jt a.test.js)"; rc=$?
[ "$rc" = 0 ] && ! echo "$out" | grep -q 'did not exit'; ok "jt.sh: a runner that exits by itself gets no such line" $?

out="$(FAKE_LOG=$'PASS a.test.js\nJest has detected the following 1 open handle potentially keeping Jest from exiting:\n\n  \033[1m●  Timeout\033[22m\n\n      at Object.<anonymous> (a.test.js:1:31)' FAKE_JSON="$jhung" jt a.test.js --detectOpenHandles)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^jt: open handles reported by jest:$' && echo "$out" | grep -q '^  ●  Timeout$' && echo "$out" | grep -q 'a.test.js:1:31'; ok "jt.sh shows the open-handle report of the runner in its summary" $?
out="$(JT_EXIT_WAIT=2 FAKE_HANG=120 FAKE_JSON="$jhung" jt a.test.js --runInBand)"
echo "$out" | grep -q '^jt: jest did not exit after the run .* Full log .*jest\.log$' && ! echo "$out" | grep -q 'open handles reported'; ok "jt.sh names the raw log next to the did-not-exit line" $?

# 8l2 jt.sh (owner 2026-12-10): a run in which a test file hangs is stopped, red, and names the files without a result
printf 'page/a.test.js\npage/b.test.js\n' > "$T/jtstall.txt"
SECONDS=0; out="$(JT_STALL_WATCH=1 JT_STALL_SECS=3 JT_STALL_POLL=1 FAKE_LOG='PASS page/a.test.js' FAKE_SLEEP=90 FAKE_JSON="$jhung" jt --files-from "$T/jtstall.txt")"; rc=$?; took=$SECONDS
[ "$rc" != 0 ] && [ "$took" -lt 60 ] && echo "$out" | grep -q '^jt: STALLED: no test file finished for 3 s' && echo "$out" | grep -q '^jt:   not finished: page/b.test.js$' && ! echo "$out" | grep -q 'not finished: page/a.test.js'; ok "jt.sh stops a run whose test file hangs and names it (${took}s)" $?
out="$(JT_STALL_WATCH=1 JT_STALL_SECS=3 JT_STALL_POLL=1 FAKE_LOG='starting' FAKE_SLEEP=8 FAKE_JSON="$jhung" jt a.test.js)"; rc=$?
[ "$rc" = 0 ] && ! echo "$out" | grep -q STALLED; ok "jt.sh leaves a run alone whose first test file is not done yet" $?

# 8m rdb-lock (learn G48): a run that waits names the configured lanes whose servers do not answer (the lane script
# is called directly, so no queue slot is taken; lane A is held by this shell, the other ports are closed)
# The fake lane ports are 386xx, below Windows' dynamic range (49152-65535): after a restart Windows reserved
# 59549-59648 there, and the fake servers on 596xx failed with "listen EACCES".
mkdir -p "$T/locks/.rdb-lock"; echo $$ > "$T/locks/.rdb-lock/pid"
out="$(TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_LANES="38611:38612 38613:38614 38615:38616 38617:38618" RDB_LOCK_ROOT="$T/locks" RDB_LOCK_WAIT_MIN=0 bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" true 2>&1)"; rc=$?
[ "$rc" = 75 ] && echo "$out" | grep -q '^rdb-lock: not in use, .*: lane B (MySQL :38613, Redis :38614), lane C (MySQL :38615, Redis :38616), lane D (MySQL :38617, Redis :38618)\. '; ok "rdb-lock names the lanes that do not answer when a run has to wait" $?
out="$(TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_LANES="38611:38612 38613:38614 38615:38616 38617:38618" RDB_LANES=1 RDB_LOCK_ROOT="$T/locks" RDB_LOCK_WAIT_MIN=0 bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" true 2>&1)"
echo "$out" | grep -q 'waiting for a free lane' && ! echo "$out" | grep -q 'not in use'; ok "rdb-lock: lanes switched off with RDB_LANES are not reported" $?
rm -rf "$T/locks"
# A free lane A whose MySQL port is closed is not taken while lane B answers (a fake MySQL 9.7 greeting and an open
# Redis port); with no other lane up, lane A stays the fallback.
node -e 'const n=require("net");n.createServer(s=>{s.on("error",()=>{});s.end(Buffer.from("\n9.7.4\0"))}).listen(38613,"127.0.0.1");n.createServer(s=>{s.on("error",()=>{});s.on("data",()=>s.end("+PONG\r\n"))}).listen(38614,"127.0.0.1");setTimeout(()=>process.exit(0),20000)' & fakelane=$!
mkdir -p "$T/locks2"
for _ in 1 2 3 4 5 6 7 8 9 10; do (echo > /dev/tcp/127.0.0.1/38614) 2>/dev/null && break; sleep 0.3; done
out="$(env -u TEST_DATABASE_URL -u TEST_REDIS_URL TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_DB_NAME=t TEAM_RDB_LANES="38611:38612 38613:38614 38615:38616 38617:38618" RDB_LOCK_ROOT="$T/locks2" RDB_LOCK_WAIT_MIN=0 bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" bash -c 'echo "url=$TEST_DATABASE_URL"' 2>&1)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^url=mysql://root@127.0.0.1:38613/t$'; ok "rdb-lock: a lane A that is down is skipped while lane B answers" $?
kill "$fakelane" 2>/dev/null; wait "$fakelane" 2>/dev/null
out="$(env -u TEST_DATABASE_URL -u TEST_REDIS_URL TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_DB_NAME=t TEAM_RDB_LANES="38611:38612 38613:38614 38615:38616 38617:38618" RDB_LOCK_ROOT="$T/locks2" RDB_LOCK_WAIT_MIN=0 bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" bash -c 'echo "url=$TEST_DATABASE_URL"' 2>&1)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^url=mysql://root@127.0.0.1:38611/t$' && echo "$out" | grep -q '^rdb-lock: no test lane answers (lane A MySQL :38611 is down too)'; ok "rdb-lock: lane A stays the fallback when no other lane answers, and says no lane is up (learn R178)" $?
rm -rf "$T/locks2"

# learn R262: the Tests: line jest prints on stderr counts also when stdout holds an unfinished line
r262() { env -u TEST_DATABASE_URL -u TEST_REDIS_URL TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_DB_NAME=t TEAM_RDB_LANES="38671:38672 38673:38674 38675:38676 38677:38678" RDB_LOCK_ROOT="$T/locks7" RDB_LOCK_WAIT_MIN=0 RDB_JEST_GUARD=1 bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" bash -c "$1" 2>&1; }
mkdir -p "$T/locks7"
out="$(r262 'printf unfinished; sleep 1; echo "Tests:       1 passed, 1 total" >&2')"; rc=$?
[ "$rc" = 0 ]; ok "rdb-lock reads the Tests: line of stderr behind an unfinished stdout line (learn R262)" $?
out="$(r262 'echo no-summary-here; echo on-stderr >&2')"; rc=$?
kept="$(echo "$out" | sed -n 's/.*what it read: \(.*\))$/\1/p')"
[ "$rc" = 3 ] && [ -f "$kept" ] && grep -q no-summary-here "$kept" && grep -q on-stderr "$kept"; ok "rdb-lock without a Tests: line exits 3 and keeps what it read (learn R262)" $?
[ -n "$kept" ] && rm -f "$kept"; rm -rf "$T/locks7"

# 8n lanes on demand (owner 2026-11-27, lanes-idle.sh): a run that finds every lane down starts the first free lane and
# records its use; the idle stop leaves a locked or recently used lane alone and stops an idle one under its lock.
# The idle fake lives 90 s: on Windows a probe of a closed port takes about 2.5 s, so the three stop-idle calls below
# (each probes three closed lanes) ran past a 20 s fake and the last check raced it. The case kills it at the end.
printf '%s\n' 'exec node -e '"'"'require("net").createServer(s=>{s.on("error",()=>{});s.end(Buffer.from("\n9.7.4\0"))}).listen(38631,"127.0.0.1");setTimeout(()=>process.exit(0),15000)'"'" > "$T/lane-a-start.sh"
mkdir -p "$T/locks3"
out="$(env -u TEST_DATABASE_URL -u TEST_REDIS_URL TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_DB_NAME=t TEAM_RDB_LANES="38631:38632 38633:38634 38635:38636 38637:38638" TEAM_RDB_LANE_SCRIPTS="$T/lane-a-start.sh $T/none $T/none $T/none" LANES_DETACH=inline LANES_START_WAIT=15 LANES_WATCH_SEC=1 RDB_LANES=1 RDB_LOCK_ROOT="$T/locks3" RDB_LOCK_WAIT_MIN=0 bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" true 2>&1)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^rdb-lock: lane A (MySQL :38631) is stopped; starting it for this run$' && [ -s "$T/locks3/.rdb-used-A" ] && grep -q 'started lane A on demand' "$T/locks3/.rdb-lanes.log"; ok "rdb-lock on demand: a run with every lane down starts lane A and records its use" $?
node -e 'require("net").createServer(s=>{s.on("error",()=>{});s.end(Buffer.from("\n9.7.4\0"))}).listen(38641,"127.0.0.1");setTimeout(()=>process.exit(0),90000)' & fakeidle=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do (echo > /dev/tcp/127.0.0.1/38641) 2>/dev/null && break; sleep 0.3; done
printf '#!/bin/sh\necho "$*" > "%s/madm.args"\nkill %s\n' "$T" "$fakeidle" > "$T/madm.sh"; chmod +x "$T/madm.sh"
mkdir -p "$T/locks4"; echo $(( $(date +%s) - 1200 )) > "$T/locks4/.rdb-used-A"; mkdir "$T/locks4/.rdb-lock"
idle() { TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_LANES="38641:38642 38643:38644 38645:38646 38647:38648" TEAM_RDB_MYSQLADMIN="$T/madm.sh" RDB_LOCK_ROOT="$T/locks4" TEAM_RDB_IDLE_MIN="$1" bash "$CLAUDE_HOME/gate/lanes-idle.sh" stop-idle; }
idle 15; [ ! -e "$T/madm.args" ]; ok "lanes-idle: a lane that a run holds is not stopped" $?
rmdir "$T/locks4/.rdb-lock"
idle 30; [ ! -e "$T/madm.args" ]; ok "lanes-idle: a lane used within the idle time is not stopped" $?
idle 15; grep -q -- '-P38641 -uroot shutdown' "$T/madm.args" && grep -q 'stopped lane A (MySQL :38641) after 20 min without a run' "$T/locks4/.rdb-lanes.log" && [ ! -d "$T/locks4/.rdb-lock" ]; ok "lanes-idle stops a lane idle past TEAM_RDB_IDLE_MIN under its lock and logs it" $?
kill "$fakeidle" 2>/dev/null; wait "$fakeidle" 2>/dev/null
# owner bug 2026-11-29: every Win32_Process Create passes a hidden startup object; without it each detached bash got a
# new visible console that took the focus. No CreateFlags (CREATE_NO_WINDOW makes WMI answer 21).
( for f in "$CLAUDE_HOME/gate/lanes-idle.sh" "$R/config/test-lanes/start-lanes-detached.ps1"; do
    grep -q 'Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = \[uint16\]0 }' "$f" || exit 1
    [ "$(grep -c 'MethodName Create' "$f")" -ge 1 ] && [ "$(grep -c 'MethodName Create' "$f")" = "$(grep -c 'MethodName Create .*ProcessStartupInformation = \\\{0,1\}\$si' "$f")" ] || exit 1
    ! grep -q 'CreateFlags' "$f" || exit 1
  done ); ok "lanes-idle.sh and start-lanes-detached.ps1 start detached processes hidden (ShowWindow 0, owner bug 2026-11-29)" $?
# learn R194: a forced lane (the gate pins lane A) that is stopped is started on demand under its lock.
printf '%s\n' 'exec node -e '"'"'require("net").createServer(s=>{s.on("error",()=>{});s.end(Buffer.from("\n9.7.4\0"))}).listen(38651,"127.0.0.1");setTimeout(()=>process.exit(0),15000)'"'" > "$T/lane-f-start.sh"
mkdir -p "$T/locks5"
out="$(env -u TEST_DATABASE_URL -u TEST_REDIS_URL TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_DB_NAME=t TEAM_RDB_LANES="38651:38652 38653:38654 38655:38656 38657:38658" TEAM_RDB_LANE_SCRIPTS="$T/lane-f-start.sh $T/none $T/none $T/none" LANES_DETACH=inline LANES_START_WAIT=15 LANES_WATCH_SEC=1 RDB_FORCE_LANE=A RDB_LOCK_ROOT="$T/locks5" RDB_LOCK_WAIT_MIN=0 bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" true 2>&1)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^rdb-lock: forced lane A (MySQL :38651) is stopped; starting it for this run$' && grep -q 'started lane A on demand' "$T/locks5/.rdb-lanes.log" && [ ! -d "$T/locks5/.rdb-lock" ]; ok "rdb-lock on demand: a forced lane A that is stopped is started for the run (the gate pins lane A, learn R194)" $?
fi

if part td; then
I --apply >/dev/null
# 8t Testdeck 1.0 protocol (toolboks-addons PR 298; rows T2, T3, T5, T6 and T7 of learning/proposals-open.md): a
# stand-in broker records every request; the first /acquire waits with a reason, the re-poll is granted. /status answers
# the content of td10.status. Testdeck 0.1.x ignores the new fields; a requester named "old" gets a 0.1.x wait reply.
cat > "$T/td10.js" <<'EOF'
const http = require('http'), fs = require('fs');
const [rec, stat] = process.argv.slice(2);
http.createServer((q, s) => {
  let b = '';
  q.on('data', (d) => { b += d; });
  q.on('end', () => {
    fs.appendFileSync(rec, `${q.url} ${b.replace(/\s+/g, ' ')}\n`);
    let j = {};
    try { j = JSON.parse(b || '{}'); } catch { s.statusCode = 400; return s.end(); }
    if (q.url === '/acquire') {
      if (j.ticket) return s.end('{"status":"granted","ticket":7,"workers":3}');
      if (j.requester === 'big') return s.end('{"status":"granted","ticket":8,"workers":21}');
      if (j.requester === 'old') return s.end('{"status":"waiting","ticket":7,"position":1,"eta_secs":9}');
      return s.end('{"status":"waiting","ticket":7,"position":1,"why":"needs 4 cores, 2 free"}');
    }
    if (q.url === '/status') { try { return s.end(fs.readFileSync(stat, 'utf8')); } catch { return s.end('{"running":[],"queue":[]}'); } }
    if (['/heartbeat', '/started', '/release'].includes(q.url)) return s.end('{}');
    s.statusCode = 404; s.end();
  });
}).listen(0, '127.0.0.1', function () { console.log(this.address().port); });
EOF
node "$T/td10.js" "$T/td10.rec" "$T/td10.status" > "$T/td10.port" 2>/dev/null & tdpid=$!
for n in $(seq 1 50); do [ -s "$T/td10.port" ] && break; sleep 0.2; done
tport="$(tr -d '\r\n' < "$T/td10.port")"
jtt() { : > "$T/td10.rec"; ( cd "$T/jtrun" && PATH="$T/jtbin:$PATH" TESTDECK_PORT="$tport" TESTDECK_REQUESTER="${TDREQ:-selftest}" TEAM_SETUP_ENV="$T/none.env" FAKE_JSON="$jone" bash "$CLAUDE_HOME/gate/jt.sh" "$@" 2>&1 >/dev/null ); }
acq() { grep '^/acquire ' "$T/td10.rec" | head -1; }
seq -f 'x/%g.test.js' 1 100 > "$T/jt100.txt"
err="$(JT_MIN_WORKERS_WAIT=6 JT_MIN_WORKERS_POLL=1 jtt --files-from "$T/jt100.txt")"
echo "$err" | grep -q '^jt: 3 worker(s) for 100 suites is too few; asking again' && [ "$(grep -c '^/release .*75' "$T/td10.rec")" -ge 1 ] && echo "$err" | grep -q '^jt: --maxWorkers=3$'; ok "jt.sh: a long run granted too few workers asks again, then takes what it gets" $?
acq | grep -q '"suites":100.*"max_workers":16'; ok "jt.sh: a long run asks the broker for up to 16 workers, not the broker's own 8 (owner 2026-12-18)" $?
mkdir -p "$T/jtrun/many/sub"; for n in $(seq 1 21); do : > "$T/jtrun/many/sub/f$n.test.js"; done; : > "$T/jtrun/many/helper.js"
jtt many/ >/dev/null; acq | grep -q '"suites":21.*"max_workers":16'; ok "jt.sh: a folder pattern counts its test files (owner 2026-12-18)" $?
jtt --rdb many/ >/dev/null; a="$(acq)"; echo "$a" | grep -q '"suites":21' && ! echo "$a" | grep -q '"max_workers"'; ok "jt.sh: a real-DB run names no larger worker count, it shares one database lane" $?
rm -rf "$T/jtrun/many"
err="$(jtt a.test.js)"; ! echo "$err" | grep -q 'too few'; ok "jt.sh: a short run takes any worker count" $?
err="$(jtt a.test.js sub/b.test.js)"; a="$(acq)"
echo "$a" | grep -q '"label":"a.test.js sub/b.test.js"' && echo "$a" | grep -q '"suites":2' && ! echo "$a" | grep -q '"max_workers"' && ! echo "$a" | grep -q '"rdb"' \
  && echo "$err" | grep -q '^queue: waiting in Testdeck, position 1: needs 4 cores, 2 free$'; ok "testdeck-client sends the label and suite count of a jt.sh run, no worker cap of its own, and prints the broker's wait reason (T5)" $?
grep '^/started ' "$T/td10.rec" | grep -qE '"log_path":"[^"*]*jt-[0-9]+-[0-9]+[^"*]*jest\.log"'; ok "jt.sh sends the exact path of its jest log (T3)" $?
jtt --runInBand a.test.js >/dev/null; a1="$(acq)"; jtt --files-from list.txt >/dev/null; a2="$(acq)"; jtt --rdb a.test.js >/dev/null; a3="$(acq)"
jtt a.test.js --maxWorkers=3 >/dev/null; a4="$(acq)"
echo "$a1" | grep -q '"max_workers":1' && echo "$a4" | grep -q '"max_workers":3' && echo "$a2" | grep -q '"label":"files from list.txt"' && echo "$a2" | grep -q '"suites":2' && echo "$a3" | grep -q '"rdb":true'; ok "jt.sh: --runInBand caps the workers at 1, --maxWorkers=3 at 3, a --files-from list is named and counted, --rdb asks for a DB lane (T5)" $?
err="$(TDREQ=old jtt a.test.js)"; echo "$err" | grep -q '^queue: waiting in Testdeck, position 1, about 9 s$'; ok "testdeck-client still prints the estimate of a Testdeck 0.1.x wait reply" $?
grep -v '^[[:space:]]*#' "$CLAUDE_HOME/gate/testdeck-client.sh" | grep -qF '\"label\":' && grep -q 'free_cores' "$CLAUDE_HOME/hooks/test-queue-wrap.js" \
  && node "$CLAUDE_HOME/hooks/test-queue-wrap.js" --self-test >/dev/null 2>&1; ok "client and hook carry what Testdeck 1.0's script check looks for (no \"Older\"), and the hook self-test passes (T2)" $?
out="$(echo '{"tool_input":{"command":"git status"}}' | node "$CLAUDE_HOME/hooks/test-queue-wrap.js" 2>&1)" && [ -z "$out" ]; ok "test-queue hook leaves a plain command unchanged and prints nothing" $?
# owner 2026-11-30: a broker grant is the jest worker count, unchanged: no cap, no RAM cut, and no RAM wait although
# another job holds a slot and little RAM is free
mkdir -p "$T/tdram/jt-slots/1"; sleep 60 & bp=$!; echo "$bp" > "$T/tdram/jt-slots/1/pid"
err="$(TDREQ=big TMPDIR="$T/tdram" TEAM_FAKE_FREE_MB=500 FAKE_ARGS="$T/jtbig.args" jtt a.test.js)"; a="$(acq)"
kill "$bp" 2>/dev/null; rm -rf "$T/tdram"
echo "$a" | grep -q '"requester":"big"' && grep -qx -- '--maxWorkers=21' "$T/jtbig.args" && ! echo "$err" | grep -q 'free RAM carries\|waiting for RAM'; ok "jt.sh runs the workers the broker grants, unchanged, and does not wait for RAM beside it (owner 2026-11-30)" $?
# T6: the lane lock names the ticket and the broker hears the phase and the lane (lane B forced, no server needed)
mkdir -p "$T/locks6"; : > "$T/td10.rec"
l6() { env -u TEST_DATABASE_URL -u TEST_REDIS_URL TD_TICKET=7 TESTDECK_PORT="$tport" TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_DB_NAME=t TEAM_RDB_LANES="38661:38662 38663:38664 38665:38666 38667:38668" RDB_FORCE_LANE=B RDB_LOCK_ROOT="$T/locks6" RDB_LOCK_WAIT_MIN=0 bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" "$@" 2>/dev/null; }
out="$(l6 bash -c 'cat "$1/.rdb-lock-b/ticket"' _ "$T/locks6")"; rc=$?
[ "$rc" = 0 ] && [ "$out" = 7 ] && grep '^/started ' "$T/td10.rec" | grep -q '"ticket":7,.*"phase":"run","lane":"B"'; ok "rdb-lock writes the Testdeck ticket into the lane lock and reports phase run with its lane (T6)" $?
: > "$T/td10.rec"; mkdir "$T/locks6/.rdb-lock-b"; echo $$ > "$T/locks6/.rdb-lock-b/pid"
l6 true; rc=$?
[ "$rc" = 75 ] && grep '^/started ' "$T/td10.rec" | grep -q '"phase":"lane-wait"'; ok "rdb-lock reports phase lane-wait while it waits for a lane (T6)" $?
rm -rf "$T/locks6"
# The watcher loop runs from its generated file and calls lanes-idle.sh per pass, so an install can replace the script
# while it runs (2026-11-30: "writing gate/lanes-idle.sh failed" while a watcher held it open). No lane answers here,
# so the loop marks itself, makes one pass, finds no lane up and removes its mark.
mkdir -p "$T/locksw"
TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_LANES="38701:38702 38703:38704 38705:38706 38707:38708" LANES_DETACH=inline LANES_WATCH_SEC=1 RDB_LOCK_ROOT="$T/locksw" bash "$CLAUDE_HOME/gate/lanes-idle.sh" watch
for _ in $(seq 1 30); do [ -s "$T/locksw/.rdb-idle-watch" ] && break; sleep 0.5; done; marked=$([ -s "$T/locksw/.rdb-idle-watch" ] && echo 1)
for _ in $(seq 1 120); do [ -e "$T/locksw/.rdb-idle-watch" ] || break; sleep 0.5; done
[ "$marked" = 1 ] && [ ! -e "$T/locksw/.rdb-idle-watch" ] && ! grep -q 'watch-loop' "$T/locksw/.rdb-idle-watch.sh" && grep -q 'any-up || break' "$T/locksw/.rdb-idle-watch.sh"; ok "lanes-idle watch runs its loop from the generated file and ends it when no lane answers, so lanes-idle.sh is never held open" $?
# T6: lanes-idle.sh stop <lane>, and start under the lane lock
node -e 'require("net").createServer(s=>{s.on("error",()=>{});s.end(Buffer.from("\n9.7.4\0"))}).listen(38671,"127.0.0.1");setTimeout(()=>process.exit(0),20000)' & fakestop=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do (echo > /dev/tcp/127.0.0.1/38671) 2>/dev/null && break; sleep 0.3; done
printf '#!/bin/sh\necho "$*" > "%s/madm7.args"\nkill %s\n' "$T" "$fakestop" > "$T/madm7.sh"; chmod +x "$T/madm7.sh"
mkdir -p "$T/locks7/.rdb-lock"; echo $$ > "$T/locks7/.rdb-lock/pid"
lst() { TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_LANES="38671:38672 38673:38674 38675:38676 38677:38678" TEAM_RDB_MYSQLADMIN="$T/madm7.sh" RDB_LOCK_ROOT="$T/locks7" bash "$CLAUDE_HOME/gate/lanes-idle.sh" "$@" 2>&1; }
out="$(lst stop 0)"; rc=$?
[ "$rc" = 1 ] && [ ! -e "$T/madm7.args" ] && echo "$out" | grep -q 'lane A is in use by pid'; ok "lanes-idle stop refuses a lane that a run holds (T6)" $?
rm -rf "$T/locks7/.rdb-lock"
out="$(lst stop 0)"; rc=$?
[ "$rc" = 0 ] && grep -q -- '-P38671 -uroot shutdown' "$T/madm7.args" && grep -q 'stopped lane A (MySQL :38671) on request' "$T/locks7/.rdb-lanes.log" && [ ! -d "$T/locks7/.rdb-lock" ]; ok "lanes-idle stop <lane> stops that lane at once under its lock and logs it (T6)" $?
out="$(lst stop 0)"; rc=$?; [ "$rc" = 0 ] && echo "$out" | grep -q 'is not running'; ok "lanes-idle stop leaves a lane that is down as it is" $?
kill "$fakestop" 2>/dev/null; wait "$fakestop" 2>/dev/null
printf '%s\n' "echo started >> \"$T/start8.marks\"" 'exec node -e '"'"'require("net").createServer(s=>{s.on("error",()=>{});s.end(Buffer.from("\n9.7.4\0"))}).listen(38681,"127.0.0.1");setTimeout(()=>process.exit(0),15000)'"'" > "$T/lane-s-start.sh"
mkdir -p "$T/locks8/.rdb-lock"; echo $$ > "$T/locks8/.rdb-lock/pid"
lss() { env TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_LANES="38681:38682 38683:38684 38685:38686 38687:38688" TEAM_RDB_LANE_SCRIPTS="$T/lane-s-start.sh $T/none $T/none $T/none" LANES_DETACH=inline LANES_WATCH_SEC=1 RDB_LOCK_ROOT="$T/locks8" "$@" bash "$CLAUDE_HOME/gate/lanes-idle.sh" start 0 2>&1; }
out="$(lss LANES_START_WAIT=2)"; rc=$?
[ "$rc" = 1 ] && [ ! -e "$T/start8.marks" ] && echo "$out" | grep -q 'lane A is locked by pid'; ok "lanes-idle start does not start a second server on a lane someone else holds (T6)" $?
rm -rf "$T/locks8/.rdb-lock"
out="$(lss LANES_START_WAIT=15)"; rc=$?; out2="$(lss LANES_START_WAIT=15)"; rc2=$?
[ "$rc" = 0 ] && [ "$rc2" = 0 ] && [ "$(grep -c started "$T/start8.marks" 2>/dev/null)" = 1 ] && [ ! -d "$T/locks8/.rdb-lock" ]; ok "lanes-idle start starts a free lane under its lock, frees the lock, and leaves a lane that answers as it is (T6)" $?
# learn B500: a lane whose MySQL answers but whose Redis is down gets its Redis started (TEAM_RDB_LANE_REDIS_SCRIPTS).
node -e 'require("net").createServer(s=>{s.on("error",()=>{});s.end(Buffer.from("\n9.7.4\0"))}).listen(38691,"127.0.0.1");setTimeout(()=>process.exit(0),30000)' & fakemy9=$!
for _ in $(seq 1 30); do (echo > /dev/tcp/127.0.0.1/38691) 2>/dev/null && break; sleep 0.3; done
printf '%s\n' 'exec node -e '"'"'require("net").createServer(s=>{s.on("error",()=>{});s.end()}).listen(38692,"127.0.0.1");setTimeout(()=>process.exit(0),15000)'"'" > "$T/redis-a-start.sh"
mkdir -p "$T/locks9"
lsr() { env TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_LANES="38691:38692 38693:38694 38695:38696 38697:38698" TEAM_RDB_LANE_SCRIPTS="$T/lane-s-start.sh $T/none $T/none $T/none" LANES_DETACH=inline LANES_START_WAIT=15 LANES_WATCH_SEC=1 RDB_LOCK_ROOT="$T/locks9" "$@" bash "$CLAUDE_HOME/gate/lanes-idle.sh" start 0 2>&1; }
out="$(lsr)"; rc=$?; (echo > /dev/tcp/127.0.0.1/38692) 2>/dev/null; up0=$?
out="$(lsr TEAM_RDB_LANE_REDIS_SCRIPTS="$T/redis-a-start.sh $T/none $T/none $T/none")"; rc2=$?
(echo > /dev/tcp/127.0.0.1/38692) 2>/dev/null; up=$?
kill "$fakemy9" 2>/dev/null; wait "$fakemy9" 2>/dev/null
[ "$rc" = 0 ] && [ "$up0" != 0 ] && [ "$rc2" = 0 ] && [ "$up" = 0 ] && grep -q 'started Redis of lane A (:38692) on demand' "$T/locks9/.rdb-lanes.log"; ok "lanes-idle start starts a lane's Redis that does not answer, only with TEAM_RDB_LANE_REDIS_SCRIPTS (learn B500)" $?
# learn B480, B486: a Redis that accepts the connection but does not answer PING is down; rdb-lock starts the Redis of a
# lane whose MySQL answers (TEAM_RDB_LANE_REDIS_SCRIPTS), and without a script says so before the run.
node -e 'const n=require("net");n.createServer(s=>{s.on("error",()=>{});s.on("data",()=>s.end("+PONG\r\n"))}).listen(38721,"127.0.0.1");n.createServer(s=>{s.on("error",()=>{});s.on("data",()=>s.end("-LOADING Redis is loading\r\n"))}).listen(38722,"127.0.0.1");n.createServer(s=>{s.on("error",()=>{});s.end(Buffer.from("\n9.7.4\0"))}).listen(38723,"127.0.0.1");setTimeout(()=>process.exit(0),40000)' & fakeping=$!
for _ in $(seq 1 30); do (echo > /dev/tcp/127.0.0.1/38723) 2>/dev/null && break; sleep 0.3; done
( . "$CLAUDE_HOME/gate/config.sh" 2>/dev/null; team_redis_ok 38721 && ! team_redis_ok 38722 && ! team_redis_ok 38729 ); ok "team_redis_ok: PONG passes, a loading Redis and a closed port do not (learn B480)" $?
printf '%s\n' 'exec node -e '"'"'require("net").createServer(s=>{s.on("error",()=>{});s.on("data",()=>s.end("+PONG\r\n"))}).listen(38724,"127.0.0.1");setTimeout(()=>process.exit(0),15000)'"'" > "$T/redis-p-start.sh"
mkdir -p "$T/locksp"
rlp() { env -u TEST_DATABASE_URL -u TEST_REDIS_URL TEAM_SETUP_ENV="$T/none.env" TEAM_RDB_DB_NAME=t TEAM_RDB_LANES="38723:38724 38725:38726 38727:38728 38729:38730" TEAM_RDB_LANE_SCRIPTS="$T/lane-s-start.sh $T/none $T/none $T/none" LANES_DETACH=inline LANES_START_WAIT=15 LANES_WATCH_SEC=1 RDB_LANES=1 RDB_LOCK_ROOT="$T/locksp" RDB_LOCK_WAIT_MIN=0 "$@" bash "$CLAUDE_HOME/gate/rdb-lock-lanes4.sh" true 2>&1; }
out="$(rlp)"; rc=$?
echo "$out" | grep -q '^rdb-lock: warning: the Redis of lane A (:38724) does not answer PING' && [ "$rc" = 0 ]; ok "rdb-lock warns before the run when the lane's Redis does not answer and cannot be started (learn B480)" $?
out="$(rlp TEAM_RDB_LANE_REDIS_SCRIPTS="$T/redis-p-start.sh $T/none $T/none $T/none")"; rc=$?
( . "$CLAUDE_HOME/gate/config.sh" 2>/dev/null; team_redis_ok 38724 ); up=$?
kill "$fakeping" 2>/dev/null; wait "$fakeping" 2>/dev/null
[ "$rc" = 0 ] && [ "$up" = 0 ] && ! echo "$out" | grep -q 'does not answer PING'; ok "rdb-lock starts the Redis of a lane whose MySQL answers, with TEAM_RDB_LANE_REDIS_SCRIPTS (learn B480)" $?
rm -rf "$T/locksp"
# learn B490: jt.sh names a node major outside the project's engines.node range; node-engines.mjs is silent inside it.
mkdir -p "$T/ne"; echo '{"engines":{"node":">=999 <1000"}}' > "$T/ne/package.json"
o1="$(cd "$T/ne" && node "$CLAUDE_HOME/gate/node-engines.mjs")"; echo "{\"engines\":{\"node\":\">=$(node -p 'process.versions.node.split(".")[0]')\"}}" > "$T/ne/package.json"
o2="$(cd "$T/ne" && node "$CLAUDE_HOME/gate/node-engines.mjs")"
echo "$o1" | grep -q '^warning: node .* asks for engines.node ">=999 <1000"' && [ -z "$o2" ] && grep -q 'node-engines.mjs' "$CLAUDE_HOME/gate/jt.sh"; ok "node-engines warns when node's major is outside engines.node and is silent inside it; jt.sh calls it (learn B490)" $?
# learn R182: jt.sh logs each run, and jt-runlog.mjs check passes an E-line test only with a failing run logged before the
# source change of its commit (b ran red only after its fix; c's commit is test only).
mkdir -p "$T/rl/src" "$T/rl/tests"
( cd "$T/rl" && G init -q -b main && echo a > src/a.js && echo b > src/b.js && G add -A && G commit -q -m base && G checkout -q -b pr
  export JT_RUNLOG_BASE=main; J="$CLAUDE_HOME/gate/jt-runlog.mjs"
  echo t > tests/a.test.js; (cd tests && node "$J" record 1 a.test.js); echo A > src/a.js; G add -A; G commit -q -m fixa
  echo B > src/b.js; echo t > tests/b.test.js; (cd tests && node "$J" record 1 b.test.js); G add -A; G commit -q -m fixb
  echo g > tests/c.test.js; G add -A; G commit -q -m guard
  node "$J" check tests/a.test.js tests/b.test.js tests/c.test.js ) > "$T/rl.out" 2>/dev/null; rc=$?
[ "$rc" = 1 ] && grep -q '^RED-FIRST  tests/a.test.js: failing run at ' "$T/rl.out" && grep -q '^NO-RED     tests/b.test.js: .*(src/b.js)$' "$T/rl.out" && grep -q '^TEST-ONLY  tests/c.test.js' "$T/rl.out" && grep -q 'jt-runlog.mjs" record "$_jt_rc"' "$CLAUDE_HOME/gate/jt.sh"; ok "jt-runlog: a red run before the fix passes, a red run after it does not, a test-only commit is skipped; jt.sh records each run (learn R182)" $?
# Run timing (setup P4, owner 2026-12-07): jt.sh puts the phases of a run (ms) into the run log as "tm", and
# `jt-runlog.mjs stats` sums them per kind of run.
mkdir -p "$T/tm"
( cd "$T/tm" && G init -q -b main && echo t > a.test.js && G add -A && G commit -q -m base
  jtm='{"numTotalTestSuites":1,"numPassedTestSuites":1,"numFailedTestSuites":0,"numPendingTestSuites":0,"numTotalTests":1,"numPassedTests":1,"numFailedTests":0,"numPendingTests":0,"numTodoTests":0,"testResults":[{"name":"a.test.js","status":"passed","assertionResults":[],"startTime":1000,"endTime":3000}]}'
  PATH="$T/jtbin:$PATH" TESTDECK_DISABLE=1 TEAM_SETUP_ENV="$T/none.env" JT_RUNLOG_BASE=main FAKE_JSON="$jtm" bash "$CLAUDE_HOME/gate/jt.sh" a.test.js >/dev/null 2>&1
  tail -n 1 "$(git rev-parse --absolute-git-dir)/jt-runs.log" > "$T/tm.line"
  node "$CLAUDE_HOME/gate/jt-runlog.mjs" stats > "$T/tm.stats" 2>/dev/null )
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const t=r.tm||{}; process.exit(["total","slot","run","span","busy","pre","n"].every(k=>typeof t[k]==="number") && t.span===2000 && t.busy===2000 && t.n===1 ? 0 : 1)' "$T/tm.line"; ok "jt.sh logs the timing of a run (total, slot, run, pre, span, busy, n) in jt-runs.log" $?
grep -q '^cheap 1-3 files  *1 ' "$T/tm.stats" && grep -q '^runs with timing: 1;' "$T/tm.stats"; ok "jt-runlog stats prints one row per kind of run" $?
# BIG 2 (learn B484): symbol-tests.mjs names a test that asserts a changed rule constant by name and did not run; the
# function a hunk sits in counts; a spec file's own names do not; the receipt adds a WARN line by default.
mkdir -p "$T/sy/src" "$T/sy/tests"
( cd "$T/sy" && printf 'export const MAX_BATCH_QTY = 5;\nexport function claimBatch(q) {\n  if (q > MAX_BATCH_QTY) throw new Error("x");\n  return q;\n}\n' > src/rule.ts \
  && printf 'it("x", () => expect(src).toContain("MAX_BATCH_QTY"));\n' > tests/guard.test.ts && printf 'it("y", () => claimBatch(1));\n' > tests/claim.test.ts \
  && printf 'const localHelperName = 1;\n' > tests/own.test.ts && printf 'it("z", () => localHelperName);\n' > tests/other.test.ts \
  && G init -q -b main && G add -A && G commit -q -m base && G update-ref refs/remotes/origin/main HEAD && G checkout -q -b pr \
  && sed -i 's/q > MAX_BATCH_QTY/q >= MAX_BATCH_QTY/' src/rule.ts && printf 'const localHelperName = 2;\n' > tests/own.test.ts && G commit -q -am change \
  && printf '%s\n' 'C:\x\tests\claim.test.ts' > "$T/sy.ran" && node "$CLAUDE_HOME/gate/symbol-tests.mjs" --base origin/main --ran-list "$T/sy.ran" ) > "$T/sy.out" 2>&1; rc=$?
[ "$rc" = 1 ] && grep -q '^NOT-RUN tests/guard.test.ts (names: MAX_BATCH_QTY)$' "$T/sy.out" && ! grep -q 'claim.test.ts\|other.test.ts' "$T/sy.out" && grep -q '^symbol tests: 2 names, 2 test files name them, 1 did not run: tests/guard.test.ts' "$T/sy.out"; ok "symbol-tests names a test that asserts a changed rule constant and did not run, takes the function of a hunk, skips a spec file's own names (BIG 2, learn B484)" $?
out="$(cd "$T/sy" && FAKE_PR_HEAD="$(G rev-parse HEAD)" PATH="$T/bin:$PATH" TEAM_SETUP_ENV="$T/none.env" TEAM_GH_REPO=o/r TEAM_INTEGRATION_BRANCH=main TEAM_DIFF_GUARDS=off FAKE_GH_OUT="$T/sy.posted" GIT_CONFIG_GLOBAL="$T/cr.gitconfig" GIT_CONFIG_NOSYSTEM=1 bash "$CLAUDE_HOME/gate/check-receipt.sh" --dry-run 7 'echo "Tests:       3 passed, 3 total"' 2>/dev/null)"; rc=$?
[ "$rc" = 0 ] && echo "$out" | grep -q '^- WARN (exit 1): symbol tests: 2 names, 2 test files name them, 2 did not run'; ok "check-receipt adds the symbol tests line, WARN by default (BIG 2)" $?
# A second test names claimBatch, so MAX_BATCH_QTY is the rarer name and wins the one place under the cap.
( cd "$T/sy" && printf 'it("w", () => claimBatch(2));\n' > tests/more.test.ts && G add tests/more.test.ts && node "$CLAUDE_HOME/gate/symbol-tests.mjs" --base origin/main --cap 1 --ran-list "$T/sy.ran" ) > "$T/sy.cap" 2>&1; rc=$?
[ "$rc" = 1 ] && grep -q '^NOT-RUN tests/guard.test.ts (names: MAX_BATCH_QTY)$' "$T/sy.cap" && grep -q 'narrowed to the rarest names under the cap of 1, 1 name(s) left to the full gate$' "$T/sy.cap"; r1=$?
( cd "$T/sy" && node "$CLAUDE_HOME/gate/symbol-tests.mjs" --base origin/main --cap 0 ) > "$T/sy.cap0" 2>&1; rc0=$?
[ "$r1" = 0 ] && [ "$rc0" = 3 ] && grep -q '^capped: every changed name is in more than 0 test files' "$T/sy.cap0"; ok "symbol-tests over the cap checks the rarest names and says narrowed; capped only when no name fits (learn B484)" $?
( cd "$T/sy" && printf 'export const h = () => claimBatch(1);\n' > tests/_helper.ts && printf '{"MAX_BATCH_QTY":1}\n' > tests/palette.baseline.json && G add tests/_helper.ts tests/palette.baseline.json && node "$CLAUDE_HOME/gate/symbol-tests.mjs" --base origin/main --ran-list "$T/sy.ran" ) > "$T/sy.help" 2>&1
grep -q '^NOT-RUN tests/guard.test.ts ' "$T/sy.help" && ! grep -q '_helper\|baseline\.json' "$T/sy.help"; ok "symbol-tests lists test files only, not a helper or a JSON baseline (learn B640-2)" $?
# T7: the file queue counts Testdeck 1.0's mirror folders above 2 (a broker that died leaves its jobs running)
mkdir -p "$T/sl7/jt-slots/5" "$T/sl7/jt-slots/6"; echo $$ > "$T/sl7/jt-slots/5/pid"; echo $$ > "$T/sl7/jt-slots/6/pid"
s7() { ( cd "$T" && env TESTDECK_DISABLE=1 TEAM_FAKE_FREE_MB=8000 TEAM_SETUP_ENV="$T/none.env" TMPDIR="$T/sl7" timeout 4 bash -c ". \"\$CLAUDE_HOME/gate/slots.sh\"; $1; echo took" 2>&1 ); }
o1="$(s7 slot_take)"; o2="$(s7 slot_excl)"; rm -rf "$T/sl7/jt-slots/6" "$T/sl7/jt-slots/excl"; o3="$(s7 slot_take)"   # timeout leaves the gate's excl
! echo "$o1" | grep -q took && echo "$o1" | grep -q 'waiting for a free test slot' && ! echo "$o2" | grep -q took && echo "$o3" | grep -q took; ok "the file queue counts slot folders above 2: with 5 and 6 held no slot and no gate, with one held a slot (T7)" $?
rm -rf "$T/sl7"
# T7: install.sh --apply asks a broker that answers for running jobs
echo '{"running":[{"kind":"jest"}],"queue":[]}' > "$T/td10.status"
echo "# local edit" >> "$CLAUDE_HOME/gate/slots.sh"   # a script in the set: a set of only .md files would go on
TESTDECK_PORT="$tport" I --apply >/dev/null 2>"$T/ig.err"; rc=$?
echo '{"running":[],"queue":[]}' > "$T/td10.status"
TESTDECK_PORT="$tport" I --apply >/dev/null 2>&1; rc2=$?
[ "$rc" = 4 ] && grep -q 'testdeck(running jobs)' "$T/ig.err" && [ "$rc2" = 0 ]; ok "install.sh --apply refuses while the broker lists running jobs and goes ahead when it lists none (T7)" $?
kill "$tdpid" 2>/dev/null
fi

if part tools; then
I --apply >/dev/null
# 8o own-prisma-client.sh (learn R189): refuses the main checkout, the shared-install worktree and a server/node_modules
# that is a real folder without its marker; --check names a worktree that still reads the shared client
if command -v cygpath >/dev/null 2>&1; then
  op="$T/op"; mkdir -p "$op/server/prisma"; echo 'generator client {}' > "$op/server/prisma/schema.prisma"
  ( cd "$op" && G init -q -b main && G add -A && G commit -q -m init && G worktree add -q -b wq "$op/.claude/worktrees/wq" ) >/dev/null 2>&1
  mkdir -p "$op/.claude/worktrees/wq/server/node_modules"
  opc() { ( cd "$1" && TEAM_SETUP_ENV="$T/none.env" TEAM_SHARED_INSTALL_WORKTREE="${2:-wshared}" TEAM_GATE_WORKTREE= bash "$CLAUDE_HOME/gate/own-prisma-client.sh" ${3:-} 2>&1 ); }
  out="$(opc "$op")"; rc=$?; [ "$rc" = 2 ] && echo "$out" | grep -q 'refused: this is the main checkout'; ok "own-prisma-client refuses the main checkout" $?
  out="$(opc "$op/.claude/worktrees/wq" wq)"; rc=$?; [ "$rc" = 2 ] && echo "$out" | grep -q 'shared-install or gate worktree'; ok "own-prisma-client refuses the shared-install worktree" $?
  out="$(opc "$op/.claude/worktrees/wq")"; rc=$?; [ "$rc" = 2 ] && echo "$out" | grep -q 'is not a junction' && [ -d "$op/.claude/worktrees/wq/server/node_modules" ]; ok "own-prisma-client refuses a real node_modules without its marker and leaves it" $?
  out="$(opc "$op/.claude/worktrees/wq" wshared --check)"; rc=$?; [ "$rc" = 1 ] && echo "$out" | grep -q '^SHARED:'; ok "own-prisma-client --check names a worktree without an own client" $?
fi

# 8k2 gate.sh (learn R194): `all` drops the old full-jest log before the run, and the failing-tests block reads only a log
# this run wrote (text check, the lane itself needs the test database)
g="$CLAUDE_HOME/gate/gate.sh"; grep -q 'rm -f "$OUT/full-1of1.log"' "$g" && grep -q 'rm -f "$OUT/full-${2////of}.log"' "$g" && grep -q '(jest did not run: see == jest (full) above)' "$g"; ok "gate.sh never prints failing tests from an older run's log (learn R194)" $?
# 8k gate.sh (learn G38): the harness step of the full-run lane no longer waits for a green main run (text check, the lane itself needs the test database)
! grep -q '"\$rc" -eq 0 \] && \[ -f jest.harness.config.js' "$CLAUDE_HOME/gate/gate.sh" && grep -q 'echo "PASS: real-db harness tests"' "$CLAUDE_HOME/gate/gate.sh"; ok "gate.sh runs the harness step after a red main run too and prints both results" $?
# #3462: the build lane's 2 workers go to jest when that lane builds nothing; gate jest runs follow free RAM
g="$CLAUDE_HOME/gate/gate.sh"
bp="$(changed_files() { printf 'docs/a.md\nchanges/x.md\n'; }; eval "$(sed -n '/^build_pkgs() {/,/^}/p' "$g")"; echo "[$(build_pkgs | tr '\n' ' ')]"
  changed_files() { printf 'server/src/a.ts\n'; }; echo "[$(build_pkgs | tr '\n' ' ')]"; changed_files() { :; }; echo "[$(build_pkgs | tr '\n' ' ')]")"
gw="$(TEAM_FAKE_FREE_MB=3448 bash -c '. "$CLAUDE_HOME/gate/slots.sh" 2>/dev/null; eval "$(sed -n "/^gate_workers() {/,/^}/p" "$1")"; gate_workers 9' _ "$g" 2>/dev/null)"
[ "$bp" = "$(printf '[]\n[server tests ]\n[server client admin landing tests ]')" ] && [ "$gw" = 2 ] && grep -q '\[ -n "$(build_pkgs)" \] && gw=$(( gw - 2 ))' "$g" \
  && [ "$(grep -c 'maxWorkers=$(gate_workers ' "$g")" = 3 ]
ok "gate.sh leaves the build lane its 2 workers only when it builds a package, and caps every jest lane by free RAM (#3462)" $?

# learn R256: gate.sh browser runs the project's browser check from the gate worktree, and `all` counts its exit code
gb="$T/gb"; mkdir -p "$gb/wts/g/tests" "$gb/wts/g/scripts" "$gb/tmp"
( cd "$gb/wts/g" && G init -q -b main && echo a > kept.txt && G add kept.txt && G commit -q -m base ) >/dev/null 2>&1
gbr() { TEAM_SETUP_ENV="$T/none.env" TEAM_REPO="$gb" TEAM_WORKTREES_DIR="$gb/wts" TEAM_GATE_WORKTREE=g TEAM_RDB_LANES=x TEAM_TMP_DIR="$gb/tmp" GATE_EXCL_HELD=1 bash "$CLAUDE_HOME/gate/gate.sh" browser 2>&1; }
o0="$(gbr)"; r0=$?
printf '%s\n' "const fs = require('fs');" "const clean = fs.readFileSync('kept.txt', 'utf8').trim() === 'a';" "console.log('args ' + process.argv.slice(2).join(' ') + (clean ? ' clean' : ' dirty'));" 'process.exit(Number(process.env.STUB_RC || (clean ? 0 : 2)));' > "$gb/wts/g/scripts/browser-check.mjs.cjs"
printf '%s\n' "import './browser-check.mjs.cjs';" > "$gb/wts/g/scripts/browser-check.mjs"
echo changed > "$gb/wts/g/kept.txt"
o1="$(gbr)"; r1=$?; log1="$(cat "$gb/tmp"/gate-out/browser.log 2>/dev/null)"
o2="$(STUB_RC=1 gbr)"; r2=$?
[ "$r0" = 0 ] && echo "$o0" | grep -q '^skip browser specs'; ok "gate.sh browser skips a project without the browser check script (learn R256)" $?
[ "$r1" = 0 ] && echo "$o1" | grep -q '^PASS: browser specs' && echo "$o1" | grep -q 'kept.txt' && [ "$log1" = "args --all clean" ]; ok "gate.sh browser restores modified tracked files and runs the script with --all (learn R256)" $?
[ "$r2" = 1 ] && echo "$o2" | grep -q '^FAIL: browser specs' && echo "$o2" | grep -q '^args --all'; ok "gate.sh browser fails on a non-zero exit and prints the log (learn R256)" $?
g="$CLAUDE_HOME/gate/gate.sh"; al="$(sed -n '/^  all)/,/^    ;;/p' "$g")"
[ "$(echo "$al" | grep -n 'wait "$bpid"' | cut -d: -f1)" -lt "$(echo "$al" | grep -n 'bash "$0" browser' | cut -d: -f1)" ] && echo "$al" | grep -q '\[ $bw -eq 0 \] && \[ $ww -eq 0 \]; then echo "GATE PASS'; ok "gate.sh all runs the browser specs after the build lane and needs them for GATE PASS (learn R256)" $?
[ "$(echo "$al" | grep -n 'bash "$0" browser' | cut -d: -f1)" -lt "$(echo "$al" | grep -n 'bash "$0" wide' | cut -d: -f1)" ]; ok "gate.sh all runs the wide suites after the browser specs and needs them for GATE PASS (learn B650-1)" $?
ow="$(cd "$T" && TEAM_SETUP_ENV="$T/none.env" TEAM_REPO="$T/gb" TEAM_WORKTREES_DIR="$T/gb/wts" TEAM_GATE_WORKTREE=g TEAM_RDB_LANES=x TEAM_TMP_DIR="$T/gb/tmp" GATE_EXCL_HELD=1 bash "$CLAUDE_HOME/gate/gate.sh" wide 2>&1)"; rcw=$?
[ "$rcw" = 0 ] && echo "$ow" | grep -q '^skip wide suites'; ok "gate.sh wide skips a project that names no wide command (learn B650-1)" $?

# learn R260: gate.sh build drops the generated type folders before the type check, never through a linked .next
gt="$T/gt"; mkdir -p "$gt/bin" "$gt/tmp" "$gt/elsewhere/types" "$gt/wts/g"
for d in server client admin landing tests; do mkdir -p "$gt/wts/g/$d"; echo '{}' > "$gt/wts/g/$d/package.json"; done
mkdir -p "$gt/wts/g/client/.next/types" "$gt/wts/g/client/.next/dev/types" "$gt/wts/g/client/.next/cache"
node -e "require('fs').symlinkSync(require('path').resolve(process.argv[1]), process.argv[2], 'junction')" "$gt/elsewhere" "$gt/wts/g/admin/.next"
( cd "$gt/wts/g" && G init -q -b main && G add . && G commit -q -m base ) >/dev/null 2>&1
printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$gt/bin/npm"
printf '%s\n' '#!/usr/bin/env bash' 'if [ "$1" = tsc ] && [ -e .next/types ]; then echo "types in ${PWD##*/}" >> "$GT_LOG"; fi' 'exit 0' > "$gt/bin/npx"
chmod +x "$gt/bin/npm" "$gt/bin/npx"
o="$(PATH="$gt/bin:$PATH" GT_LOG="$gt/seen" TEAM_SETUP_ENV="$T/none.env" TEAM_REPO="$gt" TEAM_WORKTREES_DIR="$gt/wts" TEAM_GATE_WORKTREE=g TEAM_RDB_LANES=x TEAM_TMP_DIR="$gt/tmp" GATE_EXCL_HELD=1 bash "$CLAUDE_HOME/gate/gate.sh" build 2>&1)"; rc=$?
[ "$rc" = 0 ] && [ ! -e "$gt/wts/g/client/.next/types" ] && [ ! -e "$gt/wts/g/client/.next/dev/types" ] && [ -d "$gt/wts/g/client/.next/cache" ] && ! grep -q 'types in client' "$gt/seen" 2>/dev/null; ok "gate.sh build removes stale type folders before tsc and keeps the build cache (learn R260)" $?
[ -d "$gt/elsewhere/types" ]; ok "gate.sh build leaves the target of a linked .next alone (learn R260)" $?
fi

if part install; then
# 9 byte budgets (our own rule: both files are loaded into every orchestrator session; no loader limit). The numbers are
# written once, in scripts/check-docs.sh, which prints one with --budget.
bud() { bash "$R/scripts/check-docs.sh" --budget "$1" 2>/dev/null; }
b1="$(bud core/commands/orchestrate.md)"; b2="$(bud core/skills/master-dispatch/SKILL.md)"; b3="$(bud core/rules/builder-self-check.md)"
bud no/such-file.md >/dev/null; [ $? -eq 3 ] && [ "${b1:-0}" -gt 0 ] && [ "${b2:-0}" -gt 0 ] && [ "${b3:-0}" -gt 0 ]; ok "check-docs.sh --budget prints the budget of each of the three files and exits 3 for a file without one" $?
src1="$(wc -c < "$R/core/commands/orchestrate.md")"; src2="$(wc -c < "$R/core/skills/master-dispatch/SKILL.md")"
[ "$src1" -le "${b1:-0}" ] && [ "$src2" -le "${b2:-0}" ]; ok "repo sources: orchestrate.md ($src1) at most $b1 bytes, SKILL.md ($src2) at most $b2 bytes" $?
sz1="$(wc -c < "$CLAUDE_HOME/commands/orchestrate.md")"; sz2="$(wc -c < "$CLAUDE_HOME/skills/master-dispatch/SKILL.md")"
[ "$sz1" -le "${b1:-0}" ]; ok "orchestrate.md at most $b1 bytes ($sz1)" $?
[ "$sz2" -le "${b2:-0}" ]; ok "master-dispatch/SKILL.md at most $b2 bytes ($sz2)" $?
sz3="$(wc -c < "$CLAUDE_HOME/builder-self-check.md")" && [ "$sz3" -le "${b3:-0}" ] && [ "$(wc -c < "$R/core/rules/builder-self-check.md")" -le "${b3:-0}" ] && ! grep -q '(13) fixtures' "$CLAUDE_HOME/commands/orchestrate.md" && grep -q '(13) fixtures' "$CLAUDE_HOME/builder-self-check.md"; ok "builder-self-check.md is installed, at most $b3 bytes ($sz3), and orchestrate.md no longer holds the list" $?

# 9a check-docs.sh, the check for a change of rule text only: its exits, on a clone of this repository. The scripts of this
# working tree are copied in and committed there, so the clone tests them and starts with nothing changed.
cdo="$T/cdocs"; git clone -q "$R" "$cdo" >/dev/null 2>&1; cp "$R"/scripts/* "$cdo/scripts/"
( cd "$cdo" && G add -A && G commit -q --allow-empty -m "the scripts of the working tree" ) >/dev/null 2>&1
cdx() { ( cd "$cdo" && bash scripts/check-docs.sh 2>&1 ); }
echo "One more line of rule text." >> "$cdo/core/rules/CLAUDE.md"; echo "# A note" > "$cdo/docs/a-note.md"; echo "# B note" > "$cdo/docs/b-note.md"
( cd "$cdo" && G add docs/a-note.md ) >/dev/null 2>&1
out="$(cdx)"; rc=$?
[ $rc -eq 0 ] && [ "$(echo "$out" | wc -l | tr -d ' ')" = 1 ] && echo "$out" | grep -q '^check-docs: OK (3 changed file(s), all Markdown'; ok "check-docs exits 0 with one summary line on a change of Markdown only (working tree, index and untracked)" $?
echo 'echo hi' > "$cdo/core/gate/new-tool.sh"; echo x > "$cdo/zz.txt"; out="$(cdx)"; rc=$?; rm -f "$cdo/core/gate/new-tool.sh" "$cdo/zz.txt"
[ $rc -eq 2 ] && echo "$out" | grep -q 'not docs-only: core/gate/new-tool.sh is not a .md file' && echo "$out" | grep -q 'Run: bash scripts/selftest.sh' && ! echo "$out" | grep -q 'zz.txt'; ok "check-docs exits 2 on a file that is not .md, names the first one and points to the selftest" $?
f="$cdo/core/agents/quick.md"; sed '2s/$/ changed/' "$f" > "$f.t" && mv "$f.t" "$f"; out="$(cdx)"; rc=$?; ( cd "$cdo" && G checkout -q -- core/agents/quick.md )
[ $rc -eq 2 ] && echo "$out" | grep -q 'the front matter of core/agents/quick.md changed'; ok "check-docs exits 2 on a changed front matter under core/ (configuration, not text)" $?
echo "# extra" > "$cdo/core/agents/extra.md"; out="$(cdx)"; rc=$?; rm -f "$cdo/core/agents/extra.md"
[ $rc -eq 2 ] && echo "$out" | grep -q 'core/agents/extra.md is added or removed'; ok "check-docs exits 2 on a .md file added under core/ (the install list changes)" $?
yes 'rule text filler line' | head -c "${b1:-0}" >> "$cdo/core/commands/orchestrate.md"; out="$(cdx)"; rc=$?; ( cd "$cdo" && G checkout -q -- core/commands/orchestrate.md )
[ $rc -eq 1 ] && echo "$out" | tail -1 | grep -q "^check-docs: FAIL: core/commands/orchestrate.md is [0-9]* bytes, over its budget of $b1 bytes"; ok "check-docs exits 1 on a file over its size budget and names it" $?
f="$cdo/core/rules/CLAUDE.md"; sed 's/timeout 270/timeout 9/g' "$f" > "$f.t" && mv "$f.t" "$f"; out="$(cdx)"; rc=$?; ( cd "$cdo" && G checkout -q -- core/rules/CLAUDE.md )
[ $rc -eq 1 ] && echo "$out" | tail -1 | grep -q "core/rules/CLAUDE.md no longer holds 'timeout 270'"; ok "check-docs exits 1 when a phrase the selftest asserts is gone" $?
printf 'mentions %s here\n' "$word" >> "$cdo/docs/b-note.md"; out="$(cdx)"; rc=$?
[ $rc -eq 1 ] && echo "$out" | grep -q "^docs/b-note.md:2: $word\$" && echo "$out" | tail -1 | grep -q '^check-docs: FAIL: scripts/check-generic.sh'; ok "check-docs exits 1 with the failing line when a check fails (check-generic)" $?

ob=1; for f in reviews lanes ui tracker git-pr build check finish developer; do [ -f "$CLAUDE_HOME/orchestrate/$f.md" ] || ob=0; grep -q "orchestrate/$f.md" "$CLAUDE_HOME/commands/orchestrate.md" || ob=0; done; [ "$ob" = 1 ]; ok "orchestrate.md points at its nine on-demand files and they are installed (owner 2026-12-07)" $?
grep -q 'run_in_background' "$CLAUDE_HOME/hooks/test-queue-wrap.js" && grep -q 'timeout 270' "$CLAUDE_HOME/CLAUDE.team.md" && ! grep -q 'at most 600000' "$CLAUDE_HOME/CLAUDE.team.md"; ok "the waiting rule caps one wait at 270 s and the test hook backgrounds heavy commands (owner 2026-12-07)" $?
fi

# Testdeck app (owner 2026-12-18): --testdeck is a dry run unless --apply, says what to install when Rust is missing, builds and
# installs with --apply, and a normal run never builds it and prints one line about it. Runs on a copy of install.sh and the
# Cargo.toml in a temp folder with a fake cargo, so nothing is built and the real apps/testdeck/target is never written.
if part install; then
td="$T/tdrepo"; mkdir -p "$td/apps/testdeck" "$T/tdfake" "$T/nohome"
cp "$R/install.sh" "$td/"; cp "$R/apps/testdeck/Cargo.toml" "$td/apps/testdeck/"
printf '#!/usr/bin/env bash\necho ran >> "%s/ran"\nmkdir -p target/release && echo exe > target/release/testdeck.exe\n' "$T/tdfake" > "$T/tdfake/cargo"; chmod +x "$T/tdfake/cargo"
tdi() { TESTDECK_INSTALL_DIR="$T/tdinst" TESTDECK_SHORTCUT_DIR="$T/tdlnk" PATH="$T/tdfake:$PATH" bash "$td/install.sh" "$@" 2>&1; }
out="$(tdi --testdeck)"; rc=$?
[ $rc = 0 ] && echo "$out" | grep -q 'DRY RUN' && echo "$out" | grep -q 'testdeck.exe' && [ ! -e "$T/tdinst" ] && [ ! -e "$T/tdlnk" ] && [ ! -e "$T/tdfake/ran" ] && [ ! -e "$td/apps/testdeck/target" ]; ok "--testdeck without --apply prints the plan and builds and writes nothing" $?
out="$(TESTDECK_INSTALL_DIR="$T/tdinst" TESTDECK_SHORTCUT_DIR="$T/tdlnk" HOME="$T/nohome" PATH="/usr/bin:/bin" bash "$td/install.sh" --testdeck --apply 2>&1)"; rc=$?
[ $rc = 1 ] && echo "$out" | grep -q 'Rust is not installed' && echo "$out" | grep -q 'rustup.rs' && echo "$out" | grep -q 'Nothing was changed' && [ ! -e "$T/tdinst" ] && [ ! -e "$T/tdlnk" ]; ok "--testdeck --apply without Rust says what to install and changes nothing" $?
out="$(tdi --testdeck --apply)"; rc=$?
[ $rc = 0 ] && [ "$(cat "$T/tdinst/testdeck.exe" 2>/dev/null)" = exe ] && [ "$(wc -l < "$T/tdfake/ran" | tr -d ' ')" = 1 ] && { ! command -v powershell.exe >/dev/null 2>&1 || [ -f "$T/tdlnk/Testdeck.lnk" ]; } && [ ! -e "$CLAUDE_HOME/testdeck.exe" ]; ok "--testdeck --apply builds once, installs the exe and makes the Start menu shortcut" $?
tdi --testdeck --apply >/dev/null; [ $? = 0 ] && [ -z "$(ls "$T/tdinst" | grep -v '^testdeck.exe$')" ]; ok "--testdeck --apply again replaces the exe and leaves no temp file" $?
rm -f "$T/tdfake/ran"; out="$(tdi)"
[ ! -e "$T/tdfake/ran" ] && [ "$(echo "$out" | grep -c '^testdeck:')" = 1 ] && echo "$out" | grep -q 'bash install.sh --testdeck'; ok "a normal install run never builds Testdeck and prints one line about it" $?
fi

if part install; then echo "part-sizes orchestrate.md=$sz1 B, SKILL.md=$sz2 B, builder-self-check.md=$sz3 B"; fi
echo "part-result $SELFTEST_PART $total $failed $SECONDS"
