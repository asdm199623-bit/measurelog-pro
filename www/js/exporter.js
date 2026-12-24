/**
 * 報表與歸檔包匯出引擎
 * 支援：標準化電腦自動歸檔包 (.zip)、多工作表 Excel (.xlsx)、UTF-8 BOM CSV、TXT、JSON 及手機原生分享
 */

import {
  formatDateTime,
  formatFileTimestamp,
  formatSeq,
  formatNum,
  evaluateRecord,
  computeBatchSummary,
  buildArchiveBaseName,
  getSampleLabel,
  sanitizeFilename,
  parseOptionalNumber
} from './qc.js';
import { createZipBlob } from './zip.js';
import { buildWorkbookBlob } from './xlsx.js';

/**
 * 整理每筆紀錄的照片自動命名清單：{ batchNo }_{ sampleLabel }_{ SEQ001 }_{ idx }.jpg
 */
export function buildPhotoArchiveMap(batch, records, photos) {
  const byRecord = new Map();
  const archiveItems = [];
  const batchPrefix = sanitizeFilename(batch?.meta?.batchNo, 'BATCH');
  const recMap = new Map(records.map((r) => [r.id, r]));

  // 按紀錄 seq 排序，確保檔名編號穩定
  const sortedPhotos = [...photos].sort((a, b) => {
    const ra = recMap.get(a.recordId);
    const rb = recMap.get(b.recordId);
    const seqDiff = (ra?.seq || 0) - (rb?.seq || 0);
    if (seqDiff !== 0) return seqDiff;
    return (a.createdAt || '').localeCompare(b.createdAt || '');
  });

  for (const photo of sortedPhotos) {
    const rec = recMap.get(photo.recordId);
    if (!rec) continue;
    const list = byRecord.get(rec.id) || [];
    const idx = list.length + 1;
    const sample = getSampleLabel(rec, batch.fields);
    const seqStr = String(rec.seq).padStart(3, '0');
    const archiveFilename = `${batchPrefix}_${sample}_S${seqStr}_${idx}.jpg`;
    const entry = { photo, archiveFilename, zipPath: `photos/${archiveFilename}` };
    list.push(entry);
    byRecord.set(rec.id, list);
    archiveItems.push(entry);
  }

  return { byRecord, archiveItems };
}

/**
 * 產生純文字報表（適合 LINE / 郵件 / 剪貼簿）
 */
export function generatePlainText(batch, records, photos = []) {
  const chronological = [...records].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const summary = computeBatchSummary(chronological, batch.fields);
  const { byRecord } = buildPhotoArchiveMap(batch, chronological, photos);

  const lines = [];
  lines.push('【量測數值紀錄報表 - MeasureLog Pro】');
  lines.push(`專案名稱：${batch.meta?.project || '-'}`);
  lines.push(`批號/工單：${batch.meta?.batchNo || '-'}`);
  lines.push(`測試階段：${batch.meta?.stage || '-'}`);
  if (batch.meta?.operator) lines.push(`量測人員：${batch.meta.operator}`);
  if (batch.meta?.instrument) lines.push(`量測儀器：${batch.meta.instrument}`);
  lines.push(`匯出時間：${formatDateTime()}`);
  lines.push(`總計筆數：${chronological.length} 筆` + (
    summary.overallPassRate !== null
      ? `（PASS ${summary.passRecords} / FAIL ${summary.failRecords}，良率 ${summary.overallPassRate.toFixed(1)}%）`
      : ''
  ));

  if (summary.fieldStats.some((s) => s.count > 0)) {
    lines.push('----------------------------------------');
    lines.push('【數值統計摘要】');
    for (const st of summary.fieldStats) {
      if (st.count === 0) continue;
      const unit = st.field.unit ? ` ${st.field.unit}` : '';
      const rateStr = st.passRate !== null ? `｜良率 ${st.passRate.toFixed(1)}%` : '';
      lines.push(`• ${st.field.label}${unit ? ` (${st.field.unit})` : ''}：平均 ${formatNum(st.mean)} / SD ${formatNum(st.sd)} / 最小 ${formatNum(st.min)} / 最大 ${formatNum(st.max)} / 極差 ${formatNum(st.range)}${rateStr}`);
    }
  }

  lines.push('========================================');
  chronological.forEach((rec) => {
    const ev = evaluateRecord(rec, batch.fields);
    const badge = ev.overall === 'pass' ? ' [PASS]' : ev.overall === 'fail' ? ' [FAIL]' : '';
    lines.push(`${formatSeq(rec.seq)}${badge} | ${rec.timestamp}`);
    batch.fields.forEach((field) => {
      const val = rec.values?.[field.id];
      const unit = field.unit ? ` ${field.unit}` : '';
      const fRes = ev.fieldResults[field.id];
      const flag = fRes?.status === 'fail' ? ` ← NG (${fRes.reason})` : '';
      lines.push(`  • ${field.label}：${val !== undefined && val !== '' ? val + unit : '-'}${flag}`);
    });
    const pList = byRecord.get(rec.id) || [];
    if (pList.length > 0) {
      lines.push(`  • 附件照片：${pList.map((p) => p.archiveFilename).join(', ')}`);
    }
    lines.push('----------------------------------------');
  });

  return lines.join('\n');
}

