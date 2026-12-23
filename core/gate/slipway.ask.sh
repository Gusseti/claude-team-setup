#!/usr/bin/env bash
# slipway.ask.sh: sourced by the slipway commands that print what the app says. Not a command itself.
# show <command> <seconds> <route> [what was typed after the command]: prints the answer and ends the script.
# Exit 0 shown, 1 the app says it cannot, 2 wrong use, 5 the app does not answer or is older than the command.
show() {
  local url="http://127.0.0.1:${TESTDECK_PORT:-47123}" out code=000
  [ $# = 3 ] || { echo "slipway $1 takes no options" >&2; exit 2; }
  if out="$(curl -s --noproxy '*' --connect-timeout 1 --max-time "$2" -w '\n%{http_code}' "$url/$3")"; then
    code="${out##*$'\n'}"; out="${out%$'\n'*}"
  fi
  [ "$code" = 200 ] && { printf '%s\n' "${out%$'\n'}"; exit 0; }
  if ! curl -sf --noproxy '*' --connect-timeout 1 --max-time 3 "$url/health" >/dev/null; then
    echo "slipway: the Slipway app does not answer on port ${url##*:}. Tests still run, two at a time. Start it from the Start menu." >&2; exit 5
  fi
  case "$code" in
    404) echo "slipway: the running app is older than this command. The setup repository installs a new one: scripts/testdeck-swap.sh" >&2; exit 5 ;;
    000) echo "slipway: the app gave no answer within $2 seconds. Ask again later." >&2; exit 5 ;;
  esac
  printf '%s\n' "${out%$'\n'}" >&2
  exit 1
}
