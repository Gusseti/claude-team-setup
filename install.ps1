# install.ps1: thin wrapper. Runs install.sh (the same logic) in Git Bash, with the same arguments:
#   ./install.ps1 [--apply] [--force] [--merge-hooks] [--only <scope>] [--check] [--init-project <folder>]
$ErrorActionPreference = 'Stop'
$bash = @("$env:ProgramFiles\Git\bin\bash.exe", "${env:ProgramFiles(x86)}\Git\bin\bash.exe", "$env:LocalAppData\Programs\Git\bin\bash.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $bash) { throw 'Git Bash not found. Install Git for Windows (the scripts are bash).' }
& $bash (Join-Path $PSScriptRoot 'install.sh') @args
exit $LASTEXITCODE