/**
 * 產生含 UTF-8 BOM 與批次 Metadata 欄位的 CSV（Excel 開啟不亂碼、可直接給電腦腳本解析）
 */
export function generateCsvContent(batch, records, photos = []) {
  const chronological = [...records].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const { byRecord } = buildPhotoArchiveMap(batch, chronological, photos);

  const escapeCsv = (val) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const fieldHeaders = batch.fields.map((f) => (f.unit ? `${f.label} (${f.unit})` : f.label));
  const headers = [
    '專案名稱',
    '批號/工單',
    '測試階段',
    '量測人員',
    '量測儀器',
    '編號',
    '記錄時間',
    ...fieldHeaders,
    '綜合判定',
    '超規說明',
    '附件照片'
  ];

  const rows = [headers.map(escapeCsv).join(',')];

  chronological.forEach((rec) => {
    const ev = evaluateRecord(rec, batch.fields);
    const overallLabel = ev.overall === 'pass' ? 'PASS' : ev.overall === 'fail' ? 'FAIL' : '';
    const failReasons = batch.fields
      .map((f) => (ev.fieldResults[f.id]?.status === 'fail' ? `${f.label}:${ev.fieldResults[f.id].reason}` : null))
      .filter(Boolean)
      .join('; ');
    const photoNames = (byRecord.get(rec.id) || []).map((p) => p.archiveFilename).join('; ');

    const row = [
      batch.meta?.project || '',
      batch.meta?.batchNo || '',
      batch.meta?.stage || '',
      batch.meta?.operator || '',
      batch.meta?.instrument || '',
      formatSeq(rec.seq),
      rec.timestamp,
      ...batch.fields.map((f) => rec.values?.[f.id] ?? ''),
      overallLabel,
      failReasons,
      photoNames
    ];
    rows.push(row.map(escapeCsv).join(','));
  });

  return '\uFEFF' + rows.join('\r\n');
}

/**
 * 產生多工作表 Excel (.xlsx) Blob
 */
