# 量測紀錄 Pro (MeasureLog Pro)

專為**現場量測**與**電腦自動歸檔**設計的跨平台手機 App（支援 **iPhone / Android 離線 PWA** 與 **Android 原生 `.apk`**），並附帶 **Windows 電腦端自動歸檔系統（方案 A）**。

---

## 核心功能亮點

### 1. 手機 App（`www/`）— 100% 真正離線可用
- **零外部 CDN 依賴**：全部 CSS、JS、圖示皆打包在本地並由 Service Worker 預快取，無網路也能完整使用。
- **IndexedDB 大容量儲存**：自動遷移舊版 `localStorage` 紀錄，支援多批次保存與大量現場照片存證。
- **批次 Metadata 與範本預設集**：
  - 每批獨立記錄「專案名稱、批號/工單、測試階段、量測人員、量測儀器」。
  - 內建 4 組常用範本（通用量測、電芯尺寸厚度、OCV/IR 電壓內阻、IQC 抽檢），並可自訂儲存新範本。
- **高速防呆現場輸入**：
  - **公差上下限 (LSL / USL) 即時判定**：超規當下紅框 + 震動 + 雙音警示，自動標註 `PASS / FAIL`。
  - **條碼 / QR Code 相機掃描**、**語音快速輸入**、**欄位鎖定 (Sticky)**、**編號自動遞增**（如 `CELL-001 → CELL-002`）。
  - **拍照存證與自動命名**：自動壓縮照片，匯出時自動依 `{批號}_{樣品編號}_S001_1.jpg` 命名。
  - **防螢幕休眠 (Wake Lock)** 與 **深色 / 淺色模式**。
- **品管統計與趨勢圖**：自動計算平均、標準差 (SD)、最大、最小、極差 (Range)、良率 %，並繪製含公差上下限虛線的互動式趨勢折線圖。
- **多元標準輸出**：一鍵打包電腦歸檔包 **`.zip`**（含多工作表 `.xlsx` + UTF-8 BOM `.csv` + `.txt` + `manifest.meta.json` + `photos/`），或單獨匯出 Excel / CSV / TXT / 一鍵複製 / 全資料庫備份還原。

---

## 如何在手機上安裝使用（iPhone & Android）

### 方式一：透過 GitHub Pages 部署（iOS & Android 通用，最推薦）
1. 將整個 `measure-app-pro` 資料夾推送到你的 GitHub 儲存庫（`main` 分支）。
2. 在 GitHub 專案頁面開啟 **Settings → Pages → Source 選擇 `GitHub Actions`**。
3. 內建的 `.github/workflows/deploy-and-apk.yml` 會自動完成兩件事：
   - **部署 PWA 網址**：用手機打開該 HTTPS 網址：
     - **iPhone (Safari)**：點下方「分享」→「加入主畫面」。
     - **Android (Chrome)**：點右上角「⋮」→「安裝應用程式」。
   - **自動編譯 Android `.apk`**：到 GitHub 的 **Actions → 最新一次執行 → Artifacts** 下載 `MeasureLog-Pro-Android-APK`，即可直接在 Android 手機安裝成獨立 App！

---

## 電腦端自動歸檔設定教學（方案 A：雲端同步資料夾）

### 1. 在雲端硬碟建立收件匣
在你的 **Google 雲端硬碟**（或 OneDrive）建立一個固定資料夾，例如：`00_量測待歸檔`，並在電腦上安裝 **Google Drive 電腦版**（或 OneDrive）同步到本機。

### 2. 修改電腦端設定檔
打開 `pc-archiver/config.json`，將路徑改成你電腦上的實際位置：
```json
{
  "inbox_dir": "G:\\我的雲端硬碟\\00_量測待歸檔",
  "archive_root": "D:\\量測歸檔庫",
  "folder_pattern": "{year}/{year_month}/{project}/{batch_no}_{stage}",
  "master_excel_name": "總表_量測歸檔資料庫.xlsx",
  "after_archive_action": "move_to_processed",
  "poll_interval_seconds": 5,
  "stability_wait_seconds": 2
}
```

### 3. 啟動自動歸檔
- **直接測試／執行**：雙擊 `pc-archiver/啟動自動歸檔.bat`（**免安裝任何 pip 套件**，只需 Windows 內建或一般 Python 3）。
- **設定開機自動背景執行**：右鍵 `pc-archiver/設定開機自動執行.ps1` →「使用 PowerShell 執行」，之後每次開機都會在背景靜默監控。
- **若公司電腦無法安裝 Python**：可直接改用免 Python 的 `pc-archiver/AutoArchiver_PurePS.ps1`。

### 4. 日常使用流程
1. 手機完成量測 → 切到「**歸檔匯出**」頁 → 點「**一鍵分享歸檔包 (.zip) 到雲端收件匣**」→ 選 Google 雲端硬碟的 `00_量測待歸檔`。
2. 電腦同步到 `.zip` 後 5 秒內自動執行：
   - 建立分類資料夾：`D:\量測歸檔庫\2026\2026-12\專案A\LOT-20261224-01_老化前\`
   - 存入 `.xlsx`、`.csv`、`.txt`、完整 `manifest.meta.json` 與自動命名的 `photos\` 現場照片。
   - 自動彙整寫入 `D:\量測歸檔庫\總表_量測歸檔資料庫.xlsx`（包含 `批次歸檔總覽`、`所有量測明細`、`NG異常追蹤清單` 三個工作表，並自動防止重複歸檔！）。
