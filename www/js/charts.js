/**
 * 純 SVG 精工品管趨勢圖元件（零依賴、高解析、支援 LSL / USL 公差帶、平均線與點擊檢視數值）
 */

import { formatNum } from './qc.js';

export function renderTrendChartSvg(container, stat) {
  if (!container) return;
  const pts = stat?.series || [];

  if (pts.length === 0) {
    container.innerHTML = `<div class="chart-empty">此欄位尚無有效數值可繪製趨勢圖</div>`;
    return;
  }

  const W = 520;
  const H = 190;
  const padL = 48;
  const padR = 18;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = pts.map((p) => p.value);
  if (stat.lsl !== null) vals.push(stat.lsl);
  if (stat.usl !== null) vals.push(stat.usl);

  let yMin = Math.min(...vals);
  let yMax = Math.max(...vals);
  if (yMin === yMax) {
    const delta = Math.abs(yMin) * 0.05 || 1;
    yMin -= delta;
    yMax += delta;
  } else {
    const margin = (yMax - yMin) * 0.14;
    yMin -= margin;
    yMax += margin;
  }

  const xOf = (i) => {
    if (pts.length === 1) return padL + plotW / 2;
    return padL + (i / (pts.length - 1)) * plotW;
  };
  const yOf = (v) => padT + ((yMax - v) / (yMax - yMin)) * plotH;

  // 背景水平格線（4 條）
  const gridTicks = 4;
  let gridSvg = '';
  for (let i = 0; i <= gridTicks; i++) {
    const frac = i / gridTicks;
    const val = yMax - frac * (yMax - yMin);
    const y = padT + frac * plotH;
    gridSvg += `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="chart-grid-line" />
      <text x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${formatNum(val, 3)}</text>
    `;
  }

  // 公差合格區間陰影與上下限虛線
  let specSvg = '';
  if (stat.lsl !== null && stat.usl !== null) {
    const yTop = yOf(stat.usl);
    const yBot = yOf(stat.lsl);
    specSvg += `<rect x="${padL}" y="${yTop.toFixed(1)}" width="${plotW}" height="${Math.max(1, yBot - yTop).toFixed(1)}" class="chart-spec-band" />`;
  }
  if (stat.usl !== null) {
    const y = yOf(stat.usl);
    specSvg += `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="chart-limit-line" />
      <text x="${W - padR - 2}" y="${(y - 4).toFixed(1)}" text-anchor="end" class="chart-limit-label">USL ${formatNum(stat.usl)}</text>
    `;
  }
  if (stat.lsl !== null) {
    const y = yOf(stat.lsl);
    specSvg += `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="chart-limit-line" />
      <text x="${W - padR - 2}" y="${(y + 11).toFixed(1)}" text-anchor="end" class="chart-limit-label">LSL ${formatNum(stat.lsl)}</text>
    `;
  }

  // 平均線
  let meanSvg = '';
  if (stat.mean !== null) {
    const ym = yOf(stat.mean);
    meanSvg = `<line x1="${padL}" y1="${ym.toFixed(1)}" x2="${W - padR}" y2="${ym.toFixed(1)}" class="chart-mean-line" />`;
  }

  // 折線路徑
  const polyPoints = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.value).toFixed(1)}`).join(' ');
  const lineSvg = pts.length > 1 ? `<polyline points="${polyPoints}" class="chart-line" />` : '';

  // X 軸標籤（最多顯示 5 個）
  const step = Math.max(1, Math.ceil((pts.length - 1) / 4));
  let xAxisSvg = '';
  for (let i = 0; i < pts.length; i += step) {
    xAxisSvg += `<text x="${xOf(i).toFixed(1)}" y="${H - 7}" text-anchor="middle" class="chart-axis-text">${pts[i].seqLabel}</text>`;
  }
  if (pts.length > 1 && (pts.length - 1) % step !== 0) {
    const lastIdx = pts.length - 1;
    xAxisSvg += `<text x="${xOf(lastIdx).toFixed(1)}" y="${H - 7}" text-anchor="middle" class="chart-axis-text">${pts[lastIdx].seqLabel}</text>`;
  }

  // 資料點
  const dotsSvg = pts.map((p, i) => {
    const cx = xOf(i).toFixed(1);
    const cy = yOf(p.value).toFixed(1);
    const cls = p.status === 'fail' ? 'chart-dot is-fail' : p.status === 'pass' ? 'chart-dot is-pass' : 'chart-dot';
    const r = p.status === 'fail' ? 5 : 4;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" class="${cls}" data-pt-idx="${i}" tabindex="0"><title>${p.seqLabel}: ${p.value}</title></circle>`;
  }).join('');

  const unit = stat.field.unit ? ` ${stat.field.unit}` : '';
  const latest = pts[pts.length - 1];

  container.innerHTML = `
    <div class="chart-readout" data-chart-readout>
      <span>點選資料點查看數值｜最新 <strong>${latest.seqLabel}</strong>：<strong>${formatNum(latest.value)}${unit}</strong></span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" class="trend-svg" role="img" aria-label="${stat.field.label} 趨勢圖">
      ${gridSvg}
      ${specSvg}
      ${meanSvg}
      ${lineSvg}
      ${xAxisSvg}
      ${dotsSvg}
    </svg>
    <div class="chart-legend">
      <span><i class="legend-swatch is-line"></i>量測趨勢</span>
      <span><i class="legend-swatch is-mean"></i>平均 ${formatNum(stat.mean)}${unit}</span>
      ${stat.hasSpec ? `<span><i class="legend-swatch is-limit"></i>公差上下限</span>` : ''}
      ${stat.failCount > 0 ? `<span><i class="legend-swatch is-fail"></i>超規 NG (${stat.failCount})</span>` : ''}
    </div>
  `;

  const readoutEl = container.querySelector('[data-chart-readout]');
  container.querySelectorAll('[data-pt-idx]').forEach((dot) => {
    const showInfo = () => {
      const idx = Number(dot.dataset.ptIdx);
      const pt = pts[idx];
      if (!pt || !readoutEl) return;
      const badge = pt.status === 'fail' ? ' • <strong style="color:var(--danger)">NG 超規</strong>'
        : pt.status === 'pass' ? ' • <strong style="color:var(--success)">PASS</strong>' : '';
      readoutEl.innerHTML = `<span><strong>${pt.seqLabel}</strong>（${pt.timestamp}）：<strong>${formatNum(pt.value)}${unit}</strong>${badge}</span>`;
    };
    dot.addEventListener('click', showInfo);
    dot.addEventListener('mouseenter', showInfo);
  });
}
