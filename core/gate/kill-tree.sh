# kill-tree.sh: ends a command with everything it started (sourced by check-receipt.sh and slipway-chain.sh).
# tree_of <pid>: the process and its descendants. In Git Bash the parent links are its own (/proc/<pid>/ppid): the
# Windows tree that `taskkill /T` walks loses a grandchild started by a bash fork (seen 2026-12-15: a stopped command
# kept running).
tree_of() {
  local f p pp
  echo "$1"
  if [ -r /proc/self/ppid ]; then   # not /proc/$$: the watchdog runs this after $$ is gone
    for f in /proc/[0-9]*/ppid; do
      pp=""; { read -r pp < "$f"; } 2>/dev/null
      [ "$pp" = "$1" ] || continue
      p="${f#/proc/}"; tree_of "${p%/ppid}"
    done
  else
    for p in $(ps -o pid= --ppid "$1" 2>/dev/null); do tree_of "$p"; done
  fi
}
# kill_tree <pid>: ends the process and its descendants (jest runs under npx and bash -c, so the top process is not
# enough). The list is read before the first kill: a child of a dead parent can no longer be found.
kill_tree() {
  local p w all
  all="$(tree_of "$1")"
  for p in $all; do
    w=""; { read -r w < "/proc/$p/winpid"; } 2>/dev/null
    [ -n "$w" ] && command -v taskkill >/dev/null 2>&1 && MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' taskkill /PID "$w" /T /F >/dev/null 2>&1
    kill "$p" 2>/dev/null
  done
}
