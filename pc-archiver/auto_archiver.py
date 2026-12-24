#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MeasureLog Pro — 電腦端自動歸檔引擎（方案 A：雲端同步資料夾監控 + 自動分類 + 總表 Excel 彙整）
特點：
- 零外部套件依賴（僅使用 Python 3 標準函式庫，免 pip install）
- 支援 Google Drive / OneDrive 同步資料夾（含檔案寫入穩定檢查，避免讀取未同步完的檔案）
- SQLite SHA-256 防重複歸檔機制
- 自動依 年/月/專案/批號_階段 建立歸檔資料夾、解壓現場照片
- 自動產生與更新多工作表《總表_量測歸檔資料庫.xlsx》（批次總覽 + 所有量測明細 + NG異常追蹤）
"""

import argparse
import csv
import hashlib
import io
import json
import logging
import os
import re
import shutil
import sqlite3
import sys
import time
import zipfile
from datetime import datetime
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_CONFIG = BASE_DIR / "config.json"


# ==================== 純 Python 多工作表 Excel (.xlsx) 產生器 ====================

STYLES_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="5">
    <font><sz val="11"/><name val="Microsoft JhengHei"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft JhengHei"/></font>
    <font><b/><sz val="11"/><color rgb="FF1E3A8A"/><name val="Microsoft JhengHei"/></font>
    <font><b/><sz val="11"/><color rgb="FF065F46"/><name val="Microsoft JhengHei"/></font>
    <font><b/><sz val="11"/><color rgb="FF991B1B"/><name val="Microsoft JhengHei"/></font>
  </fonts>
  <fills count="7">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1D4ED8"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFD1FAE5"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="6" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
</styleSheet>"""


def _col_letter(idx: int) -> str:
    s = ""
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        s = chr(65 + rem) + s
    return s


def _display_width(val) -> float:
    s = str(val if val is not None else "")
    return sum(2.1 if ord(ch) > 255 else 1.1 for ch in s)


def _clean_xml_text(val) -> str:
    s = str(val if val is not None else "")
    s = re.sub(r"[\x00-\x08\x0B\x0C\x0E-\x1F]", "", s)
    return xml_escape(s)


def _build_sheet_xml(rows, freeze_row=1) -> str:
    col_widths = []
    for row in rows:
        for ci, cell in enumerate(row):
            v = cell[0] if isinstance(cell, tuple) else cell
            w = min(48.0, max(10.0, _display_width(v) + 4.0))
            if ci >= len(col_widths):
                col_widths.append(w)
            else:
                col_widths[ci] = max(col_widths[ci], w)

    cols_xml = ""
    if col_widths:
        cols_xml = "<cols>" + "".join(
            f'<col min="{i+1}" max="{i+1}" width="{w:.1f}" customWidth="1"/>'
            for i, w in enumerate(col_widths)
        ) + "</cols>"

    if freeze_row > 0:
        views_xml = (
            f'<sheetViews><sheetView workbookViewId="0">'
            f'<pane ySplit="{freeze_row}" topLeftCell="A{freeze_row+1}" activePane="bottomLeft" state="frozen"/>'
            f"</sheetView></sheetViews>"
        )
    else:
        views_xml = '<sheetViews><sheetView workbookViewId="0"/></sheetViews>'

    row_xml_parts = []
    for ri, row in enumerate(rows):
        rnum = ri + 1
        ht = 24 if rnum == freeze_row else 20
        cell_parts = []
        for ci, cell in enumerate(row):
            ref = f"{_col_letter(ci)}{rnum}"
            if isinstance(cell, tuple):
                val, style = cell[0], cell[1]
            else:
                val, style = cell, 0

            if val is None or val == "":
                cell_parts.append(f'<c r="{ref}" s="{style}"/>')
            elif isinstance(val, (int, float)) and not isinstance(val, bool):
                cell_parts.append(f'<c r="{ref}" s="{style}"><v>{val}</v></c>')
            else:
                cell_parts.append(
                    f'<c r="{ref}" t="inlineStr" s="{style}"><is><t>{_clean_xml_text(val)}</t></is></c>'
                )
        row_xml_parts.append(f'<row r="{rnum}" ht="{ht}" customHeight="1">{"".join(cell_parts)}</row>')

    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"{views_xml}"
        '<sheetFormatPr defaultRowHeight="20"/>'
        f"{cols_xml}"
        f'<sheetData>{"".join(row_xml_parts)}</sheetData>'
        "</worksheet>"
    )


