/**
 * MeasureLog Pro v2.1 — 主應用程式控制器
 * 新增：頂部快速切換批次、多批次勾選匯出、5 頁籤獨立分頁、裝置偏好設定視窗（含音效/震動實測）與使用說明指南
 */

import {
  initializeDatabase,
  getAllBatches,
  saveBatch,
  deleteBatchCascade,
  getRecordsByBatch,
  saveRecord,
  deleteRecordCascade,
  clearBatchRecords,
  savePhoto,
  getPhotosByBatch,
  getPhotosByRecord,
  deletePhoto,
  getAllPresets,
  saveCustomPreset,
  deleteCustomPreset,
  loadSettings,
  saveSetting,
  exportFullBackupJson,
  importFullBackupJson
} from './db.js';

import { STAGE_SUGGESTIONS, createBatchFromPreset } from './presets.js';
import {
  formatDateTime,
  formatFileTimestamp,
  formatSeq,
  formatNum,
  evaluateValue,
  evaluateRecord,
  computeBatchSummary,
  incrementCode,
  buildArchiveBaseName,
  sanitizeFilename
} from './qc.js';

import {
  generateMultiBatchArchiveZipBundle,
  generateMultiBatchXlsxBlob,
  generateMultiBatchCsvContent,
  generateMultiBatchPlainText,
  triggerDownloadBlob,
  shareFileOrDownload
} from './exporter.js';

import { renderTrendChartSvg } from './charts.js';
import { BarcodeScannerController } from './scanner.js';
import {
  compressImageFile,
  isSpeechSupported,
  startVoiceInput,
  stopVoiceInput,
  isHapticSupported,
  unlockAudio,
  bindAutoAudioUnlock,
  playSound,
  triggerHaptic,
  playFeedback,
  isWakeLockSupported,
  setWakeLock
} from './media.js';

// ==================== 全域狀態 ====================
const state = {
  settings: {},
  batches: [],
  presets: [],
  activeBatch: null,
  records: [],
  photos: [], // 當前批次所有照片
  batchCounts: new Map(), // batchId -> { records: number, photos: number }
  selectedExportBatchIds: new Set(),
  activeTab: 'measure',
  searchQuery: '',
  recordFilter: 'all', // 'all' | 'pass' | 'fail' | 'photo'
  selectedChartFieldId: null,
  pendingPhotos: [],
  editModalPhotos: [],
  editRemovedPhotoIds: [],
  tempSettingsFields: [],
  deferredInstallPrompt: null,
  confirmCallback: null,
  scannerTargetInput: null,
  scannerCtrl: null,
  activeVoiceBtn: null,
  toastTimer: null,
  objectUrls: new Set()
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createTrackedUrl(blob) {
  const url = URL.createObjectURL(blob);
  state.objectUrls.add(url);
  return url;
}

function revokeRenderUrls() {
  state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
  state.objectUrls.clear();
}

function showToast(msg) {
  const el = $('toastEl');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  el.textContent = msg;
  el.classList.add('is-visible');
  state.toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2600);
}

// ==================== Modal 工具 ====================
function openModal(id) {
  $(id)?.classList.remove('hidden');
}
function closeModal(id) {
  $(id)?.classList.add('hidden');
}

function openConfirm(title, message, okLabel = '確定', onConfirm = null, okStyle = 'btn-danger') {
  $('confirmTitle').textContent = title;
  $('confirmMessage').textContent = message;
  const okBtn = $('confirmOkBtn');
  const cancelBtn = $('confirmCancelBtn');
  okBtn.textContent = okLabel;
  okBtn.className = `btn ${okStyle}`;
  okBtn.style.flex = '1';
  state.confirmCallback = typeof onConfirm === 'function' ? onConfirm : null;
  cancelBtn.classList.toggle('hidden', !state.confirmCallback);
  openModal('confirmModal');
}

// ==================== 主題與連線狀態 ====================
function applyTheme(themePref) {
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const resolved = themePref === 'dark' || (themePref === 'system' && prefersDark) ? 'dark' : 'light';
  document.documentElement.dataset.theme = resolved;
  $('themeToggleBtn')?.classList.toggle('is-active', resolved === 'dark');
  if ($('prefThemeSelect')) $('prefThemeSelect').value = themePref || 'system';
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', resolved === 'dark' ? '#0b1120' : '#1d4ed8');
}

function updateOnlineIndicator() {
  const online = navigator.onLine;
  const dot = $('offlineDot');
  const text = $('offlineStatusText');
  if (!dot || !text) return;
  dot.classList.toggle('is-offline', !online);
  text.textContent = online ? '離線就緒' : '純離線模式';
}

// ==================== 資料載入與同步 ====================
async function refreshBatchCounts() {
  const map = new Map();
  for (const b of state.batches) {
    const [recs, phs] = await Promise.all([getRecordsByBatch(b.id), getPhotosByBatch(b.id)]);
    map.set(b.id, { records: recs.length, photos: phs.length });
  }
  state.batchCounts = map;
}

async function reloadAllState() {
  state.settings = await loadSettings();
  state.batches = await getAllBatches();
  state.presets = await getAllPresets();

  let active = state.batches.find((b) => b.id === state.settings.activeBatchId);
  if (!active) {
    active = state.batches[0];
    if (active) await saveSetting('activeBatchId', active.id);
  }
  state.activeBatch = active;

  // 清除已不存在的匯出勾選，若尚未勾選則預設勾選目前批次
  const validIds = new Set(state.batches.map((b) => b.id));
  for (const id of Array.from(state.selectedExportBatchIds)) {
    if (!validIds.has(id)) state.selectedExportBatchIds.delete(id);
  }
  if (state.selectedExportBatchIds.size === 0 && active) {
    state.selectedExportBatchIds.add(active.id);
  }

  await refreshBatchCounts();
  await reloadActiveBatchData(false);
}

async function reloadActiveBatchData(alsoRefreshCounts = true) {
  if (!state.activeBatch) return;
  state.records = await getRecordsByBatch(state.activeBatch.id);
  state.photos = await getPhotosByBatch(state.activeBatch.id);
  if (alsoRefreshCounts) {
    state.batchCounts.set(state.activeBatch.id, {
      records: state.records.length,
      photos: state.photos.length
    });
  }
  renderAll();
}

// ==================== 頁籤切換（5 頁籤） ====================
function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('[data-tab-panel]').forEach((p) => {
    p.classList.toggle('hidden', p.dataset.tabPanel !== tabName);
  });
  document.querySelectorAll('[data-tab-btn]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.tabBtn === tabName);
  });
  if (tabName === 'records') renderStatsAndChart();
  if (tabName === 'batches') renderBatchesList();
  if (tabName === 'presets') renderPresetsList();
  if (tabName === 'export') renderExportSection();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ==================== 全畫面渲染 ====================
function renderAll() {
  revokeRenderUrls();
  renderHeaderAndSwitcher();
  renderMeasureForm();
  renderRecentPreview();
  renderRecordsList();
  renderStatsAndChart();
  renderBatchesList();
  renderPresetsList();
  renderExportSection();
}

function getStatusBadgeInfo(status) {
  if (status === 'archived') return { text: '已歸檔', cls: 'is-archived' };
  if (status === 'exported') return { text: '已匯出', cls: 'is-exported' };
  return { text: '進行中', cls: 'is-active' };
}

