/**
 * 內建量測範本集與預設設定
 */

export const BUILTIN_PRESETS = [
  {
    id: 'preset_general',
    name: '通用量測紀錄',
    description: '一般實驗室或現場快速紀錄（相容原版欄位）',
    builtin: true,
    defaultStage: '一般量測',
    fields: [
      { id: 'f_sample', label: '樣品編號', type: 'text', unit: '', lsl: '', usl: '', sticky: false, autoInc: true, scanEnabled: true },
      { id: 'f_val1', label: '量測數值 1', type: 'decimal', unit: 'mm', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_val2', label: '量測數值 2', type: 'decimal', unit: 'mm', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_note', label: '備註', type: 'text', unit: '', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false }
    ]
  },
  {
    id: 'preset_cell_dim',
    name: '電芯尺寸厚度量測',
    description: '適用電芯外觀尺寸、膨脹厚度與重量量測',
    builtin: true,
    defaultStage: '尺寸量測',
    fields: [
      { id: 'f_cell_id', label: '電芯條碼 / 編號', type: 'text', unit: '', lsl: '', usl: '', sticky: false, autoInc: true, scanEnabled: true },
      { id: 'f_thick', label: '厚度', type: 'decimal', unit: 'mm', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_width', label: '寬度', type: 'decimal', unit: 'mm', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_length', label: '長度', type: 'decimal', unit: 'mm', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_weight', label: '重量', type: 'decimal', unit: 'g', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_note', label: '外觀備註', type: 'text', unit: '', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false }
    ]
  },
  {
    id: 'preset_ocv_ir',
    name: '電壓與內阻 (OCV / IR)',
    description: '開路電壓、交流內阻與環境溫度量測',
    builtin: true,
    defaultStage: 'OCV/IR量測',
    fields: [
      { id: 'f_cell_id', label: '電芯條碼 / 編號', type: 'text', unit: '', lsl: '', usl: '', sticky: false, autoInc: true, scanEnabled: true },
      { id: 'f_ocv', label: '開路電壓 OCV', type: 'decimal', unit: 'V', lsl: '3.20', usl: '3.65', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_acir', label: '交流內阻 ACIR', type: 'decimal', unit: 'mΩ', lsl: '', usl: '1.50', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_temp', label: '環境溫度', type: 'decimal', unit: '℃', lsl: '20', usl: '28', sticky: true, autoInc: false, scanEnabled: false },
      { id: 'f_note', label: '異常備註', type: 'text', unit: '', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false }
    ]
  },
  {
    id: 'preset_iqc',
    name: '進料品管抽檢 (IQC)',
    description: '含上下限公差判定之零件進料檢驗',
    builtin: true,
    defaultStage: 'IQC進料檢',
    fields: [
      { id: 'f_sample', label: '抽檢編號', type: 'text', unit: '', lsl: '', usl: '', sticky: false, autoInc: true, scanEnabled: true },
      { id: 'f_dim_a', label: '關鍵尺寸 A', type: 'decimal', unit: 'mm', lsl: '9.95', usl: '10.05', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_dim_b', label: '關鍵尺寸 B', type: 'decimal', unit: 'mm', lsl: '19.90', usl: '20.10', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_mass', label: '實測重量', type: 'decimal', unit: 'g', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false },
      { id: 'f_note', label: '判定備註', type: 'text', unit: '', lsl: '', usl: '', sticky: false, autoInc: false, scanEnabled: false }
    ]
  }
];

export const STAGE_SUGGESTIONS = [
  '來料檢驗 (IQC)',
  '測試前 (Pre-Test)',
  '測試中 (In-Process)',
  '測試後 (Post-Test)',
  '老化前',
  '老化後',
  '出貨檢驗 (OQC)',
  '一般量測'
];

export const DEFAULT_SETTINGS = {
  theme: 'system',          // 'light' | 'dark' | 'system'
  soundEnabled: true,
  hapticEnabled: true,
  wakeLockEnabled: false,
  defaultOperator: '',
  defaultProject: '專案A',
  activeBatchId: null
};

export function formatDateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

export function createBatchFromPreset(preset, overrides = {}) {
  const now = new Date();
  const iso = now.toISOString();
  const id = `batch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const dateStamp = formatDateStamp(now);
  return {
    id,
    createdAt: iso,
    updatedAt: iso,
    status: 'active', // 'active' | 'exported' | 'archived'
    exportedAt: null,
    archivedAt: null,
    nextSeq: 1,
    presetId: preset.id,
    presetName: preset.name,
    meta: {
      project: overrides.project ?? '專案A',
      batchNo: overrides.batchNo ?? `LOT-${dateStamp}-01`,
      stage: overrides.stage ?? preset.defaultStage ?? '一般量測',
      operator: overrides.operator ?? '',
      instrument: overrides.instrument ?? '',
      notes: overrides.notes ?? ''
    },
    fields: JSON.parse(JSON.stringify(preset.fields))
  };
}
