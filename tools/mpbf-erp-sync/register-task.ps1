# Run only after the manual trial is approved. Registers the sync, DISABLED, under the current user.
# The task reads the user's MPBF_* environment variables; nothing secret is stored in the task.
param([int]$EveryMinutes = 60)

$python = (Get-Command pythonw.exe -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot "mpbf_sync.py"
$action = New-ScheduledTaskAction -Execute $python -Argument "`"$script`" sync" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2) -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 10)

Register-ScheduledTask -TaskName "MPBF ERP Sync" -Action $action -Trigger $trigger -Settings $settings -Description "MPBF read-only ERP sync" | Out-Null
Disable-ScheduledTask -TaskName "MPBF ERP Sync" | Out-Null
Write-Host "Task registered and left DISABLED. Enable it with: Enable-ScheduledTask -TaskName 'MPBF ERP Sync'"