export function generateXlsxBlob(batch, records, photos = []) {
  const chronological = [...records].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const summary = computeBatchSummary(chronological, batch.fields);
  const { byRecord } = buildPhotoArchiveMap(batch, chronological, photos);

  // Sheet 1: 量測摘要與統計
  const summaryRows = [
    [{ v: '批次基本資訊 (Metadata)', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }],
    [{ v: '專案名稱', s: 6 }, { v: batch.meta?.project || '-' }, { v: '批號 / 工單', s: 6 }, { v: batch.meta?.batchNo || '-' }],
    [{ v: '測試階段', s: 6 }, { v: batch.meta?.stage || '-' }, { v: '使用範本', s: 6 }, { v: batch.presetName || '自訂' }],
    [{ v: '量測人員', s: 6 }, { v: batch.meta?.operator || '-' }, { v: '量測儀器', s: 6 }, { v: batch.meta?.instrument || '-' }],
    [{ v: '建立時間', s: 6 }, { v: formatDateTime(new Date(batch.createdAt)) }, { v: '匯出時間', s: 6 }, { v: formatDateTime() }],
    [
      { v: '總筆數', s: 6 },
      { v: summary.totalRecords, t: 'n', s: 3 },
      { v: '整體良率', s: 6 },
      summary.overallPassRate !== null
        ? { v: `${summary.overallPassRate.toFixed(1)}% (PASS ${summary.passRecords} / FAIL ${summary.failRecords})`, s: summary.failRecords > 0 ? 5 : 4 }
        : { v: '未設定公差上下限', s: 0 }
    ],
    [],
    [{ v: '數值欄位品管統計', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }],
    ['欄位名稱', '單位', '下限 LSL', '上限 USL', '有效筆數', '平均值', '標準差 SD', '最小值', '最大值', '極差 Range', '合格 / 超規', '良率 %']
      .map((h) => ({ v: h, s: 1 }))
  ];

  summary.fieldStats.forEach((st) => {
    summaryRows.push([
      { v: st.field.label, s: 0 },
      { v: st.field.unit || '-', s: 6 },
      st.lsl !== null ? { v: st.lsl, t: 'n', s: 3 } : { v: '-', s: 6 },
      st.usl !== null ? { v: st.usl, t: 'n', s: 3 } : { v: '-', s: 6 },
      { v: st.count, t: 'n', s: 3 },
      st.mean !== null ? { v: Number(st.mean.toFixed(4)), t: 'n', s: 3 } : { v: '-', s: 6 },
      st.sd !== null ? { v: Number(st.sd.toFixed(4)), t: 'n', s: 3 } : { v: '-', s: 6 },
      st.min !== null ? { v: st.min, t: 'n', s: 3 } : { v: '-', s: 6 },
      st.max !== null ? { v: st.max, t: 'n', s: 3 } : { v: '-', s: 6 },
      st.range !== null ? { v: Number(st.range.toFixed(4)), t: 'n', s: 3 } : { v: '-', s: 6 },
      st.hasSpec ? { v: `${st.passCount} / ${st.failCount}`, s: 6 } : { v: '-', s: 6 },
      st.passRate !== null
        ? { v: Number(st.passRate.toFixed(1)), t: 'n', s: st.failCount > 0 ? 5 : 4 }
        : { v: '-', s: 6 }
    ]);
  });

  // Sheet 2: 量測明細
  const detailHeaders = [
    '編號',
    '記錄時間',
    ...batch.fields.map((f) => (f.unit ? `${f.label} (${f.unit})` : f.label)),
    '綜合判定',
    '超規說明',
    '附件照片'
  ].map((h) => ({ v: h, s: 1 }));

  const detailRows = [detailHeaders];
  chronological.forEach((rec) => {
    const ev = evaluateRecord(rec, batch.fields);
    const failReasons = batch.fields
      .map((f) => (ev.fieldResults[f.id]?.status === 'fail' ? `${f.label}: ${ev.fieldResults[f.id].reason}` : null))
      .filter(Boolean)
      .join('; ');
    const photoNames = (byRecord.get(rec.id) || []).map((p) => p.archiveFilename).join('; ');

    const row = [
      { v: formatSeq(rec.seq), s: 6 },
      { v: rec.timestamp, s: 0 }
    ];

    batch.fields.forEach((f) => {
      const raw = rec.values?.[f.id] ?? '';
      if (f.type === 'decimal') {
        const num = parseOptionalNumber(raw);
        const st = ev.fieldResults[f.id]?.status;
        const styleIdx = st === 'fail' ? 5 : st === 'pass' ? 4 : 3;
        if (num !== null) {
          row.push({ v: num, t: 'n', s: styleIdx });
        } else {
          row.push({ v: raw, s: 0 });
        }
      } else {
        row.push({ v: raw, s: 0 });
      }
    });

    row.push(
      ev.overall === 'pass'
        ? { v: 'PASS', s: 4 }
        : ev.overall === 'fail'
          ? { v: 'FAIL', s: 5 }
          : { v: '-', s: 6 }
    );
    row.push({ v: failReasons, s: failReasons ? 5 : 0 });
    row.push({ v: photoNames, s: 0 });
    detailRows.push(row);
  });

  // Sheet 3: 欄位與公差規格
  const specRows = [
    ['欄位 ID', '欄位名稱', '輸入類型', '單位', '下限 LSL', '上限 USL', '鎖定不清空', '自動遞增', '支援掃碼']
      .map((h) => ({ v: h, s: 1 }))
  ];
  batch.fields.forEach((f) => {
    specRows.push([
      { v: f.id, s: 0 },
      { v: f.label, s: 0 },
      { v: f.type === 'decimal' ? '數值' : '文字', s: 6 },
      { v: f.unit || '-', s: 6 },
      { v: f.lsl !== '' ? f.lsl : '-', s: 3 },
      { v: f.usl !== '' ? f.usl : '-', s: 3 },
      { v: f.sticky ? '是' : '否', s: 6 },
      { v: f.autoInc ? '是' : '否', s: 6 },
      { v: f.scanEnabled ? '是' : '否', s: 6 }
    ]);
  });

  return buildWorkbookBlob([
    { name: '量測摘要與統計', rows: summaryRows, freezeRow: 0 },
    { name: '量測明細', rows: detailRows, freezeRow: 1 },
    { name: '欄位與公差規格', rows: specRows, freezeRow: 1 }
  ]);
}