function renderHeaderAndSwitcher() {
  const b = state.activeBatch;
  const count = state.records.length;
  $('headerCountText').textContent = `${count} 筆`;
  $('nextSeqLabel').textContent = `下一筆 ${formatSeq(b?.nextSeq || 1)}`;

  const navBadge = $('navRecordBadge');
  if (count > 0) {
    navBadge.textContent = count > 99 ? '99+' : String(count);
    navBadge.classList.remove('hidden');
  } else {
    navBadge.classList.add('hidden');
  }

  // 頂部快速批次切換下拉選單
  const sel = $('headerBatchSelect');
  const optionsHtml = state.batches.map((item) => {
    const c = state.batchCounts.get(item.id)?.records ?? 0;
    const label = `${item.meta?.project || '未命名'} / ${item.meta?.batchNo || '-'}（${c}筆）`;
    return `<option value="${item.id}" ${item.id === b?.id ? 'selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
  sel.innerHTML = optionsHtml + `<option value="__NEW_BATCH__">＋ 新建批次...</option>`;

  if (!b) return;
  const st = getStatusBadgeInfo(b.status);
  const chip = $('headerBatchStatusChip');
  chip.textContent = st.text;
  chip.className = `status-chip ${st.cls}`;

  const parts = [];
  if (b.meta?.stage) parts.push(`階段：${b.meta.stage}`);
  if (b.presetName) parts.push(`範本：${b.presetName}`);
  if (b.meta?.operator) parts.push(`人員：${b.meta.operator}`);
  $('measureBatchMetaLine').textContent = parts.join(' ｜ ') || '點上方「資訊」可設定專案與階段';
}

// ==================== 頁籤 1：量測輸入表單 ====================
function renderMeasureForm(preserveValuesMap = null) {
  const container = $('dynamicFieldsContainer');
  const fields = state.activeBatch?.fields || [];

  const prevValues = preserveValuesMap || {};
  if (!preserveValuesMap) {
    container.querySelectorAll('.measure-input').forEach((inp) => {
      prevValues[inp.name] = inp.value;
    });
  }

  container.innerHTML = '';
  const speechOk = isSpeechSupported();

  fields.forEach((field, idx) => {
    const isDecimal = field.type === 'decimal';
    const isLast = idx === fields.length - 1;
    const isWide = !isDecimal && (field.label.includes('備註') || field.scanEnabled);

    const group = document.createElement('div');
    group.className = `field-group${isWide ? ' is-wide' : ''}`;

    const specText = (field.lsl !== '' || field.usl !== '')
      ? `${field.lsl !== '' ? field.lsl : '−∞'} ~ ${field.usl !== '' ? field.usl : '+∞'}`
      : '';

    const tags = [];
    if (field.sticky) tags.push('<span class="mini-tag">鎖定</span>');
    if (field.autoInc) tags.push('<span class="mini-tag">遞增</span>');

    group.innerHTML = `
      <div class="field-label-row">
        <label class="field-label" for="input_${field.id}">
          <span>${escapeHtml(field.label)}</span>
          ${field.unit ? `<span class="unit-tag">${escapeHtml(field.unit)}</span>` : ''}
        </label>
        <div class="field-tags">
          ${tags.join('')}
          ${specText ? `<span class="spec-hint">${escapeHtml(specText)}</span>` : ''}
        </div>
      </div>
      <div class="input-wrap">
        <input
          id="input_${field.id}"
          name="${field.id}"
          type="text"
          inputmode="${isDecimal ? 'decimal' : 'text'}"
          enterkeyhint="${isLast ? 'done' : 'next'}"
          placeholder="${isDecimal ? '輸入數值' : `輸入${escapeHtml(field.label)}`}"
          class="input-control measure-input ${isDecimal ? 'is-decimal' : ''}"
          value="${escapeHtml(prevValues[field.id] ?? '')}"
        />
        ${field.scanEnabled ? `
          <button type="button" class="field-tool-btn" data-scan-for="${field.id}" title="掃描條碼 / QR" aria-label="掃描條碼">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/></svg>
          </button>
        ` : ''}
        ${speechOk ? `
          <button type="button" class="field-tool-btn" data-voice-for="${field.id}" data-voice-decimal="${isDecimal ? '1' : '0'}" title="語音輸入" aria-label="語音輸入">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>
          </button>
        ` : ''}
      </div>
      ${specText ? `<div class="live-spec-msg" data-spec-msg="${field.id}"></div>` : ''}
    `;

    const inputEl = group.querySelector('.measure-input');
    const msgEl = group.querySelector(`[data-spec-msg="${field.id}"]`);

    const runLiveCheck = () => {
      if (!isDecimal) return;
      const ev = evaluateValue(inputEl.value, field);
      inputEl.classList.toggle('is-pass', ev.status === 'pass');
      inputEl.classList.toggle('is-fail', ev.status === 'fail');
      if (msgEl) {
        if (ev.status === 'pass') {
          msgEl.textContent = '✓ 符合公差規格 (PASS)';
          msgEl.className = 'live-spec-msg is-pass';
        } else if (ev.status === 'fail') {
          msgEl.textContent = `⚠ 超規 NG：${ev.reason}`;
          msgEl.className = 'live-spec-msg is-fail';
        } else {
          msgEl.textContent = '';
          msgEl.className = 'live-spec-msg';
        }
      }
    };

    inputEl.addEventListener('input', runLiveCheck);
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        const allInputs = container.querySelectorAll('.measure-input');
        if (idx < allInputs.length - 1) {
          e.preventDefault();
          allInputs[idx + 1].focus();
        }
      }
    });

    runLiveCheck();
    container.appendChild(group);
  });

  renderPendingPhotoThumbs();
}

function renderPendingPhotoThumbs() {
  const wrap = $('pendingPhotoThumbs');
  if (state.pendingPhotos.length === 0) {
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  wrap.innerHTML = state.pendingPhotos.map((p, idx) => `
    <div class="photo-thumb-item">
      <img src="${p.url}" alt="待存照片 ${idx + 1}">
      <button type="button" class="photo-thumb-del" data-remove-pending-photo="${p.id}" aria-label="移除照片">×</button>
    </div>
  `).join('');
}

async function handleAddPendingPhotos(fileList) {
  if (!fileList || fileList.length === 0) return;
  for (const file of Array.from(fileList)) {
    try {
      const blob = await compressImageFile(file);
      const url = URL.createObjectURL(blob);
      state.pendingPhotos.push({
        id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        blob,
        url
      });
    } catch (err) {
      console.error(err);
      showToast('照片處理失敗，請重試');
    }
  }
  renderPendingPhotoThumbs();
}

async function handleSubmitMeasure(e) {
  e.preventDefault();
  // 關鍵修正：在使用者送出點擊的同步階段立刻解鎖 AudioContext（確保 iOS Safari / Android Chrome 不會攔截音效）
  unlockAudio();

  if (!state.activeBatch) return;

  const fields = state.activeBatch.fields;
  const inputs = $('dynamicFieldsContainer').querySelectorAll('.measure-input');
  const values = {};
  let hasAnyValue = false;

  inputs.forEach((inp) => {
    const v = inp.value.trim();
    values[inp.name] = v;
    if (v !== '') hasAnyValue = true;
  });

  if (!hasAnyValue) {
    showToast('請至少輸入一個欄位數值');
    inputs[0]?.focus();
    return;
  }

  const recordId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const seq = state.activeBatch.nextSeq || 1;
  const newRecord = {
    id: recordId,
    batchId: state.activeBatch.id,
    seq,
    timestamp: formatDateTime(),
    values,
    photoIds: []
  };

  // 先判定公差並「同步」觸發音效與震動（不等待 IndexedDB I/O，避免手機手勢權限過期）
  const ev = evaluateRecord(newRecord, fields);
  playFeedback(ev.overall === 'fail' ? 'fail' : 'ok', {
    sound: state.settings.soundEnabled !== false,
    haptic: state.settings.hapticEnabled !== false
  });

  for (const p of state.pendingPhotos) {
    await savePhoto({
      id: p.id,
      batchId: state.activeBatch.id,
      recordId,
      filename: `${p.id}.jpg`,
      mimeType: 'image/jpeg',
      size: p.blob.size,
      createdAt: new Date().toISOString(),
      blob: p.blob
    });
    newRecord.photoIds.push(p.id);
    URL.revokeObjectURL(p.url);
  }
  state.pendingPhotos = [];

  await saveRecord(newRecord);
  state.activeBatch.nextSeq = seq + 1;
  if (state.activeBatch.status === 'archived') {
    state.activeBatch.status = 'active';
  }
  await saveBatch(state.activeBatch);

  const nextInputMap = {};
  fields.forEach((f) => {
    const curVal = values[f.id] || '';
    if (f.autoInc && curVal) {
      nextInputMap[f.id] = incrementCode(curVal);
    } else if (f.sticky) {
      nextInputMap[f.id] = curVal;
    } else {
      nextInputMap[f.id] = '';
    }
  });

  state.batches = await getAllBatches();
  state.records = await getRecordsByBatch(state.activeBatch.id);
  state.photos = await getPhotosByBatch(state.activeBatch.id);
  state.batchCounts.set(state.activeBatch.id, {
    records: state.records.length,
    photos: state.photos.length
  });

  revokeRenderUrls();
  renderHeaderAndSwitcher();
  renderMeasureForm(nextInputMap);
  renderRecentPreview();
  renderRecordsList();
  renderStatsAndChart();
  renderExportSection();

  const newInputs = Array.from($('dynamicFieldsContainer').querySelectorAll('.measure-input'));
  const focusTarget = newInputs.find((inp) => inp.value === '') || newInputs[0];
  focusTarget?.focus();

  if (ev.overall === 'fail') {
    showToast(`⚠ 已記錄 ${formatSeq(seq)}（有 ${ev.failCount} 項超規 NG）`);
  } else {
    showToast(`已記錄 ${formatSeq(seq)}`);
  }
}

// ==================== 紀錄卡片渲染 ====================
function createRecordCard(rec) {
  const fields = state.activeBatch?.fields || [];
  const ev = evaluateRecord(rec, fields);
  const recPhotos = state.photos.filter((p) => p.recordId === rec.id);

  const card = document.createElement('article');
  card.className = `record-card${ev.overall === 'fail' ? ' is-fail' : ev.overall === 'pass' ? ' is-pass' : ''}`;

  const verdictBadge = ev.overall === 'pass'
    ? '<span class="status-chip is-pass">PASS</span>'
    : ev.overall === 'fail'
      ? '<span class="status-chip is-fail">NG 超規</span>'
      : '';

  const cellsHtml = fields.map((f) => {
    const val = rec.values?.[f.id];
    const isDec = f.type === 'decimal';
    const fRes = ev.fieldResults[f.id];
    const cellState = fRes?.status === 'fail' ? ' is-fail' : fRes?.status === 'pass' ? ' is-pass' : '';
    const unit = f.unit ? ` <span style="font-size:11px;font-weight:500;opacity:0.75;">${escapeHtml(f.unit)}</span>` : '';
    const display = (val !== undefined && val !== '') ? `${escapeHtml(val)}${unit}` : '<span style="opacity:0.35">-</span>';
    return `
      <div class="rec-val-cell${cellState}">
        <div class="rec-val-label truncate">${escapeHtml(f.label)}</div>
        <div class="rec-val-num${isDec ? ' is-decimal' : ''}">${display}</div>
      </div>
    `;
  }).join('');

  let photosHtml = '';
  if (recPhotos.length > 0) {
    const thumbs = recPhotos.map((p, i) => {
      const url = p.blob ? createTrackedUrl(p.blob) : '';
      return `<button type="button" class="record-photo-btn" data-lightbox-url="${url}" data-lightbox-title="${escapeHtml(formatSeq(rec.seq))} 照片 ${i + 1}"><img src="${url}" alt="照片 ${i + 1}"></button>`;
    }).join('');
    photosHtml = `<div class="record-photos">${thumbs}</div>`;
  }

  card.innerHTML = `
    <div class="record-head">
      <div class="record-meta">
        <span class="seq-badge">${formatSeq(rec.seq)}</span>
        ${verdictBadge}
        <span class="record-time truncate">${escapeHtml(rec.timestamp)}</span>
      </div>
      <div class="record-actions">
        <button type="button" class="text-btn" data-rec-action="edit" data-rec-id="${rec.id}">修改</button>
        <button type="button" class="text-btn is-danger" data-rec-action="delete" data-rec-id="${rec.id}">刪除</button>
      </div>
    </div>
    <div class="record-values" data-rec-action="edit" data-rec-id="${rec.id}" title="點擊修改">
      ${cellsHtml}
    </div>
    ${photosHtml}
  `;
  return card;
}

function renderRecentPreview() {
  const wrap = $('recentPreviewList');
  wrap.innerHTML = '';
  if (state.records.length === 0) {
    wrap.innerHTML = `<div class="empty-box" style="padding:20px;">尚無量測資料，填寫送出後會立即顯示在這裡</div>`;
    return;
  }
  state.records.slice(0, 3).forEach((r) => wrap.appendChild(createRecordCard(r)));
}

function renderRecordsList() {
  const listEl = $('recordsList');
  const emptyEl = $('emptyRecordsBox');
  const clearBtn = $('clearBatchRecordsBtn');
  const fields = state.activeBatch?.fields || [];

  clearBtn.classList.toggle('hidden', state.records.length === 0);

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.records.filter((rec) => {
    const ev = evaluateRecord(rec, fields);
    if (state.recordFilter === 'pass' && ev.overall !== 'pass') return false;
    if (state.recordFilter === 'fail' && ev.overall !== 'fail') return false;
    if (state.recordFilter === 'photo') {
      const hasP = state.photos.some((p) => p.recordId === rec.id);
      if (!hasP) return false;
    }
    if (!q) return true;
    if (formatSeq(rec.seq).toLowerCase().includes(q)) return true;
    if ((rec.timestamp || '').toLowerCase().includes(q)) return true;
    return fields.some((f) => String(rec.values?.[f.id] || '').toLowerCase().includes(q));
  });

  listEl.innerHTML = '';
  if (state.records.length === 0) {
    emptyEl.classList.remove('hidden');
    $('emptyRecordsTitle').textContent = '本批次尚無量測紀錄';
    $('emptyRecordsDesc').textContent = '請切換至「量測」分頁新增資料';
    return;
  }
  if (filtered.length === 0) {
    emptyEl.classList.remove('hidden');
    $('emptyRecordsTitle').textContent = '沒有符合條件的紀錄';
    $('emptyRecordsDesc').textContent = '請調整搜尋關鍵字或篩選標籤';
    return;
  }

  emptyEl.classList.add('hidden');
  const frag = document.createDocumentFragment();
  filtered.forEach((r) => frag.appendChild(createRecordCard(r)));
  listEl.appendChild(frag);
}

// ==================== 頁籤 2：統計與趨勢圖 ====================
function renderStatsAndChart() {
  const b = state.activeBatch;
  if (!b) return;
  $('statsBatchTag').textContent = b.meta?.batchNo || '';

  const summary = computeBatchSummary(state.records, b.fields);
  const rateText = summary.overallPassRate !== null ? `${summary.overallPassRate.toFixed(1)}%` : '-';
  const rateCls = summary.overallPassRate === null ? '' : summary.failRecords > 0 ? ' is-fail' : ' is-pass';

  $('kpiStrip').innerHTML = `
    <div class="kpi-box">
      <div class="kpi-label">總筆數</div>
      <div class="kpi-val">${summary.totalRecords}</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">PASS / NG</div>
      <div class="kpi-val"><span style="color:var(--success)">${summary.passRecords}</span>/<span style="color:var(--danger)">${summary.failRecords}</span></div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">整體良率</div>
      <div class="kpi-val${rateCls}">${rateText}</div>
    </div>
  `;

  const fieldsListEl = $('statsFieldsList');
  const validStats = summary.fieldStats.filter((s) => s.count > 0);

  if (validStats.length === 0) {
    fieldsListEl.innerHTML = `<div style="font-size:12px;color:var(--text-muted);text-align:center;padding:8px 0;">尚無有效數字紀錄可供統計</div>`;
    $('trendChartCard').classList.add('hidden');
    return;
  }

  fieldsListEl.innerHTML = validStats.map((st) => {
    const unit = st.field.unit ? ` (${escapeHtml(st.field.unit)})` : '';
    const rateChip = st.passRate !== null
      ? `<span class="status-chip ${st.failCount > 0 ? 'is-fail' : 'is-pass'}">良率 ${st.passRate.toFixed(1)}%</span>`
      : `<span class="mono" style="font-size:11px;color:var(--text-muted);">n = ${st.count}</span>`;

    return `
      <div class="stat-field-card">
        <div class="stat-field-head">
          <span class="stat-field-name">${escapeHtml(st.field.label)}${unit}</span>
          ${rateChip}
        </div>
        <div class="stat-metrics-grid">
          <div class="stat-metric-cell"><span>平均</span><strong>${formatNum(st.mean)}</strong></div>
          <div class="stat-metric-cell"><span>標準差 SD</span><strong>${formatNum(st.sd)}</strong></div>
          <div class="stat-metric-cell"><span>最小</span><strong>${formatNum(st.min)}</strong></div>
          <div class="stat-metric-cell"><span>最大</span><strong>${formatNum(st.max)}</strong></div>
          <div class="stat-metric-cell"><span>極差 R</span><strong>${formatNum(st.range)}</strong></div>
          <div class="stat-metric-cell"><span>有效筆數</span><strong>${st.count}</strong></div>
        </div>
      </div>
    `;
  }).join('');

  const chartCard = $('trendChartCard');
  chartCard.classList.remove('hidden');
  const sel = $('trendFieldSelect');
  if (!validStats.some((s) => s.field.id === state.selectedChartFieldId)) {
    state.selectedChartFieldId = validStats[0].field.id;
  }
  sel.innerHTML = validStats.map((s) => `
    <option value="${s.field.id}" ${s.field.id === state.selectedChartFieldId ? 'selected' : ''}>
      ${escapeHtml(s.field.label)}${s.field.unit ? ` (${escapeHtml(s.field.unit)})` : ''}
    </option>
  `).join('');

  const activeStat = validStats.find((s) => s.field.id === state.selectedChartFieldId) || validStats[0];
  renderTrendChartSvg($('trendChartContainer'), activeStat);
}

// ==================== 頁籤 3：量測批次管理 ====================
function renderBatchesList() {
  const batchesEl = $('batchesList');
  batchesEl.innerHTML = state.batches.map((b) => {
    const isCur = b.id === state.activeBatch?.id;
    const st = getStatusBadgeInfo(b.status);
    const cnt = state.batchCounts.get(b.id)?.records ?? 0;
    const phCnt = state.batchCounts.get(b.id)?.photos ?? 0;
    return `
      <div class="item-card${isCur ? ' is-current' : ''}">
        <div class="item-card-row">
          <div style="min-width:0;">
            <div style="font-weight:700;font-size:14px;" class="truncate">${escapeHtml(b.meta?.project || '未命名專案')} / ${escapeHtml(b.meta?.batchNo || '-')}</div>
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
              ${escapeHtml(b.meta?.stage || '-')} ｜ ${cnt} 筆${phCnt > 0 ? `・${phCnt} 圖` : ''} ｜ ${escapeHtml(b.presetName || '自訂')}
            </div>
          </div>
          <span class="status-chip ${st.cls}">${st.text}</span>
        </div>
        <div class="item-card-actions">
          ${!isCur ? `<button type="button" class="btn btn-primary btn-sm" data-batch-action="switch" data-batch-id="${b.id}">切換至此批</button>` : '<span class="mini-tag" style="padding:5px 9px;">目前使用中</span>'}
          <button type="button" class="btn btn-outline btn-sm" data-batch-action="edit" data-batch-id="${b.id}">編輯資訊</button>
          ${state.batches.length > 1 ? `<button type="button" class="btn btn-danger-soft btn-sm" data-batch-action="delete" data-batch-id="${b.id}">刪除</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

// ==================== 頁籤 4：量測範本預設集 ====================
function renderPresetsList() {
  const presetsEl = $('presetsList');
  presetsEl.innerHTML = state.presets.map((pr) => `
    <div class="item-card">
      <div class="item-card-row">
        <div style="min-width:0;">
          <div style="font-weight:700;font-size:13.5px;">${escapeHtml(pr.name)} ${pr.builtin ? '<span class="unit-tag">內建</span>' : '<span class="mini-tag">自訂</span>'}</div>
          <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${escapeHtml(pr.description || pr.fields.map((f) => f.label).join('、'))}</div>
        </div>
      </div>
      <div class="item-card-actions">
        <button type="button" class="btn btn-soft btn-sm" data-preset-action="apply" data-preset-id="${pr.id}">套用到目前批次</button>
        <button type="button" class="btn btn-outline btn-sm" data-preset-action="new-batch" data-preset-id="${pr.id}">以此開新批次</button>
        ${!pr.builtin ? `<button type="button" class="btn btn-danger-soft btn-sm" data-preset-action="delete" data-preset-id="${pr.id}">刪除</button>` : ''}
      </div>
    </div>
  `).join('');
}

// ==================== 頁籤 5：多批次勾選與歸檔預覽 ====================
function renderExportSection() {
  const listEl = $('exportBatchList');
  if (!listEl) return;

  listEl.innerHTML = state.batches.map((b) => {
    const checked = state.selectedExportBatchIds.has(b.id);
    const counts = state.batchCounts.get(b.id) || { records: 0, photos: 0 };
    const st = getStatusBadgeInfo(b.status);
    const isCur = b.id === state.activeBatch?.id;
    return `
      <label class="export-batch-row${checked ? ' is-checked' : ''}">
        <input type="checkbox" data-export-batch-cb="${b.id}" ${checked ? 'checked' : ''}>
        <div class="export-batch-info">
          <div class="export-batch-title truncate">
            ${escapeHtml(b.meta?.project || '未命名專案')} / ${escapeHtml(b.meta?.batchNo || '-')}
            ${isCur ? '<span class="mini-tag" style="margin-left:4px;">目前</span>' : ''}
          </div>
          <div class="export-batch-sub truncate">
            ${escapeHtml(b.meta?.stage || '-')} ｜ ${counts.records} 筆紀錄${counts.photos > 0 ? `・${counts.photos} 張照片` : ''}
          </div>
        </div>
        <span class="status-chip ${st.cls}" style="flex-shrink:0;">${st.text}</span>
      </label>
    `;
  }).join('');

  const selectedBatches = state.batches.filter((b) => state.selectedExportBatchIds.has(b.id));
  const nonEmptySelected = selectedBatches.filter((b) => (state.batchCounts.get(b.id)?.records ?? 0) > 0);
  const totalRecs = nonEmptySelected.reduce((s, b) => s + (state.batchCounts.get(b.id)?.records ?? 0), 0);
  const totalPhotos = nonEmptySelected.reduce((s, b) => s + (state.batchCounts.get(b.id)?.photos ?? 0), 0);

  $('exportSelectionSummary').textContent = selectedBatches.length === 0
    ? '尚未勾選任何批次'
    : `已勾選 ${selectedBatches.length} 批（其中 ${nonEmptySelected.length} 批有資料，共 ${totalRecs} 筆、${totalPhotos} 張照片）`;

  const now = new Date();
  const yyyy = now.getFullYear();
  const ym = `${yyyy}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  if (nonEmptySelected.length === 0) {
    $('archiveFilenamePreview').textContent = '請至少勾選 1 個含有紀錄的批次';
    $('archiveFolderPreview').textContent = '-';
  } else if (nonEmptySelected.length === 1) {
    const b = nonEmptySelected[0];
    const baseName = buildArchiveBaseName(b, now);
    const proj = sanitizeFilename(b.meta?.project, '未分類專案');
    const lotStage = sanitizeFilename(`${b.meta?.batchNo || 'BATCH'}_${b.meta?.stage || '量測'}`);
    $('archiveFilenamePreview').textContent = `${baseName}.zip（${totalRecs} 筆紀錄、${totalPhotos} 張照片）`;
    $('archiveFolderPreview').textContent = `歸檔庫\\${yyyy}\\${ym}\\${proj}\\${lotStage}\\`;
  } else {
    const ts = formatFileTimestamp(now);
    $('archiveFilenamePreview').textContent = `${ts}_多批次歸檔_共${nonEmptySelected.length}批.zip（合計 ${totalRecs} 筆、${totalPhotos} 張照片）`;
    const previewLines = nonEmptySelected.slice(0, 4).map((b) => {
      const proj = sanitizeFilename(b.meta?.project, '未分類專案');
      const lotStage = sanitizeFilename(`${b.meta?.batchNo || 'BATCH'}_${b.meta?.stage || '量測'}`);
      return `• 歸檔庫\\${yyyy}\\${ym}\\${proj}\\${lotStage}\\`;
    });
    if (nonEmptySelected.length > 4) {
      previewLines.push(`…及其他 ${nonEmptySelected.length - 4} 個批次資料夾`);
    }
    $('archiveFolderPreview').textContent = previewLines.join('\n');
  }
}

async function collectSelectedExportBundles() {
  const selected = state.batches.filter((b) => state.selectedExportBatchIds.has(b.id));
  const bundles = [];
  for (const b of selected) {
    const [recs, phs] = b.id === state.activeBatch?.id
      ? [state.records, state.photos]
      : await Promise.all([getRecordsByBatch(b.id), getPhotosByBatch(b.id)]);
    if (recs.length > 0) {
      bundles.push({ batch: b, records: recs, photos: phs });
    }
  }
  return bundles;
}

// ==================== 裝置偏好 Modal ====================
function openDeviceSettingsModal() {
  $('prefSoundToggle').checked = state.settings.soundEnabled !== false;
  $('prefHapticToggle').checked = state.settings.hapticEnabled !== false;
  $('prefThemeSelect').value = state.settings.theme || 'system';
  $('prefWakeLockToggle').checked = $('wakeLockBtn').classList.contains('is-active');
  $('hapticSupportNote').textContent = isHapticSupported()
    ? '✓ 此裝置瀏覽器支援震動回饋（可點下方按鈕測試）'
    : 'ℹ 目前裝置瀏覽器不支援網頁震動 API（例如 iOS Safari），建議開啟上方音效提示';
  openModal('deviceSettingsModal');
}

// ==================== 使用說明 Modal ====================
function switchHelpTab(tabName) {
  document.querySelectorAll('[data-help-tab]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.helpTab === tabName);
  });
  document.querySelectorAll('[data-help-panel]').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.helpPanel !== tabName);
  });
}

