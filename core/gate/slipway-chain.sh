#!/usr/bin/env bash
# slipway chain [--title <text>] [--go-on] <step> [[+] <step>]...: runs command lines in order, the Jobs page shows them all
#
# Use it instead of a hand-written chain (`a && b && c`) of long runs: the page and `slipway status` then show which step
# runs, which are done, passed or failed, and which come next.
#
#   slipway chain 'bash ~/.claude/gate/gate.sh all' 'Core set :: node scripts/core-set.mjs' 'slipway test a' + 'slipway test b'
#
# Each <step> is ONE argument with one command line. It runs by `bash -c` in the current folder, so a `cd` or a variable
# does not carry to the next one. `name :: command` names the step on the page; without it the app names it by the command.
# A `+` between two steps runs them at the same time; their output comes after they ended, step by step.
# The chain stops after a step (or steps side by side) that failed, as `&&` does; --go-on runs the rest too.
# Each step runs with `pipefail`: a pipe fails when any part of it fails, so `x | head` can fail with 141.
# Ending the chain ends the steps that run.
# Call it on its own: beside a raw heavy command in the same line it is refused; put that command in as a step.
# A step waits for its turn as the same command typed alone would; the chain itself takes no turn and holds nobody back.
# Exit: 0 all passed, else the code of the first step that failed; 2 wrong use.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/testdeck-client.sh"
. "$here/kill-tree.sh" || exit 1

wrong() { echo "slipway chain: $1" >&2; echo "usage: slipway chain [--title <text>] [--go-on] <step> [[+] <step>]..." >&2; exit 2; }
title=""; go_on=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) sed -n '2,/^set /{/^#/s/^# \{0,1\}//p}' "${BASH_SOURCE[0]}"; exit 0 ;;
    --title) [ $# -gt 1 ] || wrong "--title needs a text"; title=$2; shift ;;
    --go-on) go_on=1 ;;
    -*) wrong "there is no option $1" ;;
    *) break ;;
  esac
  shift
done

# Every step is read before the first one runs.
names=(); cmds=(); with=(); beside=0
for arg in "$@"; do
  case "$arg" in
    +) { [ ${#cmds[@]} -gt 0 ] && [ $beside = 0 ]; } || wrong "+ stands between two steps"; beside=1; continue ;;
    -*) wrong "options stand before the steps: $arg" ;;
  esac
  name=""; cmd=$arg
  case "$arg" in *" :: "*) name=${arg%%" :: "*}; cmd=${arg#*" :: "} ;; esac
  [ -n "${cmd//[[:space:]]/}" ] || wrong "a step is empty"
  names+=("$name"); cmds+=("$cmd"); with+=("$beside"); beside=0
done
[ $beside = 0 ] || wrong "+ stands between two steps"
n=${#cmds[@]}
[ "$n" -gt 0 ] || wrong "no step"

# The command line as it has to run: a raw heavy command gets its turn through heavy.sh, as when an agent types it alone.
queued() {
  local hook="$here/../hooks/test-queue-wrap.js" out
  if [ -f "$hook" ] && out="$(printf '%s' "$1" | node "$hook" --wrap)" && [ -n "$out" ]; then printf '%s' "$out"; else printf '%s' "$1"; fi
}
label() { printf '%s' "${names[$1]:-${cmds[$1]}}"; }
starts() { echo "slipway chain: step $(($1 + 1)) of $n: $(label "$1")"; td_plan_step "$1" run; }
# mark <step> <exit code>: tells the page how the step ended.
mark() { if [ "$2" = 0 ]; then td_plan_step "$1" passed; else td_plan_step "$1" failed; fi; }
first=0; failed=""
# result <step> <exit code>
result() {
  if [ "$2" = 0 ]; then echo "slipway chain: step $(($1 + 1)) passed"; return; fi
  echo "slipway chain: step $(($1 + 1)) failed with exit code $2"
  [ "$first" != 0 ] || first=$2
  failed="${failed:+$failed, }$(($1 + 1)) ($(label "$1"))"
}

for ((k = 0; k < n; k++)); do td_plan_add "${names[$k]}" "${cmds[$k]}" "${with[$k]}"; done
if [ -z "$title" ]; then title="Chain of $n steps"; [ "$n" != 1 ] || title="Chain of 1 step"; fi
td_plan_send "$title"

# A stopped chain must not leave its steps running (as check-receipt.sh, learn R196): the process of every running step
# is recorded, the exit trap ends their trees, and a watchdog does the same when this shell is killed without its traps.
run="$(mktemp -d "${TMPDIR:-/tmp}/slipway-chain-XXXXXX")" || { echo "slipway chain: no temporary folder" >&2; exit 1; }
kill_trees() { local p; for p in $(cat "$run/pids" 2>/dev/null); do [ -e "/proc/$p" ] && kill_tree "$p"; done; }
trap 'kill_trees; kill $(jobs -p) 2>/dev/null; rm -rf "$run"' EXIT
trap 'exit 130' INT TERM HUP
( while kill -0 $$ 2>/dev/null; do team_nap 3; done; kill_trees; rm -rf "$run" ) >/dev/null 2>&1 </dev/null &

i=0
while [ "$i" -lt "$n" ]; do
  # The steps that run together: this one and those joined to it.
  j=$((i + 1))
  while [ "$j" -lt "$n" ] && [ "${with[$j]}" = 1 ]; do j=$((j + 1)); done
  if [ $((j - i)) = 1 ]; then
    starts "$i"
    line="$(queued "${cmds[$i]}")"
    # In the background, so that a signal reaches the traps while the step runs; it keeps the chain's input.
    bash -o pipefail -c "$line" <&0 &
    echo $! >>"$run/pids"
    wait $!; rc=$?
    mark "$i" $rc
    result "$i" $rc
  else
    pids=(); logs=()
    for ((k = i; k < j; k++)); do
      starts "$k"
      logs[k]="$run/$((k + 1)).out"
      echo "slipway chain: its output until it ends: ${logs[$k]}"
      line="$(queued "${cmds[$k]}")"
      ( bash -o pipefail -c "$line" >"${logs[$k]}" 2>&1 </dev/null; rc=$?; mark "$k" $rc; exit $rc ) &
      pids[k]=$!
      echo "${pids[k]}" >>"$run/pids"
    done
    for ((k = i; k < j; k++)); do
      wait "${pids[$k]}"; rc=$?
      echo "slipway chain: output of step $((k + 1)): $(label "$k")"
      cat "${logs[$k]}"
      result "$k" $rc
    done
  fi
  : >"$run/pids"
  i=$j
  [ "$first" = 0 ] || [ "$go_on" = 1 ] || break
done

if [ "$first" = 0 ]; then echo "slipway chain: PASS, $n of $n steps"; exit 0; fi
echo "slipway chain: FAIL. Failed: step $failed."
if [ "$i" -lt "$n" ]; then
  echo "slipway chain: not run:"
  for ((k = i; k < n; k++)); do echo "  step $((k + 1)): $(label "$k")"; done
fi
exit "$first"