/**
 * 產生標準化結構 JSON（供電腦端自動歸檔腳本零誤差解析）
 */
export function buildArchiveManifestObject(batch, records, photos = [], exportedAt = new Date()) {
  const chronological = [...records].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const summary = computeBatchSummary(chronological, batch.fields);
  const { byRecord, archiveItems } = buildPhotoArchiveMap(batch, chronological, photos);
  const baseName = buildArchiveBaseName(batch, exportedAt);

  return {
    schema: 'measurelog-archive-v1',
    appVersion: '2.0.0',
    exportedAt: exportedAt.toISOString(),
    exportedLocalTime: formatDateTime(exportedAt),
    archiveBaseName: baseName,
    batch: {
      id: batch.id,
      createdAt: batch.createdAt,
      presetName: batch.presetName || '自訂',
      meta: {
        project: batch.meta?.project || '未分類專案',
        batchNo: batch.meta?.batchNo || 'BATCH',
        stage: batch.meta?.stage || '一般量測',
        operator: batch.meta?.operator || '',
        instrument: batch.meta?.instrument || '',
        notes: batch.meta?.notes || ''
      }
    },
    fields: batch.fields,
    summary: {
      totalRecords: summary.totalRecords,
      passRecords: summary.passRecords,
      failRecords: summary.failRecords,
      uncheckedRecords: summary.uncheckedRecords,
      overallPassRate: summary.overallPassRate !== null ? Number(summary.overallPassRate.toFixed(2)) : null,
      fieldStats: summary.fieldStats.map((s) => ({
        fieldId: s.field.id,
        label: s.field.label,
        unit: s.field.unit || '',
        lsl: s.lsl,
        usl: s.usl,
        count: s.count,
        mean: s.mean !== null ? Number(s.mean.toFixed(6)) : null,
        sd: s.sd !== null ? Number(s.sd.toFixed(6)) : null,
        min: s.min,
        max: s.max,
        range: s.range !== null ? Number(s.range.toFixed(6)) : null,
        passCount: s.passCount,
        failCount: s.failCount,
        passRate: s.passRate !== null ? Number(s.passRate.toFixed(2)) : null
      }))
    },
    records: chronological.map((rec) => {
      const ev = evaluateRecord(rec, batch.fields);
      const failReasons = batch.fields
        .map((f) => (ev.fieldResults[f.id]?.status === 'fail' ? `${f.label}: ${ev.fieldResults[f.id].reason}` : null))
        .filter(Boolean);
      return {
        id: rec.id,
        seq: rec.seq,
        seqLabel: formatSeq(rec.seq),
        timestamp: rec.timestamp,
        overall: ev.overall,
        failReasons,
        values: rec.values,
        photos: (byRecord.get(rec.id) || []).map((p) => p.zipPath)
      };
    }),
    files: {
      xlsx: `${baseName}.xlsx`,
      csv: `${baseName}.csv`,
      txt: `${baseName}.txt`,
      photos: archiveItems.map((p) => p.zipPath)
    }
  };
}

/**
 * 打包完整電腦自動歸檔包 (.zip)：包含 manifest.meta.json + .xlsx + .csv + .txt + photos/
 */
export async function generateArchiveZipBundle(batch, records, photos = []) {
  const now = new Date();
  const baseName = buildArchiveBaseName(batch, now);
  const manifestObj = buildArchiveManifestObject(batch, records, photos, now);
  const csvText = generateCsvContent(batch, records, photos);
  const txtText = generatePlainText(batch, records, photos);
  const xlsxBlob = generateXlsxBlob(batch, records, photos);
  const xlsxBuf = await xlsxBlob.arrayBuffer();
  const { archiveItems } = buildPhotoArchiveMap(batch, records, photos);

  const entries = [
    { name: 'manifest.meta.json', data: JSON.stringify(manifestObj, null, 2) },
    { name: `${baseName}.xlsx`, data: new Uint8Array(xlsxBuf) },
    { name: `${baseName}.csv`, data: csvText },
    { name: `${baseName}.txt`, data: txtText }
  ];

  for (const item of archiveItems) {
    if (item.photo?.blob) {
      const buf = await item.photo.blob.arrayBuffer();
      entries.push({ name: item.zipPath, data: new Uint8Array(buf) });
    }
  }

  const blob = createZipBlob(entries, 'application/zip');
  return {
    blob,
    filename: `${baseName}.zip`,
    baseName,
    photoCount: archiveItems.length,
    totalRecords: records.length,
    batchCount: 1
  };
}

