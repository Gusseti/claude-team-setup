# nap.sh: waits for the loops of the gate scripts, without starting a program (sourced by config.sh and testdeck-client.sh).
# A `sleep` in Git Bash costs about 80 ms of processor time, and every running or waiting job loops every few seconds.
# team_nap <seconds>: reads from a pipe nobody writes to until the time is up. The pipe is made once per shell; `sleep` when that fails.
team_nap() {
  local d
  if [ "${_nap_pid:-}" != "$BASHPID" ]; then
    _nap_pid=$BASHPID; _nap_fd=""
    if d=$(mktemp -d 2>/dev/null); then
      { mkfifo "$d/f" && exec {_nap_fd}<>"$d/f"; } 2>/dev/null || _nap_fd=""
      rm -rf "$d"
    fi
  fi
  if [ -n "$_nap_fd" ]; then
    read -r -t "$1" -u "$_nap_fd" _ 2>/dev/null
    [ $? -gt 128 ] && return 0
  fi
  sleep "$1"
}
# team_nap_end: closes the pipe, before a script starts its real work in the same shell.
team_nap_end() {
  [ "${_nap_pid:-}" = "$BASHPID" ] && [ -n "${_nap_fd:-}" ] && exec {_nap_fd}>&-
  _nap_pid=""; _nap_fd=""
  return 0
}
