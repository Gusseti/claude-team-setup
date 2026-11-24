#!/usr/bin/env bash
# rdb-lock.sh: forwards to the lane script (lanes4: lane A always exports both URLs, jest runs without a Tests: line fail loudly).
# Switched by atomic rename; never edit this file in place while runs wait. Previous: rdb-lock-lanes3.sh (backup rdb-lock.sh.bak-2026-11-13).
# Machine-wide queue (owner rule 2026-11-17): take a test slot first (no-op inside jt.sh or gate.sh, which already hold one).
. "$(dirname "${BASH_SOURCE[0]}")/slots.sh"; slot_take
exec bash "$(dirname "${BASH_SOURCE[0]}")/rdb-lock-lanes4.sh" "$@"
