/**
 * 條碼 / QR Code 相機掃描器
 * 優先使用瀏覽器原生 BarcodeDetector API（Android Chrome / Edge / Capacitor 零依賴高速辨識）
 * 若瀏覽器尚未開放 BarcodeDetector（例如部分 iOS Safari），提供友善說明與即時預覽/手動輸入切換
 */

export class BarcodeScannerController {
  constructor({ videoEl, statusEl, onDetected }) {
    this.videoEl = videoEl;
    this.statusEl = statusEl;
    this.onDetected = onDetected;
    this.stream = null;
    this.detector = null;
    this.running = false;
    this.rafId = null;
    this.lastScanAt = 0;
  }

  static isNativeDetectorSupported() {
    return typeof window !== 'undefined' && 'BarcodeDetector' in window;
  }

  async start() {
    this.stop();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.setStatus('此環境不支援相機存取（需在 HTTPS 網址或 App 中開啟）', true);
      return false;
    }

    try {
      this.setStatus('正在開啟後置鏡頭...');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });

      this.videoEl.srcObject = this.stream;
      await this.videoEl.play();

      if (BarcodeScannerController.isNativeDetectorSupported()) {
        const supportedFormats = await window.BarcodeDetector.getSupportedFormats().catch(() => [
          'qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'data_matrix', 'upc_a'
        ]);
        this.detector = new window.BarcodeDetector({ formats: supportedFormats });
        this.running = true;
        this.setStatus('請將條碼或 QR Code 對準取景框');
        this.scanLoop();
      } else {
        this.setStatus('此瀏覽器（如 iOS Safari）尚未內建網頁條碼自動解碼；建議改用 Android Chrome / APK，或直接點擊下方手動輸入（支援 iOS 鍵盤「掃描文字」）', true);
      }
      return true;
    } catch (err) {
      console.warn('Camera open failed:', err);
      this.setStatus('無法開啟相機，請確認已允許相機權限', true);
      return false;
    }
  }

  async scanLoop() {
    if (!this.running || !this.detector) return;
    const now = performance.now();
    // 每 160ms 偵測一次，節省電量同時保持即時反應
    if (now - this.lastScanAt >= 160 && this.videoEl.readyState >= 2) {
      this.lastScanAt = now;
      try {
        const codes = await this.detector.detect(this.videoEl);
        if (codes && codes.length > 0 && codes[0].rawValue) {
          const val = String(codes[0].rawValue).trim();
          this.stop();
          this.onDetected?.(val, codes[0].format || 'barcode');
          return;
        }
      } catch (_) {
        // 忽略單幀解碼錯誤
      }
    }
    this.rafId = requestAnimationFrame(() => this.scanLoop());
  }

  setStatus(msg, isWarn = false) {
    if (!this.statusEl) return;
    this.statusEl.textContent = msg;
    this.statusEl.classList.toggle('is-warn', Boolean(isWarn));
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
  }
}
