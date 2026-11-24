# Background script: runs 5 min after git push, checks Railway for crashed containers.
# Spawned detached from railway-watch.js — do not run directly.
param([string]$Cwd = "")

Start-Sleep -Seconds 300

if ($Cwd) { Set-Location $Cwd }

function Show-Notification {
  param([string]$Title, [string]$Body, [string]$Level = "info")
  try {
    # Windows toast via WinRT (Windows 10/11)
    $null = [Windows.UI.Notifications.ToastNotificationManager,
             Windows.UI.Notifications, ContentType = WindowsRuntime]
    $template = [Windows.UI.Notifications.ToastTemplateType]::ToastText02
    $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent($template)
    $xml.GetElementsByTagName("text")[0].AppendChild($xml.CreateTextNode($Title)) | Out-Null
    $xml.GetElementsByTagName("text")[1].AppendChild($xml.CreateTextNode($Body))  | Out-Null
    $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("Claude Railway Watch").Show($toast)
  } catch {
    # Fallback: Windows msg command
    try { & msg $env:USERNAME "$Title`n$Body" 2>$null } catch {}
  }
}

try {
  # Fetch status as JSON; railway CLI must be on PATH
  $raw = & railway status --json 2>&1
  $status = $raw | ConvertFrom-Json -ErrorAction Stop

  $crashed = @()
  $services = $status.services ?? $status.deployments ?? @()
  foreach ($svc in $services) {
    $state = $svc.status ?? $svc.state ?? $svc.deploymentStatus ?? ""
    if ($state -match "CRASHED|FAILED|ERROR|UNHEALTHY") {
      $crashed += "$($svc.name ?? $svc.id) [$state]"
    }
  }

  if ($crashed.Count -gt 0) {
    $body = $crashed -join ", "
    Show-Notification "Railway: containers crashed!" $body "error"
    # Also write to a log file in the project dir so Claude can read it
    $logPath = if ($Cwd) { Join-Path $Cwd ".railway-watch.log" } else { ".railway-watch.log" }
    "$(Get-Date -Format u) CRASHED: $body" | Out-File -FilePath $logPath -Append -Encoding UTF8
  } else {
    Show-Notification "Railway: all containers healthy" "5-min post-push check passed." "info"
  }
} catch {
  # railway CLI not available or parse failed — write to log only
  $logPath = if ($Cwd) { Join-Path $Cwd ".railway-watch.log" } else { ".railway-watch.log" }
  "$(Get-Date -Format u) railway-watch ERROR: $_" | Out-File -FilePath $logPath -Append -Encoding UTF8
}