/**
 * 多批次歸檔包 (.zip) 打包：
 * - 若只選 1 批：維持單批標準格式（向下完全相容）
 * - 若選 2 批以上：產生 measurelog-multibatch-archive-v1，內含根目錄總清單與各批次子資料夾
 * @param {Array<{ batch: object, records: Array, photos: Array }>} items
 */
export async function generateMultiBatchArchiveZipBundle(items) {
  const validItems = items.filter((it) => it && it.batch && (it.records?.length || 0) > 0);
  if (validItems.length === 0) {
    throw new Error('所選批次皆無量測紀錄');
  }
  if (validItems.length === 1) {
    const { batch, records, photos } = validItems[0];
    return generateArchiveZipBundle(batch, records, photos || []);
  }

  const now = new Date();
  const ts = formatFileTimestamp(now);
  const rootEntries = [];
  const batchIndexList = [];
  let totalRecords = 0;
  let totalPhotos = 0;

  for (let i = 0; i < validItems.length; i++) {
    const { batch, records, photos = [] } = validItems[i];
    const baseName = buildArchiveBaseName(batch, now);
    const subDir = `${String(i + 1).padStart(2, '0')}_${baseName}`;
    const manifestObj = buildArchiveManifestObject(batch, records, photos, now);
    const csvText = generateCsvContent(batch, records, photos);
    const txtText = generatePlainText(batch, records, photos);
    const xlsxBlob = generateXlsxBlob(batch, records, photos);
    const xlsxBuf = await xlsxBlob.arrayBuffer();
    const { archiveItems } = buildPhotoArchiveMap(batch, records, photos);

    rootEntries.push(
      { name: `${subDir}/manifest.meta.json`, data: JSON.stringify(manifestObj, null, 2) },
      { name: `${subDir}/${baseName}.xlsx`, data: new Uint8Array(xlsxBuf) },
      { name: `${subDir}/${baseName}.csv`, data: csvText },
      { name: `${subDir}/${baseName}.txt`, data: txtText }
    );

    for (const pItem of archiveItems) {
      if (pItem.photo?.blob) {
        const buf = await pItem.photo.blob.arrayBuffer();
        rootEntries.push({ name: `${subDir}/${pItem.zipPath}`, data: new Uint8Array(buf) });
      }
    }

    totalRecords += records.length;
    totalPhotos += archiveItems.length;
    batchIndexList.push({
      index: i + 1,
      subDir,
      manifestPath: `${subDir}/manifest.meta.json`,
      archiveBaseName: baseName,
      project: batch.meta?.project || '未分類專案',
      batchNo: batch.meta?.batchNo || 'BATCH',
      stage: batch.meta?.stage || '一般量測',
      totalRecords: records.length,
      photoCount: archiveItems.length
    });
  }

  const rootManifest = {
    schema: 'measurelog-multibatch-archive-v1',
    appVersion: '2.1.0',
    exportedAt: now.toISOString(),
    exportedLocalTime: formatDateTime(now),
    batchCount: validItems.length,
    totalRecords,
    totalPhotos,
    batches: batchIndexList
  };

  rootEntries.unshift({
    name: 'manifest.meta.json',
    data: JSON.stringify(rootManifest, null, 2)
  });

  const filename = `${ts}_多批次歸檔_共${validItems.length}批.zip`;
  const blob = createZipBlob(rootEntries, 'application/zip');
  return {
    blob,
    filename,
    baseName: `${ts}_多批次歸檔_共${validItems.length}批`,
    photoCount: totalPhotos,
    totalRecords,
    batchCount: validItems.length
  };
}

/**
 * 多批次合併 Excel (.xlsx) 產生器
 */
