<#
.SYNOPSIS
    MeasureLog Pro Windows PowerShell 5.1+ 自動歸檔引擎（免 Python、免安裝任何套件）
    功能：
    - 監控 config.json 設定的 OneDrive / Google Drive 收件匣
    - 檔案寫入穩定檢查（等待雲端同步完成再處理）
    - SHA-256 防重複歸檔
    - 正確支援 UTF-8 中文 ZIP 檔名解壓（使用 .NET ZipFile + UTF8）
    - 自動依 config.json 的 folder_pattern 分資料夾並解壓 photos 現場照片
    - 自動彙整更新三份 Excel 可直接雙擊開啟的 UTF-8 BOM 總表：
      1) 總表_批次歸檔清單.csv
      2) 總表_所有量測明細.csv
      3) 總表_NG異常追蹤清單.csv
#>
param(
    [switch]$Once,
    [string]$Config = ""
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ([string]::IsNullOrWhiteSpace($Config)) {
    $ConfigPath = Join-Path $ScriptDir "config.json"
} else {
    $ConfigPath = $Config
}

if (-not (Test-Path $ConfigPath)) {
    Write-Host "[ERROR] 找不到設定檔：$ConfigPath" -ForegroundColor Red
    exit 1
}

try {
    $RawCfg = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
    $Cfg = $RawCfg | ConvertFrom-Json
} catch {
    Write-Host "[ERROR] config.json 格式錯誤（請確認 Windows 路徑反斜線有寫成雙反斜線 \\ ）：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

function Resolve-RelPath([string]$p) {
    if ([System.IO.Path]::IsPathRooted($p)) { return $p }
    return [System.IO.Path]::GetFullPath((Join-Path $ScriptDir $p))
}

function Sanitize-Segment([string]$s, [string]$fallback) {
    if ([string]::IsNullOrWhiteSpace($s)) { return $fallback }
    $bad = '[\\/:*?"<>|\r\n\t]+'
    $clean = [System.Text.RegularExpressions.Regex]::Replace($s.Trim(), $bad, '-')
    $clean = [System.Text.RegularExpressions.Regex]::Replace($clean, '\s+', '_')
    $clean = $clean.Trim('-', '_', '.')
    if ([string]::IsNullOrWhiteSpace($clean)) { return $fallback }
    if ($clean.Length -gt 60) { return $clean.Substring(0, 60) }
    return $clean
}

function Escape-CsvField([string]$val) {
    if ($null -eq $val) { return "" }
    if ($val.Contains(',') -or $val.Contains('"') -or $val.Contains("`n") -or $val.Contains("`r")) {
        return '"' + $val.Replace('"', '""') + '"'
    }
    return $val
}

function Append-CsvRowUtf8Bom([string]$Path, [string[]]$Headers, [string[]]$Values) {
    $utf8Bom = New-Object System.Text.UTF8Encoding($true)
    $needHeader = -not (Test-Path $Path)
    $sb = New-Object System.Text.StringBuilder
    if ($needHeader) {
        $hLine = ($Headers | ForEach-Object { Escape-CsvField $_ }) -join ','
        [void]$sb.AppendLine($hLine)
    }
    $vLine = ($Values | ForEach-Object { Escape-CsvField $_ }) -join ','
    [void]$sb.AppendLine($vLine)

    if ($needHeader) {
        [System.IO.File]::WriteAllText($Path, $sb.ToString(), $utf8Bom)
    } else {
        [System.IO.File]::AppendAllText($Path, $sb.ToString(), $utf8Bom)
    }
}

$InboxDir = Resolve-RelPath $Cfg.inbox_dir
$ArchiveRoot = Resolve-RelPath $Cfg.archive_root
$FolderPattern = if ($Cfg.folder_pattern) { [string]$Cfg.folder_pattern } else { "{year}/{year_month}/{project}/{batch_no}_{stage}" }
$AfterAction = if ($Cfg.after_archive_action) { [string]$Cfg.after_archive_action } else { "move_to_processed" }
$PollSec = [Math]::Max(2, [int]$Cfg.poll_interval_seconds)
$StableSec = [Math]::Max(1, [int]$Cfg.stability_wait_seconds)

New-Item -ItemType Directory -Force -Path $InboxDir | Out-Null
New-Item -ItemType Directory -Force -Path $ArchiveRoot | Out-Null

$LogDir = Join-Path $ArchiveRoot "_歸檔紀錄Logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$HistoryPath = Join-Path $ArchiveRoot "archive_history_ps.json"
$BatchSummaryCsv = Join-Path $ArchiveRoot "總表_批次歸檔清單.csv"
$AllRecordsCsv = Join-Path $ArchiveRoot "總表_所有量測明細.csv"
$NgRecordsCsv = Join-Path $ArchiveRoot "總表_NG異常追蹤清單.csv"

function Write-Log([string]$msg, [string]$level = "INFO") {
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $line = "$ts [$level] $msg"
    $color = "White"
    if ($level -eq "OK") { $color = "Green" }
    elseif ($level -eq "WARN") { $color = "Yellow" }
    elseif ($level -eq "ERROR") { $color = "Red" }
    Write-Host $line -ForegroundColor $color
    $logFile = Join-Path $LogDir ("archiver_" + (Get-Date).ToString("yyyyMMdd") + ".log")
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::AppendAllText($logFile, $line + [Environment]::NewLine, $utf8NoBom)
}

function Load-History {
    $set = New-Object 'System.Collections.Generic.HashSet[string]'
    if (Test-Path $HistoryPath) {
        try {
            $raw = [System.IO.File]::ReadAllText($HistoryPath, [System.Text.Encoding]::UTF8)
            $arr = $raw | ConvertFrom-Json
            foreach ($h in $arr) {
                if ($h) { [void]$set.Add([string]$h) }
            }
        } catch {}
    }
    return ,$set
}

function Save-History($hashSet) {
    $arr = @($hashSet)
    $json = ConvertTo-Json -InputObject $arr -Depth 3
    $utf8Bom = New-Object System.Text.UTF8Encoding($true)
    [System.IO.File]::WriteAllText($HistoryPath, $json, $utf8Bom)
}

function Resolve-TargetDir($metaObj, [string]$exportedAt) {
    $dt = Get-Date
    if ($exportedAt -match '(\d{4})-(\d{2})-(\d{2})') {
        try {
            $dt = Get-Date -Year ([int]$Matches[1]) -Month ([int]$Matches[2]) -Day ([int]$Matches[3])
        } catch {}
    }
    $proj = Sanitize-Segment ([string]$metaObj.project) "未分類專案"
    $lot = Sanitize-Segment ([string]$metaObj.batchNo) "BATCH"
    $stage = Sanitize-Segment ([string]$metaObj.stage) "一般量測"
    $op = Sanitize-Segment ([string]$metaObj.operator) "未填寫"

    $rel = $FolderPattern
    $rel = $rel.Replace("{year}", $dt.ToString("yyyy"))
    $rel = $rel.Replace("{year_month}", $dt.ToString("yyyy-MM"))
    $rel = $rel.Replace("{date}", $dt.ToString("yyyyMMdd"))
    $rel = $rel.Replace("{project}", $proj)
    $rel = $rel.Replace("{batch_no}", $lot)
    $rel = $rel.Replace("{stage}", $stage)
    $rel = $rel.Replace("{operator}", $op)

    $parts = $rel -split '[/\\]+' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
    $dest = $ArchiveRoot
    foreach ($part in $parts) {
        $dest = Join-Path $dest (Sanitize-Segment $part "未分類")
    }
    return $dest
}

function Move-InboxFile([System.IO.FileInfo]$file, [bool]$isError, [string]$errMsg) {
    if ($isError) {
        $errDir = Join-Path $InboxDir "_待人工確認"
        New-Item -ItemType Directory -Force -Path $errDir | Out-Null
        $dest = Join-Path $errDir $file.Name
        Move-Item -LiteralPath $file.FullName -Destination $dest -Force
        $notePath = Join-Path $errDir ($file.BaseName + "_錯誤原因.txt")
        $utf8Bom = New-Object System.Text.UTF8Encoding($true)
        [System.IO.File]::WriteAllText($notePath, "時間：$((Get-Date).ToString('s'))`r`n檔案：$($file.Name)`r`n原因：$errMsg`r`n", $utf8Bom)
        return
    }
    if ($AfterAction -eq "delete") {
        Remove-Item -LiteralPath $file.FullName -Force -ErrorAction SilentlyContinue
    } elseif ($AfterAction -eq "move_to_processed") {
        $doneDir = Join-Path $InboxDir "_已歸檔備份"
        New-Item -ItemType Directory -Force -Path $doneDir | Out-Null
        $dest = Join-Path $doneDir $file.Name
        if (Test-Path $dest) {
            $dest = Join-Path $doneDir ($file.BaseName + "_" + (Get-Date).ToString("HHmmss") + $file.Extension)
        }
        Move-Item -LiteralPath $file.FullName -Destination $dest -Force
    }
}

function Archive-SingleManifestFromZip($zip, $manifest, [string]$entryPrefix, [string]$sourceLabel) {
    $meta = $manifest.batch.meta
    $exportedAt = if ($manifest.exportedLocalTime) { [string]$manifest.exportedLocalTime } else { [string]$manifest.exportedAt }
    $destDir = Resolve-TargetDir $meta $exportedAt
    New-Item -ItemType Directory -Force -Path $destDir | Out-Null

    $photoCount = 0
    foreach ($entry in $zip.Entries) {
        if ([string]::IsNullOrEmpty($entry.Name)) { continue }
        $relName = $entry.FullName
        if (-not [string]::IsNullOrEmpty($entryPrefix)) {
            if (-not $relName.StartsWith($entryPrefix)) { continue }
            $relName = $relName.Substring($entryPrefix.Length)
        }
        $safeParts = ($relName -split '[/\\]+') | Where-Object { $_ -and $_ -ne '.' -and $_ -ne '..' }
        if ($safeParts.Count -eq 0) { continue }
        $outPath = $destDir
        foreach ($sp in $safeParts) { $outPath = Join-Path $outPath $sp }
        $outParent = Split-Path -Parent $outPath
        New-Item -ItemType Directory -Force -Path $outParent | Out-Null
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $outPath, $true)
        if ($safeParts.Count -gt 1 -and $safeParts[0].ToLower() -eq "photos") {
            $photoCount++
        }
    }

    $nowStr = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $rateStr = if ($null -ne $manifest.summary.overallPassRate) { [string]$manifest.summary.overallPassRate } else { "-" }

    $batchHeaders = @("歸檔時間","專案名稱","批號/工單","測試階段","量測人員","量測儀器","使用範本","總筆數","PASS","FAIL","良率%","照片數","來源檔名","歸檔資料夾路徑")
    $batchRow = @(
        $nowStr,
        [string]$meta.project,
        [string]$meta.batchNo,
        [string]$meta.stage,
        [string]$meta.operator,
        [string]$meta.instrument,
        [string]$manifest.batch.presetName,
        [string]$manifest.summary.totalRecords,
        [string]$manifest.summary.passRecords,
        [string]$manifest.summary.failRecords,
        $rateStr,
        [string]$photoCount,
        $sourceLabel,
        $destDir
    )
    Append-CsvRowUtf8Bom $BatchSummaryCsv $batchHeaders $batchRow

    $fieldMap = @{}
    foreach ($f in $manifest.fields) {
        $lbl = if ($f.unit) { "$($f.label) ($($f.unit))" } else { [string]$f.label }
        $fieldMap[[string]$f.id] = $lbl
    }

    $recHeaders = @("歸檔時間","專案名稱","批號/工單","測試階段","量測人員","量測儀器","編號","記錄時間","綜合判定","量測數值明細","超規說明","附件照片")
    foreach ($rec in $manifest.records) {
        $pairs = @()
        foreach ($prop in $rec.values.PSObject.Properties) {
            $colName = if ($fieldMap.ContainsKey($prop.Name)) { $fieldMap[$prop.Name] } else { $prop.Name }
            $pairs += "${colName}=$($prop.Value)"
        }
        $ov = ([string]$rec.overall).ToUpper()
        if ($ov -eq "NONE" -or [string]::IsNullOrWhiteSpace($ov)) { $ov = "-" }
        $failTxt = if ($rec.failReasons) { ($rec.failReasons -join "; ") } else { "" }
        $photoTxt = if ($rec.photos) { (($rec.photos | ForEach-Object { Split-Path -Leaf $_ }) -join "; ") } else { "" }
        $recRow = @(
            $nowStr,
            [string]$meta.project,
            [string]$meta.batchNo,
            [string]$meta.stage,
            [string]$meta.operator,
            [string]$meta.instrument,
            [string]$rec.seqLabel,
            [string]$rec.timestamp,
            $ov,
            ($pairs -join " | "),
            $failTxt,
            $photoTxt
        )
        Append-CsvRowUtf8Bom $AllRecordsCsv $recHeaders $recRow
        if ($ov -eq "FAIL") {
            Append-CsvRowUtf8Bom $NgRecordsCsv $recHeaders $recRow
        }
    }

    Write-Log "歸檔完成：$sourceLabel -> $destDir（$($manifest.summary.totalRecords) 筆紀錄、$photoCount 張照片）" "OK"
}

function Process-ZipArchive([System.IO.FileInfo]$file, [string]$fileHash) {
    $zip = [System.IO.Compression.ZipFile]::Open($file.FullName, [System.IO.Compression.ZipArchiveMode]::Read, [System.Text.Encoding]::UTF8)
    try {
        $metaEntry = $zip.GetEntry("manifest.meta.json")
        if ($null -eq $metaEntry) {
            throw "ZIP 內缺少 manifest.meta.json（非 MeasureLog Pro 標準歸檔包）"
        }
        $reader = New-Object System.IO.StreamReader($metaEntry.Open(), [System.Text.Encoding]::UTF8)
        $metaJson = $reader.ReadToEnd()
        $reader.Close()

        $rootManifest = $metaJson | ConvertFrom-Json
        if ($rootManifest.schema -eq "measurelog-multibatch-archive-v1") {
            $batchItems = @($rootManifest.batches)
            if ($batchItems.Count -eq 0) {
                throw "多批次歸檔包內沒有任何批次資料"
            }
            Write-Log "偵測到多批次歸檔包：$($file.Name)（共 $($batchItems.Count) 批），開始逐批歸檔..." "INFO"
            foreach ($sb in $batchItems) {
                $subDir = ([string]$sb.subDir).Trim('/', '\')
                $mPath = if ($sb.manifestPath) { [string]$sb.manifestPath } else { "$subDir/manifest.meta.json" }
                $subEntry = $zip.GetEntry($mPath)
                if ($null -eq $subEntry) {
                    Write-Log "略過缺少 manifest 的子批次：$subDir" "WARN"
                    continue
                }
                $sr = New-Object System.IO.StreamReader($subEntry.Open(), [System.Text.Encoding]::UTF8)
                $subJson = $sr.ReadToEnd()
                $sr.Close()
                $subManifest = $subJson | ConvertFrom-Json
                Archive-SingleManifestFromZip $zip $subManifest "$subDir/" "$($file.Name) [$subDir]"
            }
        } else {
            Archive-SingleManifestFromZip $zip $rootManifest "" $file.Name
        }
    } finally {
        $zip.Dispose()
    }
}

$ProcessedHashes = Load-History

Write-Log "====================================================" "INFO"
Write-Log "MeasureLog Pro PowerShell 自動歸檔監控啟動" "INFO"
Write-Log "監控收件匣：$InboxDir" "INFO"
Write-Log "目標歸檔庫：$ArchiveRoot" "INFO"
Write-Log "====================================================" "INFO"

function Scan-InboxOnce {
    $items = Get-ChildItem -LiteralPath $InboxDir -File -ErrorAction SilentlyContinue | Where-Object {
        $_.Extension.ToLower() -eq ".zip" -and (-not $_.Name.StartsWith(".")) -and (-not $_.Name.StartsWith("~"))
    }
    foreach ($f in $items) {
        $s1 = $f.Length
        if ($s1 -le 0) { continue }
        Start-Sleep -Seconds $StableSec
        if (-not (Test-Path -LiteralPath $f.FullName)) { continue }
        $f.Refresh()
        if ($f.Length -ne $s1 -or $f.Length -le 0) {
            Write-Log "等待雲端同步完成：$($f.Name)" "INFO"
            continue
        }

        $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash
        if ($ProcessedHashes.Contains($hash)) {
            Write-Log "跳過已歸檔過的重複檔案：$($f.Name)" "WARN"
            Move-InboxFile $f $false ""
            continue
        }

        try {
            Process-ZipArchive $f $hash
            [void]$ProcessedHashes.Add($hash)
            Save-History $ProcessedHashes
            Move-InboxFile $f $false ""
        } catch {
            Write-Log "歸檔失敗：$($f.Name)（$($_.Exception.Message)）" "ERROR"
            try { Move-InboxFile $f $true $_.Exception.Message } catch {}
        }
    }
}

if ($Once) {
    Scan-InboxOnce
    exit 0
}

while ($true) {
    Scan-InboxOnce
    Start-Sleep -Seconds $PollSec
}
