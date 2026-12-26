// 画布叠加层绘制：选区高亮 + 实际裁切框虚线（实时显示用显示坐标系，导出标注预览用源图像素坐标系）。
import { buildLocalGeometryFromNormalized } from '../shared/geometry.js';

export function readThemeColors(el) {
  const read = (name, fallback) => {
    try {
      if (!el || typeof getComputedStyle !== 'function') return fallback;
      const value = getComputedStyle(el).getPropertyValue(name).trim();
      return value || fallback;
    } catch {
      return fallback;
    }
  };
  return Object.freeze({
    primary: read('--dsw-alias-state-business-primary', '#2f6fed'),
    crop: read('--dsw-alias-state-warn-primary', '#f59e0b'),
  });
}

function drawDashedRect(c2d, left, top, width, height, color) {
  if (!(width > 0) || !(height > 0)) return;
  c2d.save();
  c2d.globalAlpha = 1;
  c2d.strokeStyle = color;
  c2d.lineWidth = 1.25;
  if (typeof c2d.setLineDash === 'function') c2d.setLineDash([6, 4]);
  const inset = 0.75;
  const w = Math.max(0, width - inset * 2);
  const h = Math.max(0, height - inset * 2);
  if (typeof c2d.strokeRect === 'function') c2d.strokeRect(left + inset, top + inset, w, h);
  if (typeof c2d.setLineDash === 'function') c2d.setLineDash([]);
  c2d.restore();
}

function paintSelection(c2d, { selection, geometry, toCanvas, pixelToCanvas, colors, sourceWidth, sourceHeight }) {
  if (!selection) return;
  c2d.save();
  c2d.lineJoin = 'round';
  if (selection.kind === 'rect') {
    const a = toCanvas(selection.rect.x0, selection.rect.y0);
    const b = toCanvas(selection.rect.x1, selection.rect.y1);
    const left = Math.min(a.x, b.x);
    const top = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    c2d.globalAlpha = 0.18;
    c2d.fillStyle = colors.primary;
    c2d.fillRect(left, top, w, h);
    c2d.globalAlpha = 1;
    c2d.strokeStyle = colors.primary;
    c2d.lineWidth = 1.5;
    c2d.strokeRect(left, top, w, h);
  } else if (selection.kind === 'polygon') {
    const points = selection.points || [];
    if (points.length >= 3) {
      c2d.beginPath();
      points.forEach((p, index) => {
        const c = toCanvas(p.u, p.v);
        if (index === 0) c2d.moveTo(c.x, c.y);
        else c2d.lineTo(c.x, c.y);
      });
      c2d.closePath();
      c2d.globalAlpha = 0.18;
      c2d.fillStyle = colors.primary;
      c2d.fill();
      c2d.globalAlpha = 1;
      c2d.strokeStyle = colors.primary;
      c2d.lineWidth = 1.5;
      c2d.stroke();
    }
  } else if (selection.kind === 'point') {
    const c = toCanvas(selection.point.u, selection.point.v);
    c2d.globalAlpha = 1;
    c2d.strokeStyle = colors.primary;
    c2d.lineWidth = 1.75;
    c2d.beginPath();
    c2d.arc(c.x, c.y, 7, 0, Math.PI * 2);
    c2d.stroke();
    c2d.beginPath();
    c2d.arc(c.x, c.y, 2.5, 0, Math.PI * 2);
    c2d.fillStyle = colors.primary;
    c2d.fill();
  }
  if (geometry) {
    const crop = geometry.autoFullEdit
      ? { x0: 0, y0: 0, x1: sourceWidth, y1: sourceHeight }
      : geometry.cropRect;
    const tl = pixelToCanvas(crop.x0, crop.y0);
    const br = pixelToCanvas(crop.x1, crop.y1);
    drawDashedRect(c2d, tl.x, tl.y, br.x - tl.x, br.y - tl.y, colors.crop);
  }
  c2d.restore();
}