export function generateMultiBatchXlsxBlob(items) {
  const validItems = items.filter((it) => it && it.batch && (it.records?.length || 0) > 0);
  if (validItems.length === 1) {
    return generateXlsxBlob(validItems[0].batch, validItems[0].records, validItems[0].photos || []);
  }

  // 收集所有出現過的量測欄位標題（保序去重）
  const dynamicCols = [];
  const dynamicSet = new Set();
  for (const { batch } of validItems) {
    for (const f of batch.fields) {
      const colLabel = f.unit ? `${f.label} (${f.unit})` : f.label;
      if (!dynamicSet.has(colLabel)) {
        dynamicSet.add(colLabel);
        dynamicCols.push(colLabel);
      }
    }
  }

  // Sheet 1: 多批次總覽
  const overviewRows = [
    ['專案名稱', '批號/工單', '測試階段', '量測人員', '量測儀器', '使用範本', '總筆數', 'PASS', 'FAIL', '良率 %', '照片數']
      .map((h) => ({ v: h, s: 1 }))
  ];

  // Sheet 2 & 3: 合併量測明細 & NG異常彙總
  const detailHeaders = [
    '專案名稱', '批號/工單', '測試階段', '量測人員', '量測儀器',
    '編號', '記錄時間', ...dynamicCols, '綜合判定', '超規說明', '附件照片'
  ].map((h) => ({ v: h, s: 1 }));
  const detailRows = [detailHeaders];
  const ngRows = [detailHeaders];

  for (const { batch, records, photos = [] } of validItems) {
    const chronological = [...records].sort((a, b) => (a.seq || 0) - (b.seq || 0));
    const summary = computeBatchSummary(chronological, batch.fields);
    const { byRecord, archiveItems } = buildPhotoArchiveMap(batch, chronological, photos);

    overviewRows.push([
      { v: batch.meta?.project || '-', s: 0 },
      { v: batch.meta?.batchNo || '-', s: 0 },
      { v: batch.meta?.stage || '-', s: 6 },
      { v: batch.meta?.operator || '-', s: 0 },
      { v: batch.meta?.instrument || '-', s: 0 },
      { v: batch.presetName || '自訂', s: 0 },
      { v: summary.totalRecords, t: 'n', s: 3 },
      { v: summary.passRecords, t: 'n', s: summary.passRecords > 0 ? 4 : 6 },
      { v: summary.failRecords, t: 'n', s: summary.failRecords > 0 ? 5 : 6 },
      summary.overallPassRate !== null
        ? { v: Number(summary.overallPassRate.toFixed(1)), t: 'n', s: summary.failRecords > 0 ? 5 : 4 }
        : { v: '-', s: 6 },
      { v: archiveItems.length, t: 'n', s: 3 }
    ]);

    const fieldByCol = new Map();
    batch.fields.forEach((f) => {
      const colLabel = f.unit ? `${f.label} (${f.unit})` : f.label;
      fieldByCol.set(colLabel, f);
    });

    chronological.forEach((rec) => {
      const ev = evaluateRecord(rec, batch.fields);
      const failReasons = batch.fields
        .map((f) => (ev.fieldResults[f.id]?.status === 'fail' ? `${f.label}: ${ev.fieldResults[f.id].reason}` : null))
        .filter(Boolean)
        .join('; ');
      const photoNames = (byRecord.get(rec.id) || []).map((p) => p.archiveFilename).join('; ');

      const row = [
        { v: batch.meta?.project || '', s: 0 },
        { v: batch.meta?.batchNo || '', s: 0 },
        { v: batch.meta?.stage || '', s: 6 },
        { v: batch.meta?.operator || '', s: 0 },
        { v: batch.meta?.instrument || '', s: 0 },
        { v: formatSeq(rec.seq), s: 6 },
        { v: rec.timestamp, s: 0 }
      ];

      dynamicCols.forEach((colLabel) => {
        const f = fieldByCol.get(colLabel);
        if (!f) {
          row.push({ v: '', s: 0 });
          return;
        }
        const raw = rec.values?.[f.id] ?? '';
        if (f.type === 'decimal') {
          const num = parseOptionalNumber(raw);
          const st = ev.fieldResults[f.id]?.status;
          const styleIdx = st === 'fail' ? 5 : st === 'pass' ? 4 : 3;
          row.push(num !== null ? { v: num, t: 'n', s: styleIdx } : { v: raw, s: 0 });
        } else {
          row.push({ v: raw, s: 0 });
        }
      });

      row.push(
        ev.overall === 'pass' ? { v: 'PASS', s: 4 } : ev.overall === 'fail' ? { v: 'FAIL', s: 5 } : { v: '-', s: 6 },
        { v: failReasons, s: failReasons ? 5 : 0 },
        { v: photoNames, s: 0 }
      );
      detailRows.push(row);
      if (ev.overall === 'fail') ngRows.push(row);
    });
  }

  return buildWorkbookBlob([
    { name: '多批次總覽', rows: overviewRows, freezeRow: 1 },
    { name: '合併量測明細', rows: detailRows, freezeRow: 1 },
    { name: 'NG異常彙總', rows: ngRows, freezeRow: 1 }
  ]);
}

