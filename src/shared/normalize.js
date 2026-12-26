// 选区几何规范化与校验（无 DOM、无 React、无 Node I/O）。
// 像素坐标系：[x0, x1) 左闭右开；点与多边形顶点落在像素中心，范围 0..width-1 / 0..height-1。
// 归一化坐标系：u/v 或 x/y 均为 [0, 1]，矩形右/下边界允许等于 1。

export const SELECTION_KINDS = Object.freeze({
  POINT: 'point',
  RECT: 'rect',
  POLYGON: 'polygon',
});

export const MIN_SELECTION_SIDE = 8;
export const MIN_POLYGON_AREA = 16;

export const SELECTION_ERROR_CODES = Object.freeze({
  INVALID_IMAGE_SIZE: 'INVALID_IMAGE_SIZE',
  INVALID_SELECTION: 'INVALID_SELECTION',
  UNKNOWN_SELECTION_KIND: 'UNKNOWN_SELECTION_KIND',
  NON_FINITE_COORDINATE: 'NON_FINITE_COORDINATE',
  OUT_OF_BOUNDS: 'OUT_OF_BOUNDS',
  EMPTY_SELECTION: 'EMPTY_SELECTION',
  SELECTION_TOO_SMALL: 'SELECTION_TOO_SMALL',
  POLYGON_TOO_FEW_POINTS: 'POLYGON_TOO_FEW_POINTS',
  POLYGON_DEGENERATE: 'POLYGON_DEGENERATE',
  INVALID_EDIT_MODE: 'INVALID_EDIT_MODE',
});

export class SelectionError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'SelectionError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, message, details) {
  throw new SelectionError(code, message, details);
}

export function assertImageSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    fail('INVALID_IMAGE_SIZE', `图像尺寸非法：width=${String(width)} height=${String(height)}`, { width, height });
  }
}

function finiteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('NON_FINITE_COORDINATE', `${name} 必须是有限数值`, { name, value });
  }
  return value;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readPoint(value, name) {
  if (Array.isArray(value)) {
    if (value.length !== 2) fail('INVALID_SELECTION', `${name} 必须是 [x, y]`, { name });
    return { x: finiteNumber(value[0], `${name}[0]`), y: finiteNumber(value[1], `${name}[1]`) };
  }
  if (isPlainObject(value) && 'x' in value && 'y' in value) {
    return { x: finiteNumber(value.x, `${name}.x`), y: finiteNumber(value.y, `${name}.y`) };
  }
  return fail('INVALID_SELECTION', `${name} 必须是 {x, y} 或 [x, y]`, { name });
}

function readRect(value, name) {
  let raw;
  if (Array.isArray(value)) {
    if (value.length !== 4) fail('INVALID_SELECTION', `${name} 必须是 [x0, y0, x1, y1]`, { name });
    raw = { x0: value[0], y0: value[1], x1: value[2], y1: value[3] };
  } else if (isPlainObject(value) && 'x0' in value && 'y0' in value && 'x1' in value && 'y1' in value) {
    raw = { x0: value.x0, y0: value.y0, x1: value.x1, y1: value.y1 };
  } else {
    return fail('INVALID_SELECTION', `${name} 必须是 {x0, y0, x1, y1} 或四元数组`, { name });
  }
  const x0 = finiteNumber(raw.x0, `${name}.x0`);
  const y0 = finiteNumber(raw.y0, `${name}.y0`);
  const x1 = finiteNumber(raw.x1, `${name}.x1`);
  const y1 = finiteNumber(raw.y1, `${name}.y1`);
  return { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) };
}

function readUV(value, name) {
  if (Array.isArray(value)) {
    if (value.length !== 2) fail('INVALID_SELECTION', `${name} 必须是 [u, v]`, { name });
    return { u: finiteNumber(value[0], `${name}[0]`), v: finiteNumber(value[1], `${name}[1]`) };
  }
  if (isPlainObject(value)) {
    if ('u' in value && 'v' in value) {
      return { u: finiteNumber(value.u, `${name}.u`), v: finiteNumber(value.v, `${name}.v`) };
    }
    if ('x' in value && 'y' in value) {
      return { u: finiteNumber(value.x, `${name}.x`), v: finiteNumber(value.y, `${name}.y`) };
    }
  }
  return fail('INVALID_SELECTION', `${name} 必须是 {u, v}`, { name });
}

function roundHalfUp(value) {
  return Math.floor(value + 0.5);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function dedupeOpenRing(points, equal) {
  const open = [];
  for (const point of points) {
    if (open.length === 0 || !equal(open[open.length - 1], point)) open.push(point);
  }
  if (open.length > 1 && equal(open[0], open[open.length - 1])) open.pop();
  return open;
}

function signedArea2(points, getX, getY) {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += getX(a) * getY(b) - getX(b) * getY(a);
  }
  return sum;
}

