<#
.SYNOPSIS
    將 MeasureLog Pro 電腦端自動歸檔程式註冊為 Windows 開機背景常駐工作（登入自動啟動、無黑窗干擾）。
    若要移除開機自動執行，請加上 -Uninstall 參數執行。
#>
param(
    [switch]$Uninstall
)

$TaskName = "MeasureLogPro_AutoArchiver"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PyScript = Join-Path $ScriptDir "auto_archiver.py"

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "已移除開機自動歸檔排程：$TaskName" -ForegroundColor Yellow
    exit 0
}

# 優先尋找 pythonw.exe（背景靜默執行無黑視窗）
$PythonExe = (Get-Command pythonw.exe -ErrorAction SilentlyContinue).Source
if (-not $PythonExe) {
    $PythonExe = (Get-Command python.exe -ErrorAction SilentlyContinue).Source
}
if (-not $PythonExe) {
    Write-Host "[錯誤] 找不到 Python，請先安裝 Python 3 或改用 AutoArchiver_PurePS.ps1" -ForegroundColor Red
    exit 1
}

$Action = New-ScheduledTaskAction -Execute $PythonExe -Argument "`"$PyScript`"" -WorkingDirectory $ScriptDir
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365)

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Description "MeasureLog Pro 手機量測紀錄自動歸檔監控服務" -Force | Out-Null
Write-Host "✓ 已成功設定開機背景自動歸檔！排程名稱：$TaskName" -ForegroundColor Green
Write-Host "  下次開機登入會自動在背景執行，也可現在直接啟動。" -ForegroundColor Cyan
Start-ScheduledTask -TaskName $TaskName
Write-Host "✓ 已立即於背景啟動監控服務。" -ForegroundColor Green
