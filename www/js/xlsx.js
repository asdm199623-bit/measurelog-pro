/**
 * 純 JavaScript 多工作表 Excel (.xlsx) 產生器（Office Open XML）
 * 支援：多工作表、表頭樣式、凍結窗格、自動欄寬、數值型別、PASS 綠底 / FAIL 紅底醒目標示
 */

import { createZipBlob } from './zip.js';

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function colIndexToLetter(idx) {
  let s = '';
  let n = idx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * 樣式索引對照表（對應下方 styles.xml）：
 * 0: 一般文字（細灰框）
 * 1: 表頭（深藍底白粗字置中）
 * 2: 區塊標題（淺藍底深藍粗字）
 * 3: 數值置右（等寬/數字）
 * 4: PASS（淺綠底深綠粗字置中）
 * 5: FAIL（淺紅底深紅粗字置中）
 * 6: 置中標籤（微灰底）
 */
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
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
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="6" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

function displayWidth(val) {
  const s = String(val ?? '');
  let w = 0;
  for (const ch of s) {
    w += ch.charCodeAt(0) > 255 ? 2.1 : 1.1;
  }
  return w;
}

/**
 * 將單一工作表資料轉成 sheet XML
 * cell 可為原始值或 { v: value, s?: styleIdx, t?: 'n'|'s' }
 */
function buildWorksheetXml(rows, freezeRow = 0) {
  const colWidths = [];
  rows.forEach((row) => {
    row.forEach((cell, ci) => {
      const v = (cell && typeof cell === 'object' && 'v' in cell) ? cell.v : cell;
      const w = Math.min(44, Math.max(10, displayWidth(v) + 4));
      colWidths[ci] = Math.max(colWidths[ci] || 10, w);
    });
  });

  const colsXml = colWidths.length > 0
    ? `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w.toFixed(1)}" customWidth="1"/>`).join('')}</cols>`
    : '';

  const sheetViewsXml = freezeRow > 0
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${freezeRow}" topLeftCell="A${freezeRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  const rowsXml = rows.map((row, ri) => {
    const rNum = ri + 1;
    const isHeader = freezeRow > 0 && rNum === freezeRow;
    const htAttr = isHeader ? ' ht="24" customHeight="1"' : ' ht="20" customHeight="1"';
    const cellsXml = row.map((cell, ci) => {
      const ref = `${colIndexToLetter(ci)}${rNum}`;
      const isObj = cell !== null && typeof cell === 'object' && 'v' in cell;
      const val = isObj ? cell.v : cell;
      const style = isObj && cell.s !== undefined ? cell.s : 0;

      if (val === null || val === undefined || val === '') {
        return `<c r="${ref}" s="${style}"/>`;
      }

      const isNumber = (isObj && cell.t === 'n') || (typeof val === 'number' && isFinite(val));
      if (isNumber) {
        return `<c r="${ref}" s="${style}"><v>${val}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr" s="${style}"><is><t>${escapeXml(val)}</t></is></c>`;
    }).join('');
    return `<row r="${rNum}"${htAttr}>${cellsXml}</row>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${sheetViewsXml}
  <sheetFormatPr defaultRowHeight="20"/>
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

/**
 * 產生完整多工作表 .xlsx Blob
 * @param {Array<{ name: string, rows: Array<Array<any>>, freezeRow?: number }>} sheets
 * @returns {Blob}
 */
export function buildWorkbookBlob(sheets) {
  const safeSheets = sheets.map((sh, i) => ({
    name: String(sh.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, '_').slice(0, 31),
    rows: sh.rows || [],
    freezeRow: sh.freezeRow || 0
  }));

  const entries = [];

  const overrides = safeSheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('\n  ');

  entries.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${overrides}
</Types>`
  });

  entries.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  });

  const sheetsXml = safeSheets
    .map((sh, i) => `<sheet name="${escapeXml(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('\n    ');

  entries.push({
    name: 'xl/workbook.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheetsXml}
  </sheets>
</workbook>`
  });

  const wbRels = safeSheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join('\n  ');

  entries.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRels}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  });

  entries.push({
    name: 'xl/styles.xml',
    data: STYLES_XML
  });

  safeSheets.forEach((sh, i) => {
    entries.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: buildWorksheetXml(sh.rows, sh.freezeRow)
    });
  });

  return createZipBlob(
    entries,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
}
