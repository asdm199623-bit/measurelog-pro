/**
 * 現場硬體與多媒體輔助：照片壓縮、語音輸入、震動回饋、Web Audio 音效提示、防螢幕休眠 (Wake Lock)
 */

// ==================== 照片壓縮 ====================

/**
 * 將手機拍攝或選取的照片縮放並壓縮成 JPEG Blob（預設長邊 <= 1600px，品質 0.82）
 */
export async function compressImageFile(file, maxDim = 1600, quality = 0.82) {
  const bitmapOrImg = await loadImageElement(file);
  const srcW = bitmapOrImg.naturalWidth || bitmapOrImg.width;
  const srcH = bitmapOrImg.naturalHeight || bitmapOrImg.height;

  let dstW = srcW;
  let dstH = srcH;
  if (srcW > maxDim || srcH > maxDim) {
    if (srcW >= srcH) {
      dstW = maxDim;
      dstH = Math.round((srcH * maxDim) / srcW);
    } else {
      dstH = maxDim;
      dstW = Math.round((srcW * maxDim) / srcH);
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dstW, dstH);
  ctx.drawImage(bitmapOrImg, 0, 0, dstW, dstH);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('照片壓縮失敗');
  return blob;
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

// ==================== 語音快速輸入 ====================

export function isSpeechSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

/**
 * 將中文口語數字/小數點正規化（用於數字欄位語音輸入）
 */
export function normalizeSpokenNumber(transcript) {
  let s = String(transcript || '').trim();
  const digitMap = {
    '零': '0', '〇': '0', '一': '1', '二': '2', '兩': '2', '三': '3',
    '四': '4', '五': '5', '六': '6', '七': '7', '八': '8', '九': '9',
    '點': '.', '負': '-', '減': '-'
  };
  s = s.replace(/[零〇一二兩三四五六七八九點負減]/g, (ch) => digitMap[ch] || ch);
  s = s.replace(/\s+/g, '');
  const match = s.match(/-?\d+(?:\.\d+)?/);
  return match ? match[0] : transcript.trim();
}

let activeRecognition = null;

export function startVoiceInput({ isDecimal = false, onResult, onStatus, onEnd }) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    onStatus?.('此瀏覽器不支援語音輸入，請改用鍵盤語音麥克風');
    onEnd?.();
    return null;
  }

  if (activeRecognition) {
    try { activeRecognition.stop(); } catch (_) {}
    activeRecognition = null;
  }

  const rec = new SpeechRec();
  rec.lang = 'zh-TW';
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  activeRecognition = rec;

  rec.onstart = () => onStatus?.('正在聆聽，請說出內容...');
  rec.onresult = (e) => {
    const raw = e.results?.[0]?.[0]?.transcript || '';
    const finalVal = isDecimal ? normalizeSpokenNumber(raw) : raw.trim();
    onResult?.(finalVal, raw);
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed') onStatus?.('未授與麥克風權限');
    else if (e.error === 'no-speech') onStatus?.('未偵測到語音');
    else onStatus?.(`語音辨識中斷 (${e.error})`);
  };
  rec.onend = () => {
    activeRecognition = null;
    onEnd?.();
  };

  rec.start();
  return rec;
}

export function stopVoiceInput() {
  if (activeRecognition) {
    try { activeRecognition.stop(); } catch (_) {}
    activeRecognition = null;
  }
}

// ==================== 震動與音效回饋 ====================

let audioCtx = null;

function getAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playFeedback(type, { sound = true, haptic = true } = {}) {
  if (haptic && navigator.vibrate) {
    if (type === 'fail') navigator.vibrate([90, 60, 120]);
    else if (type === 'scan') navigator.vibrate(35);
    else navigator.vibrate(20);
  }

  if (!sound) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const beep = (freq, startOffset, duration, wave = 'sine', gainVal = 0.12) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    if (type === 'fail') {
      beep(340, 0, 0.14, 'sawtooth', 0.14);
      beep(260, 0.17, 0.22, 'sawtooth', 0.14);
    } else if (type === 'scan') {
      beep(1180, 0, 0.09, 'sine', 0.11);
    } else {
      beep(780, 0, 0.08, 'sine', 0.09);
      beep(1040, 0.07, 0.09, 'sine', 0.08);
    }
  } catch (_) {
    // 忽略音訊播放受限錯誤
  }
}

// ==================== 螢幕常亮 (Screen Wake Lock) ====================

let wakeLockSentinel = null;

export function isWakeLockSupported() {
  return 'wakeLock' in navigator;
}

export async function setWakeLock(enabled) {
  if (!isWakeLockSupported()) return false;
  if (!enabled) {
    if (wakeLockSentinel) {
      try { await wakeLockSentinel.release(); } catch (_) {}
      wakeLockSentinel = null;
    }
    return false;
  }
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
    });
    return true;
  } catch (err) {
    console.warn('WakeLock request failed:', err);
    return false;
  }
}