def write_xlsx(target_path: Path, sheets: list):
    """將多工作表資料寫入 .xlsx（使用暫存檔原子替換，若檔案被 Excel 鎖定則改存備援檔名）"""
    safe_sheets = [
        (re.sub(r"[\\/?*\[\]:]", "_", name)[:31], rows, freeze_row)
        for name, rows, freeze_row in sheets
    ]

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        overrides = "\n  ".join(
            f'<Override PartName="/xl/worksheets/sheet{i+1}.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            for i in range(len(safe_sheets))
        )
        zf.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
            '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
            '  <Default Extension="xml" ContentType="application/xml"/>\n'
            '  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>\n'
            '  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>\n'
            f"  {overrides}\n"
            "</Types>",
        )
        zf.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
            '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>\n'
            "</Relationships>",
        )
        sheets_xml = "\n    ".join(
            f'<sheet name="{xml_escape(name)}" sheetId="{i+1}" r:id="rId{i+1}"/>'
            for i, (name, _, _) in enumerate(safe_sheets)
        )
        zf.writestr(
            "xl/workbook.xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">\n'
            f"  <sheets>\n    {sheets_xml}\n  </sheets>\n"
            "</workbook>",
        )
        wb_rels = "\n  ".join(
            f'<Relationship Id="rId{i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i+1}.xml"/>'
            for i in range(len(safe_sheets))
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
            f"  {wb_rels}\n"
            f'  <Relationship Id="rId{len(safe_sheets)+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>\n'
            "</Relationships>",
        )
        zf.writestr("xl/styles.xml", STYLES_XML)
        for i, (_, rows, freeze_row) in enumerate(safe_sheets):
            zf.writestr(f"xl/worksheets/sheet{i+1}.xml", _build_sheet_xml(rows, freeze_row))

    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target_path.with_suffix(".xlsx.tmp")
    tmp_path.write_bytes(buf.getvalue())
    try:
        os.replace(tmp_path, target_path)
        return target_path
    except PermissionError:
        # Windows 上若總表正被 Excel 開啟鎖定，改存帶時間戳的備援檔以免遺失更新
        fallback = target_path.with_name(
            f"{target_path.stem}_更新於_{datetime.now().strftime('%Y%m%d_%H%M%S')}.xlsx"
        )
        os.replace(tmp_path, fallback)
        logging.warning("總表正被其他程式開啟，已先另存最新彙整於：%s", fallback)
        return fallback


# ==================== 工具函式 ====================

def sanitize_segment(text: str, fallback: str = "未分類") -> str:
    s = str(text or "").strip()
    s = re.sub(r'[\\/:*?"<>|\r\n\t]+', "-", s)
    s = re.sub(r"\s+", "_", s)
    s = s.strip("-_.")
    return s[:64] or fallback


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def wait_file_stable(path: Path, wait_sec: float = 2.0) -> bool:
    """確認雲端同步軟體已寫完檔案（檔案大小連續兩次相同且非 0）"""
    try:
        s1 = path.stat().st_size
        if s1 == 0:
            return False
        if wait_sec > 0:
            time.sleep(wait_sec)
        if not path.exists():
            return False
        s2 = path.stat().st_size
        return s1 == s2 and s2 > 0
    except OSError:
        return False


def try_float(val):
    if val is None or val == "":
        return val
    try:
        return float(val)
    except (ValueError, TypeError):
        return val


# ==================== SQLite 歸檔資料庫 ====================

