#!/usr/bin/env bash
# late-log.sh <jest log>: learn G32. When a test leaves work running past its end, jest prints
# "Cannot log after tests are done" outside the test results, so the run stays green. This prints the place and
# exits 1 when the log holds that line; exit 0 when the log is clean or cannot be read. Used by jt.sh and gate.sh.
f="${1:-}"
[ -r "$f" ] || exit 0
grep -a -q "Cannot log after tests are done" "$f" || exit 0
echo "FAIL: a test logged after it was done (work left running past the end of the test: await it or stop it in the teardown):"
grep -a -A 14 "Cannot log after tests are done" "$f" | sed -E $'s/\033\\[[0-9;]*m//g' \
  | grep -E 'Attempted to log|^[[:space:]]+at ' | grep -v node_modules | sed -E 's/^[[:space:]]+/ - /' | awk '!seen[$0]++' | head -8
exit 1