// ==================== 編輯單筆紀錄 Modal ====================
async function openEditRecordModal(recordId) {
  const rec = state.records.find((r) => r.id === recordId);
  if (!rec || !state.activeBatch) return;

  $('editRecordId').value = rec.id;
  $('editRecordTitle').textContent = `修改紀錄 ${formatSeq(rec.seq)}`;

  const container = $('editFieldsContainer');
  container.innerHTML = '';
  state.activeBatch.fields.forEach((f) => {
    const isDec = f.type === 'decimal';
    const div = document.createElement('div');
    div.className = `field-group${!isDec && f.label.includes('備註') ? ' is-wide' : ''}`;
    div.innerHTML = `
      <label class="field-label">${escapeHtml(f.label)} ${f.unit ? `<span class="unit-tag">${escapeHtml(f.unit)}</span>` : ''}</label>
      <input type="text" name="${f.id}" inputmode="${isDec ? 'decimal' : 'text'}" class="input-control${isDec ? ' is-decimal' : ''}" value="${escapeHtml(rec.values?.[f.id] ?? '')}">
    `;
    container.appendChild(div);
  });

  const existingPhotos = await getPhotosByRecord(rec.id);
  state.editModalPhotos = existingPhotos.map((p) => ({
    id: p.id,
    isNew: false,
    blob: p.blob,
    url: URL.createObjectURL(p.blob)
  }));
  state.editRemovedPhotoIds = [];
  renderEditPhotoThumbs();
  openModal('editRecordModal');
}

