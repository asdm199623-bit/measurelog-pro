/**
 * 品管公差判定 (LSL / USL)、統計分析 (Mean / SD / Range / Pass Rate)、編號自動遞增與檔名標準化
 */

export function formatDateTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatFileTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

export function formatSeq(num) {
  return '#' + String(num).padStart(3, '0');
}

export function formatNum(n, digits = 4) {
  if (n === null || n === undefined || !isFinite(n)) return '-';
  return Number(n.toFixed(digits)).toString();
}

export function parseOptionalNumber(val) {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  if (s === '') return null;
  const n = Number(s);
  return isFinite(n) ? n : null;
}

/**
 * 評估單一欄位數值是否符合 LSL / USL 規格
 * @returns {{ status: 'pass'|'fail'|'none', num: number|null, reason: string }}
 */
export function evaluateValue(rawVal, field) {
  if (!field || field.type !== 'decimal') {
    return { status: 'none', num: null, reason: '' };
  }
  const num = parseOptionalNumber(rawVal);
  if (num === null) {
    return { status: 'none', num: null, reason: '' };
  }
  const lsl = parseOptionalNumber(field.lsl);
  const usl = parseOptionalNumber(field.usl);
  if (lsl === null && usl === null) {
    return { status: 'none', num, reason: '' };
  }
  if (lsl !== null && num < lsl) {
    return { status: 'fail', num, reason: `低於下限 (${lsl})` };
  }
  if (usl !== null && num > usl) {
    return { status: 'fail', num, reason: `高於上限 (${usl})` };
  }
  return { status: 'pass', num, reason: '符合規格' };
}

/**
 * 評估整筆紀錄之綜合 PASS / FAIL 結果
 */
export function evaluateRecord(record, fields) {
  const fieldResults = {};
  let checkedCount = 0;
  let failCount = 0;

  for (const field of fields) {
    const res = evaluateValue(record.values?.[field.id], field);
    fieldResults[field.id] = res;
    if (res.status === 'pass' || res.status === 'fail') {
      checkedCount += 1;
      if (res.status === 'fail') failCount += 1;
    }
  }

  let overall = 'none';
  if (failCount > 0) overall = 'fail';
  else if (checkedCount > 0) overall = 'pass';

  return { overall, failCount, checkedCount, fieldResults };
}

/**
 * 計算單一數值欄位的完整統計（筆數、平均、樣本標準差 SD、最小、最大、極差 Range、良率）
 */
export function computeFieldStats(records, field) {
  const lsl = parseOptionalNumber(field.lsl);
  const usl = parseOptionalNumber(field.usl);
  const hasSpec = lsl !== null || usl !== null;

  const nums = [];
  let passCount = 0;
  let failCount = 0;

  // 依時間順序（舊到新）整理序列，供趨勢圖使用
  const chronological = [...records].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const series = [];

  for (const rec of chronological) {
    const evalRes = evaluateValue(rec.values?.[field.id], field);
    if (evalRes.num !== null) {
      nums.push(evalRes.num);
      if (evalRes.status === 'pass') passCount += 1;
      if (evalRes.status === 'fail') failCount += 1;
      series.push({
        seq: rec.seq,
        seqLabel: formatSeq(rec.seq),
        timestamp: rec.timestamp,
        value: evalRes.num,
        status: evalRes.status,
        sample: rec.values?.[chronological[0]?.values ? Object.keys(rec.values)[0] : ''] || ''
      });
    }
  }

  if (nums.length === 0) {
    return {
      field,
      count: 0,
      mean: null,
      sd: null,
      min: null,
      max: null,
      range: null,
      hasSpec,
      lsl,
      usl,
      passCount: 0,
      failCount: 0,
      passRate: null,
      series: []
    };
  }

  const sum = nums.reduce((a, b) => a + b, 0);
  const mean = sum / nums.length;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const range = max - min;

  // 樣本標準差 (n > 1 用 n-1；n === 1 為 0)
  let sd = 0;
  if (nums.length > 1) {
    const variance = nums.reduce((acc, x) => acc + (x - mean) ** 2, 0) / (nums.length - 1);
    sd = Math.sqrt(variance);
  }

  const checked = passCount + failCount;
  const passRate = checked > 0 ? (passCount / checked) * 100 : null;

  return {
    field,
    count: nums.length,
    mean,
    sd,
    min,
    max,
    range,
    hasSpec,
    lsl,
    usl,
    passCount,
    failCount,
    passRate,
    series
  };
}

/**
 * 計算整批摘要統計
 */
export function computeBatchSummary(records, fields) {
  let passRecords = 0;
  let failRecords = 0;
  let uncheckedRecords = 0;

  for (const rec of records) {
    const ev = evaluateRecord(rec, fields);
    if (ev.overall === 'pass') passRecords += 1;
    else if (ev.overall === 'fail') failRecords += 1;
    else uncheckedRecords += 1;
  }

  const judged = passRecords + failRecords;
  const overallPassRate = judged > 0 ? (passRecords / judged) * 100 : null;
  const decimalFields = fields.filter((f) => f.type === 'decimal');
  const fieldStats = decimalFields.map((f) => computeFieldStats(records, f));

  return {
    totalRecords: records.length,
    passRecords,
    failRecords,
    uncheckedRecords,
    overallPassRate,
    fieldStats
  };
}

/**
 * 智慧編號自動遞增（例如 CELL-001 -> CELL-002, A09 -> A10, 001 -> 002）
 */
export function incrementCode(str) {
  const s = String(str ?? '').trim();
  if (!s) return '';
  const match = s.match(/^(.*?)(\d+)([^\d]*)$/);
  if (!match) return s;
  const [, prefix, digits, suffix] = match;
  const nextNum = String(parseInt(digits, 10) + 1).padStart(digits.length, '0');
  return `${prefix}${nextNum}${suffix}`;
}

/**
 * 跨平台（Windows / macOS / Linux / Google Drive）安全檔名清洗
 */
export function sanitizeFilename(str, fallback = '未命名') {
  const cleaned = String(str ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '');
  return cleaned.slice(0, 60) || fallback;
}

/**
 * 產生標準化電腦自動歸檔檔名前綴：
 * YYYYMMDD_HHmm_專案名稱_批號_測試階段
 */
export function buildArchiveBaseName(batch, date = new Date()) {
  const ts = formatFileTimestamp(date);
  const project = sanitizeFilename(batch?.meta?.project, '未分類專案');
  const batchNo = sanitizeFilename(batch?.meta?.batchNo, 'BATCH');
  const stage = sanitizeFilename(batch?.meta?.stage, '');
  return stage ? `${ts}_${project}_${batchNo}_${stage}` : `${ts}_${project}_${batchNo}`;
}

/**
 * 取得一筆紀錄的主要樣品識別名稱（取第一個非空文字欄位，否則取流水號）
 */
export function getSampleLabel(record, fields) {
  const textField = fields.find((f) => f.type === 'text');
  const raw = textField ? record.values?.[textField.id] : '';
  return sanitizeFilename(raw, `SEQ${String(record.seq).padStart(3, '0')}`);
}
