# config.sh: the one reader of the team config. Source it, do not run it:
#   . "$(dirname "${BASH_SOURCE[0]}")/config.sh"
# Two layers, looked up per key in this order: the PROJECT file (<project root>/.claude/team-setup.env, checked into the
# project repo), then the MACHINE file (~/.claude/gate/team-setup.env, TEAM_SETUP_ENV points at another one), then the
# process environment, then the default below. The project file is checked in to a branch, so it is trusted less than the
# machine file and may set only three kinds of key (every other key in it is ignored):
#   project keys, where it beats the machine file: TEAM_GH_REPO TEAM_INTEGRATION_BRANCH TEAM_NITS_ISSUE TEAM_PARKED_ISSUE TEAM_CLAIM_LABEL
#     TEAM_CLAIM_LABEL_CLOUD TEAM_RDB_DB_NAME TEAM_JT_FIND_HINT TEAM_RELATED_TESTS_DIRECT;
#   fill-in keys, used only when the machine file and the environment have no value (a branch must not move the gate
#     worktree, the shared install or the test-database lanes): TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_RDB_LANES.
# Paths, commands, TEAM_SETUP_ENV and TEAM_PROJECT_ENV come from the machine file or the environment only.
# The project root is `git rev-parse --show-toplevel` of the current directory (a linked worktree is its own root and holds
# the checked-in file too); outside a git repository it is TEAM_REPO. TEAM_PROJECT_ENV points at another project file.
# The machine file is sourced as shell. The project file comes from a repository, so it is only PARSED, never run: plain
# KEY="value" lines, and only $HOME, $USERPROFILE and $TEAM_REPO are expanded (config.mjs reads it the same way).
# TEAM_REPO defaults to the main working tree of the current repository (parent of git's common dir). A script that needs a
# value with no default calls `team_need KEY...`, which stops with exit 2 and names the missing keys.
_ts_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEAM_SETUP_ENV="${TEAM_SETUP_ENV:-$_ts_here/team-setup.env}"
if [ -r "$TEAM_SETUP_ENV" ]; then . "$TEAM_SETUP_ENV"; fi

# Project root and main working tree: one git call, two lines (top level, common dir), both absolute.
_ts_top=""; _ts_common=""
{ IFS= read -r _ts_top; IFS= read -r _ts_common; } < <(git rev-parse --path-format=absolute --show-toplevel --git-common-dir 2>/dev/null | tr -d '\r') || true
_ts_main=""; [ -n "$_ts_common" ] && _ts_main="${_ts_common%/*}"
_ts_repo="${TEAM_REPO:-$_ts_main}"
_ts_pf="${TEAM_PROJECT_ENV:-}"
_ts_first=" TEAM_GH_REPO TEAM_INTEGRATION_BRANCH TEAM_NITS_ISSUE TEAM_PARKED_ISSUE TEAM_CLAIM_LABEL TEAM_CLAIM_LABEL_CLOUD TEAM_RDB_DB_NAME TEAM_JT_FIND_HINT TEAM_RELATED_TESTS_DIRECT "
_ts_fill=" TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_RDB_LANES "
if [ -z "$_ts_pf" ]; then _ts_root="${_ts_top:-${TEAM_REPO:-}}"; [ -n "$_ts_root" ] && _ts_pf="$_ts_root/.claude/team-setup.env"; fi
TEAM_PROJECT_ENV="$_ts_pf"
if [ -n "$_ts_pf" ] && [ -r "$_ts_pf" ]; then
  while IFS= read -r _ts_line || [ -n "$_ts_line" ]; do
    _ts_line="${_ts_line%$'\r'}"
    [[ "$_ts_line" =~ ^[[:space:]]*(export[[:space:]]+)?(TEAM_[A-Z0-9_]+)=(.*)$ ]] || continue
    _ts_k="${BASH_REMATCH[2]}"; _ts_v="${BASH_REMATCH[3]}"
    case "$_ts_first" in *" $_ts_k "*) ;; *) case "$_ts_fill" in *" $_ts_k "*) [ -z "${!_ts_k:-}" ] || continue ;; *) continue ;; esac ;; esac
    case "$_ts_v" in
      \"*) _ts_v="${_ts_v#\"}"; _ts_v="${_ts_v%%\"*}" ;;
      \'*) _ts_v="${_ts_v#\'}"; _ts_v="${_ts_v%%\'*}" ;;
      *) _ts_v="${_ts_v%%[[:space:]#]*}" ;;
    esac
    _ts_v="${_ts_v//\$\{HOME\}/$HOME}"; _ts_v="${_ts_v//\$HOME/$HOME}"
    _ts_v="${_ts_v//\$\{USERPROFILE\}/${USERPROFILE:-$HOME}}"; _ts_v="${_ts_v//\$USERPROFILE/${USERPROFILE:-$HOME}}"
    _ts_v="${_ts_v//\$\{TEAM_REPO\}/$_ts_repo}"; _ts_v="${_ts_v//\$TEAM_REPO/$_ts_repo}"
    # A project value that could become a git option, a refspec or a path outside the worktrees folder is dropped (the line is skipped).
    case "$_ts_k" in
      TEAM_INTEGRATION_BRANCH) case "$_ts_v" in ""|-*|*..*|*[!A-Za-z0-9._/-]*) continue ;; esac ;;
      TEAM_GATE_WORKTREE|TEAM_SHARED_INSTALL_WORKTREE) case "$_ts_v" in ""|-*|.|..|*[!A-Za-z0-9._-]*) continue ;; esac ;;
      TEAM_RDB_LANES) case "$_ts_v" in *[!0-9:\ ]*) continue ;; esac ;;
      TEAM_RDB_DB_NAME) case "$_ts_v" in *[!A-Za-z0-9_]*) continue ;; esac ;;
      TEAM_RELATED_TESTS_DIRECT) case "$_ts_v" in 0|1) ;; *) continue ;; esac ;;
    esac
    printf -v "$_ts_k" '%s' "$_ts_v"
  done < "$_ts_pf"
