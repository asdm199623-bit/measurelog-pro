<#
.SYNOPSIS
    將 MeasureLog Pro 電腦端自動歸檔註冊為 Windows 開機背景常駐排程（無黑窗干擾）。
    有裝 Python 3 時自動使用 Python 引擎；未裝 Python 時自動使用免 Python 的 PowerShell 引擎。
    若要移除開機自動執行，請加上 -Uninstall 參數。
#>
param(
    [switch]$Uninstall
)

$TaskName = "MeasureLogPro_AutoArchiver"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PyScript = Join-Path $ScriptDir "auto_archiver.py"
$PsScript = Join-Path $ScriptDir "AutoArchiver_PurePS.ps1"

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "已移除開機自動歸檔排程：$TaskName" -ForegroundColor Yellow
    exit 0
}

$UsePython = $false
$PythonExe = $null
foreach ($cmd in @("pythonw.exe", "python.exe")) {
    $found = (Get-Command $cmd -ErrorAction SilentlyContinue).Source
    if ($found -and ($found -notlike "*WindowsApps*")) {
        $PythonExe = $found
        $UsePython = $true
        break
    }
}

if ($UsePython) {
    $Action = New-ScheduledTaskAction -Execute $PythonExe -Argument "`"$PyScript`"" -WorkingDirectory $ScriptDir
    $ModeLabel = "Python 背景模式"
} else {
    $PsExe = (Get-Command powershell.exe).Source
    $Action = New-ScheduledTaskAction -Execute $PsExe -Argument "-WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -File `"$PsScript`"" -WorkingDirectory $ScriptDir
    $ModeLabel = "免 Python PowerShell 背景模式"
}

$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365)

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Description "MeasureLog Pro 手機量測紀錄自動歸檔監控服務" -Force | Out-Null
Write-Host "已成功設定開機自動歸檔（$ModeLabel），排程名稱：$TaskName" -ForegroundColor Green
Start-ScheduledTask -TaskName $TaskName
Write-Host "已立即於背景啟動監控服務。" -ForegroundColor Cyan