class ArchiveDatabase:
    def __init__(self, db_path: Path):
        self.db_path = db_path
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(db_path))
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self):
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS archived_batches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_hash TEXT UNIQUE NOT NULL,
                source_filename TEXT NOT NULL,
                archived_at TEXT NOT NULL,
                exported_at TEXT,
                project TEXT,
                batch_no TEXT,
                stage TEXT,
                operator TEXT,
                instrument TEXT,
                preset_name TEXT,
                total_records INTEGER DEFAULT 0,
                pass_records INTEGER DEFAULT 0,
                fail_records INTEGER DEFAULT 0,
                pass_rate REAL,
                photo_count INTEGER DEFAULT 0,
                archive_dir TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS archived_records (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                archive_batch_id INTEGER NOT NULL,
                project TEXT,
                batch_no TEXT,
                stage TEXT,
                operator TEXT,
                instrument TEXT,
                seq INTEGER,
                seq_label TEXT,
                timestamp TEXT,
                overall TEXT,
                fail_reasons TEXT,
                values_json TEXT NOT NULL,
                photos TEXT,
                FOREIGN KEY (archive_batch_id) REFERENCES archived_batches(id)
            );
            """
        )
        self.conn.commit()

    def is_processed(self, file_hash: str) -> bool:
        row = self.conn.execute(
            "SELECT 1 FROM archived_batches WHERE file_hash = ?", (file_hash,)
        ).fetchone()
        return row is not None

    def insert_batch(self, batch_info: dict, records: list):
        cur = self.conn.cursor()
        cur.execute(
            """
            INSERT INTO archived_batches (
                file_hash, source_filename, archived_at, exported_at,
                project, batch_no, stage, operator, instrument, preset_name,
                total_records, pass_records, fail_records, pass_rate, photo_count, archive_dir
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                batch_info["file_hash"],
                batch_info["source_filename"],
                batch_info["archived_at"],
                batch_info.get("exported_at", ""),
                batch_info.get("project", ""),
                batch_info.get("batch_no", ""),
                batch_info.get("stage", ""),
                batch_info.get("operator", ""),
                batch_info.get("instrument", ""),
                batch_info.get("preset_name", ""),
                batch_info.get("total_records", len(records)),
                batch_info.get("pass_records", 0),
                batch_info.get("fail_records", 0),
                batch_info.get("pass_rate"),
                batch_info.get("photo_count", 0),
                batch_info["archive_dir"],
            ),
        )
        bid = cur.lastrowid

        for rec in records:
            cur.execute(
                """
                INSERT INTO archived_records (
                    archive_batch_id, project, batch_no, stage, operator, instrument,
                    seq, seq_label, timestamp, overall, fail_reasons, values_json, photos
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    bid,
                    batch_info.get("project", ""),
                    batch_info.get("batch_no", ""),
                    batch_info.get("stage", ""),
                    batch_info.get("operator", ""),
                    batch_info.get("instrument", ""),
                    rec.get("seq", 0),
                    rec.get("seq_label", ""),
                    rec.get("timestamp", ""),
                    rec.get("overall", ""),
                    rec.get("fail_reasons", ""),
                    json.dumps(rec.get("values_labeled", {}), ensure_ascii=False),
                    rec.get("photos", ""),
                ),
            )
        self.conn.commit()

    def rebuild_master_excel(self, excel_path: Path) -> Path:
        batches = self.conn.execute(
            "SELECT * FROM archived_batches ORDER BY archived_at DESC"
        ).fetchall()
        records = self.conn.execute(
            "SELECT * FROM archived_records ORDER BY id ASC"
        ).fetchall()

        # Sheet 1: 批次歸檔總覽
        s1_headers = [
            "歸檔時間", "專案名稱", "批號/工單", "測試階段", "量測人員", "量測儀器",
            "使用範本", "總筆數", "PASS", "FAIL", "良率 %", "照片數", "來源檔名", "歸檔資料夾路徑"
        ]
        s1_rows = [[(h, 1) for h in s1_headers]]
        for b in batches:
            rate = b["pass_rate"]
            rate_cell = (round(rate, 1), 5 if (b["fail_records"] or 0) > 0 else 4) if rate is not None else ("-", 6)
            s1_rows.append([
                (b["archived_at"], 0),
                (b["project"], 0),
                (b["batch_no"], 0),
                (b["stage"], 6),
                (b["operator"], 0),
                (b["instrument"], 0),
                (b["preset_name"], 0),
                (b["total_records"], 3),
                (b["pass_records"], 4 if (b["pass_records"] or 0) > 0 else 6),
                (b["fail_records"], 5 if (b["fail_records"] or 0) > 0 else 6),
                rate_cell,
                (b["photo_count"], 3),
                (b["source_filename"], 0),
                (b["archive_dir"], 0),
            ])

        # 收集所有出現過的量測欄位（保持首次出現順序）
        dynamic_cols = []
        dynamic_set = set()
        parsed_records = []
        for r in records:
            vals = json.loads(r["values_json"] or "{}")
            for k in vals.keys():
                if k not in dynamic_set:
                    dynamic_set.add(k)
                    dynamic_cols.append(k)
            parsed_records.append((r, vals))

        # Sheet 2: 所有量測明細
        s2_headers = [
            "專案名稱", "批號/工單", "測試階段", "量測人員", "量測儀器",
            "編號", "記錄時間", *dynamic_cols, "綜合判定", "超規說明", "附件照片"
        ]
        s2_rows = [[(h, 1) for h in s2_headers]]

        # Sheet 3: NG 異常追蹤清單
        s3_rows = [[(h, 1) for h in s2_headers]]

        for r, vals in parsed_records:
            overall = (r["overall"] or "").upper()
            ov_cell = ("PASS", 4) if overall == "PASS" else ("FAIL", 5) if overall == "FAIL" else ("-", 6)
            row_cells = [
                (r["project"], 0),
                (r["batch_no"], 0),
                (r["stage"], 6),
                (r["operator"], 0),
                (r["instrument"], 0),
                (r["seq_label"], 6),
                (r["timestamp"], 0),
            ]
            for col in dynamic_cols:
                raw_v = vals.get(col, "")
                num_v = try_float(raw_v)
                if isinstance(num_v, float):
                    row_cells.append((num_v, 3))
                else:
                    row_cells.append((raw_v, 0))
            row_cells.extend([
                ov_cell,
                (r["fail_reasons"] or "", 5 if r["fail_reasons"] else 0),
                (r["photos"] or "", 0),
            ])
            s2_rows.append(row_cells)
            if overall == "FAIL":
                s3_rows.append(row_cells)

        return write_xlsx(
            excel_path,
            [
                ("批次歸檔總覽", s1_rows, 1),
                ("所有量測明細", s2_rows, 1),
                ("NG異常追蹤清單", s3_rows, 1),
            ],
        )


# ==================== 檔案解析與歸檔處理 ====================

def parse_manifest_payload(manifest: dict):
    """解析 measurelog-archive-v1 JSON 結構"""
    batch = manifest.get("batch", {})
    meta = batch.get("meta", {})
    fields = manifest.get("fields", [])
    field_label_map = {}
    for f in fields:
        lbl = f.get("label", f.get("id", "欄位"))
        unit = f.get("unit", "")
        field_label_map[f.get("id")] = f"{lbl} ({unit})" if unit else lbl

    summary = manifest.get("summary", {})
    records_out = []
    for rec in manifest.get("records", []):
        raw_vals = rec.get("values", {})
        labeled = {}
        for fid, val in raw_vals.items():
            labeled[field_label_map.get(fid, fid)] = val
        records_out.append({
            "seq": rec.get("seq", 0),
            "seq_label": rec.get("seqLabel", f"#{int(rec.get('seq', 0)):03d}"),
            "timestamp": rec.get("timestamp", ""),
            "overall": (rec.get("overall") or "").upper(),
            "fail_reasons": "; ".join(rec.get("failReasons", [])),
            "values_labeled": labeled,
            "photos": "; ".join(Path(p).name for p in rec.get("photos", [])),
        })

    info = {
        "exported_at": manifest.get("exportedLocalTime") or manifest.get("exportedAt", ""),
        "project": meta.get("project") or "未分類專案",
        "batch_no": meta.get("batchNo") or "BATCH",
        "stage": meta.get("stage") or "一般量測",
        "operator": meta.get("operator", ""),
        "instrument": meta.get("instrument", ""),
        "preset_name": batch.get("presetName", ""),
        "total_records": summary.get("totalRecords", len(records_out)),
        "pass_records": summary.get("passRecords", 0),
        "fail_records": summary.get("failRecords", 0),
        "pass_rate": summary.get("overallPassRate"),
        "photo_count": len(manifest.get("files", {}).get("photos", [])),
    }
    return info, records_out


def parse_csv_fallback(csv_path: Path):
    """解析單獨丟入收件匣的 CSV 檔案"""
    text = csv_path.read_text(encoding="utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    rows = list(reader)

    # 從檔名拆解預設資訊：YYYYMMDD_HHmm_專案_批號_階段.csv
    parts = csv_path.stem.split("_")
    fn_project = parts[2] if len(parts) >= 3 else "未分類專案"
    fn_batch = parts[3] if len(parts) >= 4 else csv_path.stem
    fn_stage = "_".join(parts[4:]) if len(parts) >= 5 else "CSV匯入"

    first = rows[0] if rows else {}
    project = first.get("專案名稱") or fn_project
    batch_no = first.get("批號/工單") or fn_batch
    stage = first.get("測試階段") or fn_stage
    operator = first.get("量測人員") or ""
    instrument = first.get("量測儀器") or ""

    meta_cols = {"專案名稱", "批號/工單", "測試階段", "量測人員", "量測儀器", "編號", "記錄時間", "綜合判定", "超規說明", "附件照片"}
    records_out = []
    pass_cnt = 0
    fail_cnt = 0

    for idx, row in enumerate(rows, start=1):
        ov = (row.get("綜合判定") or "").strip().upper()
        if ov == "PASS":
            pass_cnt += 1
        elif ov == "FAIL":
            fail_cnt += 1
        labeled = {k: v for k, v in row.items() if k not in meta_cols and k is not None}
        records_out.append({
            "seq": idx,
            "seq_label": row.get("編號") or f"#{idx:03d}",
            "timestamp": row.get("記錄時間") or "",
            "overall": ov,
            "fail_reasons": row.get("超規說明") or "",
            "values_labeled": labeled,
            "photos": row.get("附件照片") or "",
        })

    judged = pass_cnt + fail_cnt
    info = {
        "exported_at": datetime.fromtimestamp(csv_path.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
        "project": project,
        "batch_no": batch_no,
        "stage": stage,
        "operator": operator,
        "instrument": instrument,
        "preset_name": "CSV 匯入",
        "total_records": len(records_out),
        "pass_records": pass_cnt,
        "fail_records": fail_cnt,
        "pass_rate": round((pass_cnt / judged) * 100.0, 2) if judged > 0 else None,
        "photo_count": 0,
    }
    return info, records_out


def resolve_target_dir(archive_root: Path, pattern: str, info: dict) -> Path:
    now = datetime.now()
    dt = now
    exp = info.get("exported_at", "")
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})", exp)
    if m:
        try:
            dt = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            pass

    ctx = {
        "year": dt.strftime("%Y"),
        "year_month": dt.strftime("%Y-%m"),
        "date": dt.strftime("%Y%m%d"),
        "project": sanitize_segment(info.get("project"), "未分類專案"),
        "batch_no": sanitize_segment(info.get("batch_no"), "BATCH"),
        "stage": sanitize_segment(info.get("stage"), "一般量測"),
        "operator": sanitize_segment(info.get("operator"), "未填寫"),
    }
    rel = pattern.format(**ctx)
    parts = [sanitize_segment(p, "未分類") for p in re.split(r"[/\\]+", rel) if p]
    return archive_root.joinpath(*parts)


def archive_single_file(file_path: Path, cfg: dict, db: ArchiveDatabase) -> bool:
    ext = file_path.suffix.lower()
    if ext not in {".zip", ".csv", ".json"}:
        return False

    fhash = sha256_file(file_path)
    if db.is_processed(fhash):
        logging.info("跳過已歸檔過的重複檔案：%s", file_path.name)
        handle_post_inbox(file_path, cfg, is_error=False)
        return False

    archive_root = Path(cfg["archive_root"]).expanduser().resolve()
    pattern = cfg.get("folder_pattern", "{year}/{year_month}/{project}/{batch_no}_{stage}")

    if ext == ".zip":
        with zipfile.ZipFile(file_path, "r") as zf:
            names = zf.namelist()
            if "manifest.meta.json" not in names:
                raise ValueError("ZIP 檔內缺少 manifest.meta.json（非 MeasureLog Pro 標準歸檔包）")
            root_manifest = json.loads(zf.read("manifest.meta.json").decode("utf-8"))

            if root_manifest.get("schema") == "measurelog-multibatch-archive-v1":
                sub_batches = root_manifest.get("batches", [])
                if not sub_batches:
                    raise ValueError("多批次歸檔包內沒有任何批次資料")
                total_rec_all = 0
                total_photo_all = 0
                for idx, sb in enumerate(sub_batches, start=1):
                    sub_dir = str(sb.get("subDir", "")).strip("/\\")
                    mpath = sb.get("manifestPath") or f"{sub_dir}/manifest.meta.json"
                    if mpath not in names:
                        logging.warning("略過缺少 manifest 的子批次：%s", sub_dir)
                        continue
                    sub_manifest = json.loads(zf.read(mpath).decode("utf-8"))
                    info, records = parse_manifest_payload(sub_manifest)
                    dest_dir = resolve_target_dir(archive_root, pattern, info)
                    dest_dir.mkdir(parents=True, exist_ok=True)

                    prefix = sub_dir + "/"
                    extracted_photos = 0
                    for member in zf.infolist():
                        if member.is_dir() or not member.filename.startswith(prefix):
                            continue
                        rel_str = member.filename[len(prefix):]
                        clean_rel = Path(*[p for p in Path(rel_str).parts if p not in ("", ".", "..")])
                        if not clean_rel.parts:
                            continue
                        out_file = dest_dir / clean_rel
                        out_file.parent.mkdir(parents=True, exist_ok=True)
                        out_file.write_bytes(zf.read(member.filename))
                        if clean_rel.parts[0].lower() == "photos":
                            extracted_photos += 1

                    info["photo_count"] = max(info.get("photo_count", 0), extracted_photos)
                    # 第一筆子批次綁定外層 file_hash 作為整個 ZIP 的防重複鍵，其餘子批次加上索引後綴
                    info["file_hash"] = fhash if idx == 1 else f"{fhash}::{idx}"
                    info["source_filename"] = f"{file_path.name} [{sub_dir}]"
                    info["archived_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                    info["archive_dir"] = str(dest_dir)
                    db.insert_batch(info, records)
                    total_rec_all += info["total_records"]
                    total_photo_all += info["photo_count"]
                    logging.info("  ↳ 子批次 %d/%d 已歸檔至：%s（%d 筆）", idx, len(sub_batches), dest_dir, info["total_records"])

                excel_out = db.rebuild_master_excel(archive_root / cfg.get("master_excel_name", "總表_量測歸檔資料庫.xlsx"))
                handle_post_inbox(file_path, cfg, is_error=False)
                logging.info(
                    "✓ 多批次歸檔完成：%s（共 %d 批、%d 筆紀錄、%d 張照片；總表已更新：%s）",
                    file_path.name,
                    len(sub_batches),
                    total_rec_all,
                    total_photo_all,
                    excel_out.name,
                )
                return True

            info, records = parse_manifest_payload(root_manifest)
            dest_dir = resolve_target_dir(archive_root, pattern, info)
            dest_dir.mkdir(parents=True, exist_ok=True)

            # 安全解壓所有檔案（防路徑穿越）
            extracted_photos = 0
            for member in zf.infolist():
                if member.is_dir():
                    continue
                clean_rel = Path(*[p for p in Path(member.filename).parts if p not in ("", ".", "..")])
                out_file = dest_dir / clean_rel
                out_file.parent.mkdir(parents=True, exist_ok=True)
                out_file.write_bytes(zf.read(member.filename))
                if clean_rel.parts and clean_rel.parts[0].lower() == "photos":
                    extracted_photos += 1
            info["photo_count"] = max(info.get("photo_count", 0), extracted_photos)

    elif ext == ".json":
        manifest = json.loads(file_path.read_text(encoding="utf-8"))
        if manifest.get("schema") != "measurelog-archive-v1":
            raise ValueError("JSON 檔案非 measurelog-archive-v1 歸檔格式")
        info, records = parse_manifest_payload(manifest)
        dest_dir = resolve_target_dir(archive_root, pattern, info)
        dest_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(file_path, dest_dir / file_path.name)

    else:  # .csv
        info, records = parse_csv_fallback(file_path)
        dest_dir = resolve_target_dir(archive_root, pattern, info)
        dest_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(file_path, dest_dir / file_path.name)

    info["file_hash"] = fhash
    info["source_filename"] = file_path.name
    info["archived_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    info["archive_dir"] = str(dest_dir)

    db.insert_batch(info, records)
    excel_out = db.rebuild_master_excel(archive_root / cfg.get("master_excel_name", "總表_量測歸檔資料庫.xlsx"))
    handle_post_inbox(file_path, cfg, is_error=False)

    logging.info(
        "✓ 歸檔完成：%s -> %s（%d 筆紀錄、%d 張照片；總表已更新：%s）",
        file_path.name,
        dest_dir,
        info["total_records"],
        info["photo_count"],
        excel_out.name,
    )
    return True


def handle_post_inbox(file_path: Path, cfg: dict, is_error: bool = False, err_msg: str = ""):
    inbox_dir = Path(cfg["inbox_dir"]).expanduser().resolve()
    if is_error:
        err_dir = inbox_dir / "_待人工確認"
        err_dir.mkdir(parents=True, exist_ok=True)
        dest = err_dir / file_path.name
        shutil.move(str(file_path), str(dest))
        (err_dir / f"{file_path.stem}_錯誤原因.txt").write_text(
            f"處理時間：{datetime.now().isoformat()}\n檔案：{file_path.name}\n錯誤：{err_msg}\n",
            encoding="utf-8",
        )
        return

    action = cfg.get("after_archive_action", "move_to_processed")
    if action == "delete":
        file_path.unlink(missing_ok=True)
    elif action == "move_to_processed":
        done_dir = inbox_dir / "_已歸檔備份"
        done_dir.mkdir(parents=True, exist_ok=True)
        dest = done_dir / file_path.name
        if dest.exists():
            dest = done_dir / f"{file_path.stem}_{datetime.now().strftime('%H%M%S')}{file_path.suffix}"
        shutil.move(str(file_path), str(dest))


def scan_inbox_once(cfg: dict, db: ArchiveDatabase) -> int:
    inbox_dir = Path(cfg["inbox_dir"]).expanduser().resolve()
    inbox_dir.mkdir(parents=True, exist_ok=True)
    wait_sec = float(cfg.get("stability_wait_seconds", 2))
    processed = 0

    for item in sorted(inbox_dir.iterdir()):
        if not item.is_file():
            continue
        if item.name.startswith(".") or item.name.startswith("~") or item.suffix.lower() in {".tmp", ".part", ".crdownload"}:
            continue
        if item.suffix.lower() not in {".zip", ".csv", ".json"}:
            continue
        if not wait_file_stable(item, wait_sec):
            logging.info("等待同步完成：%s", item.name)
            continue

        try:
            if archive_single_file(item, cfg, db):
                processed += 1
        except Exception as exc:
            logging.error("✗ 歸檔失敗：%s（%s）", item.name, exc)
            try:
                handle_post_inbox(item, cfg, is_error=True, err_msg=str(exc))
            except Exception as move_exc:
                logging.error("搬移異常檔案失敗：%s", move_exc)
    return processed


def load_config(config_path: Path) -> dict:
    cfg = json.loads(config_path.read_text(encoding="utf-8-sig"))
    # 將相對路徑解析為相對於 config.json 所在目錄
    cfg_dir = config_path.resolve().parent
    for key in ("inbox_dir", "archive_root"):
        p = Path(cfg[key]).expanduser()
        if not p.is_absolute():
            cfg[key] = str((cfg_dir / p).resolve())
    return cfg


def setup_logging(archive_root: Path):
    log_dir = archive_root / "_歸檔紀錄Logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / f"archiver_{datetime.now().strftime('%Y%m%d')}.log"
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        handlers=[
            logging.StreamHandler(sys.stdout),
            logging.FileHandler(log_file, encoding="utf-8"),
        ],
    )


def main():
    parser = argparse.ArgumentParser(description="MeasureLog Pro 電腦端自動歸檔引擎（方案 A）")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="設定檔 config.json 路徑")
    parser.add_argument("--once", action="store_true", help="只掃描歸檔一次後結束")
    parser.add_argument("--rebuild-excel", action="store_true", help="依現有資料庫重新產生總表 Excel")
    args = parser.parse_args()

    cfg = load_config(args.config)
    archive_root = Path(cfg["archive_root"])
    archive_root.mkdir(parents=True, exist_ok=True)
    setup_logging(archive_root)

    db = ArchiveDatabase(archive_root / "archive_history.db")

    if args.rebuild_excel:
        out = db.rebuild_master_excel(archive_root / cfg.get("master_excel_name", "總表_量測歸檔資料庫.xlsx"))
        logging.info("已重新產生總表 Excel：%s", out)
        return

    logging.info("====================================================")
    logging.info("MeasureLog Pro 電腦端自動歸檔系統啟動")
    logging.info("監控收件匣：%s", cfg["inbox_dir"])
    logging.info("目標歸檔庫：%s", cfg["archive_root"])
    logging.info("====================================================")

    if args.once:
        n = scan_inbox_once(cfg, db)
        logging.info("單次掃描結束，本次共歸檔 %d 筆批次。", n)
        return

    interval = max(2, int(cfg.get("poll_interval_seconds", 5)))
    try:
        while True:
            scan_inbox_once(cfg, db)
            time.sleep(interval)
    except KeyboardInterrupt:
        logging.info("使用者已停止自動歸檔監控。")


if __name__ == "__main__":
    main()
