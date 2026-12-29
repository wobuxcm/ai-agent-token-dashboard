param(
  [ValidateSet('install', 'status', 'remove')]
  [string]$Action = 'install',
  [int]$IntervalMinutes = 30
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$vbsPath = Join-Path $scriptDir 'archive-silent.vbs'
$wscript = "$env:SystemRoot\System32\wscript.exe"

$taskPeriodic = 'AgentTokenDashboard_PeriodicArchive'
$taskLogon = 'AgentTokenDashboard_LogonArchive'
$legacyDaily = 'AgentTokenDashboard_DailyArchive'

if ($Action -eq 'remove') {
  foreach ($name in @($taskPeriodic, $taskLogon, $legacyDaily)) {
    $existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    if ($existing) {
      Unregister-ScheduledTask -TaskName $name -Confirm:$false
      Write-Output "Removed scheduled task: $name"
    } else {
      Write-Output "Task not found (skipped): $name"
    }
  }
  exit 0
}

if ($Action -eq 'status') {
  foreach ($name in @($taskPeriodic, $taskLogon)) {
    $t = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    if ($t) {
      $info = Get-ScheduledTaskInfo -TaskName $name -ErrorAction SilentlyContinue
      $rep = ($t.Triggers | ForEach-Object { $_.Repetition.Interval } | Where-Object { $_ }) -join ','
      [PSCustomObject]@{
        TaskName = $name
        State = $t.State
        Interval = if ($rep) { $rep } else { 'AtLogOn+2m' }
        LastRunTime = $info.LastRunTime
        NextRunTime = $info.NextRunTime
        LastResult = $info.LastTaskResult
      }
    } else {
      [PSCustomObject]@{
        TaskName = $name
        State = 'NotInstalled'
        Interval = $null
        LastRunTime = $null
        NextRunTime = $null
        LastResult = $null
      }
    }
  }
  exit 0
}

# Remove legacy daily-only task if present so there are no duplicate tasks
$oldDaily = Get-ScheduledTask -TaskName $legacyDaily -ErrorAction SilentlyContinue
if ($oldDaily) {
  Unregister-ScheduledTask -TaskName $legacyDaily -Confirm:$false
  Write-Output "Cleaned up legacy scheduled task: $legacyDaily"
}

# Install both current-user-level tasks (no Admin UAC required)
$taskAction = New-ScheduledTaskAction -Execute $wscript -Argument "//B `"$vbsPath`"" -WorkingDirectory $rootDir
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
  -MultipleInstances IgnoreNew

$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

# 1. Periodic silent archive every $IntervalMinutes minutes (re-armed daily at 00:00)
$triggerPeriodic = New-ScheduledTaskTrigger -Daily -At 00:00
$repHelper = New-ScheduledTaskTrigger -Once -At 00:00 `
  -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes) `
  -RepetitionDuration (New-TimeSpan -Days 1)
$triggerPeriodic.Repetition = $repHelper.Repetition

Register-ScheduledTask `
  -TaskName $taskPeriodic `
  -Action $taskAction `
  -Trigger $triggerPeriodic `
  -Settings $settings `
  -Principal $principal `
  -Description "每 $IntervalMinutes 分钟静默将本机各 AI Agent Token 日志归档到自有防删账本" `
  -Force | Out-Null

# 2. At current user logon (delayed 2 minutes)
$triggerLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$triggerLogon.Delay = 'PT2M'
Register-ScheduledTask `
  -TaskName $taskLogon `
  -Action $taskAction `
  -Trigger $triggerLogon `
  -Settings $settings `
  -Principal $principal `
  -Description '开机登录后静默归档本机各 AI Agent Token 日志到自有防删账本' `
  -Force | Out-Null

Write-Output "Installed scheduled tasks: $taskPeriodic (Every ${IntervalMinutes}m) & $taskLogon (AtLogOn +2m)"
& $PSCommandPath -Action status | Format-Table -AutoSize