// 返回闭合环（首点重复在末尾），并清理连续重复点。
export function closePolygon(points) {
  if (!Array.isArray(points)) fail('INVALID_SELECTION', 'points 必须是数组');
  if (points.length === 0) fail('EMPTY_SELECTION', '多边形点位为空');
  const raw = points.map((point, index) => readPoint(point, `points[${index}]`));
  const equal = (a, b) => a.x === b.x && a.y === b.y;
  const open = dedupeOpenRing(raw, equal);
  if (open.length < 3) {
    fail('POLYGON_TOO_FEW_POINTS', `多边形至少需要 3 个不重复顶点，实际 ${open.length} 个`, { count: open.length });
  }
  return [...open, { x: open[0].x, y: open[0].y }];
}

// 像素坐标下的多边形面积（绝对值）。
export function polygonArea(points) {
  if (!Array.isArray(points) || points.length === 0) return 0;
  const pts = points.map((point, index) => readPoint(point, `points[${index}]`));
  return Math.abs(signedArea2(pts, (p) => p.x, (p) => p.y)) / 2;
}

// 像素坐标下的包围盒，右/下边界为开区间（max + 1）。
export function polygonBBox(points) {
  if (!Array.isArray(points)) fail('INVALID_SELECTION', 'points 必须是数组');
  if (points.length === 0) fail('EMPTY_SELECTION', '多边形点位为空');
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  points.forEach((point, index) => {
    const p = readPoint(point, `points[${index}]`);
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  });
  return { x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 };
}

// 像素空间选区规范化。接受点/矩形/多边形，返回带专属 bbox 的规范对象。
export function normalizeSelection(input, imageSize, options = {}) {
  const { width, height } = imageSize ?? {};
  assertImageSize(width, height);
  const minSide = options.minSide ?? MIN_SELECTION_SIDE;
  const minPolygonArea = options.minPolygonArea ?? MIN_POLYGON_AREA;
  if (!isPlainObject(input)) fail('INVALID_SELECTION', '选区必须是对象');
  const kind = input.kind;
  if (kind === SELECTION_KINDS.POINT) {
    const raw = readPoint(input.point, 'point');
    if (raw.x < 0 || raw.x > width - 1 || raw.y < 0 || raw.y > height - 1) {
      fail('OUT_OF_BOUNDS', '点选坐标超出图像范围', { point: raw, width, height });
    }
    return Object.freeze({
      kind,
      point: Object.freeze({ x: roundHalfUp(raw.x), y: roundHalfUp(raw.y) }),
    });
  }
  if (kind === SELECTION_KINDS.RECT) {
    const raw = readRect(input.rect, 'rect');
    if (raw.x0 < 0 || raw.y0 < 0 || raw.x1 > width || raw.y1 > height) {
      fail('OUT_OF_BOUNDS', '矩形选区超出图像范围', { rect: raw, width, height });
    }
    const x0 = roundHalfUp(raw.x0);
    const y0 = roundHalfUp(raw.y0);
    const x1 = roundHalfUp(raw.x1);
    const y1 = roundHalfUp(raw.y1);
    if (x1 <= x0 || y1 <= y0) {
      fail('EMPTY_SELECTION', '矩形选区为空', { rect: { x0, y0, x1, y1 } });
    }
    const bw = x1 - x0;
    const bh = y1 - y0;
    if (bw < minSide || bh < minSide) {
      fail('SELECTION_TOO_SMALL', `矩形选区过小（${bw}×${bh}，至少 ${minSide}px）`, { width: bw, height: bh, minSide });
    }
    const rect = Object.freeze({ x0, y0, x1, y1 });
    return Object.freeze({ kind, rect, bbox: rect });
  }
  if (kind === SELECTION_KINDS.POLYGON) {
    if (!Array.isArray(input.points)) fail('INVALID_SELECTION', '多边形 points 必须是数组');
    if (input.points.length === 0) fail('EMPTY_SELECTION', '多边形选区为空');
    const rounded = input.points.map((point, index) => {
      const raw = readPoint(point, `points[${index}]`);
      if (raw.x < 0 || raw.x > width - 1 || raw.y < 0 || raw.y > height - 1) {
        fail('OUT_OF_BOUNDS', `多边形顶点越界：points[${index}]`, { point: raw, width, height });
      }
      return { x: roundHalfUp(raw.x), y: roundHalfUp(raw.y) };
    });
    const open = dedupeOpenRing(rounded, (a, b) => a.x === b.x && a.y === b.y);
    if (open.length < 3) {
      fail('POLYGON_TOO_FEW_POINTS', `多边形至少需要 3 个不重复顶点，实际 ${open.length} 个`, { count: open.length });
    }
    const area = Math.abs(signedArea2(open, (p) => p.x, (p) => p.y)) / 2;
    if (area === 0) fail('POLYGON_DEGENERATE', '多边形面积为零（顶点共线或重合）');
    const xs = open.map((p) => p.x);
    const ys = open.map((p) => p.y);
    const bbox = Object.freeze({
      x0: Math.min(...xs),
      y0: Math.min(...ys),
      x1: Math.max(...xs) + 1,
      y1: Math.max(...ys) + 1,
    });
    const bw = bbox.x1 - bbox.x0;
    const bh = bbox.y1 - bbox.y0;
    if (bw < minSide || bh < minSide || area < minPolygonArea) {
      fail('SELECTION_TOO_SMALL', `多边形选区过小（包围盒 ${bw}×${bh}，面积 ${area}px²）`, { width: bw, height: bh, area, minSide, minPolygonArea });
    }
    const points = Object.freeze(open.map((p) => Object.freeze({ x: p.x, y: p.y })));
    const ring = Object.freeze([...points, points[0]]);
    return Object.freeze({ kind, points, ring, bbox });
  }
  return fail('UNKNOWN_SELECTION_KIND', `不支持的选区类型：${String(kind)}`, { kind });
}