function renderEditPhotoThumbs() {
  const wrap = $('editPhotoThumbs');
  if (state.editModalPhotos.length === 0) {
    wrap.innerHTML = '<span style="font-size:12px;color:var(--text-muted);">目前無照片</span>';
    return;
  }
  wrap.innerHTML = state.editModalPhotos.map((p, i) => `
    <div class="photo-thumb-item">
      <img src="${p.url}" alt="照片 ${i + 1}">
      <button type="button" class="photo-thumb-del" data-remove-edit-photo="${p.id}" aria-label="移除">×</button>
    </div>
  `).join('');
}

async function handleSaveEditRecord(e) {
  e.preventDefault();
  const id = $('editRecordId').value;
  const rec = state.records.find((r) => r.id === id);
  if (!rec) return;

  $('editFieldsContainer').querySelectorAll('input').forEach((inp) => {
    rec.values[inp.name] = inp.value.trim();
  });

  for (const pid of state.editRemovedPhotoIds) {
    await deletePhoto(pid);
  }
  for (const p of state.editModalPhotos) {
    if (p.isNew) {
      await savePhoto({
        id: p.id,
        batchId: state.activeBatch.id,
        recordId: rec.id,
        filename: `${p.id}.jpg`,
        mimeType: 'image/jpeg',
        size: p.blob.size,
        createdAt: new Date().toISOString(),
        blob: p.blob
      });
    }
    URL.revokeObjectURL(p.url);
  }
  rec.photoIds = state.editModalPhotos.map((p) => p.id);
  state.editModalPhotos = [];
  state.editRemovedPhotoIds = [];

  await saveRecord(rec);
  closeModal('editRecordModal');
  await reloadActiveBatchData();
  showToast(`已更新 ${formatSeq(rec.seq)}`);
}

