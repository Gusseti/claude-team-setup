#!/usr/bin/env bash
# railway-read.sh: the Railway CLI, read commands only (owner 2026-12-16). An agent that reads logs runs nothing else (orchestrate/log-reads.md), and any
# thread can use it. Nothing here can change a service, a variable, a volume or a deployment.
# usage: bash ~/.claude/gate/railway-read.sh [--owner-ok '<when and what the owner allowed>'] <command> -e <environment> [options]
#   commands: logs | metrics | deployments | services
#     logs -e staging -s api [--build|--http] [--since 1h] [--filter '<railway log filter>'] [-n 200]
#     metrics -e staging -s api [--since 6h]        deployments -e staging -s api [--limit 5]        services -e staging
#   -e is always needed. An environment whose name starts with "prod" is refused without --owner-ok: every read of production
#   needs the owner's own yes for that read. The text goes to railway-read.log in the reports folder with the command.
#   The project is TEAM_RAILWAY_PROJECT (machine key) unless -p names one. Variables are never read: they hold secrets.
# Output: at most 400 lines (RAILWAY_READ_LINES), secrets masked by mask-secrets.sh.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/config.sh"
no() { echo "railway-read: refused: $1" >&2; exit 2; }
okay=""
if [ "${1:-}" = --owner-ok ]; then okay="${2:-}"; [ "${#okay}" -ge 8 ] || no "--owner-ok takes the words and the date of the owner's yes"; shift 2; fi
cmd="${1:-}"; [ $# -gt 0 ] && shift
env_=""; proj=""; bounded=0; args=()
while [ $# -gt 0 ]; do
  case "$1" in
    -e|--environment) env_="${2:-}"; args+=(-e "$env_"); shift 2 || no "-e takes a name"; continue ;;
    -e=*|--environment=*) env_="${1#*=}"; args+=(-e "$env_"); shift; continue ;;
    -e?*) no "write -e <environment> with a space" ;;
    -p|--project) proj="${2:-}"; args+=(-p "$proj"); shift 2 || no "-p takes a name"; continue ;;
    -w|--watch) no "a live view never ends" ;;
    -n|--lines|--tail|-S|--since|-U|--until|-n?*|--lines=*|--since=*|--until=*) bounded=1 ;;
  esac
  args+=("$1"); shift
done
case "$cmd" in
  logs) run=(railway logs); [ "$bounded" = 1 ] || args+=(-n 200) ;;
  metrics) run=(railway metrics) ;;
  deployments) run=(railway deployment list) ;;
  services) run=(railway service list) ;;
  *) no "'$cmd' is not one of logs, metrics, deployments, services" ;;
esac
[ -n "$env_" ] || no "name the environment with -e"
case "$(printf '%s' "$env_" | tr 'A-Z' 'a-z')" in
  prod*) [ -n "$okay" ] || no "'$env_' is production: the owner must say yes to this read first (then --owner-ok '<when and what>')" ;;
  *-*-*-*-*) [ -n "$okay" ] || no "name the environment, not its id" ;;
esac
[ -n "$proj" ] || { [ -n "${TEAM_RAILWAY_PROJECT:-}" ] && args+=(-p "$TEAM_RAILWAY_PROJECT"); }
if [ -n "$okay" ]; then
  dir="${TEAM_REPORTS_DIR:-$TEAM_REPO/.claude/reports}"
  mkdir -p "$dir" 2>/dev/null && printf '%s %s %s | %s\n' "$(date -u +%Y-%m-%dT%H:%MZ)" "$cmd" "${args[*]}" "$okay" >> "$dir/railway-read.log"
fi
"${run[@]}" "${args[@]}" 2>&1 | bash "$here/mask-secrets.sh" | head -n "${RAILWAY_READ_LINES:-400}"
exit "${PIPESTATUS[0]}"