// 校验并规范化客户端提交的 [0, 1] 归一化几何。
export function normalizeNormalizedSelection(input) {
  if (!isPlainObject(input)) fail('INVALID_SELECTION', '选区几何必须是对象');
  const kind = input.kind;
  if (kind === SELECTION_KINDS.POINT) {
    const raw = readUV(input.point, 'point');
    if (raw.u < 0 || raw.u > 1 || raw.v < 0 || raw.v > 1) {
      fail('OUT_OF_BOUNDS', '点选归一化坐标必须在 [0, 1] 内', { point: raw });
    }
    return Object.freeze({ kind, point: Object.freeze({ u: raw.u, v: raw.v }) });
  }
  if (kind === SELECTION_KINDS.RECT) {
    const raw = readRect(input.rect, 'rect');
    if (raw.x0 < 0 || raw.y0 < 0 || raw.x1 > 1 || raw.y1 > 1) {
      fail('OUT_OF_BOUNDS', '矩形归一化坐标必须在 [0, 1] 内', { rect: raw });
    }
    if (raw.x1 <= raw.x0 || raw.y1 <= raw.y0) {
      fail('EMPTY_SELECTION', '矩形选区为空', { rect: raw });
    }
    return Object.freeze({ kind, rect: Object.freeze({ ...raw }) });
  }
  if (kind === SELECTION_KINDS.POLYGON) {
    if (!Array.isArray(input.points)) fail('INVALID_SELECTION', '多边形 points 必须是数组');
    if (input.points.length === 0) fail('EMPTY_SELECTION', '多边形选区为空');
    const raw = input.points.map((value, index) => {
      const p = readUV(value, `points[${index}]`);
      if (p.u < 0 || p.u > 1 || p.v < 0 || p.v > 1) {
        fail('OUT_OF_BOUNDS', `多边形归一化顶点越界：points[${index}]`, { point: p });
      }
      return p;
    });
    const equal = (a, b) => a.u === b.u && a.v === b.v;
    const open = dedupeOpenRing(raw, equal);
    if (open.length < 3) {
      fail('POLYGON_TOO_FEW_POINTS', `多边形至少需要 3 个不重复顶点，实际 ${open.length} 个`, { count: open.length });
    }
    const area = Math.abs(signedArea2(open, (p) => p.u, (p) => p.v)) / 2;
    if (area <= 1e-12) fail('POLYGON_DEGENERATE', '多边形面积为零（顶点共线或重合）');
    const points = Object.freeze(open.map((p) => Object.freeze({ u: p.u, v: p.v })));
    const ring = Object.freeze([...points, points[0]]);
    return Object.freeze({ kind, points, ring });
  }
  return fail('UNKNOWN_SELECTION_KIND', `不支持的选区类型：${String(kind)}`, { kind });
}

// 归一化几何 → 像素空间规范选区（含最小尺寸/空选区校验）。
export function normalizedGeometryToPixelSelection(input, imageSize, options = {}) {
  const { width, height } = imageSize ?? {};
  assertImageSize(width, height);
  const normalized = normalizeNormalizedSelection(input);
  let pixel;
  if (normalized.kind === SELECTION_KINDS.POINT) {
    pixel = {
      kind: 'point',
      point: {
        x: clamp(Math.floor(normalized.point.u * width), 0, width - 1),
        y: clamp(Math.floor(normalized.point.v * height), 0, height - 1),
      },
    };
  } else if (normalized.kind === SELECTION_KINDS.RECT) {
    const r = normalized.rect;
    pixel = {
      kind: 'rect',
      rect: {
        x0: clamp(roundHalfUp(r.x0 * width), 0, width),
        y0: clamp(roundHalfUp(r.y0 * height), 0, height),
        x1: clamp(roundHalfUp(r.x1 * width), 0, width),
        y1: clamp(roundHalfUp(r.y1 * height), 0, height),
      },
    };
  } else {
    pixel = {
      kind: 'polygon',
      points: normalized.points.map((p) => ({
        x: clamp(Math.floor(p.u * width), 0, width - 1),
        y: clamp(Math.floor(p.v * height), 0, height - 1),
      })),
    };
  }
  return normalizeSelection(pixel, imageSize, options);
}
