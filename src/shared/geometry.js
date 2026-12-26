// 共享几何纯函数：显示坐标归一化、点选裁切、外扩对齐、羽化半径、工作分辨率与整图降级规则。
import {
  SelectionError,
  SELECTION_ERROR_CODES,
  assertImageSize,
  normalizeSelection,
  normalizedGeometryToPixelSelection,
} from './normalize.js';

export const DEFAULT_PIPELINE = Object.freeze({
  alignStep: 8,
  contextExpandRatio: 0.40,
  pointWindowFraction: 0.45,
  featherScale: 0.12,
  featherMin: 12,
  featherMax: 48,
  fullEditBboxRatio: 0.60,
  megapixels: 1.0,
  resolutionSteps: 64,
});

export const EDIT_MODES = Object.freeze({
  LOCAL: 'local',
  FULL: 'full',
});

export const EDIT_MODE_REASONS = Object.freeze({
  REQUESTED_LOCAL: 'requested_local',
  REQUESTED_FULL: 'requested_full',
  BBOX_AREA_EXCEEDED: 'bbox_area_exceeds_threshold',
});

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// 四舍五入（.5 向上），与 Phase 0 探针 round_half_up 一致。
export function roundHalfUp(value) {
  return Math.floor(value + 0.5);
}

// 银行家舍入，与 Python round / Comfy ImageScaleToTotalPixels 一致。
export function roundHalfToEven(value) {
  const lower = Math.floor(value);
  const diff = value - lower;
  if (diff > 0.5) return lower + 1;
  if (diff < 0.5) return lower;
  return lower % 2 === 0 ? lower : lower + 1;
}

export function alignDown(value, step = DEFAULT_PIPELINE.alignStep) {
  return Math.floor(value / step) * step;
}

export function alignUp(value, step = DEFAULT_PIPELINE.alignStep) {
  return Math.ceil(value / step) * step;
}

function positiveFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} 必须是正的有限数值`);
  }
  return value;
}

function finite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} 必须是有限数值`);
  }
  return value;
}

export function resolvePipelineOptions(options = {}) {
  const merged = { ...DEFAULT_PIPELINE, ...(options ?? {}) };
  if (!Number.isInteger(merged.alignStep) || merged.alignStep < 1) throw new RangeError('alignStep 必须是正整数');
  finite(merged.contextExpandRatio, 'contextExpandRatio');
  if (merged.contextExpandRatio < 0) throw new RangeError('contextExpandRatio 不能为负');
  positiveFinite(merged.pointWindowFraction, 'pointWindowFraction');
  if (merged.pointWindowFraction > 1) throw new RangeError('pointWindowFraction 不能大于 1');
  positiveFinite(merged.featherScale, 'featherScale');
  if (!Number.isFinite(merged.featherMin) || !Number.isFinite(merged.featherMax) || merged.featherMin < 0 || merged.featherMax < merged.featherMin) {
    throw new RangeError('featherMin/featherMax 非法');
  }
  finite(merged.fullEditBboxRatio, 'fullEditBboxRatio');
  if (merged.fullEditBboxRatio <= 0 || merged.fullEditBboxRatio > 1) throw new RangeError('fullEditBboxRatio 必须在 (0, 1] 内');
  positiveFinite(merged.megapixels, 'megapixels');
  if (!Number.isInteger(merged.resolutionSteps) || merged.resolutionSteps < 1) throw new RangeError('resolutionSteps 必须是正整数');
  return merged;
}

