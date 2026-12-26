// 浏览器端标注导出：与源图同尺寸的黑白蒙版 PNG、叠加选区/裁切框的标注预览 PNG（均为纯 canonical base64）。
import { normalizedGeometryToPixelSelection } from '../shared/normalize.js';
import { readThemeColors, drawAnnotationPreview } from './overlay.js';

function createCanvas(doc, width, height) {
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function canvasToPngBase64(canvas) {
  const url = canvas.toDataURL('image/png');
  const index = typeof url === 'string' ? url.indexOf(',') : -1;
  if (index < 0) throw new Error('无法导出 PNG 数据');
  return url.slice(index + 1);
}

// 白=可修改区域，黑=保持原样；点选不需要蒙版（由 Host 生成点窗口）。
export function renderMaskCanvas(artifact, selection, doc = document) {
  const width = artifact.width;
  const height = artifact.height;
  const canvas = createCanvas(doc, width, height);
  const c2d = canvas.getContext('2d');
  if (!c2d) throw new Error('当前环境不支持 2D 画布');
  c2d.fillStyle = '#000';
  c2d.fillRect(0, 0, width, height);
  const pixel = normalizedGeometryToPixelSelection(selection, { width, height });
  c2d.fillStyle = '#fff';
  if (pixel.kind === 'rect') {
    const r = pixel.rect;
    c2d.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
  } else if (pixel.kind === 'polygon') {
    c2d.beginPath();
    pixel.points.forEach((p, index) => {
      if (index === 0) c2d.moveTo(p.x, p.y);
      else c2d.lineTo(p.x, p.y);
    });
    c2d.closePath();
    c2d.fill('nonzero');
  }
  return canvas;
}

export function exportMaskPngBase64(artifact, selection) {
  return canvasToPngBase64(renderMaskCanvas(artifact, selection));
}

export function renderAnnotatedCanvas(imageEl, artifact, selection, geometry = null, doc = document) {
  if (!imageEl || !imageEl.complete || !imageEl.naturalWidth) {
    const error = new Error('image-not-ready');
    error.code = 'IMAGE_NOT_READY';
    throw error;
  }
  const width = artifact.width;
  const height = artifact.height;
  const canvas = createCanvas(doc, width, height);
  const c2d = canvas.getContext('2d');
  if (!c2d) throw new Error('当前环境不支持 2D 画布');
  c2d.drawImage(imageEl, 0, 0, width, height);
  drawAnnotationPreview(c2d, {
    selection,
    geometry,
    sourceWidth: width,
    sourceHeight: height,
    colors: readThemeColors(null),
  });
  return canvas;
}

export function exportAnnotatedPngBase64(imageEl, artifact, selection, geometry = null) {
  return canvasToPngBase64(renderAnnotatedCanvas(imageEl, artifact, selection, geometry));
}
