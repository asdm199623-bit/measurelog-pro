<#
.SYNOPSIS
    MeasureLog Pro 免 Python 純 PowerShell 電腦端自動歸檔腳本（備用版，適合無法安裝 Python 的公司電腦）
    功能：監控 config.json 設定的收件匣，自動解壓 .zip 歸檔包、依 年/月/專案/批號_階段 分資料夾並彙整至總表 CSV。
#>
param(
    [switch]$Once
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $ScriptDir "config.json"
$Cfg = Get-Content -Raw -Encoding UTF8 $ConfigPath | ConvertFrom-Json

function Resolve-RelPath($p) {
    if ([System.IO.Path]::IsPathRooted($p)) { return $p }
    return [System.IO.Path]::GetFullPath((Join-Path $ScriptDir $p))
}

function Sanitize-Name($s, $fallback = "未分類") {
    if ([string]::IsNullOrWhiteSpace($s)) { return $fallback }
    $clean = ($s.Trim() -replace '[\\/:*?"<>|\r\n\t]+', '-') -replace '\s+', '_'
    $clean = $clean.Trim('-_.')
    if ([string]::IsNullOrWhiteSpace($clean)) { return $fallback }
    return $clean.Substring(0, [Math]::Min(60, $clean.Length))
}

$InboxDir = Resolve-RelPath $Cfg.inbox_dir
$ArchiveRoot = Resolve-RelPath $Cfg.archive_root
$PollSec = [Math]::Max(2, [int]$Cfg.poll_interval_seconds)

New-Item -ItemType Directory -Force -Path $InboxDir | Out-Null
New-Item -ItemType Directory -Force -Path $ArchiveRoot | Out-Null

$DoneDir = Join-Path $InboxDir "_已歸檔備份"
$SummaryCsv = Join-Path $ArchiveRoot "總表_批次歸檔清單.csv"

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host " MeasureLog Pro 純 PowerShell 自動歸檔監控啟動" -ForegroundColor Cyan
Write-Host " 監控收件匣：$InboxDir"
Write-Host " 目標歸檔庫：$ArchiveRoot"
Write-Host "====================================================" -ForegroundColor Cyan

function Process-Inbox {
    $files = Get-ChildItem -Path $InboxDir -File -Filter "*.zip"
    foreach ($f in $files) {
        $s1 = $f.Length
        Start-Sleep -Seconds 2
        $f.Refresh()
        if ($f.Length -eq 0 -or $f.Length -ne $s1) { continue }

        $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("mlog_" + [Guid]::NewGuid().ToString("N"))
        try {
            Expand-Archive -Path $f.FullName -DestinationPath $tmpDir -Force
            $metaFile = Join-Path $tmpDir "manifest.meta.json"
            if (-not (Test-Path $metaFile)) {
                Write-Warning "跳過非標準歸檔包：$($f.Name)"
                continue
            }
            $m = Get-Content -Raw -Encoding UTF8 $metaFile | ConvertFrom-Json
            $now = Get-Date
            $proj = Sanitize-Name $m.batch.meta.project "未分類專案"
            $lot = Sanitize-Name $m.batch.meta.batchNo "BATCH"
            $stage = Sanitize-Name $m.batch.meta.stage "一般量測"

            $destDir = Join-Path $ArchiveRoot (Join-Path $now.ToString("yyyy") (Join-Path $now.ToString("yyyy-MM") (Join-Path $proj "${lot}_${stage}")))
            New-Item -ItemType Directory -Force -Path $destDir | Out-Null
            Copy-Item -Path (Join-Path $tmpDir "*") -Destination $destDir -Recurse -Force

            $row = [PSCustomObject]@{
                歸檔時間   = $now.ToString("yyyy-MM-dd HH:mm:ss")
                專案名稱   = $m.batch.meta.project
                批號工單   = $m.batch.meta.batchNo
                測試階段   = $m.batch.meta.stage
                量測人員   = $m.batch.meta.operator
                總筆數     = $m.summary.totalRecords
                PASS數     = $m.summary.passRecords
                FAIL數     = $m.summary.failRecords
                良率百分比 = $m.summary.overallPassRate
                歸檔路徑   = $destDir
            }
            $row | Export-Csv -Path $SummaryCsv -Append -NoTypeInformation -Encoding UTF8

            New-Item -ItemType Directory -Force -Path $DoneDir | Out-Null
            Move-Item -Path $f.FullName -Destination (Join-Path $DoneDir $f.Name) -Force
            Write-Host "✓ 已歸檔：$($f.Name) -> $destDir" -ForegroundColor Green
        }
        catch {
            Write-Warning "歸檔失敗 $($f.Name)：$_"
        }
        finally {
            if (Test-Path $tmpDir) { Remove-Item -Recurse -Force $tmpDir }
        }
    }
}

if ($Once) {
    Process-Inbox
    exit 0
}

while ($true) {
    Process-Inbox
    Start-Sleep -Seconds $PollSec
}
