# slipway, for PowerShell: starts ~/.claude/gate/slipway.sh in Git Bash. A copy, installed by install.sh of the
# claude-team-setup repository. A plain `bash` in PowerShell is the one of WSL, so this looks beside git.exe.
$git = Get-Command git.exe -ErrorAction SilentlyContinue | Select-Object -First 1
$dir = if ($git) { Split-Path $git.Source }
while ($dir -and -not (Test-Path "$dir\bin\bash.exe")) { $dir = Split-Path $dir }
if (-not $dir) { [Console]::Error.WriteLine('slipway: Git Bash was not found beside git.exe.'); exit 2 }
$claude = if ($env:CLAUDE_HOME) { $env:CLAUDE_HOME } else { "$HOME\.claude" }
& "$dir\bin\bash.exe" "$($claude -replace '\\', '/')/gate/slipway.sh" @args
exit $LASTEXITCODE
