#!/usr/bin/env bash
# testdeck-swap.sh: build and start a new Slipway without losing a job. Windows only.
# usage: bash scripts/testdeck-swap.sh   (from any folder)
# Builds first: while Slipway is away for a minute, waiting runs fall back to the slow file queue. Then it pauses the
# queue, waits up to 25 minutes until no job runs, installs the setup and the new exe, starts it through explorer.exe (so it
# outlives the agent session) and resumes. Waiting runs line up again by themselves (testdeck-client.sh).
# The old exe and history stay beside the new ones as *.before-swap.
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
D="$(cygpath -u "$LOCALAPPDATA")/Testdeck"; Q=http://127.0.0.1:47123
post() { curl -s -X POST -H 'Content-Type: application/json' -d '{}' $Q/$1; }
run() { curl -s --max-time 3 $Q/status | python -c "import json,sys; print('n', len(json.load(sys.stdin)['running']))"; }
(cd apps/testdeck && cargo build --release --locked --target-dir target -j 8) || exit 1
post pause; echo " $(date +%T) paused"
n=0; until [ "$(run)" = 'n 0' ]; do sleep 3; n=$((n+3)); [ $n -gt 1500 ] && { post resume; echo "still running after 25 min, resumed"; exit 1; }; done
echo "$(date +%T) nothing runs (waited $n s)"
# A run that ends just now can still hold its slot folder: try again instead of going on with the old scripts.
for n in 1 2 3 4 5 6 7 8 9 10; do
  out=$(bash install.sh --apply 2>&1); printf '%s\n' "$out" | grep -E "summary|refus|held|FAIL|error" | cut -c1-200
  case "$out" in *"install: refused"*) sleep 3 ;; *) break ;; esac
done
case "$out" in *"install: refused"*) post resume; echo "the scripts were not installed, so the app stays the old one too; resumed"; exit 1 ;; esac
cp -p "$D/testdeck.exe" "$D/testdeck.exe.before-swap"; cp -p "$D/history.db" "$D/history.db.before-swap"
powershell.exe -NoProfile -Command 'Stop-Process -Name testdeck -Force; Wait-Process -Name testdeck -Timeout 10 -ErrorAction SilentlyContinue' 2>&1 | head -3
bash install.sh --testdeck --apply 2>&1 | tail -4 | cut -c1-200
# Hidden, in the tray: a window that opens by itself takes the focus from whatever is on the screen. Explorer passes no
# options on, a shortcut does.
lnk="$(cygpath -w "$D/start-hidden.lnk")"
LNK="$lnk" EXE="$(cygpath -w "$D/testdeck.exe")" powershell.exe -NoProfile -Command '$l=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $l.TargetPath=$env:EXE; $l.Arguments="--hidden"; $l.Save()'
explorer.exe "$lnk"
n=0; until curl -s --max-time 2 $Q/health | grep -q testdeck; do sleep 0.5; n=$((n+1)); [ $n -gt 60 ] && { echo "the new one does not answer"; exit 1; }; done
post resume; echo " $(date +%T) new Slipway answers"
sleep 25; curl -s $Q/status | python -c "
import json,sys; d=json.load(sys.stdin); print(d['line'],'paused',d['paused'])
for r in d['running']: print('RUN',{k:r.get(k) for k in ('kind','workers','elapsed_secs')},r['command'][:100])
print([o['name'] for o in d['others'] if 'ticket' in o['name']])"
ls /tmp/jt-slots; bash install.sh --check 2>&1 | tail -2 | cut -c1-200