fi

: "${TEAM_REPO:=$_ts_main}" "${TEAM_GH_REPO:=}" "${TEAM_GATE_WORKTREE:=}" "${TEAM_SHARED_INSTALL_WORKTREE:=}" "${TEAM_NITS_ISSUE:=}" "${TEAM_PARKED_ISSUE:=}"
: "${TEAM_RDB_LANES:=}" "${TEAM_RDB_START_DB:=}" "${TEAM_RDB_START_REDIS:=}" "${TEAM_JT_FIND_HINT:=}"
: "${TEAM_INTEGRATION_BRANCH:=staging}" "${TEAM_CLAIM_LABEL:=}" "${TEAM_CLAIM_LABEL_CLOUD:=}" "${TEAM_RDB_DB_NAME:=app_test}" "${TEAM_SETUP_REPO:=}"
# This person's own claim label (machine file) wins, when several people work on the same issues (owner 2026-12-16).
if [ -n "${TEAM_CLAIM_LABEL_OWN:-}" ]; then TEAM_CLAIM_LABEL="$TEAM_CLAIM_LABEL_OWN"; fi
: "${TEAM_WORKTREES_DIR:=${TEAM_REPO:+$TEAM_REPO/.claude/worktrees}}"
: "${TEAM_REPORTS_DIR:=${TEAM_REPO:+$TEAM_REPO/.claude/reports}}"
if [ -z "${TEAM_TMP_DIR:-}" ]; then
  if [ -n "${LOCALAPPDATA:-}" ] && command -v cygpath >/dev/null 2>&1; then TEAM_TMP_DIR="$(cygpath -m "$LOCALAPPDATA/Temp")"
  else TEAM_TMP_DIR="${TMPDIR:-/tmp}"; fi
fi

# TEAM_RDB_LANES="<mysql>:<redis> ..." in lane order A B C D; lane A is the first pair.
TEAM_RDB_MPORTS=(); TEAM_RDB_RPORTS=()
for _l in $TEAM_RDB_LANES; do TEAM_RDB_MPORTS+=("${_l%%:*}"); TEAM_RDB_RPORTS+=("${_l##*:}"); done
TEAM_RDB_A_MYSQL="${TEAM_RDB_MPORTS[0]:-}"; TEAM_RDB_A_REDIS="${TEAM_RDB_RPORTS[0]:-}"
unset _ts_top _ts_common _ts_main _ts_repo _ts_pf _ts_root _ts_line _ts_k _ts_v _ts_first _ts_fill

team_need() {
  local k m=""
  for k in "$@"; do [ -n "${!k:-}" ] || m="$m $k"; done
  [ -z "$m" ] || { echo "config: set$m in $TEAM_SETUP_ENV or ${TEAM_PROJECT_ENV:-<project>/.claude/team-setup.env} (templates: team-setup.env.example, project.team-setup.env.example)" >&2; exit 2; }
}
# team_redis_ok <port>: the Redis on 127.0.0.1:<port> answers PING with PONG within 2 s. An open port is not enough: a
# Redis that is still loading or hung accepts the connection, and a lane with such a Redis gave false reds (learn B480, B486).
team_redis_ok() {
  ( exec 3<>"/dev/tcp/127.0.0.1/$1" || exit 1; printf 'PING\r\n' >&3; IFS= read -r -t 2 l <&3; [ "${l%$'\r'}" = "+PONG" ] ) 2>/dev/null
}
export TEAM_SETUP_ENV TEAM_PROJECT_ENV TEAM_REPO TEAM_GH_REPO TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_NITS_ISSUE TEAM_PARKED_ISSUE TEAM_RDB_LANES \
  TEAM_RDB_START_DB TEAM_RDB_START_REDIS TEAM_INTEGRATION_BRANCH TEAM_WORKTREES_DIR TEAM_REPORTS_DIR TEAM_TMP_DIR \
  TEAM_CLAIM_LABEL TEAM_CLAIM_LABEL_CLOUD TEAM_RDB_DB_NAME TEAM_JT_FIND_HINT TEAM_SETUP_REPO
