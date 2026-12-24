/**
 * 現場硬體與多媒體輔助：照片壓縮、語音輸入、震動回饋、Web Audio 音效提示、防螢幕休眠 (Wake Lock)
 */

// ==================== 照片壓縮 ====================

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
let audioUnlocked = false;

export function isHapticSupported() {
  return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
}

export function isAudioSupported() {
  return typeof window !== 'undefined' && Boolean(window.AudioContext || window.webkitAudioContext);
}

/**
 * 必須在使用者點擊/觸控事件的「同步」呼叫中執行，以解鎖 iOS Safari 與 Android Chrome 的 Web Audio 播放權限
 */
export function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) {
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    if (!audioUnlocked && audioCtx) {
      // 播放極短靜音 buffer 確保 iOS Safari 完全解鎖音訊管線
      const buf = audioCtx.createBuffer(1, 1, 22050);
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(audioCtx.destination);
      src.start(0);
      audioUnlocked = true;
    }
    return audioCtx;
  } catch (_) {
    return null;
  }
}

/**
 * 綁定一次性全域首次觸控解鎖（確保手機上任意首次點擊後音效即就緒）
 */
export function bindAutoAudioUnlock() {
  const handler = () => {
    unlockAudio();
  };
  window.addEventListener('pointerdown', handler, { passive: true, once: true });
  window.addEventListener('touchstart', handler, { passive: true, once: true });
  window.addEventListener('keydown', handler, { passive: true, once: true });
}

export function triggerHaptic(type = 'ok') {
  if (!isHapticSupported()) return false;
  try {
    if (type === 'fail') return navigator.vibrate([120, 70, 160]);
    if (type === 'scan') return navigator.vibrate(45);
    return navigator.vibrate(35);
  } catch (_) {
    return false;
  }
}

export function playSound(type = 'ok') {
  try {
    const ctx = unlockAudio();
    if (!ctx) return false;

    const scheduleTones = () => {
      const now = ctx.currentTime + 0.01;
      const beep = (freq, startOffset, duration, wave = 'triangle', gainVal = 0.28) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.linearRampToValueAtTime(gainVal, now + startOffset + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration + 0.03);
      };

      if (type === 'fail') {
        // 明顯的 NG 雙降調警示音
        beep(440, 0, 0.16, 'sawtooth', 0.26);
        beep(310, 0.19, 0.26, 'sawtooth', 0.28);
      } else if (type === 'scan') {
        beep(1320, 0, 0.10, 'triangle', 0.26);
      } else {
        // 清脆 PASS 雙升調確認音
        beep(880, 0, 0.09, 'triangle', 0.24);
        beep(1174, 0.08, 0.12, 'triangle', 0.24);
      }
    };

    if (ctx.state === 'suspended') {
      ctx.resume().then(scheduleTones).catch(() => {});
    } else {
      scheduleTones();
    }
    return true;
  } catch (_) {
    return false;
  }
}

export function playFeedback(type, { sound = true, haptic = true } = {}) {
  const hapticOk = haptic ? triggerHaptic(type) : false;
  const soundOk = sound ? playSound(type) : false;
  return { soundOk, hapticOk };
}

// ==================== 螢幕常亮 (Screen Wake Lock) ====================

export function isWakeLockSupported() {
  return 'wakeLock' in navigator;
}

let wakeLockSentinel = null;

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