/**
 * 多批次合併 CSV (UTF-8 BOM)
 */
export function generateMultiBatchCsvContent(items) {
  const validItems = items.filter((it) => it && it.batch && (it.records?.length || 0) > 0);
  if (validItems.length === 1) {
    return generateCsvContent(validItems[0].batch, validItems[0].records, validItems[0].photos || []);
  }

  const escapeCsv = (val) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const dynamicCols = [];
  const dynamicSet = new Set();
  for (const { batch } of validItems) {
    for (const f of batch.fields) {
      const colLabel = f.unit ? `${f.label} (${f.unit})` : f.label;
      if (!dynamicSet.has(colLabel)) {
        dynamicSet.add(colLabel);
        dynamicCols.push(colLabel);
      }
    }
  }

  const headers = [
    '專案名稱', '批號/工單', '測試階段', '量測人員', '量測儀器',
    '編號', '記錄時間', ...dynamicCols, '綜合判定', '超規說明', '附件照片'
  ];
  const rows = [headers.map(escapeCsv).join(',')];

  for (const { batch, records, photos = [] } of validItems) {
    const chronological = [...records].sort((a, b) => (a.seq || 0) - (b.seq || 0));
    const { byRecord } = buildPhotoArchiveMap(batch, chronological, photos);
    const fieldByCol = new Map();
    batch.fields.forEach((f) => fieldByCol.set(f.unit ? `${f.label} (${f.unit})` : f.label, f));

    chronological.forEach((rec) => {
      const ev = evaluateRecord(rec, batch.fields);
      const overallLabel = ev.overall === 'pass' ? 'PASS' : ev.overall === 'fail' ? 'FAIL' : '';
      const failReasons = batch.fields
        .map((f) => (ev.fieldResults[f.id]?.status === 'fail' ? `${f.label}:${ev.fieldResults[f.id].reason}` : null))
        .filter(Boolean)
        .join('; ');
      const photoNames = (byRecord.get(rec.id) || []).map((p) => p.archiveFilename).join('; ');

      const row = [
        batch.meta?.project || '',
        batch.meta?.batchNo || '',
        batch.meta?.stage || '',
        batch.meta?.operator || '',
        batch.meta?.instrument || '',
        formatSeq(rec.seq),
        rec.timestamp,
        ...dynamicCols.map((col) => {
          const f = fieldByCol.get(col);
          return f ? (rec.values?.[f.id] ?? '') : '';
        }),
        overallLabel,
        failReasons,
        photoNames
      ];
      rows.push(row.map(escapeCsv).join(','));
    });
  }

  return '\uFEFF' + rows.join('\r\n');
}

/**
 * 多批次合併純文字報表
 */
export function generateMultiBatchPlainText(items) {
  const validItems = items.filter((it) => it && it.batch && (it.records?.length || 0) > 0);
  if (validItems.length === 1) {
    return generatePlainText(validItems[0].batch, validItems[0].records, validItems[0].photos || []);
  }
  return validItems
    .map(({ batch, records, photos = [] }, idx) =>
      `【第 ${idx + 1} / ${validItems.length} 批】\n` + generatePlainText(batch, records, photos)
    )
    .join('\n\n========================================\n\n');
}

/**
 * 觸發瀏覽器下載
 */
export function triggerDownloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * 嘗試呼叫手機原生分享（Google Drive / OneDrive / LINE / 郵件），不支援則自動降級為下載
 */
export async function shareFileOrDownload(blob, filename, title, text) {
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title, text, files: [file] });
        return { method: 'share' };
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { method: 'cancelled' };
      }
      console.warn('Web Share API fallback to download:', err);
    }
  }
  triggerDownloadBlob(blob, filename);
  return { method: 'download' };
}
