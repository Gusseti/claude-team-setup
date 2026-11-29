# start-lanes-detached.ps1: starts the MySQL servers of the test lanes as new top-level processes, so they outlive the
# agent session that runs this (learn R178: servers started with nohup from an agent shell died with its session).
# Usage (PowerShell): .\start-lanes-detached.ps1 [-Scripts <start script paths>] [-Bash <path to bash.exe>]
# The default lists are this machine's 9.7.4 scripts; for the 8.4 fallback pass the -84 scripts and set
# RDB_LANE_VERSION=8.4 in the machine file. Each server writes its output to mysqld-97.log next to its script.
param(
  [string[]]$Scripts = @(
    "D:/Workspace/mysql-test/start-testdb.sh",
    "D:/Workspace/mysql-test-b/start-testdb-b.sh",
    "D:/Workspace/mysql-test-c/start-testdb-c.sh",
    "D:/Workspace/mysql-test-d/start-testdb-d.sh"),
  [string]$Bash = "C:/Program Files/Git/bin/bash.exe"
)
# Hidden startup object (ShowWindow 0): without it each server's bash got a new visible console that took the focus
# (owner bug 2026-11-29). Not CREATE_NO_WINDOW (WMI answers ReturnValue 21), not DETACHED_PROCESS (mysqld opens its own).
$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
foreach ($s in $Scripts) {
  $log = Join-Path (Split-Path $s) "mysqld-97.log"
  $cmd = "`"$Bash`" -c `"sh '$s' > '$log' 2>&1`""
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; ProcessStartupInformation = $si }
  "{0}: return {1}, pid {2}" -f $s, $r.ReturnValue, $r.ProcessId
}
