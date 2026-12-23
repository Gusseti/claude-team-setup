#!/usr/bin/env bash
# slipway.sh: the one command agents use: slipway <command> [options]. Each command is a file beside this one,
# slipway-<command>.sh or .mjs, and its line in the help is the first comment in it that starts with "slipway <command>".
# Exit codes of all commands: 0 good, 1 stopped or not good, 2 wrong use, 5 the Slipway app does not answer.
# land alone also has 3: merged, but not live.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
help() {
  local f line
  echo "slipway <command> [options]"
  for f in "$here"/slipway-*.sh "$here"/slipway-*.mjs; do
    [ -f "$f" ] || continue
    while IFS= read -r line; do
      [[ "$line" =~ ^(#|//)\ (slipway\ .*) ]] && { echo "  ${BASH_REMATCH[2]%$'\r'}"; break; }
    done < "$f"
  done
}
name="${1:-help}"
case "$name" in
  help|-h|--help) help; exit 0 ;;
  *[!a-z]*) ;;
  *)
    shift
    [ -f "$here/slipway-$name.sh" ] && exec bash "$here/slipway-$name.sh" "$@"
    [ -f "$here/slipway-$name.mjs" ] && exec node "$here/slipway-$name.mjs" "$@" ;;
esac
echo "slipway: there is no command '$name'" >&2
help >&2
exit 2
