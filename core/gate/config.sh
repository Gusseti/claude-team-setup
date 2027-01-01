# config.sh: the one reader of the team config. Source it, do not run it:
#   . "$(dirname "${BASH_SOURCE[0]}")/config.sh"
# Two layers, looked up per key in this order: the PROJECT file (<project root>/.claude/team-setup.env, checked into the
# project repo), then the MACHINE file (~/.claude/gate/team-setup.env, TEAM_SETUP_ENV points at another one), then the
# process environment, then the default below. The project file is checked in to a branch, so it is trusted less than the
# machine file and may set only three kinds of key (every other key in it is ignored):
#   project keys, where it beats the machine file: TEAM_GH_REPO TEAM_INTEGRATION_BRANCH
#     TEAM_RDB_DB_NAME TEAM_JT_FIND_HINT TEAM_TEST_GPU TEAM_TEST_CMD (a command, but only `slipway test` and, in another project,
#     the check run it, and both run the branch's own code anyway) TEAM_RED_PROOF (block, warn or off; check-receipt.sh reads it as it
#     is at the merge base);
#   fill-in keys, used only when the machine file and the environment have no value (a branch must not move the gate
#     worktree, the shared install or the test-database lanes): TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_RDB_LANES.
# Paths, other commands, TEAM_SETUP_ENV and TEAM_PROJECT_ENV come from the machine file or the environment only.
# The project root is `git rev-parse --show-toplevel` of the current directory (a linked worktree is its own root and holds
# the checked-in file too); outside a git repository it is TEAM_REPO. TEAM_PROJECT_ENV points at another project file.
# Another project than the machine's (TEAM_OTHER_PROJECT=1): a checkout with its own project file whose repository (that
# file's TEAM_GH_REPO, else origin) is not that of the machine's project (TEAM_GH_REPO, and the checkout TEAM_REPO, both
# read from the machine file alone), outside the machine's TEAM_REPO. The machine's
# settings for its own project (_ts_own below) do not apply there, and TEAM_REPO is that checkout's main working tree.
# config.mjs does the same.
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
_ts_pf="${TEAM_PROJECT_ENV:-}"
_ts_first=" TEAM_GH_REPO TEAM_INTEGRATION_BRANCH TEAM_RDB_DB_NAME TEAM_JT_FIND_HINT TEAM_TEST_CMD TEAM_TEST_GPU TEAM_RED_PROOF "
_ts_fill=" TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_RDB_LANES "
if [ -z "$_ts_pf" ]; then _ts_root="${_ts_top:-${TEAM_REPO:-}}"; [ -n "$_ts_root" ] && _ts_pf="$_ts_root/.claude/team-setup.env"; fi
TEAM_PROJECT_ENV="$_ts_pf"
# team_slug <remote url>: "owner/name" of a repository on a server; nothing for a folder of this computer.
team_slug() {
  local u="${1%/}"; u="${u%.git}"
  case "$u" in file://*) return 0 ;; *://*) u="${u#*://}"; u="${u#*/}" ;; ?:*|/*|.*) return 0 ;; *:*) u="${u#*:}" ;; *) return 0 ;; esac
  ! [[ "$u" =~ ([^/]+)/([^/]+)$ ]] || printf '%s' "${BASH_REMATCH[1]}/${BASH_REMATCH[2]}"
}
_ts_own="TEAM_GH_REPO TEAM_INTEGRATION_BRANCH TEAM_RDB_DB_NAME TEAM_JT_FIND_HINT TEAM_TEST_CMD TEAM_TEST_GPU TEAM_TEST_FILE_RE TEAM_GOLDEN_FILE_RE TEAM_SHORTCUT_IGNORE_RE TEAM_WORKTREES_DIR TEAM_REPORTS_DIR TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_RELATED_TESTS_CMD TEAM_RELATED_RUN_DIR TEAM_CORE_PATHS_CMD TEAM_UNTESTED_CHANGES_CMD TEAM_JT_CACHE_ENV TEAM_JT_CACHE_PATHS TEAM_PACKAGES_CHECK_CMD TEAM_GATE_WIDE_CMD TEAM_VERSION_URL TEAM_LAND_RAILWAY TEAM_LAND_WAIT_MIN TEAM_LAND_HOLD_RE"
team_lower() { printf '%s' "$1" | tr 'A-Z' 'a-z'; }
# team_repo_of <settings file> <checkout>: the repository a checkout says it is: its file's TEAM_GH_REPO, else its origin.
team_repo_of() {
  local line id="" re="^[[:space:]]*(export[[:space:]]+)?TEAM_GH_REPO=[\"']?([^\"'#[:space:]]*)"
  if [ -r "$1" ]; then while IFS= read -r line || [ -n "$line" ]; do ! [[ "$line" =~ $re ]] || id="${BASH_REMATCH[2]}"; done < "$1"; fi
  [ -n "$id" ] || id="$(team_slug "$(git -C "$2" remote get-url origin 2>/dev/null | tr -d '\r')")"
  printf '%s' "$id"
}
TEAM_OTHER_PROJECT=""; team_named_branch=""
if [ -n "$_ts_main" ] && [ -r "$_ts_pf" ]; then
  # The machine's project, from the machine file alone: a script that started this one exports what it read where it ran.
  _ts_mrepo=""; _ts_mgh=""
  # Without the caller's -e and -u: a line that uses $TEAM_REPO before it is set would end this read with both names empty.
  { IFS= read -r _ts_mrepo; IFS= read -r _ts_mgh; } < <(set +eu; unset TEAM_REPO TEAM_GH_REPO; [ ! -r "$TEAM_SETUP_ENV" ] || . "$TEAM_SETUP_ENV" > /dev/null 2>&1; printf '%s\n%s\n' "${TEAM_REPO:-}" "${TEAM_GH_REPO:-}") || true
  if [ -n "$_ts_mrepo$_ts_mgh" ] && ! [ "$_ts_main" -ef "$_ts_mrepo" ]; then
    _ts_names=" $_ts_mgh "
    [ -z "$_ts_mrepo" ] || _ts_names+="$(team_repo_of "$_ts_mrepo/.claude/team-setup.env" "$_ts_mrepo") "
    if [ -z "${_ts_names// /}" ]; then TEAM_OTHER_PROJECT=1
    else
      _ts_id="$(team_lower "$(team_repo_of "$_ts_pf" .)")"
      [ -z "$_ts_id" ] || case "$(team_lower "$_ts_names")" in *" $_ts_id "*) ;; *) TEAM_OTHER_PROJECT=1 ;; esac
    fi
    unset _ts_names _ts_id
  fi
  unset _ts_mrepo _ts_mgh