// 实时叠加层：canvas 像素尺寸 = CSS 尺寸 × dpr；displayRect 为图片在舞台内的显示矩形（不含舞台左上偏移）。
export function drawSelectionOverlay(c2d, {
  dpr = 1,
  displayRect,
  sourceWidth,
  sourceHeight,
  selection = null,
  drag = null,
  draftPoints = [],
  hoverPoint = null,
  cursorPoint = null,
  colors = { primary: '#2f6fed', crop: '#f59e0b' },
} = {}) {
  if (!c2d) return;
  c2d.setTransform(1, 0, 0, 1, 0, 0);
  c2d.clearRect(0, 0, c2d.canvas.width, c2d.canvas.height);
  c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  const toCanvas = (u, v) => ({
    x: displayRect.left + u * displayRect.width,
    y: displayRect.top + v * displayRect.height,
  });
  const pixelToCanvas = (x, y) => ({
    x: displayRect.left + (x / sourceWidth) * displayRect.width,
    y: displayRect.top + (y / sourceHeight) * displayRect.height,
  });

  let geometry = null;
  if (selection) {
    try {
      geometry = buildLocalGeometryFromNormalized(selection, sourceWidth, sourceHeight);
    } catch {
      geometry = null;
    }
  }
  if (geometry) {
    paintSelection(c2d, { selection, geometry, toCanvas, pixelToCanvas, colors, sourceWidth, sourceHeight });
  }

  if (drag && drag.anchor && drag.current) {
    const u0 = Math.min(drag.anchor.u, drag.current.u);
    const u1 = Math.max(drag.anchor.u, drag.current.u);
    const v0 = Math.min(drag.anchor.v, drag.current.v);
    const v1 = Math.max(drag.anchor.v, drag.current.v);
    const a = toCanvas(u0, v0);
    const b = toCanvas(u1, v1);
    c2d.save();
    c2d.globalAlpha = 0.14;
    c2d.fillStyle = colors.primary;
    c2d.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    c2d.globalAlpha = 1;
    c2d.strokeStyle = colors.primary;
    c2d.lineWidth = 1.5;
    if (typeof c2d.setLineDash === 'function') c2d.setLineDash([5, 3]);
    c2d.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    if (typeof c2d.setLineDash === 'function') c2d.setLineDash([]);
    c2d.restore();
  }

  if (Array.isArray(draftPoints) && draftPoints.length > 0) {
    c2d.save();
    c2d.strokeStyle = colors.primary;
    c2d.fillStyle = colors.primary;
    c2d.lineWidth = 1.5;
    c2d.lineJoin = 'round';
    c2d.beginPath();
    draftPoints.forEach((p, index) => {
      const c = toCanvas(p.u, p.v);
      if (index === 0) c2d.moveTo(c.x, c.y);
      else c2d.lineTo(c.x, c.y);
    });
    if (hoverPoint) {
      const h = toCanvas(hoverPoint.u, hoverPoint.v);
      c2d.lineTo(h.x, h.y);
    }
    c2d.stroke();
    draftPoints.forEach((p) => {
      const c = toCanvas(p.u, p.v);
      c2d.beginPath();
      c2d.arc(c.x, c.y, 3.5, 0, Math.PI * 2);
      c2d.fill();
    });
    if (hoverPoint) {
      const h = toCanvas(hoverPoint.u, hoverPoint.v);
      c2d.globalAlpha = 0.6;
      c2d.beginPath();
      c2d.arc(h.x, h.y, 3, 0, Math.PI * 2);
      c2d.fill();
    }
    c2d.restore();
  }

  if (cursorPoint && Number.isFinite(cursorPoint.u) && Number.isFinite(cursorPoint.v)) {
    const c = toCanvas(cursorPoint.u, cursorPoint.v);
    c2d.save();
    c2d.strokeStyle = colors.primary;
    c2d.fillStyle = colors.primary;
    c2d.lineWidth = 1.5;
    c2d.beginPath();
    c2d.arc(c.x, c.y, 7, 0, Math.PI * 2);
    c2d.stroke();
    c2d.beginPath();
    c2d.moveTo(c.x - 11, c.y);
    c2d.lineTo(c.x - 3, c.y);
    c2d.moveTo(c.x + 3, c.y);
    c2d.lineTo(c.x + 11, c.y);
    c2d.moveTo(c.x, c.y - 11);
    c2d.lineTo(c.x, c.y - 3);
    c2d.moveTo(c.x, c.y + 3);
    c2d.lineTo(c.x, c.y + 11);
    c2d.stroke();
    c2d.beginPath();
    c2d.arc(c.x, c.y, 1.5, 0, Math.PI * 2);
    c2d.fill();
    c2d.restore();
  }
}

// 导出标注预览用：在源图同尺寸画布上按源图像素坐标绘制选区与裁切框。
export function drawAnnotationPreview(c2d, {
  selection,
  geometry,
  sourceWidth,
  sourceHeight,
  colors = { primary: '#2f6fed', crop: '#f59e0b' },
} = {}) {
  if (!c2d || !selection) return;
  let resolved = geometry;
  if (!resolved) {
    try {
      resolved = buildLocalGeometryFromNormalized(selection, sourceWidth, sourceHeight);
    } catch {
      resolved = null;
    }
  }
  const toCanvas = (u, v) => ({ x: u * sourceWidth, y: v * sourceHeight });
  const pixelToCanvas = (x, y) => ({ x, y });
  paintSelection(c2d, { selection, geometry: resolved, toCanvas, pixelToCanvas, colors, sourceWidth, sourceHeight });
}
