/**
 * IndexedDB 本地資料庫引擎（支援批次管理、大量紀錄、現場照片 Blob、範本集與舊版 localStorage 自動遷移）
 */

import { BUILTIN_PRESETS, DEFAULT_SETTINGS, createBatchFromPreset } from './presets.js';

const DB_NAME = 'MeasureLogProDB';
const DB_VERSION = 1;

const LEGACY_KEYS = {
  FIELDS: 'measure_app_fields_v1',
  RECORDS: 'measure_app_records_v1',
  NEXT_SEQ: 'measure_app_next_seq_v1',
  MIGRATED: 'measure_app_migrated_v2'
};

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('batches')) {
        db.createObjectStore('batches', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('records')) {
        const recStore = db.createObjectStore('records', { keyPath: 'id' });
        recStore.createIndex('by_batch', 'batchId', { unique: false });
      }
      if (!db.objectStoreNames.contains('photos')) {
        const photoStore = db.createObjectStore('photos', { keyPath: 'id' });
        photoStore.createIndex('by_record', 'recordId', { unique: false });
        photoStore.createIndex('by_batch', 'batchId', { unique: false });
      }
      if (!db.objectStoreNames.contains('presets')) {
        db.createObjectStore('presets', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ==================== 批次 Batches ====================

export async function getAllBatches() {
  const db = await openDB();
  const tx = db.transaction('batches', 'readonly');
  const list = await reqPromise(tx.objectStore('batches').getAll());
  return list.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
}

export async function getBatch(id) {
  const db = await openDB();
  const tx = db.transaction('batches', 'readonly');
  return reqPromise(tx.objectStore('batches').get(id));
}

export async function saveBatch(batch) {
  batch.updatedAt = new Date().toISOString();
  const db = await openDB();
  const tx = db.transaction('batches', 'readwrite');
  tx.objectStore('batches').put(batch);
  await txDone(tx);
  return batch;
}

export async function deleteBatchCascade(batchId) {
  const db = await openDB();
  const tx = db.transaction(['batches', 'records', 'photos'], 'readwrite');
  tx.objectStore('batches').delete(batchId);

  const recIdx = tx.objectStore('records').index('by_batch');
  const recKeys = await reqPromise(recIdx.getAllKeys(batchId));
  recKeys.forEach((k) => tx.objectStore('records').delete(k));

  const photoIdx = tx.objectStore('photos').index('by_batch');
  const photoKeys = await reqPromise(photoIdx.getAllKeys(batchId));
  photoKeys.forEach((k) => tx.objectStore('photos').delete(k));

  await txDone(tx);
}

// ==================== 紀錄 Records ====================

export async function getRecordsByBatch(batchId) {
  const db = await openDB();
  const tx = db.transaction('records', 'readonly');
  const idx = tx.objectStore('records').index('by_batch');
  const list = await reqPromise(idx.getAll(batchId));
  // 新到舊排序（依 seq 降冪）
  return list.sort((a, b) => (b.seq || 0) - (a.seq || 0));
}

export async function getAllRecords() {
  const db = await openDB();
  const tx = db.transaction('records', 'readonly');
  return reqPromise(tx.objectStore('records').getAll());
}

export async function saveRecord(record) {
  const db = await openDB();
  const tx = db.transaction('records', 'readwrite');
  tx.objectStore('records').put(record);
  await txDone(tx);
  return record;
}

export async function deleteRecordCascade(recordId) {
  const db = await openDB();
  const tx = db.transaction(['records', 'photos'], 'readwrite');
  tx.objectStore('records').delete(recordId);
  const photoIdx = tx.objectStore('photos').index('by_record');
  const photoKeys = await reqPromise(photoIdx.getAllKeys(recordId));
  photoKeys.forEach((k) => tx.objectStore('photos').delete(k));
  await txDone(tx);
}

export async function clearBatchRecords(batchId) {
  const db = await openDB();
  const tx = db.transaction(['records', 'photos'], 'readwrite');
  const recIdx = tx.objectStore('records').index('by_batch');
  const recKeys = await reqPromise(recIdx.getAllKeys(batchId));
  recKeys.forEach((k) => tx.objectStore('records').delete(k));

  const photoIdx = tx.objectStore('photos').index('by_batch');
  const photoKeys = await reqPromise(photoIdx.getAllKeys(batchId));
  photoKeys.forEach((k) => tx.objectStore('photos').delete(k));

  await txDone(tx);
}

// ==================== 照片 Photos ====================

export async function savePhoto(photoObj) {
  const db = await openDB();
  const tx = db.transaction('photos', 'readwrite');
  tx.objectStore('photos').put(photoObj);
  await txDone(tx);
  return photoObj;
}

export async function getPhotosByRecord(recordId) {
  const db = await openDB();
  const tx = db.transaction('photos', 'readonly');
  const idx = tx.objectStore('photos').index('by_record');
  return reqPromise(idx.getAll(recordId));
}

export async function getPhotosByBatch(batchId) {
  const db = await openDB();
  const tx = db.transaction('photos', 'readonly');
  const idx = tx.objectStore('photos').index('by_batch');
  return reqPromise(idx.getAll(batchId));
}

export async function deletePhoto(photoId) {
  const db = await openDB();
  const tx = db.transaction('photos', 'readwrite');
  tx.objectStore('photos').delete(photoId);
  await txDone(tx);
}

// ==================== 範本 Presets ====================

export async function getAllPresets() {
  const db = await openDB();
  const tx = db.transaction('presets', 'readonly');
  const custom = await reqPromise(tx.objectStore('presets').getAll());
  return [...BUILTIN_PRESETS, ...custom];
}

export async function saveCustomPreset(preset) {
  const db = await openDB();
  const tx = db.transaction('presets', 'readwrite');
  tx.objectStore('presets').put({ ...preset, builtin: false });
  await txDone(tx);
  return preset;
}

export async function deleteCustomPreset(presetId) {
  const db = await openDB();
  const tx = db.transaction('presets', 'readwrite');
  tx.objectStore('presets').delete(presetId);
  await txDone(tx);
}

// ==================== 設定 Settings ====================

export async function loadSettings() {
  const db = await openDB();
  const tx = db.transaction('settings', 'readonly');
  const rows = await reqPromise(tx.objectStore('settings').getAll());
  const map = { ...DEFAULT_SETTINGS };
  rows.forEach((r) => {
    map[r.key] = r.value;
  });
  return map;
}

export async function saveSetting(key, value) {
  const db = await openDB();
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put({ key, value });
  await txDone(tx);
}

// ==================== 舊版 localStorage 自動遷移 & 初始化 ====================

export async function initializeDatabase() {
  await openDB();
  let migratedCount = 0;

  // 檢查是否有舊版 v1 localStorage 資料
  try {
    const alreadyMigrated = localStorage.getItem(LEGACY_KEYS.MIGRATED);
    const oldRecordsRaw = localStorage.getItem(LEGACY_KEYS.RECORDS);
    const oldFieldsRaw = localStorage.getItem(LEGACY_KEYS.FIELDS);

    if (!alreadyMigrated && (oldRecordsRaw || oldFieldsRaw)) {
      const oldRecords = oldRecordsRaw ? JSON.parse(oldRecordsRaw) : [];
      const oldFields = oldFieldsRaw ? JSON.parse(oldFieldsRaw) : [];

      if (Array.isArray(oldRecords) && oldRecords.length > 0) {
        const normalizedFields = (Array.isArray(oldFields) && oldFields.length > 0 ? oldFields : BUILTIN_PRESETS[0].fields)
          .map((f, idx) => ({
            id: f.id || `f_legacy_${idx}`,
            label: f.label || `欄位 ${idx + 1}`,
            type: f.type === 'decimal' ? 'decimal' : 'text',
            unit: '',
            lsl: '',
            usl: '',
            sticky: false,
            autoInc: idx === 0 && f.type !== 'decimal',
            scanEnabled: idx === 0 && f.type !== 'decimal'
          }));

        const maxSeq = oldRecords.reduce((m, r) => Math.max(m, Number(r.seq) || 0), 0);
        const oldSeq = parseInt(localStorage.getItem(LEGACY_KEYS.NEXT_SEQ) || '0', 10);
        const batch = createBatchFromPreset(
          { id: 'legacy', name: '舊版遷移範本', defaultStage: '舊版遷移', fields: normalizedFields },
          { project: '舊版遷移資料', batchNo: 'LEGACY-V1', stage: '歷史遷移' }
        );
        batch.nextSeq = Math.max(oldSeq || 1, maxSeq + 1);
        await saveBatch(batch);

        for (const r of oldRecords) {
          await saveRecord({
            id: r.id || `rec_legacy_${r.seq}_${Date.now()}`,
            batchId: batch.id,
            seq: Number(r.seq) || 1,
            timestamp: r.timestamp || new Date().toISOString(),
            values: r.values || {},
            photoIds: []
          });
          migratedCount += 1;
        }
        await saveSetting('activeBatchId', batch.id);
      }
      localStorage.setItem(LEGACY_KEYS.MIGRATED, '1');
    }
  } catch (err) {
    console.warn('Legacy migration skipped:', err);
  }

  // 確保至少有一個預設批次
  const batches = await getAllBatches();
  if (batches.length === 0) {
    const settings = await loadSettings();
    const initialBatch = createBatchFromPreset(BUILTIN_PRESETS[0], {
      project: settings.defaultProject || '專案A',
      operator: settings.defaultOperator || ''
    });
    await saveBatch(initialBatch);
    await saveSetting('activeBatchId', initialBatch.id);
  }

  return { migratedCount };
}

// ==================== 全資料庫備份與還原 ====================

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  const [header, base64] = dataUrl.split(',');
  const mime = (header.match(/:(.*?);/) || [])[1] || 'image/jpeg';
  const bin = atob(base64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

export async function exportFullBackupJson() {
  const db = await openDB();
  const [batches, records, photos, customPresets, settings] = await Promise.all([
    getAllBatches(),
    getAllRecords(),
    reqPromise(db.transaction('photos', 'readonly').objectStore('photos').getAll()),
    reqPromise(db.transaction('presets', 'readonly').objectStore('presets').getAll()),
    loadSettings()
  ]);

  const serializedPhotos = [];
  for (const p of photos) {
    serializedPhotos.push({
      id: p.id,
      batchId: p.batchId,
      recordId: p.recordId,
      filename: p.filename,
      mimeType: p.mimeType,
      size: p.size,
      createdAt: p.createdAt,
      dataUrl: p.blob ? await blobToDataUrl(p.blob) : null
    });
  }

  return JSON.stringify({
    schema: 'measurelog-pro-backup-v1',
    exportedAt: new Date().toISOString(),
    batches,
    records,
    photos: serializedPhotos,
    presets: customPresets,
    settings
  }, null, 2);
}

export async function importFullBackupJson(jsonText) {
  const data = JSON.parse(jsonText);
  if (!data || data.schema !== 'measurelog-pro-backup-v1') {
    throw new Error('無效的備份檔格式（非 MeasureLog Pro 備份檔）');
  }

  const db = await openDB();
  const tx = db.transaction(['batches', 'records', 'photos', 'presets', 'settings'], 'readwrite');

  (data.batches || []).forEach((b) => tx.objectStore('batches').put(b));
  (data.records || []).forEach((r) => tx.objectStore('records').put(r));
  (data.presets || []).forEach((pr) => tx.objectStore('presets').put(pr));
  (data.photos || []).forEach((p) => {
    const blob = p.dataUrl ? dataUrlToBlob(p.dataUrl) : null;
    tx.objectStore('photos').put({
      id: p.id,
      batchId: p.batchId,
      recordId: p.recordId,
      filename: p.filename,
      mimeType: p.mimeType,
      size: p.size,
      createdAt: p.createdAt,
      blob
    });
  });

  if (data.settings && typeof data.settings === 'object') {
    Object.entries(data.settings).forEach(([key, value]) => {
      tx.objectStore('settings').put({ key, value });
    });
  }

  await txDone(tx);
  return {
    batches: (data.batches || []).length,
    records: (data.records || []).length,
    photos: (data.photos || []).length
  };
}