// 以 object-fit: contain 计算图像在容器中的实际 CSS 显示矩形；DPR 不参与归一化语义。
export function computeImageDisplayRect({
  containerWidth,
  containerHeight,
  containerLeft = 0,
  containerTop = 0,
  sourceWidth,
  sourceHeight,
} = {}) {
  positiveFinite(containerWidth, 'containerWidth');
  positiveFinite(containerHeight, 'containerHeight');
  positiveFinite(sourceWidth, 'sourceWidth');
  positiveFinite(sourceHeight, 'sourceHeight');
  finite(containerLeft, 'containerLeft');
  finite(containerTop, 'containerTop');
  const scale = Math.min(containerWidth / sourceWidth, containerHeight / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  const left = containerLeft + (containerWidth - width) / 2;
  const top = containerTop + (containerHeight - height) / 2;
  return Object.freeze({ left, top, width, height, scale, sourceWidth, sourceHeight });
}

export function clientPointToNormalized(clientPoint, displayRect) {
  const { clientX, clientY } = clientPoint ?? {};
  finite(clientX, 'clientX');
  finite(clientY, 'clientY');
  const { left, top, width, height } = displayRect ?? {};
  finite(left, 'displayRect.left');
  finite(top, 'displayRect.top');
  positiveFinite(width, 'displayRect.width');
  positiveFinite(height, 'displayRect.height');
  return Object.freeze({
    u: clamp((clientX - left) / width, 0, 1),
    v: clamp((clientY - top) / height, 0, 1),
  });
}

export function normalizedToClientPoint(normalized, displayRect) {
  const { u, v } = normalized ?? {};
  finite(u, 'u');
  finite(v, 'v');
  if (u < 0 || u > 1 || v < 0 || v > 1) throw new RangeError('归一化坐标必须在 [0, 1] 内');
  const { left, top, width, height } = displayRect ?? {};
  finite(left, 'displayRect.left');
  finite(top, 'displayRect.top');
  positiveFinite(width, 'displayRect.width');
  positiveFinite(height, 'displayRect.height');
  return Object.freeze({ clientX: left + u * width, clientY: top + v * height });
}

// 锁定方案 G3：clamp(round(shortSide * 0.12), 12, 48)。
export function featherRadiusFor(shortSide, options = {}) {
  const opts = resolvePipelineOptions(options);
  positiveFinite(shortSide, 'shortSide');
  return clamp(roundHalfUp(shortSide * opts.featherScale), opts.featherMin, opts.featherMax);
}

// 点选方形窗口，约短边 45%，按 8px 网格对齐并夹在图像内。
export function pointWindowRect(point, width, height, options = {}) {
  assertImageSize(width, height);
  const opts = resolvePipelineOptions(options);
  if (!point || typeof point !== 'object' || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new TypeError('point 必须包含有限数值 x/y');
  }
  const step = opts.alignStep;
  const shortImg = Math.min(width, height);
  const alignedMaxSide = Math.floor(shortImg / step) * step;
  const px = clamp(Math.trunc(point.x), 0, width - 1);
  const py = clamp(Math.trunc(point.y), 0, height - 1);
  let side;
  if (alignedMaxSide >= step) {
    const rawSide = roundHalfUp((shortImg * opts.pointWindowFraction) / step) * step;
    side = clamp(rawSide, step, alignedMaxSide);
  } else {
    // 极小图（短边小于对齐网格）退化为短边全幅，优先保证不越界。
    side = shortImg;
  }
  const maxX0 = alignedMaxSide >= step ? alignDown(width - side, step) : 0;
  const maxY0 = alignedMaxSide >= step ? alignDown(height - side, step) : 0;
  const x0 = alignDown(clamp(alignDown(px - Math.floor(side / 2), step), 0, maxX0), step);
  const y0 = alignDown(clamp(alignDown(py - Math.floor(side / 2), step), 0, maxY0), step);
  const x1 = Math.min(width, x0 + side);
  const y1 = Math.min(height, y0 + side);
  return Object.freeze({ x0, y0, x1, y1 });
}

// 由选区包围盒外扩上下文后按 8px 对齐并夹取边界。
export function expandSelectionBBox(bbox, width, height, options = {}) {
  assertImageSize(width, height);
  const opts = resolvePipelineOptions(options);
  if (!bbox || typeof bbox !== 'object') throw new TypeError('bbox 必须是对象');
  const { x0, y0, x1, y1 } = bbox;
  finite(x0, 'bbox.x0');
  finite(y0, 'bbox.y0');
  finite(x1, 'bbox.x1');
  finite(y1, 'bbox.y1');
  if (x1 <= x0 || y1 <= y0) throw new RangeError('bbox 宽高必须为正');
  const bw = x1 - x0;
  const bh = y1 - y0;
  const mx = roundHalfUp(bw * opts.contextExpandRatio);
  const my = roundHalfUp(bh * opts.contextExpandRatio);
  const cropX0 = clamp(alignDown(x0 - mx, opts.alignStep), 0, width);
  const cropY0 = clamp(alignDown(y0 - my, opts.alignStep), 0, height);
  const cropX1 = clamp(alignUp(x1 + mx, opts.alignStep), 0, width);
  const cropY1 = clamp(alignUp(y1 + my, opts.alignStep), 0, height);
  if (cropX1 <= cropX0 || cropY1 <= cropY0) throw new RangeError('外扩后的裁切框为空');
  return Object.freeze({ x0: cropX0, y0: cropY0, x1: cropX1, y1: cropY1 });
}

// 约 1MP 工作分辨率，对齐 64px，与 Comfy ImageScaleToTotalPixels 相同的舍入语义。
export function computeWorkSize(width, height, options = {}) {
  assertImageSize(width, height);
  const opts = resolvePipelineOptions(options);
  const total = opts.megapixels * 1024 * 1024;
  const scaleBy = Math.sqrt(total / (width * height));
  const ww = roundHalfToEven((width * scaleBy) / opts.resolutionSteps) * opts.resolutionSteps;
  const hh = roundHalfToEven((height * scaleBy) / opts.resolutionSteps) * opts.resolutionSteps;
  return Object.freeze({
    width: Math.max(opts.resolutionSteps, ww),
    height: Math.max(opts.resolutionSteps, hh),
  });
}

export function exceedsFullEditThreshold(bboxArea, imageArea, threshold = DEFAULT_PIPELINE.fullEditBboxRatio) {
  finite(bboxArea, 'bboxArea');
  positiveFinite(imageArea, 'imageArea');
  finite(threshold, 'threshold');
  if (bboxArea < 0) throw new RangeError('bboxArea 不能为负');
  return bboxArea > (threshold + 1e-12) * imageArea;
}

// 局部编辑几何总入口：规范化选区 → 点窗口/外扩裁切 → 羽化半径 → 工作尺寸。
export function buildLocalGeometry(inputSelection, width, height, options = {}) {
  const opts = resolvePipelineOptions(options);
  assertImageSize(width, height);
  const selection = normalizeSelection(inputSelection, { width, height });
  let bbox;
  let cropRect;
  let point = null;
  if (selection.kind === 'point') {
    const win = pointWindowRect(selection.point, width, height, opts);
    bbox = Object.freeze({ ...win });
    cropRect = Object.freeze({ ...win });
    const side = win.x1 - win.x0;
    point = Object.freeze({ radius: side / 2, windowSide: side });
  } else {
    bbox = Object.freeze({ ...selection.bbox });
    cropRect = expandSelectionBBox(bbox, width, height, opts);
  }
  const cropWidth = cropRect.x1 - cropRect.x0;
  const cropHeight = cropRect.y1 - cropRect.y0;
  const bboxWidth = bbox.x1 - bbox.x0;
  const bboxHeight = bbox.y1 - bbox.y0;
  const shortSide = Math.min(bboxWidth, bboxHeight);
  const featherRadius = featherRadiusFor(shortSide, opts);
  const workSize = computeWorkSize(cropWidth, cropHeight, opts);
  const step = opts.alignStep;
  const cropAligned8 = [cropRect.x0, cropRect.y0, cropRect.x1, cropRect.y1].every((v) => v % step === 0);
  const cropWithinBounds = cropRect.x0 >= 0 && cropRect.y0 >= 0 && cropRect.x1 <= width && cropRect.y1 <= height && cropWidth > 0 && cropHeight > 0;
  const selectionInsideCrop = cropRect.x0 <= bbox.x0 && cropRect.y0 <= bbox.y0 && bbox.x1 <= cropRect.x1 && bbox.y1 <= cropRect.y1;
  if (!cropWithinBounds) throw new RangeError(`裁切框越界：${JSON.stringify(cropRect)}`);
  if (!selectionInsideCrop) throw new RangeError(`选区包围盒 ${JSON.stringify(bbox)} 未完全落在裁切框内`);
  const bboxArea = bboxWidth * bboxHeight;
  const imageArea = width * height;
  const bboxAreaRatio = bboxArea / imageArea;
  return Object.freeze({
    kind: selection.kind,
    selection,
    bbox,
    cropRect,
    cropSize: Object.freeze({ width: cropWidth, height: cropHeight }),
    shortSide,
    featherRadius,
    workSize,
    point,
    bboxArea,
    imageArea,
    bboxAreaRatio,
    autoFullEdit: exceedsFullEditThreshold(bboxArea, imageArea, opts.fullEditBboxRatio),
    cropAligned8,
    cropWithinBounds,
    selectionInsideCrop,
    touchesImageEdges: Object.freeze({
      left: bbox.x0 === 0,
      top: bbox.y0 === 0,
      right: bbox.x1 === width,
      bottom: bbox.y1 === height,
    }),
  });
}

export function buildLocalGeometryFromNormalized(normalizedSelection, width, height, options = {}) {
  const pixelSelection = normalizedGeometryToPixelSelection(normalizedSelection, { width, height });
  return buildLocalGeometry(pixelSelection, width, height, options);
}

// Host 硬兜底：选区包围盒面积占比超过 60% 时强制整图；显式 full 永远整图。
export function resolveEditMode(geometry, requestedMode = EDIT_MODES.LOCAL, options = {}) {
  if (requestedMode !== EDIT_MODES.LOCAL && requestedMode !== EDIT_MODES.FULL) {
    throw new SelectionError(SELECTION_ERROR_CODES.INVALID_EDIT_MODE, `不支持的 editMode：${String(requestedMode)}`, { requestedMode });
  }
  const threshold = options.fullEditBboxRatio ?? DEFAULT_PIPELINE.fullEditBboxRatio;
  const ratio = geometry?.bboxAreaRatio ?? null;
  if (requestedMode === EDIT_MODES.FULL) {
    return Object.freeze({ editMode: EDIT_MODES.FULL, autoFallback: false, reason: EDIT_MODE_REASONS.REQUESTED_FULL, bboxAreaRatio: ratio });
  }
  if (!geometry || typeof geometry !== 'object') {
    throw new TypeError('局部编辑模式需要有效几何对象');
  }
  let exceeded;
  if (Number.isFinite(geometry.bboxArea) && Number.isFinite(geometry.imageArea)) {
    exceeded = exceedsFullEditThreshold(geometry.bboxArea, geometry.imageArea, threshold);
  } else {
    if (typeof threshold !== 'number' || !Number.isFinite(threshold)) {
      throw new RangeError('threshold 必须是有限数值');
    }
    exceeded = ratio !== null && ratio > threshold + 1e-12;
  }
  if (exceeded) {
    return Object.freeze({ editMode: EDIT_MODES.FULL, autoFallback: true, reason: EDIT_MODE_REASONS.BBOX_AREA_EXCEEDED, bboxAreaRatio: ratio });
  }
  return Object.freeze({ editMode: EDIT_MODES.LOCAL, autoFallback: false, reason: EDIT_MODE_REASONS.REQUESTED_LOCAL, bboxAreaRatio: ratio });
}