fi
if [ -n "$TEAM_OTHER_PROJECT" ]; then unset $_ts_own; TEAM_REPO="$_ts_main"; fi
_ts_repo="${TEAM_REPO:-$_ts_main}"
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
      TEAM_RED_PROOF) case "$_ts_v" in block|warn|off) ;; *) continue ;; esac ;;
      TEAM_TEST_GPU) case "$_ts_v" in 0|1) ;; *) continue ;; esac ;;
    esac
    printf -v "$_ts_k" '%s' "$_ts_v"
    [ "$_ts_k" != TEAM_INTEGRATION_BRANCH ] || team_named_branch=1
  done < "$_ts_pf"
fi

: "${TEAM_REPO:=$_ts_main}" "${TEAM_GH_REPO:=}" "${TEAM_GATE_WORKTREE:=}" "${TEAM_SHARED_INSTALL_WORKTREE:=}"
: "${TEAM_RDB_LANES:=}" "${TEAM_RDB_START_DB:=}" "${TEAM_RDB_START_REDIS:=}" "${TEAM_JT_FIND_HINT:=}"
: "${TEAM_INTEGRATION_BRANCH:=staging}" "${TEAM_RDB_DB_NAME:=app_test}" "${TEAM_SETUP_REPO:=}"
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
unset _ts_top _ts_common _ts_main _ts_repo _ts_pf _ts_root _ts_line _ts_k _ts_v _ts_first _ts_fill _ts_own

. "$(dirname "${BASH_SOURCE[0]}")/nap.sh"
team_need() {
  local k m=""
  for k in "$@"; do [ -n "${!k:-}" ] || m="$m $k"; done
  [ -z "$m" ] || { echo "config: set$m in $TEAM_SETUP_ENV or ${TEAM_PROJECT_ENV:-<project>/.claude/team-setup.env} (templates: team-setup.env.example, project.team-setup.env.example)" >&2; exit 2; }
}
# team_project_lacks: in another project, says what check and land still need in its file; fails when nothing is missing.
team_project_lacks() {
  [ -n "$TEAM_OTHER_PROJECT" ] || return 1
  [ -z "$TEAM_GH_REPO" ] || [ -z "$team_named_branch" ] || return 1
  echo "this project is not the one of this computer's settings, so it says these itself: write TEAM_GH_REPO=\"owner/name\" and TEAM_INTEGRATION_BRANCH=\"<the branch its pull requests go into>\" into $TEAM_PROJECT_ENV, and commit it"
}
# team_same_repo <folder> [remote]: fails when the folder's remotes are on a server and none is TEAM_GH_REPO. With a remote
# name, fails when that one fetches from or pushes to another repository. team_remotes names the others.
team_same_repo() {
  local url s found="" want; team_remotes=""; want="$(team_lower "$TEAM_GH_REPO")"
  while IFS= read -r url; do
    s="$(team_slug "$url")"
    [ -n "$s" ] || continue
    if [ "$(team_lower "$s")" = "$want" ]; then found=1; continue; fi
    case "$team_remotes " in *" $s "*) ;; *) team_remotes+=" $s" ;; esac
  done < <({ if [ -n "${2:-}" ]; then git -C "$1" remote get-url --all "$2"; git -C "$1" remote get-url --all --push "$2"
    else git -C "$1" remote -v | awk '{print $2}'; fi; } 2>/dev/null | tr -d '\r')
  [ -z "$team_remotes" ] || { [ -z "${2:-}" ] && [ -n "$found" ]; }
}
# team_redis_ok <port>: the Redis on 127.0.0.1:<port> answers PING with PONG within 2 s. An open port is not enough: a
# Redis that is still loading or hung accepts the connection, and a lane with such a Redis gave false reds (learn B480, B486).
team_redis_ok() {
  ( exec 3<>"/dev/tcp/127.0.0.1/$1" || exit 1; printf 'PING\r\n' >&3; IFS= read -r -t 2 l <&3; [ "${l%$'\r'}" = "+PONG" ] ) 2>/dev/null
}
export TEAM_SETUP_ENV TEAM_PROJECT_ENV TEAM_REPO TEAM_GH_REPO TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_RDB_LANES \
  TEAM_RDB_START_DB TEAM_RDB_START_REDIS TEAM_INTEGRATION_BRANCH TEAM_WORKTREES_DIR TEAM_REPORTS_DIR TEAM_TMP_DIR \
  TEAM_RDB_DB_NAME TEAM_JT_FIND_HINT TEAM_SETUP_REPO TEAM_GPU_JOBS
