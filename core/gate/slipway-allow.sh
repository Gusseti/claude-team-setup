#!/usr/bin/env bash
# slipway allow [<ticket> --said "<the owner's words>"]: let the one waiting gate through, only on the owner's word; alone it lists them
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/slipway.ask.sh"
. "$here/testdeck-client.sh"

use() { echo "use: slipway allow <ticket> --said \"<the owner's words>\"   (without both: the gates that wait)" >&2; exit 2; }
[ $# = 0 ] && show allow 2 allow
[ $# = 3 ] && [ "$2" = --said ] && [ -n "${3//[[:space:]]/}" ] || use
case "$1" in ""|*[!0-9]*) use ;; esac

by="$(_td_requester)${T3CODE_THREAD_ID:+, thread $T3CODE_THREAD_ID}"
_td_esc b "$by"
_td_esc s "$3"
url="http://127.0.0.1:${TESTDECK_PORT:-47123}"
code=000
# The words go through stdin: a native curl mangles non-ASCII text in its arguments.
if out="$(printf '{"ticket":%s,"by":"%s","said":"%s"}' "$1" "$b" "$s" |
  curl -s --noproxy '*' --connect-timeout 1 --max-time 5 -H 'Content-Type: application/json' --data-binary @- -w '\n%{http_code}' "$url/allow")"; then
  code="${out##*$'\n'}"; out="${out%$'\n'*}"
fi
case "$code" in
  200) echo "slipway: the gate with ticket $1 is allowed. It runs when the running jobs are done. Written to allow.log."; exit 0 ;;
  409) reason="${out#*\"reason\":\"}"; echo "slipway: ${reason%\"\}}" >&2; exit 1 ;;
  404|405) echo "slipway: the running app is older than this command." >&2; exit 5 ;;
esac
echo "slipway: the Slipway app does not answer on port ${url##*:}. Nothing was allowed." >&2
exit 5
