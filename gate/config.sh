# config.sh: the one reader of ~/.claude/gate/team-setup.env. Source it, do not run it:
#   . "$(dirname "${BASH_SOURCE[0]}")/config.sh"
# Every machine, project and person specific value of the gate scripts comes from that env file (installed from
# config/team-setup.env.example). TEAM_SETUP_ENV points at another file. Values already set in the environment lose
# to the file, so edit the file, not your shell. Derived defaults are filled in below; a script that needs a value
# with no default calls `team_need KEY...`, which stops with exit 2 and names the missing keys.
_ts_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEAM_SETUP_ENV="${TEAM_SETUP_ENV:-$_ts_here/team-setup.env}"
if [ -r "$TEAM_SETUP_ENV" ]; then . "$TEAM_SETUP_ENV"; fi

: "${TEAM_REPO:=}" "${TEAM_GH_REPO:=}" "${TEAM_GATE_WORKTREE:=}" "${TEAM_SHARED_INSTALL_WORKTREE:=}" "${TEAM_NITS_ISSUE:=}"
: "${TEAM_RDB_LANES:=}" "${TEAM_RDB_START_DB:=}" "${TEAM_RDB_START_REDIS:=}"
: "${TEAM_INTEGRATION_BRANCH:=staging}"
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

team_need() {
  local k m=""
  for k in "$@"; do [ -n "${!k:-}" ] || m="$m $k"; done
  [ -z "$m" ] || { echo "config: set$m in $TEAM_SETUP_ENV (template: team-setup.env.example)" >&2; exit 2; }
}
export TEAM_SETUP_ENV TEAM_REPO TEAM_GH_REPO TEAM_GATE_WORKTREE TEAM_SHARED_INSTALL_WORKTREE TEAM_NITS_ISSUE TEAM_RDB_LANES \
  TEAM_RDB_START_DB TEAM_RDB_START_REDIS TEAM_INTEGRATION_BRANCH TEAM_WORKTREES_DIR TEAM_REPORTS_DIR TEAM_TMP_DIR