// ==================== 欄位與公差設定 Modal ====================
function openFieldSettingsModal() {
  if (!state.activeBatch) return;
  state.tempSettingsFields = JSON.parse(JSON.stringify(state.activeBatch.fields));
  renderSettingsFieldsList();
  openModal('fieldSettingsModal');
}

function syncTempFieldsFromDom() {
  const cards = $('settingsFieldsList').querySelectorAll('.setting-field-card');
  cards.forEach((card, i) => {
    const f = state.tempSettingsFields[i];
    if (!f) return;
    f.label = card.querySelector('[data-k="label"]').value.trim();
    f.type = card.querySelector('[data-k="type"]').value;
    f.unit = card.querySelector('[data-k="unit"]').value.trim();
    f.lsl = card.querySelector('[data-k="lsl"]').value.trim();
    f.usl = card.querySelector('[data-k="usl"]').value.trim();
    f.sticky = card.querySelector('[data-k="sticky"]').checked;
    f.autoInc = card.querySelector('[data-k="autoInc"]').checked;
    f.scanEnabled = card.querySelector('[data-k="scanEnabled"]').checked;
  });
}

function renderSettingsFieldsList() {
  const wrap = $('settingsFieldsList');
  wrap.innerHTML = '';

  state.tempSettingsFields.forEach((f, idx) => {
    const card = document.createElement('div');
    card.className = 'setting-field-card';
    card.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;">
        <input type="text" data-k="label" value="${escapeHtml(f.label)}" placeholder="欄位名稱" class="setting-input-sm" style="flex:1;font-weight:600;">
        <select data-k="type" class="setting-input-sm" style="width:92px;">
          <option value="decimal" ${f.type === 'decimal' ? 'selected' : ''}>數字鍵盤</option>
          <option value="text" ${f.type === 'text' ? 'selected' : ''}>一般文字</option>
        </select>
        <button type="button" class="icon-btn" style="width:32px;height:32px;" data-move-up="${idx}" ${idx === 0 ? 'disabled' : ''} title="上移">↑</button>
        <button type="button" class="icon-btn" style="width:32px;height:32px;" data-move-down="${idx}" ${idx === state.tempSettingsFields.length - 1 ? 'disabled' : ''} title="下移">↓</button>
        <button type="button" class="icon-btn" style="width:32px;height:32px;color:var(--danger);" data-remove-field="${idx}" ${state.tempSettingsFields.length <= 1 ? 'disabled' : ''} title="移除">✕</button>
      </div>
      <div class="setting-row-3">
        <input type="text" data-k="unit" value="${escapeHtml(f.unit || '')}" placeholder="單位 (mm/V/g)" class="setting-input-sm">
        <input type="text" inputmode="decimal" data-k="lsl" value="${escapeHtml(f.lsl ?? '')}" placeholder="下限 LSL" class="setting-input-sm mono">
        <input type="text" inputmode="decimal" data-k="usl" value="${escapeHtml(f.usl ?? '')}" placeholder="上限 USL" class="setting-input-sm mono">
      </div>
      <div class="setting-toggles">
        <label><input type="checkbox" data-k="sticky" ${f.sticky ? 'checked' : ''}> 鎖定不清空</label>
        <label><input type="checkbox" data-k="autoInc" ${f.autoInc ? 'checked' : ''}> 編號自動遞增</label>
        <label><input type="checkbox" data-k="scanEnabled" ${f.scanEnabled ? 'checked' : ''}> 顯示條碼掃描鈕</label>
      </div>
    `;
    wrap.appendChild(card);
  });
}

async function applyFieldSettings() {
  syncTempFieldsFromDom();
  const valid = state.tempSettingsFields.filter((f) => f.label !== '');
  if (valid.length === 0) {
    showToast('請至少保留一個有名稱的欄位');
    return;
  }
  state.activeBatch.fields = valid;
  await saveBatch(state.activeBatch);
  closeModal('fieldSettingsModal');
  renderAll();
  showToast('已套用欄位與公差設定');
}

async function promptSaveFieldsAsPreset(fieldsToSave) {
  const name = window.prompt('請輸入新範本名稱（例：電芯膨脹測試）', state.activeBatch?.meta?.stage || '自訂量測範本');
  if (!name || !name.trim()) return;
  const preset = {
    id: `preset_custom_${Date.now()}`,
    name: name.trim(),
    description: fieldsToSave.map((f) => f.label).join('、'),
    defaultStage: state.activeBatch?.meta?.stage || '一般量測',
    fields: JSON.parse(JSON.stringify(fieldsToSave))
  };
  await saveCustomPreset(preset);
  state.presets = await getAllPresets();
  renderPresetsList();
  showToast(`已儲存範本「${preset.name}」`);
}

// ==================== 批次資訊 / 新建批次 Modal ====================
function openBatchModal(mode = 'edit', presetId = null, targetBatchId = null) {
  $('batchModalMode').value = mode;
  const isNew = mode === 'new';
  $('batchModalTitle').textContent = isNew ? '建立新量測批次' : '編輯批次歸檔資訊';
  $('batchModalSubmitBtn').textContent = isNew ? '建立並切換至此批' : '儲存批次資訊';
  $('batchPresetRow').classList.toggle('hidden', !isNew);

  const presetSel = $('batchPresetSelect');
  presetSel.innerHTML = state.presets.map((pr) => `
    <option value="${pr.id}" ${pr.id === (presetId || state.activeBatch?.presetId) ? 'selected' : ''}>${escapeHtml(pr.name)}</option>
  `).join('');

  const target = isNew
    ? null
    : (state.batches.find((b) => b.id === (targetBatchId || state.activeBatch?.id)) || state.activeBatch);

  $('batchMetaForm').dataset.targetBatchId = target?.id || '';

  if (isNew) {
    const selectedPreset = state.presets.find((p) => p.id === presetSel.value) || state.presets[0];
    const suggestedLot = state.activeBatch?.meta?.batchNo
      ? incrementCode(state.activeBatch.meta.batchNo)
      : `LOT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-01`;
    $('metaProject').value = state.activeBatch?.meta?.project || state.settings.defaultProject || '專案A';
    $('metaBatchNo').value = suggestedLot;
    $('metaStage').value = selectedPreset?.defaultStage || '一般量測';
    $('metaOperator').value = state.activeBatch?.meta?.operator || state.settings.defaultOperator || '';
    $('metaInstrument').value = state.activeBatch?.meta?.instrument || '';
    $('metaNotes').value = '';
  } else if (target) {
    $('metaProject').value = target.meta?.project || '';
    $('metaBatchNo').value = target.meta?.batchNo || '';
    $('metaStage').value = target.meta?.stage || '';
    $('metaOperator').value = target.meta?.operator || '';
    $('metaInstrument').value = target.meta?.instrument || '';
    $('metaNotes').value = target.meta?.notes || '';
  }

  $('stageQuickChips').innerHTML = STAGE_SUGGESTIONS.map((s) => `<button type="button" class="chip-btn" data-stage-chip="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join('');
  openModal('batchModal');
}

async function handleSubmitBatchMeta(e) {
  e.preventDefault();
  const mode = $('batchModalMode').value;
  const meta = {
    project: $('metaProject').value.trim() || '未分類專案',
    batchNo: $('metaBatchNo').value.trim() || 'LOT-01',
    stage: $('metaStage').value.trim() || '一般量測',
    operator: $('metaOperator').value.trim(),
    instrument: $('metaInstrument').value.trim(),
    notes: $('metaNotes').value.trim()
  };

  await saveSetting('defaultProject', meta.project);
  if (meta.operator) await saveSetting('defaultOperator', meta.operator);

  if (mode === 'new') {
    const presetId = $('batchPresetSelect').value;
    const preset = state.presets.find((p) => p.id === presetId) || state.presets[0];
    const newBatch = createBatchFromPreset(preset, meta);
    await saveBatch(newBatch);
    await saveSetting('activeBatchId', newBatch.id);
    state.selectedExportBatchIds.add(newBatch.id);
    closeModal('batchModal');
    await reloadAllState();
    switchTab('measure');
    showToast(`已建立新批次：${meta.batchNo}`);
  } else {
    const targetId = $('batchMetaForm').dataset.targetBatchId;
    const target = state.batches.find((b) => b.id === targetId) || state.activeBatch;
    if (target) {
      target.meta = meta;
      await saveBatch(target);
    }
    closeModal('batchModal');
    await reloadAllState();
    showToast('已更新批次歸檔資訊');
  }
}

// ==================== 條碼掃描器 ====================
function openScannerForInput(fieldId) {
  const input = $(`input_${fieldId}`);
  if (!input) return;
  unlockAudio();
  state.scannerTargetInput = input;
  $('scannerManualInput').value = '';
  openModal('scannerModal');

  if (!state.scannerCtrl) {
    state.scannerCtrl = new BarcodeScannerController({
      videoEl: $('scannerVideo'),
      statusEl: $('scannerStatus'),
      onDetected: (val) => {
        playFeedback('scan', {
          sound: state.settings.soundEnabled !== false,
          haptic: state.settings.hapticEnabled !== false
        });
        applyScannedValue(val);
      }
    });
  }
  state.scannerCtrl.start();
}

function applyScannedValue(val) {
  if (state.scannerTargetInput && val) {
    state.scannerTargetInput.value = val;
    state.scannerTargetInput.dispatchEvent(new Event('input', { bubbles: true }));
    showToast(`已掃入：${val}`);
  }
  closeScannerModal();
}

function closeScannerModal() {
  state.scannerCtrl?.stop();
  state.scannerTargetInput = null;
  closeModal('scannerModal');
}

// ==================== 多批次匯出與歸檔操作 ====================
async function markExportedBatches(bundles) {
  const nowIso = new Date().toISOString();
  let changed = false;
  for (const { batch } of bundles) {
    if (batch.status === 'active') {
      batch.status = 'exported';
      batch.exportedAt = nowIso;
      await saveBatch(batch);
      changed = true;
    }
  }
  if (changed) {
    state.batches = await getAllBatches();
    state.activeBatch = state.batches.find((b) => b.id === state.activeBatch?.id) || state.batches[0];
    renderHeaderAndSwitcher();
    renderBatchesList();
    renderExportSection();
  }
}

async function handleExportZip(useNativeShare) {
  const bundles = await collectSelectedExportBundles();
  if (bundles.length === 0) {
    showToast('請至少勾選 1 個有紀錄的批次');
    return;
  }
  showToast(bundles.length > 1 ? `正在打包 ${bundles.length} 個批次 (.zip)...` : '正在打包歸檔包 (.zip)...');
  try {
    const resPkg = await generateMultiBatchArchiveZipBundle(bundles);
    if (useNativeShare) {
      const shareRes = await shareFileOrDownload(
        resPkg.blob,
        resPkg.filename,
        bundles.length > 1 ? `多批次量測歸檔包（共 ${bundles.length} 批）` : `量測歸檔包 - ${bundles[0].batch.meta?.project || ''}`,
        `共 ${resPkg.batchCount} 批、${resPkg.totalRecords} 筆紀錄、${resPkg.photoCount} 張照片，請存至雲端「00_量測待歸檔」資料夾`
      );
      if (shareRes.method === 'cancelled') return;
      await markExportedBatches(bundles);
      showToast(shareRes.method === 'share' ? `已分享 ${resPkg.filename}` : `已下載 ${resPkg.filename}`);
    } else {
      triggerDownloadBlob(resPkg.blob, resPkg.filename);
      await markExportedBatches(bundles);
      showToast(`已下載歸檔包 ${resPkg.filename}`);
    }
  } catch (err) {
    console.error(err);
    showToast(`打包失敗：${err.message || '請重試'}`);
  }
}

async function handleExportSingle(type) {
  const bundles = await collectSelectedExportBundles();
  if (bundles.length === 0) {
    showToast('請至少勾選 1 個有紀錄的批次');
    return;
  }
  const baseName = bundles.length === 1
    ? buildArchiveBaseName(bundles[0].batch)
    : `${formatFileTimestamp()}_多批次合併_共${bundles.length}批`;

  if (type === 'xlsx') {
    const blob = generateMultiBatchXlsxBlob(bundles);
    triggerDownloadBlob(blob, `${baseName}.xlsx`);
    await markExportedBatches(bundles);
    showToast(`已匯出 ${baseName}.xlsx`);
  } else if (type === 'csv') {
    const csv = generateMultiBatchCsvContent(bundles);
    triggerDownloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${baseName}.csv`);
    await markExportedBatches(bundles);
    showToast(`已匯出 ${baseName}.csv`);
  } else if (type === 'txt') {
    const txt = generateMultiBatchPlainText(bundles);
    triggerDownloadBlob(new Blob([txt], { type: 'text/plain;charset=utf-8' }), `${baseName}.txt`);
    await markExportedBatches(bundles);
    showToast(`已匯出 ${baseName}.txt`);
  } else if (type === 'copy') {
    const txt = generateMultiBatchPlainText(bundles);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(txt);
      } else {
        const ta = document.createElement('textarea');
        ta.value = txt;
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(`已複製 ${bundles.length} 個批次的純文字報表`);
    } catch (_) {
      showToast('剪貼簿存取受限，請改用下載 TXT');
    }
  }
}

// ==================== PWA 安裝與 Service Worker ====================
function setupPwa() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('headerInstallBtn')?.classList.remove('hidden');
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    $('headerInstallBtn')?.classList.add('hidden');
    showToast('已成功安裝到手機主畫面！');
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW register failed:', err);
    });
  }
}

async function triggerInstallGuide() {
  if (state.deferredInstallPrompt) {
    state.deferredInstallPrompt.prompt();
    const { outcome } = await state.deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') showToast('正在安裝 App...');
    state.deferredInstallPrompt = null;
    return;
  }
  switchHelpTab('install');
  openModal('helpModal');
}

// ==================== 事件綁定 ====================
function bindEvents() {
  window.addEventListener('online', updateOnlineIndicator);
  window.addEventListener('offline', updateOnlineIndicator);

  // 底部 5 頁籤切換
  document.querySelectorAll('[data-tab-btn]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tabBtn));
  });
  $('goToRecordsBtn').addEventListener('click', () => switchTab('records'));

  // 頂部快速切換批次下拉選單
  $('headerBatchSelect').addEventListener('change', async (e) => {
    const val = e.target.value;
    if (val === '__NEW_BATCH__') {
      renderHeaderAndSwitcher(); // 還原選項直到新建完成
      openBatchModal('new');
      return;
    }
    await saveSetting('activeBatchId', val);
    state.selectedExportBatchIds.clear();
    state.selectedExportBatchIds.add(val);
    await reloadAllState();
    showToast(`已切換批次：${state.activeBatch?.meta?.project || ''} / ${state.activeBatch?.meta?.batchNo || ''}`);
  });

  // 頂部工具按鈕
  $('headerInstallBtn').addEventListener('click', triggerInstallGuide);
  $('installAppBtn').addEventListener('click', triggerInstallGuide);
  $('openHelpBtn').addEventListener('click', () => {
    switchHelpTab('usage');
    openModal('helpModal');
  });
  $('openDeviceSettingsBtn').addEventListener('click', openDeviceSettingsModal);
  $('openFieldSettingsBtn').addEventListener('click', openFieldSettingsModal);
  $('editCurrentBatchBtn').addEventListener('click', () => openBatchModal('edit'));

  // 使用說明 Modal 內部分頁切換
  $('helpModalTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-help-tab]');
    if (btn) switchHelpTab(btn.dataset.helpTab);
  });

  // 深淺主題與 Wake Lock
  $('themeToggleBtn').addEventListener('click', async () => {
    const cur = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    state.settings.theme = cur;
    await saveSetting('theme', cur);
    applyTheme(cur);
    showToast(cur === 'dark' ? '已切換為深色模式' : '已切換為淺色模式');
  });

  const toggleWakeLock = async (desired) => {
    if (!isWakeLockSupported()) {
      showToast('此瀏覽器不支援螢幕常亮 API');
      $('prefWakeLockToggle').checked = false;
      return;
    }
    const ok = await setWakeLock(desired);
    $('wakeLockBtn').classList.toggle('is-active', ok);
    $('prefWakeLockToggle').checked = ok;
    state.settings.wakeLockEnabled = ok;
    await saveSetting('wakeLockEnabled', ok);
    showToast(ok ? '已開啟螢幕防休眠（量測不熄屏）' : '已關閉螢幕防休眠');
  };

  $('wakeLockBtn').addEventListener('click', () => {
    toggleWakeLock(!$('wakeLockBtn').classList.contains('is-active'));
  });
  $('prefWakeLockToggle').addEventListener('change', (e) => {
    toggleWakeLock(e.target.checked);
  });

  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && state.settings.wakeLockEnabled) {
      const ok = await setWakeLock(true);
      $('wakeLockBtn').classList.toggle('is-active', ok);
    }
  });

  // 裝置與操作偏好 Modal 內控制項（含實測音效與震動）
  $('prefSoundToggle').addEventListener('change', async (e) => {
    state.settings.soundEnabled = e.target.checked;
    await saveSetting('soundEnabled', e.target.checked);
    if (e.target.checked) playSound('ok');
  });
  $('prefHapticToggle').addEventListener('change', async (e) => {
    state.settings.hapticEnabled = e.target.checked;
    await saveSetting('hapticEnabled', e.target.checked);
    if (e.target.checked) triggerHaptic('ok');
  });
  $('prefThemeSelect').addEventListener('change', async (e) => {
    state.settings.theme = e.target.value;
    await saveSetting('theme', e.target.value);
    applyTheme(e.target.value);
  });

  $('testPassSoundBtn').addEventListener('click', () => {
    const ok = playSound('ok');
    showToast(ok ? '已播放 PASS 提示音（請確認手機未靜音）' : '此瀏覽器不支援 Web Audio');
  });
  $('testFailSoundBtn').addEventListener('click', () => {
    const ok = playSound('fail');
    showToast(ok ? '已播放 NG 雙警示音' : '此瀏覽器不支援 Web Audio');
  });
  $('testHapticBtn').addEventListener('click', () => {
    if (!isHapticSupported()) {
      showToast('此裝置不支援網頁震動（iOS Safari 系統限制，建議開啟音效）');
      return;
    }
    const ok = triggerHaptic('fail');
    showToast(ok ? '已觸發震動回饋' : '震動未觸發（請確認手機未開啟勿擾或關閉觸覺回饋）');
  });

  // 資料庫備份與還原
  $('backupDbBtn').addEventListener('click', async () => {
    showToast('正在產生完整備份檔...');
    const json = await exportFullBackupJson();
    const ts = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    triggerDownloadBlob(new Blob([json], { type: 'application/json;charset=utf-8' }), `MeasureLogPro_Backup_${ts}.json`);
    showToast('已下載完整資料庫備份');
  });
  $('restoreDbBtn').addEventListener('click', () => $('restoreDbInput').click());
  $('restoreDbInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importFullBackupJson(text);
      await reloadAllState();
      closeModal('deviceSettingsModal');
      showToast(`已還原 ${res.batches} 個批次、${res.records} 筆紀錄、${res.photos} 張照片`);
    } catch (err) {
      showToast(`還原失敗：${err.message}`);
    }
  });

  // 表單送出與欄位工具（掃碼 / 語音）
  $('measureForm').addEventListener('submit', handleSubmitMeasure);
  $('dynamicFieldsContainer').addEventListener('click', (e) => {
    const scanBtn = e.target.closest('[data-scan-for]');
    if (scanBtn) {
      openScannerForInput(scanBtn.dataset.scanFor);
      return;
    }
    const voiceBtn = e.target.closest('[data-voice-for]');
    if (voiceBtn) {
      const fieldId = voiceBtn.dataset.voiceFor;
      const isDecimal = voiceBtn.dataset.voiceDecimal === '1';
      const inputEl = $(`input_${fieldId}`);
      if (state.activeVoiceBtn === voiceBtn) {
        stopVoiceInput();
        voiceBtn.classList.remove('is-listening');
        state.activeVoiceBtn = null;
        return;
      }
      state.activeVoiceBtn?.classList.remove('is-listening');
      state.activeVoiceBtn = voiceBtn;
      voiceBtn.classList.add('is-listening');
      startVoiceInput({
        isDecimal,
        onStatus: (msg) => showToast(msg),
        onResult: (val) => {
          if (inputEl) {
            inputEl.value = val;
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            showToast(`語音填入：${val}`);
          }
        },
        onEnd: () => {
          voiceBtn.classList.remove('is-listening');
          if (state.activeVoiceBtn === voiceBtn) state.activeVoiceBtn = null;
        }
      });
    }
  });

  // 拍照 / 選圖
  $('takePhotoBtn').addEventListener('click', () => $('cameraPhotoInput').click());
  $('pickPhotoBtn').addEventListener('click', () => $('galleryPhotoInput').click());
  $('cameraPhotoInput').addEventListener('change', (e) => {
    handleAddPendingPhotos(e.target.files);
    e.target.value = '';
  });
  $('galleryPhotoInput').addEventListener('change', (e) => {
    handleAddPendingPhotos(e.target.files);
    e.target.value = '';
  });
  $('pendingPhotoThumbs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-pending-photo]');
    if (!btn) return;
    const pid = btn.dataset.removePendingPhoto;
    const idx = state.pendingPhotos.findIndex((p) => p.id === pid);
    if (idx >= 0) {
      URL.revokeObjectURL(state.pendingPhotos[idx].url);
      state.pendingPhotos.splice(idx, 1);
      renderPendingPhotoThumbs();
    }
  });

  // 紀錄清單與最近預覽點擊委派
  const onRecordAreaClick = (e) => {
    const lb = e.target.closest('[data-lightbox-url]');
    if (lb) {
      $('lightboxTitle').textContent = lb.dataset.lightboxTitle || '照片預覽';
      $('lightboxImg').src = lb.dataset.lightboxUrl;
      openModal('lightboxModal');
      return;
    }
    const act = e.target.closest('[data-rec-action]');
    if (!act) return;
    const recId = act.dataset.recId;
    if (act.dataset.recAction === 'edit') {
      openEditRecordModal(recId);
    } else if (act.dataset.recAction === 'delete') {
      const rec = state.records.find((r) => r.id === recId);
      if (!rec) return;
      openConfirm(
        '刪除單筆紀錄',
        `確定要刪除 ${formatSeq(rec.seq)}（${rec.timestamp}）與其附件照片嗎？`,
        '確定刪除',
        async () => {
          await deleteRecordCascade(recId);
          await reloadActiveBatchData();
          showToast(`已刪除 ${formatSeq(rec.seq)}`);
        }
      );
    }
  };
  $('recordsList').addEventListener('click', onRecordAreaClick);
  $('recentPreviewList').addEventListener('click', onRecordAreaClick);

  // 搜尋與篩選
  $('searchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderRecordsList();
  });
  $('recordFilterPills').addEventListener('click', (e) => {
    const pill = e.target.closest('[data-filter]');
    if (!pill) return;
    state.recordFilter = pill.dataset.filter;
    $('recordFilterPills').querySelectorAll('.filter-pill').forEach((p) => {
      p.classList.toggle('is-active', p === pill);
    });
    renderRecordsList();
  });
  $('trendFieldSelect').addEventListener('change', (e) => {
    state.selectedChartFieldId = e.target.value;
    renderStatsAndChart();
  });
  $('clearBatchRecordsBtn').addEventListener('click', () => {
    openConfirm(
      '清空本批次所有紀錄',
      `目前本批次共有 ${state.records.length} 筆紀錄與 ${state.photos.length} 張照片。\n確定要全部清空並將流水號歸零嗎？建議先匯出歸檔包。`,
      '清空本批',
      async () => {
        await clearBatchRecords(state.activeBatch.id);
        state.activeBatch.nextSeq = 1;
        state.activeBatch.status = 'active';
        await saveBatch(state.activeBatch);
        await reloadActiveBatchData();
        showToast('已清空本批次所有紀錄');
      }
    );
  });

  // 編輯紀錄 Modal
  $('editRecordForm').addEventListener('submit', handleSaveEditRecord);
  $('editAddPhotoBtn').addEventListener('click', () => $('editAddPhotoInput').click());
  $('editAddPhotoInput').addEventListener('change', async (e) => {
    for (const file of Array.from(e.target.files || [])) {
      const blob = await compressImageFile(file);
      state.editModalPhotos.push({
        id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        isNew: true,
        blob,
        url: URL.createObjectURL(blob)
      });
    }
    e.target.value = '';
    renderEditPhotoThumbs();
  });
  $('editPhotoThumbs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-edit-photo]');
    if (!btn) return;
    const pid = btn.dataset.removeEditPhoto;
    const idx = state.editModalPhotos.findIndex((p) => p.id === pid);
    if (idx >= 0) {
      const item = state.editModalPhotos[idx];
      if (!item.isNew) state.editRemovedPhotoIds.push(item.id);
      URL.revokeObjectURL(item.url);
      state.editModalPhotos.splice(idx, 1);
      renderEditPhotoThumbs();
    }
  });

  // 欄位設定 Modal
  $('addFieldBtn').addEventListener('click', () => {
    syncTempFieldsFromDom();
    state.tempSettingsFields.push({
      id: `f_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      label: `數值欄位 ${state.tempSettingsFields.length + 1}`,
      type: 'decimal',
      unit: '',
      lsl: '',
      usl: '',
      sticky: false,
      autoInc: false,
      scanEnabled: false
    });
    renderSettingsFieldsList();
  });
  $('settingsFieldsList').addEventListener('click', (e) => {
    const up = e.target.closest('[data-move-up]');
    const down = e.target.closest('[data-move-down]');
    const rem = e.target.closest('[data-remove-field]');
    if (!up && !down && !rem) return;
    syncTempFieldsFromDom();
    if (up) {
      const i = Number(up.dataset.moveUp);
      if (i > 0) [state.tempSettingsFields[i - 1], state.tempSettingsFields[i]] = [state.tempSettingsFields[i], state.tempSettingsFields[i - 1]];
    } else if (down) {
      const i = Number(down.dataset.moveDown);
      if (i < state.tempSettingsFields.length - 1) [state.tempSettingsFields[i + 1], state.tempSettingsFields[i]] = [state.tempSettingsFields[i], state.tempSettingsFields[i + 1]];
    } else if (rem && state.tempSettingsFields.length > 1) {
      state.tempSettingsFields.splice(Number(rem.dataset.removeField), 1);
    }
    renderSettingsFieldsList();
  });
  $('applyFieldSettingsBtn').addEventListener('click', applyFieldSettings);
  $('saveFieldsAsPresetModalBtn').addEventListener('click', () => {
    syncTempFieldsFromDom();
    const valid = state.tempSettingsFields.filter((f) => f.label !== '');
    if (valid.length > 0) promptSaveFieldsAsPreset(valid);
  });

  // 批次頁與範本頁操作
  $('createNewBatchBtn').addEventListener('click', () => openBatchModal('new'));
  $('saveCurrentAsPresetBtn').addEventListener('click', () => {
    if (state.activeBatch?.fields?.length) promptSaveFieldsAsPreset(state.activeBatch.fields);
  });
  $('batchMetaForm').addEventListener('submit', handleSubmitBatchMeta);
  $('stageQuickChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-stage-chip]');
    if (chip) $('metaStage').value = chip.dataset.stageChip;
  });

  $('batchesList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-batch-action]');
    if (!btn) return;
    const action = btn.dataset.batchAction;
    const batchId = btn.dataset.batchId;
    if (action === 'switch') {
      await saveSetting('activeBatchId', batchId);
      state.selectedExportBatchIds.clear();
      state.selectedExportBatchIds.add(batchId);
      await reloadAllState();
      switchTab('measure');
      showToast(`已切換至批次 ${state.activeBatch?.meta?.batchNo || ''}`);
    } else if (action === 'edit') {
      openBatchModal('edit', null, batchId);
    } else if (action === 'delete') {
      const target = state.batches.find((b) => b.id === batchId);
      openConfirm(
        '刪除整個批次',
        `確定要刪除「${target?.meta?.project} / ${target?.meta?.batchNo}」及其所有紀錄與照片嗎？此動作無法復原。`,
        '確定刪除',
        async () => {
          await deleteBatchCascade(batchId);
          await reloadAllState();
          showToast('已刪除該批次');
        }
      );
    }
  });

  $('presetsList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-preset-action]');
    if (!btn) return;
    const action = btn.dataset.presetAction;
    const preset = state.presets.find((p) => p.id === btn.dataset.presetId);
    if (!preset) return;

    if (action === 'apply') {
      openConfirm(
        '套用範本到目前批次',
        `將把目前批次的欄位切換為「${preset.name}」（既有紀錄仍會保留）。確定套用嗎？`,
        '確定套用',
        async () => {
          state.activeBatch.fields = JSON.parse(JSON.stringify(preset.fields));
          state.activeBatch.presetId = preset.id;
          state.activeBatch.presetName = preset.name;
          await saveBatch(state.activeBatch);
          renderAll();
          switchTab('measure');
          showToast(`已套用範本「${preset.name}」`);
        },
        'btn-primary'
      );
    } else if (action === 'new-batch') {
      openBatchModal('new', preset.id);
    } else if (action === 'delete') {
      openConfirm('刪除自訂範本', `確定要刪除自訂範本「${preset.name}」嗎？`, '刪除', async () => {
        await deleteCustomPreset(preset.id);
        state.presets = await getAllPresets();
        renderPresetsList();
        showToast('已刪除自訂範本');
      });
    }
  });

  // 多批次匯出勾選操作
  $('exportBatchList').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-export-batch-cb]');
    if (!cb) return;
    const bid = cb.dataset.exportBatchCb;
    if (cb.checked) state.selectedExportBatchIds.add(bid);
    else state.selectedExportBatchIds.delete(bid);
    renderExportSection();
  });
  $('selectCurrentBatchExportBtn').addEventListener('click', () => {
    state.selectedExportBatchIds.clear();
    if (state.activeBatch) state.selectedExportBatchIds.add(state.activeBatch.id);
    renderExportSection();
  });
  $('selectUnarchivedExportBtn').addEventListener('click', () => {
    state.selectedExportBatchIds.clear();
    state.batches.forEach((b) => {
      if (b.status !== 'archived' && (state.batchCounts.get(b.id)?.records ?? 0) > 0) {
        state.selectedExportBatchIds.add(b.id);
      }
    });
    renderExportSection();
  });
  $('selectAllExportBtn').addEventListener('click', () => {
    state.selectedExportBatchIds.clear();
    state.batches.forEach((b) => {
      if ((state.batchCounts.get(b.id)?.records ?? 0) > 0) {
        state.selectedExportBatchIds.add(b.id);
      }
    });
    renderExportSection();
  });
  $('clearExportSelectionBtn').addEventListener('click', () => {
    state.selectedExportBatchIds.clear();
    renderExportSection();
  });

  // 匯出與歸檔按鈕
  $('shareZipArchiveBtn').addEventListener('click', () => handleExportZip(true));
  $('downloadZipArchiveBtn').addEventListener('click', () => handleExportZip(false));
  $('exportXlsxBtn').addEventListener('click', () => handleExportSingle('xlsx'));
  $('exportCsvBtn').addEventListener('click', () => handleExportSingle('csv'));
  $('exportTxtBtn').addEventListener('click', () => handleExportSingle('txt'));
  $('copyAllBtn').addEventListener('click', () => handleExportSingle('copy'));

  $('markArchivedAndNewBtn').addEventListener('click', async () => {
    const targets = state.batches.filter((b) => state.selectedExportBatchIds.has(b.id));
    if (targets.length === 0) {
      showToast('請先勾選要標記為「已歸檔」的批次');
      return;
    }
    const nowIso = new Date().toISOString();
    for (const b of targets) {
      b.status = 'archived';
      b.archivedAt = nowIso;
      await saveBatch(b);
    }
    state.batches = await getAllBatches();
    state.activeBatch = state.batches.find((b) => b.id === state.activeBatch?.id) || state.batches[0];
    renderHeaderAndSwitcher();
    renderBatchesList();
    renderExportSection();
    showToast(`已將 ${targets.length} 個批次標記為「已歸檔」`);
    openBatchModal('new', state.activeBatch?.presetId);
  });

  // 掃碼器 Modal
  $('closeScannerBtn').addEventListener('click', closeScannerModal);
  $('scannerManualApplyBtn').addEventListener('click', () => {
    const v = $('scannerManualInput').value.trim();
    if (v) applyScannedValue(v);
  });

  // 通用關閉 Modal 與確認 Modal
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) {
        if (bd.id === 'scannerModal') closeScannerModal();
        else closeModal(bd.id);
      }
    });
  });

  $('confirmCancelBtn').addEventListener('click', () => {
    state.confirmCallback = null;
    closeModal('confirmModal');
  });
  $('confirmOkBtn').addEventListener('click', () => {
    const cb = state.confirmCallback;
    state.confirmCallback = null;
    closeModal('confirmModal');
    if (typeof cb === 'function') cb();
  });
}

// ==================== 啟動流程 ====================
async function init() {
  bindAutoAudioUnlock();
  const { migratedCount } = await initializeDatabase();
  await reloadAllState();
  applyTheme(state.settings.theme || 'system');
  updateOnlineIndicator();
  bindEvents();
  setupPwa();
  switchTab('measure');

  if (migratedCount > 0) {
    showToast(`已自動遷移舊版 ${migratedCount} 筆量測紀錄`);
  }
}

init().catch((err) => {
  console.error('App initialization failed:', err);
  showToast('初始化資料庫失敗，請檢查瀏覽器儲存權限');
});
