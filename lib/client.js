/* 自动生成文件：由 tools/emit-client.mjs 从 src/shared 与 src/client 内联而成，请勿手改。 */
(function () {
  'use strict';
  var loader = typeof window !== 'undefined' ? window.__ModuleLoader__ : undefined;
  if (!loader || typeof loader.load !== 'function') {
    throw new Error('dsh-image-studio client bundle: window.__ModuleLoader__ is not available');
  }
  loader.load({
    id: "dsh-image-studio",
    factory: function (require) {
      var module = { exports: {} };
      var exports = module.exports;
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
      var __definitions = Object.create(null);
      var __cache = Object.create(null);
      var __external = Object.create(null);
      function __define(id, factory) { __definitions[id] = factory; }
      function __require(id) {
        if (id === 'react') {
          if (!__external[id]) __external[id] = require(id);
          return __external[id];
        }
        var cached = __cache[id];
        if (cached) return cached.exports;
        var factory = __definitions[id];
        if (typeof factory !== 'function') throw new Error('dsh-image-studio client module not found: ' + id);
        var mod = { exports: {} };
        __cache[id] = mod;
        factory(mod, mod.exports, __require);
        return mod.exports;
      }

      /* ================= shared/normalize.js ================= */
      __define("shared/normalize.js", function (module, exports, __require) {
        // 选区几何规范化与校验（无 DOM、无 React、无 Node I/O）。
        // 像素坐标系：[x0, x1) 左闭右开；点与多边形顶点落在像素中心，范围 0..width-1 / 0..height-1。
        // 归一化坐标系：u/v 或 x/y 均为 [0, 1]，矩形右/下边界允许等于 1。

        const SELECTION_KINDS = Object.freeze({
          POINT: 'point',
          RECT: 'rect',
          POLYGON: 'polygon',
        });

        const MIN_SELECTION_SIDE = 8;
        const MIN_POLYGON_AREA = 16;

        const SELECTION_ERROR_CODES = Object.freeze({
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

        class SelectionError extends Error {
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

        function assertImageSize(width, height) {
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
        function closePolygon(points) {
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
        function polygonArea(points) {
          if (!Array.isArray(points) || points.length === 0) return 0;
          const pts = points.map((point, index) => readPoint(point, `points[${index}]`));
          return Math.abs(signedArea2(pts, (p) => p.x, (p) => p.y)) / 2;
        }

        // 像素坐标下的包围盒，右/下边界为开区间（max + 1）。
        function polygonBBox(points) {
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
        function normalizeSelection(input, imageSize, options = {}) {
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
        function normalizeNormalizedSelection(input) {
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
        function normalizedGeometryToPixelSelection(input, imageSize, options = {}) {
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


        /* ---- exports ---- */
        exports["SELECTION_KINDS"] = SELECTION_KINDS;
        exports["MIN_SELECTION_SIDE"] = MIN_SELECTION_SIDE;
        exports["MIN_POLYGON_AREA"] = MIN_POLYGON_AREA;
        exports["SELECTION_ERROR_CODES"] = SELECTION_ERROR_CODES;
        exports["SelectionError"] = SelectionError;
        exports["assertImageSize"] = assertImageSize;
        exports["closePolygon"] = closePolygon;
        exports["polygonArea"] = polygonArea;
        exports["polygonBBox"] = polygonBBox;
        exports["normalizeSelection"] = normalizeSelection;
        exports["normalizeNormalizedSelection"] = normalizeNormalizedSelection;
        exports["normalizedGeometryToPixelSelection"] = normalizedGeometryToPixelSelection;
      });

      /* ================= shared/geometry.js ================= */
      __define("shared/geometry.js", function (module, exports, __require) {
        // 共享几何纯函数：显示坐标归一化、点选裁切、外扩对齐、羽化半径、工作分辨率与整图降级规则。
        const { SelectionError, SELECTION_ERROR_CODES, assertImageSize, normalizeSelection, normalizedGeometryToPixelSelection } = __require("shared/normalize.js");

        const DEFAULT_PIPELINE = Object.freeze({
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

        const EDIT_MODES = Object.freeze({
          LOCAL: 'local',
          FULL: 'full',
        });

        const EDIT_MODE_REASONS = Object.freeze({
          REQUESTED_LOCAL: 'requested_local',
          REQUESTED_FULL: 'requested_full',
          BBOX_AREA_EXCEEDED: 'bbox_area_exceeds_threshold',
        });

        function clamp(value, min, max) {
          return Math.min(max, Math.max(min, value));
        }

        // 四舍五入（.5 向上），与 Phase 0 探针 round_half_up 一致。
        function roundHalfUp(value) {
          return Math.floor(value + 0.5);
        }

        // 银行家舍入，与 Python round / Comfy ImageScaleToTotalPixels 一致。
        function roundHalfToEven(value) {
          const lower = Math.floor(value);
          const diff = value - lower;
          if (diff > 0.5) return lower + 1;
          if (diff < 0.5) return lower;
          return lower % 2 === 0 ? lower : lower + 1;
        }

        function alignDown(value, step = DEFAULT_PIPELINE.alignStep) {
          return Math.floor(value / step) * step;
        }

        function alignUp(value, step = DEFAULT_PIPELINE.alignStep) {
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

        function resolvePipelineOptions(options = {}) {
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
        function computeImageDisplayRect({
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

        function clientPointToNormalized(clientPoint, displayRect) {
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

        function normalizedToClientPoint(normalized, displayRect) {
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
        function featherRadiusFor(shortSide, options = {}) {
          const opts = resolvePipelineOptions(options);
          positiveFinite(shortSide, 'shortSide');
          return clamp(roundHalfUp(shortSide * opts.featherScale), opts.featherMin, opts.featherMax);
        }

        // 点选方形窗口，约短边 45%，按 8px 网格对齐并夹在图像内。
        function pointWindowRect(point, width, height, options = {}) {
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
        function expandSelectionBBox(bbox, width, height, options = {}) {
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
        function computeWorkSize(width, height, options = {}) {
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

        function exceedsFullEditThreshold(bboxArea, imageArea, threshold = DEFAULT_PIPELINE.fullEditBboxRatio) {
          finite(bboxArea, 'bboxArea');
          positiveFinite(imageArea, 'imageArea');
          finite(threshold, 'threshold');
          if (bboxArea < 0) throw new RangeError('bboxArea 不能为负');
          return bboxArea > (threshold + 1e-12) * imageArea;
        }

        // 局部编辑几何总入口：规范化选区 → 点窗口/外扩裁切 → 羽化半径 → 工作尺寸。
        function buildLocalGeometry(inputSelection, width, height, options = {}) {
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

        function buildLocalGeometryFromNormalized(normalizedSelection, width, height, options = {}) {
          const pixelSelection = normalizedGeometryToPixelSelection(normalizedSelection, { width, height });
          return buildLocalGeometry(pixelSelection, width, height, options);
        }

        // Host 硬兜底：选区包围盒面积占比超过 60% 时强制整图；显式 full 永远整图。
        function resolveEditMode(geometry, requestedMode = EDIT_MODES.LOCAL, options = {}) {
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


        /* ---- exports ---- */
        exports["DEFAULT_PIPELINE"] = DEFAULT_PIPELINE;
        exports["EDIT_MODES"] = EDIT_MODES;
        exports["EDIT_MODE_REASONS"] = EDIT_MODE_REASONS;
        exports["clamp"] = clamp;
        exports["roundHalfUp"] = roundHalfUp;
        exports["roundHalfToEven"] = roundHalfToEven;
        exports["alignDown"] = alignDown;
        exports["alignUp"] = alignUp;
        exports["resolvePipelineOptions"] = resolvePipelineOptions;
        exports["computeImageDisplayRect"] = computeImageDisplayRect;
        exports["clientPointToNormalized"] = clientPointToNormalized;
        exports["normalizedToClientPoint"] = normalizedToClientPoint;
        exports["featherRadiusFor"] = featherRadiusFor;
        exports["pointWindowRect"] = pointWindowRect;
        exports["expandSelectionBBox"] = expandSelectionBBox;
        exports["computeWorkSize"] = computeWorkSize;
        exports["exceedsFullEditThreshold"] = exceedsFullEditThreshold;
        exports["buildLocalGeometry"] = buildLocalGeometry;
        exports["buildLocalGeometryFromNormalized"] = buildLocalGeometryFromNormalized;
        exports["resolveEditMode"] = resolveEditMode;
      });

      /* ================= shared/wait-machine.js ================= */
      __define("shared/wait-machine.js", function (module, exports, __require) {
        // 右侧等待态纯状态机（无 React、无 DOM、无 Node I/O）。
        //
        // 状态：idle → submitting → waiting → (switching | endedNoArtifact | cancelled | timedOut | error)
        // 规则（与实施方案 §9.3 一致）：
        // - 提交被接受后进入 waiting，同时开始轮询与稳定窗口计时；提交被拒绝用 ERROR(reason='submit_rejected') 直接进入 error。
        // - SESSION_RUNNING(true) 记录“已观察到本回合运行”；随后 SESSION_RUNNING(false) 视为本轮结束，无新作品则 endedNoArtifact。
        // - 从未观察到 running=true 时，初始 false 不结束等待；由稳定窗口的 SETTLE_ELAPSED 兜底退出。
        // - ARTIFACT_FOUND 在 waiting 或 endedNoArtifact（最终查询晚到）时切到 switching；取消/超时/错误后不再自动切换。
        // - CANCEL_WAIT 只退出等待、保留当前作品，不调用 session.cancel()，不打断助手回合。
        // - 不适用的事件不会改变状态，transition 返回同一个 state 引用（便于订阅方跳过无效通知）。
        const WAIT_STATUSES = Object.freeze({
          IDLE: 'idle',
          SUBMITTING: 'submitting',
          WAITING: 'waiting',
          SWITCHING: 'switching',
          ENDED_NO_ARTIFACT: 'endedNoArtifact',
          CANCELLED: 'cancelled',
          TIMED_OUT: 'timedOut',
          ERROR: 'error',
        });

        const WAIT_EVENTS = Object.freeze({
          SUBMIT_STARTED: 'SUBMIT_STARTED',
          SUBMIT_ACCEPTED: 'SUBMIT_ACCEPTED',
          SESSION_RUNNING: 'SESSION_RUNNING',
          ARTIFACT_FOUND: 'ARTIFACT_FOUND',
          SETTLE_ELAPSED: 'SETTLE_ELAPSED',
          CANCEL_WAIT: 'CANCEL_WAIT',
          TIMEOUT: 'TIMEOUT',
          ERROR: 'ERROR',
          RESET: 'RESET',
        });

        const WAIT_END_REASONS = Object.freeze({
          ARTIFACT_FOUND: 'artifact_found',
          TURN_ENDED: 'turn_ended',
          SETTLE_ELAPSED: 'settle_elapsed',
          USER_CANCELLED: 'user_cancelled',
          TIMEOUT: 'timeout',
          ERROR: 'error',
        });

        const DEFAULT_WAIT_OPTIONS = Object.freeze({
          pollIntervalMs: 1500,
          settlePollCycles: 3,
          timeoutMs: 10 * 60 * 1000,
        });

        const STATUS_VALUES = new Set(Object.values(WAIT_STATUSES));
        const EVENT_VALUES = new Set(Object.values(WAIT_EVENTS));
        const ACTIVE_STATUSES = new Set([WAIT_STATUSES.SUBMITTING, WAIT_STATUSES.WAITING]);
        const TERMINAL_STATUSES = new Set([
          WAIT_STATUSES.SWITCHING,
          WAIT_STATUSES.ENDED_NO_ARTIFACT,
          WAIT_STATUSES.CANCELLED,
          WAIT_STATUSES.TIMED_OUT,
          WAIT_STATUSES.ERROR,
        ]);

        function positiveFinite(value, name) {
          if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
            throw new RangeError(`${name} 必须是正的有限数值`);
          }
          return value;
        }

        function resolveWaitOptions(options) {
          if (options === null || typeof options !== 'object') throw new TypeError('options 必须是对象');
          const merged = { ...DEFAULT_WAIT_OPTIONS, ...options };
          positiveFinite(merged.pollIntervalMs, 'pollIntervalMs');
          if (!Number.isInteger(merged.settlePollCycles) || merged.settlePollCycles < 1) {
            throw new RangeError('settlePollCycles 必须是正整数');
          }
          positiveFinite(merged.timeoutMs, 'timeoutMs');
          const settleWindowMs = merged.settleWindowMs ?? merged.pollIntervalMs * merged.settlePollCycles;
          positiveFinite(settleWindowMs, 'settleWindowMs');
          return {
            pollIntervalMs: merged.pollIntervalMs,
            settlePollCycles: merged.settlePollCycles,
            settleWindowMs,
            timeoutMs: merged.timeoutMs,
          };
        }

        function createWaitState(options = {}) {
          const config = resolveWaitOptions(options);
          return Object.freeze({
            status: WAIT_STATUSES.IDLE,
            attempt: 0,
            observedRunning: false,
            artifactId: null,
            reason: null,
            error: null,
            submittedAt: null,
            endedAt: null,
            lastEvent: null,
            ...config,
          });
        }

        // 单一转移函数：state 不可变；event 为 { type, ...payload }；options.now 可注入时钟便于测试。
        function transition(state, event, options = {}) {
          if (!state || typeof state !== 'object' || !STATUS_VALUES.has(state.status)) {
            throw new TypeError('state 必须是 createWaitState/transition 产生的等待态');
          }
          if (!event || typeof event !== 'object' || typeof event.type !== 'string' || !EVENT_VALUES.has(event.type)) {
            throw new RangeError(`未知等待事件：${String(event?.type)}`);
          }
          const now = options.now ?? event.at ?? Date.now();
          if (typeof now !== 'number' || !Number.isFinite(now)) throw new RangeError('now 必须是有限数值');
          const { type } = event;
          const next = (fields) => Object.freeze({ ...state, ...fields, lastEvent: type });
          const isActive = state.status === WAIT_STATUSES.SUBMITTING || state.status === WAIT_STATUSES.WAITING;

          if (type === WAIT_EVENTS.RESET) {
            return Object.freeze({
              ...state,
              status: WAIT_STATUSES.IDLE,
              attempt: state.attempt + 1,
              observedRunning: false,
              artifactId: null,
              reason: null,
              error: null,
              submittedAt: null,
              endedAt: null,
              lastEvent: type,
            });
          }

          if (type === WAIT_EVENTS.SUBMIT_STARTED) {
            if (isActive) return state;
            return next({
              status: WAIT_STATUSES.SUBMITTING,
              attempt: state.attempt + 1,
              observedRunning: false,
              artifactId: null,
              reason: null,
              error: null,
              submittedAt: null,
              endedAt: null,
            });
          }

          if (type === WAIT_EVENTS.SUBMIT_ACCEPTED) {
            if (state.status !== WAIT_STATUSES.SUBMITTING) return state;
            return next({
              status: WAIT_STATUSES.WAITING,
              observedRunning: false,
              artifactId: null,
              reason: null,
              error: null,
              submittedAt: now,
              endedAt: null,
            });
          }

          if (type === WAIT_EVENTS.SESSION_RUNNING) {
            if (typeof event.running !== 'boolean') throw new TypeError('SESSION_RUNNING 事件必须带布尔 running');
            if (state.status !== WAIT_STATUSES.WAITING) return state;
            if (event.running) {
              if (state.observedRunning) return state;
              return next({ observedRunning: true });
            }
            // 未观察到本轮 running=true 时，false 可能只是初始快照，不能据此结束等待。
            if (!state.observedRunning) return state;
            return next({
              status: WAIT_STATUSES.ENDED_NO_ARTIFACT,
              reason: WAIT_END_REASONS.TURN_ENDED,
              endedAt: now,
            });
          }

          if (type === WAIT_EVENTS.ARTIFACT_FOUND) {
            if (typeof event.artifactId !== 'string' || event.artifactId.trim().length === 0) {
              throw new TypeError('ARTIFACT_FOUND 事件必须带非空 artifactId');
            }
            if (state.status !== WAIT_STATUSES.WAITING && state.status !== WAIT_STATUSES.ENDED_NO_ARTIFACT) return state;
            return next({
              status: WAIT_STATUSES.SWITCHING,
              artifactId: event.artifactId,
              reason: WAIT_END_REASONS.ARTIFACT_FOUND,
              error: null,
              endedAt: now,
            });
          }

          if (type === WAIT_EVENTS.SETTLE_ELAPSED) {
            if (state.status !== WAIT_STATUSES.WAITING || state.observedRunning) return state;
            return next({
              status: WAIT_STATUSES.ENDED_NO_ARTIFACT,
              reason: WAIT_END_REASONS.SETTLE_ELAPSED,
              endedAt: now,
            });
          }

          if (type === WAIT_EVENTS.CANCEL_WAIT) {
            if (!isActive) return state;
            return next({ status: WAIT_STATUSES.CANCELLED, reason: WAIT_END_REASONS.USER_CANCELLED, endedAt: now });
          }

          if (type === WAIT_EVENTS.TIMEOUT) {
            if (!isActive) return state;
            return next({ status: WAIT_STATUSES.TIMED_OUT, reason: WAIT_END_REASONS.TIMEOUT, endedAt: now });
          }

          // ERROR
          if (!isActive) return state;
          const reason = typeof event.reason === 'string' && event.reason.trim().length > 0 ? event.reason : WAIT_END_REASONS.ERROR;
          let message = null;
          if (typeof event.message === 'string' && event.message.trim().length > 0) message = event.message;
          else if (event.error instanceof Error) message = event.error.message || null;
          else if (typeof event.error === 'string' && event.error.trim().length > 0) message = event.error;
          return next({ status: WAIT_STATUSES.ERROR, reason, error: message, endedAt: now });
        }

        function isWaitActive(state) {
          return ACTIVE_STATUSES.has(state?.status);
        }

        function isWaitTerminal(state) {
          return TERMINAL_STATUSES.has(state?.status);
        }

        function isWaitBusy(state) {
          return isWaitActive(state);
        }

        function canCancelWait(state) {
          return isWaitActive(state);
        }

        // 提交任务/按钮是否可用：仅在未处于提交或等待时允许发起新请求。
        function canSubmitWait(state) {
          return state?.status === WAIT_STATUSES.IDLE || isWaitTerminal(state);
        }

        // 轮询会话新作品只在 waiting 期间进行。
        function shouldPollWait(state) {
          return state?.status === WAIT_STATUSES.WAITING;
        }

        // 控制器据此在进入 idle/switching/任意终态时清理计时器与订阅。
        function shouldStopWaitTimers(state) {
          return !isWaitActive(state);
        }

        // 等待态相关截止时间；提交被接受前返回 null。稳定窗口只在从未观察到 running=true 时生效。
        function waitDeadlines(state) {
          if (!state || state.submittedAt === null || state.submittedAt === undefined) return null;
          return Object.freeze({
            settleAt: state.submittedAt + state.settleWindowMs,
            timeoutAt: state.submittedAt + state.timeoutMs,
          });
        }


        /* ---- exports ---- */
        exports["WAIT_STATUSES"] = WAIT_STATUSES;
        exports["WAIT_EVENTS"] = WAIT_EVENTS;
        exports["WAIT_END_REASONS"] = WAIT_END_REASONS;
        exports["DEFAULT_WAIT_OPTIONS"] = DEFAULT_WAIT_OPTIONS;
        exports["createWaitState"] = createWaitState;
        exports["transition"] = transition;
        exports["isWaitActive"] = isWaitActive;
        exports["isWaitTerminal"] = isWaitTerminal;
        exports["isWaitBusy"] = isWaitBusy;
        exports["canCancelWait"] = canCancelWait;
        exports["canSubmitWait"] = canSubmitWait;
        exports["shouldPollWait"] = shouldPollWait;
        exports["shouldStopWaitTimers"] = shouldStopWaitTimers;
        exports["waitDeadlines"] = waitDeadlines;
      });

      /* ================= shared/manifest.js ================= */
      __define("shared/manifest.js", function (module, exports, __require) {
        // 作品元数据与版本谱系纯函数（无 React、无 DOM、无 Node I/O）。
        // 作品/标注 ID 由服务端生成并严格校验（art_<uuid> / ann_<uuid>），不接受用户输入作为文件路径。
        // 版本规则：根作品为 v1（action=generate）；每次修改生成子作品（action=edit），
        // 版本号取同谱系（同 rootId）当前最大版本 + 1，因此从旧版本分支也会得到谱系内唯一且递增的新版本号。

        const ARTIFACT_ACTIONS = Object.freeze({
          GENERATE: 'generate',
          EDIT: 'edit',
        });

        const ARTIFACT_EDIT_MODES = Object.freeze({
          LOCAL: 'local',
          FULL: 'full',
        });

        const ARTIFACT_ROUTE_PREFIX = '/api/image-studio/artifacts';

        const SEED_MIN = 1;
        const SEED_MAX = 2147483647;

        const ARTIFACT_ERROR_CODES = Object.freeze({
          INVALID_ARTIFACT_ID: 'INVALID_ARTIFACT_ID',
          INVALID_ANNOTATION_ID: 'INVALID_ANNOTATION_ID',
          INVALID_MANIFEST: 'INVALID_MANIFEST',
          INVALID_INPUT: 'INVALID_INPUT',
          INVALID_SEED: 'INVALID_SEED',
          ARTIFACT_NOT_FOUND: 'ARTIFACT_NOT_FOUND',
          SOURCE_MISMATCH: 'SOURCE_MISMATCH',
          SESSION_MISMATCH: 'SESSION_MISMATCH',
          LINEAGE_INCONSISTENT: 'LINEAGE_INCONSISTENT',
        });

        class ArtifactError extends Error {
          constructor(code, message, details) {
            super(message);
            this.name = 'ArtifactError';
            this.code = code;
            if (details !== undefined) this.details = details;
          }
        }

        function fail(code, message, details) {
          throw new ArtifactError(code, message, details);
        }

        function invalidField(field, message, value) {
          fail(ARTIFACT_ERROR_CODES.INVALID_MANIFEST, `${field} ${message}`, { field, value });
        }

        const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
        const ARTIFACT_ID_RE = /^art_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
        const ANNOTATION_ID_RE = /^ann_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
        const ARTIFACT_IMAGE_PATH_RE = /(?:^|\/)api\/image-studio\/artifacts\/([^/]+)\/image$/;

        function isPlainObject(value) {
          return value !== null && typeof value === 'object' && !Array.isArray(value);
        }

        function isNonEmptyString(value) {
          return typeof value === 'string' && value.trim().length > 0;
        }

        function defaultUuid() {
          const source = globalThis.crypto;
          if (!source || typeof source.randomUUID !== 'function') {
            fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, '当前环境缺少 crypto.randomUUID，请显式注入 uuid');
          }
          return source.randomUUID();
        }

        function isValidArtifactId(id) {
          return typeof id === 'string' && ARTIFACT_ID_RE.test(id);
        }

        function assertArtifactId(id) {
          if (!isValidArtifactId(id)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_ARTIFACT_ID, `作品 ID 非法：${String(id)}`, { id });
          }
          return id;
        }

        function createArtifactId(uuid) {
          const raw = uuid ?? defaultUuid();
          if (typeof raw !== 'string' || !UUID_RE.test(raw.toLowerCase())) {
            fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, `uuid 非法：${String(raw)}`, { uuid: raw });
          }
          return `art_${raw.toLowerCase()}`;
        }

        function isValidAnnotationId(id) {
          return typeof id === 'string' && ANNOTATION_ID_RE.test(id);
        }

        function assertAnnotationId(id) {
          if (!isValidAnnotationId(id)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_ANNOTATION_ID, `标注 ID 非法：${String(id)}`, { id });
          }
          return id;
        }

        function createAnnotationId(uuid) {
          const raw = uuid ?? defaultUuid();
          if (typeof raw !== 'string' || !UUID_RE.test(raw.toLowerCase())) {
            fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, `uuid 非法：${String(raw)}`, { uuid: raw });
          }
          return `ann_${raw.toLowerCase()}`;
        }

        function isValidSeed(seed) {
          return Number.isInteger(seed) && seed >= SEED_MIN && seed <= SEED_MAX;
        }

        // 显式种子必须落在 1..2^31-1；未给（undefined/null）时用随机源生成同范围整数。
        function normalizeSeed(seed, random = Math.random) {
          if (seed === undefined || seed === null) {
            const roll = random();
            if (typeof roll !== 'number' || !Number.isFinite(roll)) {
              fail(ARTIFACT_ERROR_CODES.INVALID_SEED, '随机源返回值必须是有限数值', { roll });
            }
            const scaled = Math.floor(roll * SEED_MAX) + 1;
            return Math.min(SEED_MAX, Math.max(SEED_MIN, scaled));
          }
          if (!isValidSeed(seed)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_SEED, `seed 必须是 1..${SEED_MAX} 的整数，实际 ${String(seed)}`, { seed });
          }
          return seed;
        }

        function resolveCreatedAt(createdAt, now) {
          if (createdAt !== undefined && createdAt !== null) return createdAt;
          const nowMs = now ?? Date.now();
          if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new RangeError('now 必须是有限数值');
          return new Date(nowMs).toISOString();
        }

        function validateCropRect(rect, width, height) {
          const { x0, y0, x1, y1 } = rect;
          for (const [key, value] of Object.entries({ x0, y0, x1, y1 })) {
            if (!Number.isInteger(value) || value < 0) {
              invalidField(`cropRect.${key}`, '必须是非负整数', value);
            }
          }
          if (x1 <= x0 || y1 <= y0) invalidField('cropRect', '宽高必须为正', rect);
          if (x1 > width || y1 > height) invalidField('cropRect', '不能超出源图尺寸', rect);
          return Object.freeze({ x0, y0, x1, y1 });
        }

        function freezeManifest(manifest) {
          if (manifest.cropRect) manifest.cropRect = Object.freeze({ ...manifest.cropRect });
          return Object.freeze(manifest);
        }

        // 校验单个作品元数据的字段与内部不变量；不通过抛 ArtifactError。
        function validateManifest(manifest) {
          if (!isPlainObject(manifest)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_MANIFEST, '作品元数据必须是对象');
          }
          const {
            id, rootId, parentId, version, sessionId, action, model, prompt, instruction,
            width, height, seed, sourceArtifactId, annotationId, editMode, cropRect, featherRadius,
            attachmentRef, taskId, createdAt, durationMs,
          } = manifest;

          assertArtifactId(id);
          assertArtifactId(rootId);
          if (parentId !== null) assertArtifactId(parentId);

          if (!Number.isInteger(version) || version < 1) invalidField('version', '必须是正整数', version);
          if (!isNonEmptyString(sessionId)) invalidField('sessionId', '必须是非空字符串', sessionId);
          if (action !== ARTIFACT_ACTIONS.GENERATE && action !== ARTIFACT_ACTIONS.EDIT) {
            invalidField('action', '必须是 generate 或 edit', action);
          }
          if (!isNonEmptyString(model)) invalidField('model', '必须是非空字符串', model);
          if (!Number.isInteger(width) || width <= 0) invalidField('width', '必须是正整数', width);
          if (!Number.isInteger(height) || height <= 0) invalidField('height', '必须是正整数', height);
          if (!isValidSeed(seed)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_SEED, `seed 必须是 1..${SEED_MAX} 的整数`, { field: 'seed', value: seed });
          }
          if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) {
            invalidField('createdAt', '必须是可解析的 ISO 时间字符串', createdAt);
          }
          if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
            invalidField('durationMs', '必须是非负有限数值', durationMs);
          }
          if (!isNonEmptyString(taskId)) invalidField('taskId', '必须是非空字符串', taskId);
          if (
            attachmentRef === null
            || attachmentRef === undefined
            || (typeof attachmentRef !== 'object' && typeof attachmentRef !== 'string')
          ) {
            invalidField('attachmentRef', '必须是非空的附件引用（对象或字符串）', attachmentRef);
          }

          if (action === ARTIFACT_ACTIONS.GENERATE) {
            if (id !== rootId) invalidField('rootId', '根作品的 rootId 必须等于 id', rootId);
            if (parentId !== null) invalidField('parentId', '根作品的 parentId 必须为 null', parentId);
            if (version !== 1) invalidField('version', '根作品的 version 必须为 1', version);
            if (!isNonEmptyString(prompt)) invalidField('prompt', '文生图作品必须带非空 prompt', prompt);
            if (instruction !== null) invalidField('instruction', '文生图作品的 instruction 必须为 null', instruction);
            if (sourceArtifactId !== null) {
              invalidField('sourceArtifactId', '文生图作品的 sourceArtifactId 必须为 null', sourceArtifactId);
            }
            if (annotationId !== null) invalidField('annotationId', '文生图作品的 annotationId 必须为 null', annotationId);
            if (editMode !== null) invalidField('editMode', '文生图作品的 editMode 必须为 null', editMode);
            if (cropRect !== null) invalidField('cropRect', '文生图作品的 cropRect 必须为 null', cropRect);
            if (featherRadius !== null) invalidField('featherRadius', '文生图作品的 featherRadius 必须为 null', featherRadius);
            return manifest;
          }

          // action === 'edit'：派生作品
          if (rootId === id) invalidField('rootId', '派生作品的 rootId 不能等于自身 id', rootId);
          if (parentId === null) invalidField('parentId', '派生作品必须带 parentId', parentId);
          else if (parentId === id) invalidField('parentId', '派生作品的 parentId 不能等于自身 id', parentId);
          if (version < 2) invalidField('version', '派生作品的 version 必须 ≥ 2', version);
          if (prompt !== null && typeof prompt !== 'string') invalidField('prompt', '必须是字符串或 null', prompt);
          if (!isNonEmptyString(instruction)) invalidField('instruction', '修改作品必须带非空 instruction', instruction);
          if (sourceArtifactId !== parentId) invalidField('sourceArtifactId', '必须等于 parentId', sourceArtifactId);
          if (annotationId !== null) assertAnnotationId(annotationId);
          if (editMode !== ARTIFACT_EDIT_MODES.LOCAL && editMode !== ARTIFACT_EDIT_MODES.FULL) {
            invalidField('editMode', '必须是 local 或 full', editMode);
          }
          if (editMode === ARTIFACT_EDIT_MODES.LOCAL) {
            if (!isPlainObject(cropRect)) invalidField('cropRect', '局部编辑必须带裁切框', cropRect);
            validateCropRect(cropRect, width, height);
            if (typeof featherRadius !== 'number' || !Number.isFinite(featherRadius) || featherRadius < 0) {
              invalidField('featherRadius', '局部编辑必须带非负有限羽化半径', featherRadius);
            }
          } else {
            if (cropRect !== null) invalidField('cropRect', '整图编辑的 cropRect 必须为 null', cropRect);
            if (featherRadius !== null) invalidField('featherRadius', '整图编辑的 featherRadius 必须为 null', featherRadius);
          }
          return manifest;
        }

        // 新建文生图根作品（v1）。
        function createRootArtifact(input, options = {}) {
          if (!isPlainObject(input)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, '作品输入必须是对象');
          if (input.action !== undefined && input.action !== ARTIFACT_ACTIONS.GENERATE) {
            fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'createRootArtifact 只接受 action=generate');
          }
          const id = input.id === undefined || input.id === null ? createArtifactId(options.uuid) : input.id;
          const manifest = {
            id,
            rootId: id,
            parentId: null,
            version: 1,
            sessionId: input.sessionId,
            action: ARTIFACT_ACTIONS.GENERATE,
            model: input.model,
            prompt: input.prompt,
            instruction: null,
            width: input.width,
            height: input.height,
            seed: normalizeSeed(input.seed, options.random),
            sourceArtifactId: null,
            annotationId: null,
            editMode: null,
            cropRect: null,
            featherRadius: null,
            attachmentRef: input.attachmentRef,
            taskId: input.taskId,
            createdAt: resolveCreatedAt(input.createdAt, options.now),
            durationMs: input.durationMs ?? 0,
          };
          validateManifest(manifest);
          return freezeManifest(manifest);
        }

        // 收集同一谱系内已有作品的版本号（Map<id, version>），发现冲突即抛 LINEAGE_INCONSISTENT。
        function collectLineageVersions(rootId, manifests) {
          assertArtifactId(rootId);
          if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
          const versions = new Map();
          for (const item of manifests) {
            if (!isPlainObject(item) || item.rootId !== rootId) continue;
            if (!isValidArtifactId(item.id)) {
              fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, '谱系内存在非法作品 ID', { id: item.id });
            }
            if (!Number.isInteger(item.version) || item.version < 1) {
              fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ${item.id} 的版本号非法`, { id: item.id, version: item.version });
            }
            if (versions.has(item.id) && versions.get(item.id) !== item.version) {
              fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ${item.id} 出现冲突版本号`, { id: item.id });
            }
            versions.set(item.id, item.version);
          }
          return versions;
        }

        // 同谱系下一个可用版本号：无作品时为 1，否则为谱系最大版本 + 1。
        function nextVersionForLineage(rootId, manifests = []) {
          const versions = collectLineageVersions(rootId, manifests);
          if (versions.size === 0) return 1;
          let max = 0;
          for (const value of versions.values()) {
            if (value > max) max = value;
          }
          return max + 1;
        }

        // 从任意已有版本派生修改作品（不可变新版本，允许从旧版本分支）。
        // existingManifests 为同谱系已持久化的作品（可含 parent，也可含其他谱系，其他谱系被忽略）。
        function createDerivedArtifact(parent, input, existingManifests = [], options = {}) {
          if (!isPlainObject(parent)) fail(ARTIFACT_ERROR_CODES.ARTIFACT_NOT_FOUND, '源作品不存在', { parent });
          validateManifest(parent);
          if (!isPlainObject(input)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, '修改作品输入必须是对象');
          if (input.action !== undefined && input.action !== ARTIFACT_ACTIONS.EDIT) {
            fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'createDerivedArtifact 只接受 action=edit');
          }
          if (!Array.isArray(existingManifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'existingManifests 必须是数组');
          if (!isNonEmptyString(input.sessionId)) invalidField('sessionId', '必须是非空字符串', input.sessionId);
          if (input.sessionId !== parent.sessionId) {
            fail(ARTIFACT_ERROR_CODES.SESSION_MISMATCH, '派生作品必须与源作品属于同一会话', {
              parentSessionId: parent.sessionId,
              sessionId: input.sessionId,
            });
          }
          if (
            input.sourceArtifactId !== undefined
            && input.sourceArtifactId !== null
            && input.sourceArtifactId !== parent.id
          ) {
            fail(ARTIFACT_ERROR_CODES.SOURCE_MISMATCH, 'sourceArtifactId 与父作品不一致', {
              parentId: parent.id,
              sourceArtifactId: input.sourceArtifactId,
            });
          }

          const versionsByArtifact = collectLineageVersions(parent.rootId, [...existingManifests, parent]);
          if (versionsByArtifact.get(parent.id) !== parent.version) {
            fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, 'existingManifests 中的父作品版本号与 parent 不一致', {
              parentId: parent.id,
            });
          }
          const id = input.id === undefined || input.id === null ? createArtifactId(options.uuid) : input.id;
          if (!isValidArtifactId(id)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_ARTIFACT_ID, `作品 ID 非法：${String(id)}`, { id });
          }
          if (versionsByArtifact.has(id)) {
            fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ID 冲突：${id}`, { id });
          }
          let maxVersion = 0;
          for (const value of versionsByArtifact.values()) {
            if (value > maxVersion) maxVersion = value;
          }
          // 局部编辑只改选区内容，输出必须保持源作品尺寸（裁切框坐标系与源图一致）。
          if (
            input.editMode === ARTIFACT_EDIT_MODES.LOCAL
            && (input.width !== parent.width || input.height !== parent.height)
          ) {
            invalidField('width', '局部编辑的输出尺寸必须与源作品一致', {
              width: input.width,
              height: input.height,
              parentWidth: parent.width,
              parentHeight: parent.height,
            });
          }

          const manifest = {
            id,
            rootId: parent.rootId,
            parentId: parent.id,
            version: maxVersion + 1,
            sessionId: input.sessionId,
            action: ARTIFACT_ACTIONS.EDIT,
            model: input.model ?? parent.model,
            prompt: input.prompt !== undefined ? input.prompt : parent.prompt,
            instruction: input.instruction,
            width: input.width,
            height: input.height,
            seed: normalizeSeed(input.seed, options.random),
            sourceArtifactId: parent.id,
            annotationId: input.annotationId ?? null,
            editMode: input.editMode,
            cropRect: isPlainObject(input.cropRect) ? { ...input.cropRect } : null,
            featherRadius: input.featherRadius ?? null,
            attachmentRef: input.attachmentRef,
            taskId: input.taskId,
            createdAt: resolveCreatedAt(input.createdAt, options.now),
            durationMs: input.durationMs ?? 0,
          };
          validateManifest(manifest);
          return freezeManifest(manifest);
        }

        // 校验一批作品构成的谱系完整性（唯一根、ID 唯一、父作品存在、版本号唯一且连续、子版本大于父版本）。
        function validateLineage(manifests) {
          if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
          const seenIds = new Set();
          const groups = new Map();
          for (const manifest of manifests) {
            validateManifest(manifest);
            if (seenIds.has(manifest.id)) {
              fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ID 重复：${manifest.id}`, { id: manifest.id });
            }
            seenIds.add(manifest.id);
            if (!groups.has(manifest.rootId)) groups.set(manifest.rootId, new Map());
            groups.get(manifest.rootId).set(manifest.id, manifest);
          }
          const summaries = [];
          for (const [rootId, byId] of groups) {
            const root = byId.get(rootId);
            if (!root) {
              fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `谱系缺少根作品 ${rootId}`, { rootId });
            }
            if (root.parentId !== null || root.version !== 1 || root.action !== ARTIFACT_ACTIONS.GENERATE) {
              fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `根作品 ${rootId} 不合法`, { rootId });
            }
            const versions = new Set();
            for (const manifest of byId.values()) {
              if (versions.has(manifest.version)) {
                fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `谱系 ${rootId} 版本号重复：v${manifest.version}`, {
                  rootId,
                  version: manifest.version,
                });
              }
              versions.add(manifest.version);
            }
            for (const manifest of byId.values()) {
              if (manifest.id === rootId) continue;
              const parent = byId.get(manifest.parentId);
              if (!parent) {
                fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ${manifest.id} 的父作品 ${manifest.parentId} 不在同一谱系`, {
                  id: manifest.id,
                  parentId: manifest.parentId,
                });
              }
              if (parent.version >= manifest.version) {
                fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ${manifest.id} 的版本号必须大于父作品`, {
                  id: manifest.id,
                  version: manifest.version,
                  parentVersion: parent.version,
                });
              }
            }
            const maxVersion = Math.max(...versions);
            if (versions.size !== maxVersion) {
              fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `谱系 ${rootId} 版本号不连续`, { rootId, maxVersion });
            }
            summaries.push(Object.freeze({ rootId, count: byId.size, latestVersion: maxVersion }));
          }
          summaries.sort((a, b) => (a.rootId < b.rootId ? -1 : a.rootId > b.rootId ? 1 : 0));
          return Object.freeze(summaries);
        }

        function artifactMetaUrl(id) {
          assertArtifactId(id);
          return `${ARTIFACT_ROUTE_PREFIX}/${id}`;
        }

        function artifactImageUrl(id, { thumb = false } = {}) {
          assertArtifactId(id);
          return `${ARTIFACT_ROUTE_PREFIX}/${id}/image${thumb ? '?thumb=1' : ''}`;
        }

        function artifactThumbUrl(id) {
          return artifactImageUrl(id, { thumb: true });
        }

        // 聊天围栏语言：工具返回的 markdown 字段用该围栏包裹作品 ID，客户端注册的 fence HOC 会把它渲染成可点击图片。
        // 不能使用普通 Markdown 图片语法指向 /api/...：DSH 客户端会把以 / 开头的地址当作工作区文件路径经 /api/file 读取。
        const ARTIFACT_FENCE_LANGUAGE = 'image-studio-artifact';

        function artifactFenceBlock(artifactId) {
          // 这里只保证围栏块本身不被破坏（非空且不含空白/反引号）；严格的作品 ID 校验在作品创建与客户端围栏渲染处完成。
          if (typeof artifactId !== 'string' || artifactId.length === 0 || /[\s`]/.test(artifactId)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, `围栏块作品 ID 非法：${String(artifactId)}`, { id: artifactId });
          }
          return `\`\`\`${ARTIFACT_FENCE_LANGUAGE}\n${artifactId}\n\`\`\``;
        }

        // 从 <img> 的 src/currentSrc 识别本插件作品图路由；其他图片、blob:/data: 一律返回 null。
        function parseArtifactImageUrl(src) {
          if (typeof src !== 'string' || src.length === 0) return null;
          let url;
          try {
            url = new URL(src, 'http://dsh.local');
          } catch {
            return null;
          }
          if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
          const match = ARTIFACT_IMAGE_PATH_RE.exec(url.pathname);
          if (!match) return null;
          const artifactId = match[1];
          if (!isValidArtifactId(artifactId)) return null;
          const thumbParam = url.searchParams.get('thumb');
          return Object.freeze({ artifactId, thumb: thumbParam === '1' || thumbParam === 'true' });
        }

        // 公开摘要：用于 HTTP 路由与工具返回值；不暴露内部 attachmentRef。
        function toArtifactSummary(manifest) {
          validateManifest(manifest);
          return Object.freeze({
            id: manifest.id,
            rootId: manifest.rootId,
            parentId: manifest.parentId,
            version: manifest.version,
            sessionId: manifest.sessionId,
            action: manifest.action,
            model: manifest.model,
            prompt: manifest.prompt,
            instruction: manifest.instruction,
            width: manifest.width,
            height: manifest.height,
            seed: manifest.seed,
            sourceArtifactId: manifest.sourceArtifactId,
            annotationId: manifest.annotationId,
            editMode: manifest.editMode,
            cropRect: manifest.cropRect ? Object.freeze({ ...manifest.cropRect }) : null,
            featherRadius: manifest.featherRadius,
            taskId: manifest.taskId,
            createdAt: manifest.createdAt,
            durationMs: manifest.durationMs,
            imageUrl: artifactImageUrl(manifest.id),
            thumbUrl: artifactThumbUrl(manifest.id),
            metaUrl: artifactMetaUrl(manifest.id),
          });
        }

        // 同谱系版本摘要，按版本号升序；用于作品详情与缩略图版本条。
        function buildLineageSummary(manifests, rootId) {
          assertArtifactId(rootId);
          if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
          const items = manifests.filter((m) => isPlainObject(m) && m.rootId === rootId);
          items.sort((a, b) => a.version - b.version);
          return Object.freeze(items.map((m) => toArtifactSummary(m)));
        }

        function artifactCreatedMs(manifest) {
          const ms = typeof manifest?.createdAt === 'string' ? Date.parse(manifest.createdAt) : NaN;
          if (!Number.isFinite(ms)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_MANIFEST, 'createdAt 非法', { createdAt: manifest?.createdAt });
          }
          return ms;
        }

        // 按创建时间倒序；时间相同按版本号倒序、再按 id 升序，保证顺序稳定。
        function sortArtifactsNewestFirst(manifests) {
          if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
          return [...manifests].sort((a, b) => {
            const diff = artifactCreatedMs(b) - artifactCreatedMs(a);
            if (diff !== 0) return diff;
            const va = Number.isInteger(a.version) ? a.version : 0;
            const vb = Number.isInteger(b.version) ? b.version : 0;
            if (vb !== va) return vb - va;
            return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
          });
        }

        function listSessionArtifacts(manifests, sessionId, options = {}) {
          if (!isNonEmptyString(sessionId)) {
            fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'sessionId 必须是非空字符串', { sessionId });
          }
          if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
          const limit = options?.limit;
          if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
            throw new RangeError('limit 必须是正整数');
          }
          const filtered = manifests.filter((m) => isPlainObject(m) && m.sessionId === sessionId);
          const sorted = sortArtifactsNewestFirst(filtered);
          return limit === undefined ? sorted : sorted.slice(0, limit);
        }

        function latestArtifactForSession(manifests, sessionId) {
          const list = listSessionArtifacts(manifests, sessionId, { limit: 1 });
          return list.length > 0 ? list[0] : null;
        }


        /* ---- exports ---- */
        exports["ARTIFACT_ACTIONS"] = ARTIFACT_ACTIONS;
        exports["ARTIFACT_EDIT_MODES"] = ARTIFACT_EDIT_MODES;
        exports["ARTIFACT_ROUTE_PREFIX"] = ARTIFACT_ROUTE_PREFIX;
        exports["SEED_MIN"] = SEED_MIN;
        exports["SEED_MAX"] = SEED_MAX;
        exports["ARTIFACT_ERROR_CODES"] = ARTIFACT_ERROR_CODES;
        exports["ArtifactError"] = ArtifactError;
        exports["isValidArtifactId"] = isValidArtifactId;
        exports["assertArtifactId"] = assertArtifactId;
        exports["createArtifactId"] = createArtifactId;
        exports["isValidAnnotationId"] = isValidAnnotationId;
        exports["assertAnnotationId"] = assertAnnotationId;
        exports["createAnnotationId"] = createAnnotationId;
        exports["isValidSeed"] = isValidSeed;
        exports["normalizeSeed"] = normalizeSeed;
        exports["validateManifest"] = validateManifest;
        exports["createRootArtifact"] = createRootArtifact;
        exports["nextVersionForLineage"] = nextVersionForLineage;
        exports["createDerivedArtifact"] = createDerivedArtifact;
        exports["validateLineage"] = validateLineage;
        exports["artifactMetaUrl"] = artifactMetaUrl;
        exports["artifactImageUrl"] = artifactImageUrl;
        exports["artifactThumbUrl"] = artifactThumbUrl;
        exports["ARTIFACT_FENCE_LANGUAGE"] = ARTIFACT_FENCE_LANGUAGE;
        exports["artifactFenceBlock"] = artifactFenceBlock;
        exports["parseArtifactImageUrl"] = parseArtifactImageUrl;
        exports["toArtifactSummary"] = toArtifactSummary;
        exports["buildLineageSummary"] = buildLineageSummary;
        exports["artifactCreatedMs"] = artifactCreatedMs;
        exports["sortArtifactsNewestFirst"] = sortArtifactsNewestFirst;
        exports["listSessionArtifacts"] = listSessionArtifacts;
        exports["latestArtifactForSession"] = latestArtifactForSession;
      });

      /* ================= client/labels.js ================= */
      __define("client/labels.js", function (module, exports, __require) {
        // 客户端文案字典（zh / en 键集必须严格一致，由单测校验）。键名统一 camelCase，避免点号被 locale 运行时当作路径。
        const NS = 'imageStudio';

        const zh = Object.freeze({
          tabTitle: '图片工坊',
          toolGenerateRunning: '正在生成图片…',
          toolEditRunning: '正在修改图片…',
          toolGenerateDone: '图片已生成',
          toolEditDone: '图片已修改',
          toolElapsed: '已用时 {seconds} 秒',
          toolFailed: '图片处理失败',
          toolFailedUnknown: '工具返回了错误，但没有可读的失败原因。',
          toolOpenHint: '点击图片在右侧预览与标注修改',
          toolAltGenerate: '生成的图片 v{version}',
          toolAltEdit: '修改后的图片 v{version}',
          toolResultMeta: '{model} · {width}×{height} · v{version}',
          toolNoImage: '结果中没有可显示的图片。',
          fenceImageAlt: '图片工坊作品图片',
          modelZimage: 'Z-Image-Turbo',
          modelChroma: 'Chroma1-HD',
          modelKlein: 'FLUX.2 Klein',
          panelLoading: '正在加载作品…',
          panelLoadFailed: '加载作品失败：{message}',
          panelRetry: '重试',
          panelNotFound: '未找到该作品，可能已被移除。',
          panelNoArtifact: '无法识别作品地址。',
          panelGenerated: '文生图',
          panelEdited: '修改',
          panelSeed: '种子 {seed}',
          panelInstructionLabel: '修改要求',
          panelInstructionPlaceholder: '描述你想怎么改，例如：把它的表情改成开心地笑',
          panelSubmitEdit: '让助手修改',
          panelSubmitRegenerate: '重新生成一张',
          panelToolsLabel: '标注工具',
          panelToolPoint: '点选',
          panelToolRect: '框选',
          panelToolPolygon: '圈选',
          panelToolClear: '清除',
          panelToolHintPoint: '在图上点击要修改的位置，将自动生成局部编辑窗口。',
          panelToolHintRect: '在图上按住并拖动画出要修改的矩形区域。',
          panelToolHintPolygon: '在图上依次点击添加顶点，双击或点“闭合选区”完成圈选（至少 3 个点）。',
          panelToolHintIdle: '先选标注工具并在图上标出要修改的位置；不标也可以按整图修改。',
          panelCanvasLabel: '作品图片：可点选、框选或圈选要修改的区域',
          panelNoSelection: '未选择区域，将按整图修改',
          panelSelectionPoint: '点选 ({x}, {y})，实际编辑窗口 {width}×{height} 像素',
          panelSelectionRect: '框选 x {x0}–{x1}、y {y0}–{y1}，{width}×{height} 像素，羽化 {feather}px',
          panelSelectionPolygon: '圈选 {count} 个顶点，包围盒 {width}×{height} 像素，羽化 {feather}px',
          panelSelectionAutoFull: '选区较大（占比 {percent}%），将自动按整图编辑',
          panelSelectionTooSmall: '选区太小了，请重新画大一些。',
          panelSelectionTooFew: '圈选至少需要 3 个不重复的顶点，且不能共线。',
          panelSelectionInvalid: '选区无效，请重新标注。',
          panelSelectionClose: '闭合选区',
          panelVersions: '版本',
          panelVersionLabel: 'v{version}',
          panelActiveVersionLabel: '当前版本 v{version}',
          panelErrorNoSession: '当前会话尚未就绪，请稍后重试。',
          panelImageLoadFailed: '作品图片加载失败，请重试。',
          panelImageRetry: '重试加载图片',
          panelPollError: '暂时无法检查新作品，仍在重试…',
          panelBusyHint: '正在等待助手回复；可先写好下一条修改要求，等待结束或停止等待后再提交。',
          panelKeyboardHint: '键盘：聚焦画布后用方向键移动光标（按住 Shift 加速），Enter 或空格按当前工具操作（圈选不足 3 点时加点，达到 3 点后闭合，Shift+Enter 继续加点），Backspace 删除上一个顶点，Esc 取消当前标注。',
          panelErrorEmptyInstruction: '请先填写修改要求，或点击“重新生成一张”。',
          panelErrorImageNotReady: '图片仍在加载，请稍候再试。',
          panelErrorExportFailed: '生成标注图像失败：{message}',
          waitSubmitting: '正在发送修改请求…',
          waitWaiting: '已发送，等待助手生成新作品…',
          waitCancelled: '已取消等待自动切换；助手回合不会被取消，新作品仍可能出现在对话中。当前作品保留。',
          waitSwitched: '新作品已生成，已切换到最新版本。',
          waitEndedNoArtifact: '本轮已结束，未生成新作品，请查看对话。',
          waitTimedOut: '等待超时，请查看对话了解进展。',
          waitError: '等待失败：{message}',
          waitErrorGeneric: '未知错误',
          waitCancel: '取消等待',
          waitCancelHint: '只停止自动检查与切换，不会取消助手正在进行的回合。',
          waitDismiss: '关闭提示',
          requestEditWithAnnotation: '请修改图片工坊作品 {artifactId}（当前版本 v{version}）。\n标注 ID：{annotationId}（{selection}）。\n修改要求：{instruction}\n请调用 edit_image 工具：sourceArtifactId 使用 {artifactId}，annotationId 使用 {annotationId}，instruction 使用上面“修改要求”的原文。\n（提示：局部编辑时 instruction 必须是只描述标注区域内部视觉内容的局部自洽描述，不要使用“它 / 这个 / 原图”等指代。）',
          requestEditNoSelection: '请修改图片工坊作品 {artifactId}（当前版本 v{version}）。\n未使用选区标注，按整图重新生成修改后的图片。\n修改要求：{instruction}\n请调用 edit_image 工具：sourceArtifactId 使用 {artifactId}，不要传 annotationId，instruction 使用上面“修改要求”的原文。',
          requestRegenerate: '请使用 generate_image 工具为图片工坊重新生成一张新图片（新构图，不要修改已有作品，也不要传 sourceArtifactId）。提示词参考原提示词：\n{prompt}',
          requestRegenerateNoPrompt: '请使用 generate_image 工具为图片工坊重新生成一张新图片（新构图，不要修改已有作品，也不要传 sourceArtifactId）。请参考当前作品的主题自行编写提示词并直接生成。',
        });

        const en = Object.freeze({
          tabTitle: 'Image Studio',
          toolGenerateRunning: 'Generating image…',
          toolEditRunning: 'Editing image…',
          toolGenerateDone: 'Image generated',
          toolEditDone: 'Image edited',
          toolElapsed: '{seconds}s elapsed',
          toolFailed: 'Image request failed',
          toolFailedUnknown: 'The tool returned an error without a readable reason.',
          toolOpenHint: 'Click the image to preview and annotate it in the right sidebar',
          toolAltGenerate: 'Generated image v{version}',
          toolAltEdit: 'Edited image v{version}',
          toolResultMeta: '{model} · {width}×{height} · v{version}',
          toolNoImage: 'The result contains no displayable image.',
          fenceImageAlt: 'Image Studio artwork',
          modelZimage: 'Z-Image-Turbo',
          modelChroma: 'Chroma1-HD',
          modelKlein: 'FLUX.2 Klein',
          panelLoading: 'Loading artwork…',
          panelLoadFailed: 'Failed to load the artwork: {message}',
          panelRetry: 'Retry',
          panelNotFound: 'Artwork not found; it may have been removed.',
          panelNoArtifact: 'Unrecognized artwork address.',
          panelGenerated: 'Text to image',
          panelEdited: 'Edit',
          panelSeed: 'Seed {seed}',
          panelInstructionLabel: 'Requested change',
          panelInstructionPlaceholder: 'Describe the change, e.g. “make it smile happily”',
          panelSubmitEdit: 'Ask assistant to edit',
          panelSubmitRegenerate: 'Generate a new one',
          panelToolsLabel: 'Annotation tools',
          panelToolPoint: 'Point',
          panelToolRect: 'Rectangle',
          panelToolPolygon: 'Polygon',
          panelToolClear: 'Clear',
          panelToolHintPoint: 'Click the spot you want to change; an edit window is created automatically.',
          panelToolHintRect: 'Press and drag on the image to mark the rectangular area to change.',
          panelToolHintPolygon: 'Click on the image to add vertices, then double-click or press “Close selection” to finish (at least 3 points).',
          panelToolHintIdle: 'Pick an annotation tool and mark the area to edit, or leave it empty to edit the whole image.',
          panelCanvasLabel: 'Artwork image: point, drag a rectangle, or draw a polygon to mark the area to edit',
          panelNoSelection: 'No area selected — the whole image will be edited',
          panelSelectionPoint: 'Point ({x}, {y}) · edit window {width}×{height} px',
          panelSelectionRect: 'Rectangle x {x0}–{x1}, y {y0}–{y1} · {width}×{height} px · feather {feather}px',
          panelSelectionPolygon: 'Polygon with {count} vertices · bounding box {width}×{height} px · feather {feather}px',
          panelSelectionAutoFull: 'The selection is large ({percent}% of the image), so the whole image will be edited',
          panelSelectionTooSmall: 'The selection is too small. Please draw a larger area.',
          panelSelectionTooFew: 'A polygon needs at least 3 distinct, non-collinear vertices.',
          panelSelectionInvalid: 'Invalid selection. Please mark the area again.',
          panelSelectionClose: 'Close selection',
          panelVersions: 'Versions',
          panelVersionLabel: 'v{version}',
          panelActiveVersionLabel: 'Current version v{version}',
          panelErrorNoSession: 'The conversation is not ready yet. Please try again.',
          panelImageLoadFailed: 'Failed to load the artwork image. Please try again.',
          panelImageRetry: 'Retry image',
          panelPollError: 'Unable to check for new artwork right now; still retrying…',
          panelBusyHint: 'Waiting for the assistant. You can keep drafting your next request and submit again after it finishes or you stop waiting.',
          panelKeyboardHint: 'Keyboard: focus the canvas and use the arrow keys to move the cursor (hold Shift for larger steps). Enter or Space acts with the current tool (adds vertices until 3 exist, then closes the polygon; Shift+Enter keeps adding). Backspace removes the last vertex, and Esc cancels the annotation.',
          panelErrorEmptyInstruction: 'Describe the change first, or use “Generate a new one”.',
          panelErrorImageNotReady: 'The image is still loading. Please try again in a moment.',
          panelErrorExportFailed: 'Failed to render the annotation image: {message}',
          waitSubmitting: 'Sending the edit request…',
          waitWaiting: 'Request sent — waiting for the assistant to produce a new artwork…',
          waitCancelled: 'Stopped waiting for an automatic switch. The assistant’s turn is not cancelled and a new artwork may still appear in the conversation. Your current artwork is kept.',
          waitSwitched: 'A new artwork is ready; switched to the latest version.',
          waitEndedNoArtifact: 'This turn ended without a new artwork. Please check the conversation.',
          waitTimedOut: 'Timed out waiting. Please check the conversation for progress.',
          waitError: 'Waiting failed: {message}',
          waitErrorGeneric: 'Unknown error',
          waitCancel: 'Stop waiting',
          waitCancelHint: 'Only stops automatic checking and switching. It does not cancel the assistant’s turn.',
          waitDismiss: 'Dismiss',
          requestEditWithAnnotation: 'Please edit Image Studio artwork {artifactId} (current version v{version}).\nAnnotation ID: {annotationId} ({selection}).\nRequested change: {instruction}\nCall the edit_image tool with sourceArtifactId={artifactId}, annotationId={annotationId}, and instruction set to the original wording of the requested change above.\n(Tip: for a local edit, instruction must be a self-contained description of only what should appear inside the annotated region — avoid pronouns such as “it”, “this”, or “the original image”.)',
          requestEditNoSelection: 'Please edit Image Studio artwork {artifactId} (current version v{version}).\nNo annotation is attached, so regenerate the edited image from the whole picture.\nRequested change: {instruction}\nCall the edit_image tool with sourceArtifactId={artifactId}, omit annotationId, and set instruction to the original wording of the requested change above.',
          requestRegenerate: 'Use the generate_image tool to create a brand-new image for Image Studio (fresh composition; do not edit the existing artwork and do not pass sourceArtifactId). Use this original prompt as reference:\n{prompt}',
          requestRegenerateNoPrompt: 'Use the generate_image tool to create a brand-new image for Image Studio (fresh composition; do not edit the existing artwork and do not pass sourceArtifactId). Write a fitting prompt based on the theme of the current artwork and generate it directly.',
        });


        /* ---- exports ---- */
        exports["NS"] = NS;
        exports["zh"] = zh;
        exports["en"] = en;
      });

      /* ================= client/pure.js ================= */
      __define("client/pure.js", function (module, exports, __require) {
        // 客户端纯逻辑：资源地址、工具结果解析、选区描述、发给助手的请求文案与新作品挑选。
        // 不依赖 React/DOM，可直接在 Node 单测。
        const { isValidArtifactId } = __require("shared/manifest.js");
        const { normalizedGeometryToPixelSelection } = __require("shared/normalize.js");

        const ARTIFACT_RESOURCE_PREFIX = 'dsh-resource://image-studio/artifact/';
        const ARTIFACT_RESOURCE_PATTERN = 'dsh-resource://image-studio/artifact/**';
        const TAB_ID = 'image-studio-artifact';
        const TAB_KIND = 'image-studio-artifact';
        const CLOCK_SKEW_MS = 2000;

        function artifactResourceAddress(artifactId) {
          if (!isValidArtifactId(artifactId)) {
            throw new Error(`非法的作品 ID：${String(artifactId)}`);
          }
          return ARTIFACT_RESOURCE_PREFIX + artifactId;
        }

        function parseArtifactResourceAddress(address) {
          if (typeof address !== 'string' || !address.startsWith(ARTIFACT_RESOURCE_PREFIX)) return null;
          let rest = address.slice(ARTIFACT_RESOURCE_PREFIX.length);
          const cut = rest.search(/[?#]/);
          if (cut >= 0) rest = rest.slice(0, cut);
          try {
            rest = decodeURIComponent(rest);
          } catch {
            return null;
          }
          return isValidArtifactId(rest) ? rest : null;
        }

        // 点击拦截前的同源过滤：相对路径随当前页面源加载；绝对地址（含 //host）必须与页面同源。
        function isSameOriginImageSrc(src, pageOrigin) {
          if (typeof src !== 'string' || src.length === 0) return false;
          if (!/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith('//')) return true;
          try {
            if (typeof pageOrigin !== 'string' || pageOrigin.length === 0) return false;
            const url = new URL(src, pageOrigin);
            return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === pageOrigin;
          } catch {
            return false;
          }
        }

        // 在右侧栏打开（或在已存在时聚焦）本插件作品面板；优先用会话绑定入口，根作用域拿当前主会话兜底。
        function openArtifactPanel(ctx, artifactId, sessionId) {
          if (!isValidArtifactId(artifactId) || !ctx || !ctx.sidebarRight) return false;
          const address = artifactResourceAddress(artifactId);
          const options = { kind: TAB_KIND };
          try {
            let sid = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null;
            if (!sid) {
              try {
                const snap = ctx.uiSession && ctx.uiSession.adapter && ctx.uiSession.adapter.current
                  ? ctx.uiSession.adapter.current.getSnapshot()
                  : null;
                sid = snap && typeof snap.key === 'string' && snap.key.length > 0 ? snap.key : null;
              } catch {
                sid = null;
              }
            }
            let result;
            if (sid && typeof ctx.sidebarRight.openResourceIn === 'function') {
              result = ctx.sidebarRight.openResourceIn(sid, address, options);
            } else if (typeof ctx.sidebarRight.openResource === 'function') {
              result = ctx.sidebarRight.openResource(address, options);
            } else {
              return false;
            }
            if (result && typeof result.catch === 'function') {
              result.catch((error) => {
                try {
                  console.error('[image-studio] 打开图片工坊面板失败', error);
                } catch {
                  // 忽略日志失败。
                }
              });
            }
            return true;
          } catch (error) {
            try {
              console.error('[image-studio] 打开图片工坊面板失败', error);
            } catch {
              // 忽略日志失败。
            }
            return false;
          }
        }

        function truncateText(text, max = 140) {
          if (typeof text !== 'string') return '';
          const clean = text.replace(/\s+/g, ' ').trim();
          if (clean.length <= max) return clean;
          return `${clean.slice(0, Math.max(0, max - 1))}…`;
        }

        function errorMessage(error) {
          if (error === null || error === undefined) return 'Unknown error';
          if (typeof error === 'string') return error;
          if (typeof error.message === 'string' && error.message.length > 0) return error.message;
          try {
            return JSON.stringify(error);
          } catch {
            return String(error);
          }
        }

        // tool.call.toolview 的 block（preparing / start / result）参数懒读取：优先 argsRaw，其次 args.get。
        function readToolArgs(block) {
          if (!block || typeof block !== 'object') return {};
          const raw = typeof block.argsRaw === 'string'
            ? block.argsRaw
            : (block.call && typeof block.call.argsRaw === 'string' ? block.call.argsRaw : null);
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
            } catch {
              // 回退到懒读取器。
            }
          }
          const args = block.args;
          if (args && typeof args === 'object' && !Array.isArray(args)) {
            if (typeof args.get === 'function') {
              const out = {};
              for (const key of ['prompt', 'instruction', 'aspect', 'model', 'negativePrompt', 'seed', 'sourceArtifactId', 'annotationId']) {
                try {
                  const value = args.get(key);
                  if (value !== undefined && value !== null) out[key] = value;
                } catch {
                  // 忽略单字段读取失败。
                }
              }
              if (Object.keys(out).length > 0) return out;
            }
            if ('prompt' in args || 'instruction' in args || 'aspect' in args) return args;
          }
          return {};
        }

        function readArtifactMeta(meta) {
          if (!meta || typeof meta !== 'object') return null;
          let candidate = null;
          if (meta.kind === 'image-studio-artifact') candidate = meta;
          else if (meta.presentationMeta && meta.presentationMeta.kind === 'image-studio-artifact') candidate = meta.presentationMeta;
          if (!candidate || typeof candidate.artifactId !== 'string' || !isValidArtifactId(candidate.artifactId)) return null;
          return candidate;
        }

        function firstImageAttachment(content) {
          if (!Array.isArray(content)) return null;
          for (const part of content) {
            if (part && part.type === 'image' && part.attachment && typeof part.attachment === 'object') return part.attachment;
          }
          return null;
        }

        function errorSummaryFromBlock(block) {
          if (!block || typeof block !== 'object') return '';
          if (Array.isArray(block.content)) {
            const text = block.content
              .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
              .map((part) => part.text.trim())
              .filter((part) => part.length > 0)
              .join('\n');
            if (text) return text;
          }
          if (block.error) return block.error.message || block.error.code || String(block.error);
          return '';
        }

        function modelLabelKey(model) {
          if (model === 'chroma') return 'modelChroma';
          if (model === 'klein') return 'modelKlein';
          return 'modelZimage';
        }

        // 归一化选区 -> 像素空间形状（饼图/框选/多边形），用于导出同尺寸蒙版与标注预览。
        function selectionToPixelShape(selection, width, height) {
          const pixel = normalizedGeometryToPixelSelection(selection, { width, height });
          if (pixel.kind === 'point') {
            return { kind: 'point', point: { x: pixel.point.x, y: pixel.point.y } };
          }
          if (pixel.kind === 'rect') {
            return { kind: 'rect', rect: { x0: pixel.rect.x0, y0: pixel.rect.y0, x1: pixel.rect.x1, y1: pixel.rect.y1 } };
          }
          return { kind: 'polygon', points: pixel.points.map((p) => ({ x: p.x, y: p.y })) };
        }

        function selectionErrorText(t, error) {
          const code = error && typeof error === 'object' ? error.code : '';
          if (code === 'SELECTION_TOO_SMALL' || code === 'EMPTY_SELECTION') return t('panelSelectionTooSmall');
          if (code === 'POLYGON_TOO_FEW_POINTS' || code === 'POLYGON_DEGENERATE') return t('panelSelectionTooFew');
          return t('panelSelectionInvalid');
        }

        // 选区的一句话说明（面板摘要与发给助手的请求共用），含“过大自动整图”提示。
        function describeSelection(t, geometry) {
          if (!geometry || typeof geometry !== 'object') return '';
          let text;
          if (geometry.kind === 'point') {
            text = t('panelSelectionPoint', {
              x: geometry.selection.point.x,
              y: geometry.selection.point.y,
              width: geometry.cropSize.width,
              height: geometry.cropSize.height,
            });
          } else if (geometry.kind === 'rect') {
            const r = geometry.selection.rect;
            text = t('panelSelectionRect', {
              x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1,
              width: r.x1 - r.x0, height: r.y1 - r.y0, feather: geometry.featherRadius,
            });
          } else {
            const b = geometry.bbox;
            text = t('panelSelectionPolygon', {
              count: geometry.selection.points.length,
              x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1,
              width: b.x1 - b.x0, height: b.y1 - b.y0, feather: geometry.featherRadius,
            });
          }
          if (geometry.autoFullEdit) {
            text = `${text}；${t('panelSelectionAutoFull', { percent: Math.round(geometry.bboxAreaRatio * 100) })}`;
          }
          return text;
        }

        function buildEditRequest(t, { artifactId, version, annotationId, selectionText, instruction }) {
          if (annotationId) {
            return t('requestEditWithAnnotation', { artifactId, version, annotationId, selection: selectionText, instruction });
          }
          return t('requestEditNoSelection', { artifactId, version, instruction });
        }

        function buildRegenerateRequest(t, prompt) {
          const trimmed = typeof prompt === 'string' ? prompt.trim() : '';
          if (trimmed.length === 0) return t('requestRegenerateNoPrompt');
          return t('requestRegenerate', { prompt: trimmed });
        }

        function sortSummariesNewestFirst(list) {
          return [...list].sort((a, b) => {
            const ta = typeof a.createdAt === 'string' ? Date.parse(a.createdAt) : NaN;
            const tb = typeof b.createdAt === 'string' ? Date.parse(b.createdAt) : NaN;
            const fa = Number.isFinite(ta);
            const fb = Number.isFinite(tb);
            if (fa && fb) {
              if (tb !== ta) return tb - ta;
            } else if (fa !== fb) {
              // 时间非法/缺失的条目排在有效时间之后，再按版本号与 id 稳定排序。
              return fa ? -1 : 1;
            }
            const va = Number.isFinite(a.version) ? a.version : 0;
            const vb = Number.isFinite(b.version) ? b.version : 0;
            if (vb !== va) return vb - va;
            return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
          });
        }

        // 从会话新作品列表中挑选“本轮提交后新增”的作品：优先当前作品的子/同谱系新版本，否则取最新新增作品。
        function pickNewArtifact(candidates, { baselineIds, submittedAtMs, currentArtifact } = {}) {
          if (!Array.isArray(candidates)) return null;
          const baseline = baselineIds instanceof Set ? baselineIds : new Set(Array.isArray(baselineIds) ? baselineIds : []);
          const eligible = candidates.filter((item) => {
            if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !isValidArtifactId(item.id)) return false;
            if (baseline.has(item.id)) return false;
            if (Number.isFinite(submittedAtMs) && submittedAtMs > 0) {
              const created = typeof item.createdAt === 'string' ? Date.parse(item.createdAt) : NaN;
              if (Number.isFinite(created) && created < submittedAtMs - CLOCK_SKEW_MS) return false;
            }
            return true;
          });
          if (eligible.length === 0) return null;
          const sorted = sortSummariesNewestFirst(eligible);
          if (currentArtifact && typeof currentArtifact.id === 'string') {
            const related = sorted.find((item) => item.id !== currentArtifact.id && (
              item.parentId === currentArtifact.id
              || item.sourceArtifactId === currentArtifact.id
              || (typeof currentArtifact.rootId === 'string' && item.rootId === currentArtifact.rootId)
            ));
            if (related) return related;
          }
          return sorted[0];
        }


        /* ---- exports ---- */
        exports["ARTIFACT_RESOURCE_PREFIX"] = ARTIFACT_RESOURCE_PREFIX;
        exports["ARTIFACT_RESOURCE_PATTERN"] = ARTIFACT_RESOURCE_PATTERN;
        exports["TAB_ID"] = TAB_ID;
        exports["TAB_KIND"] = TAB_KIND;
        exports["CLOCK_SKEW_MS"] = CLOCK_SKEW_MS;
        exports["artifactResourceAddress"] = artifactResourceAddress;
        exports["parseArtifactResourceAddress"] = parseArtifactResourceAddress;
        exports["isSameOriginImageSrc"] = isSameOriginImageSrc;
        exports["openArtifactPanel"] = openArtifactPanel;
        exports["truncateText"] = truncateText;
        exports["errorMessage"] = errorMessage;
        exports["readToolArgs"] = readToolArgs;
        exports["readArtifactMeta"] = readArtifactMeta;
        exports["firstImageAttachment"] = firstImageAttachment;
        exports["errorSummaryFromBlock"] = errorSummaryFromBlock;
        exports["modelLabelKey"] = modelLabelKey;
        exports["selectionToPixelShape"] = selectionToPixelShape;
        exports["selectionErrorText"] = selectionErrorText;
        exports["describeSelection"] = describeSelection;
        exports["buildEditRequest"] = buildEditRequest;
        exports["buildRegenerateRequest"] = buildRegenerateRequest;
        exports["sortSummariesNewestFirst"] = sortSummariesNewestFirst;
        exports["pickNewArtifact"] = pickNewArtifact;
      });

      /* ================= client/fence.js ================= */
      __define("client/fence.js", function (module, exports, __require) {
        // 聊天围栏 HOC：把工具返回的 ```image-studio-artifact 围栏渲染为可直接显示、可点击打开右侧面板的图片。
        // 历史原因：DSH 的 MarkdownImage 会把 /api/... 普通图片地址当作工作区文件路径经 /api/file 读取，
        // 导致「图片无法预览」；走官方 conversation.chat.markdown.fence 扩展点由插件组件直接加载作品图路由。
        const React = __require("react");
        const { ARTIFACT_FENCE_LANGUAGE, artifactImageUrl, isValidArtifactId } = __require("shared/manifest.js");
        const { openArtifactPanel } = __require("client/pure.js");

        function createImageStudioFence(ctx, t) {
          function ImageStudioFence(props) {
            const { code, streaming, children, sessionId } = props || {};
            // 流式输出时围栏尚未闭合，回退到宿主默认代码块，等围栏完成后再渲染图片。
            if (streaming) return children === undefined ? null : children;
            const artifactId = typeof code === 'string' ? code.trim() : '';
            if (!isValidArtifactId(artifactId)) return children === undefined ? null : children;
            const open = () => {
              openArtifactPanel(ctx, artifactId, sessionId);
            };
            return React.createElement(
              'button',
              {
                type: 'button',
                className: 'dsh-imgstudio-fence',
                'data-image-studio-fence': artifactId,
                'data-fence-language': ARTIFACT_FENCE_LANGUAGE,
                title: t('toolOpenHint'),
                'aria-label': t('toolOpenHint'),
                onClick: open,
              },
              React.createElement('img', {
                className: 'dsh-imgstudio-fence-img',
                src: artifactImageUrl(artifactId),
                alt: t('fenceImageAlt'),
                draggable: false,
                decoding: 'async',
                loading: 'lazy',
              }),
            );
          }
          return ImageStudioFence;
        }


        /* ---- exports ---- */
        exports["createImageStudioFence"] = createImageStudioFence;
      });

      /* ================= client/api.js ================= */
      __define("client/api.js", function (module, exports, __require) {
        // 客户端私有 HTTP API（同源 fetch，走 DSH Web 认证；不手工附加任何密钥）。
        class StudioApiError extends Error {
          constructor(message, { status = 0, code = '', details = null } = {}) {
            super(message);
            this.name = 'StudioApiError';
            this.status = status;
            this.code = code;
            this.details = details;
          }
        }

        function createStudioApi({ fetchImpl } = {}) {
          const doFetch = fetchImpl || ((input, init) => {
            if (typeof fetch !== 'function') throw new StudioApiError('当前环境不支持 fetch');
            return fetch(input, init);
          });

          async function requestJson(path, { method = 'GET', body, signal } = {}) {
            let response;
            try {
              response = await doFetch(path, {
                method,
                credentials: 'same-origin',
                headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
                body: body !== undefined ? JSON.stringify(body) : undefined,
                signal,
              });
            } catch (error) {
              if (error && error.name === 'AbortError') throw error;
              throw new StudioApiError(error && error.message ? error.message : '网络请求失败', { code: 'NETWORK_ERROR' });
            }
            let data = null;
            try {
              data = await response.json();
            } catch {
              data = null;
            }
            if (!response.ok) {
              const err = data && data.error && typeof data.error === 'object' ? data.error : {};
              const message = typeof err.message === 'string' && err.message.length > 0
                ? err.message
                : `请求失败（HTTP ${response.status}）`;
              throw new StudioApiError(message, { status: response.status, code: err.code || '', details: err.details ?? null });
            }
            return data;
          }

          return {
            getArtifactDetail(id, opts = {}) {
              return requestJson(`/api/image-studio/artifacts/${encodeURIComponent(id)}`, { signal: opts.signal });
            },
            async listSessionArtifacts(sessionId, limit = 50, opts = {}) {
              const data = await requestJson(
                `/api/image-studio/sessions/${encodeURIComponent(sessionId)}/artifacts?limit=${encodeURIComponent(String(limit))}`,
                { signal: opts.signal },
              );
              return Array.isArray(data && data.artifacts) ? data.artifacts : [];
            },
            createAnnotation(payload, opts = {}) {
              return requestJson('/api/image-studio/annotations', { method: 'POST', body: payload, signal: opts.signal });
            },
          };
        }


        /* ---- exports ---- */
        exports["StudioApiError"] = StudioApiError;
        exports["createStudioApi"] = createStudioApi;
      });

      /* ================= client/overlay.js ================= */
      __define("client/overlay.js", function (module, exports, __require) {
        // 画布叠加层绘制：选区高亮 + 实际裁切框虚线（实时显示用显示坐标系，导出标注预览用源图像素坐标系）。
        const { buildLocalGeometryFromNormalized } = __require("shared/geometry.js");

        function readThemeColors(el) {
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
        function drawSelectionOverlay(c2d, {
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
        function drawAnnotationPreview(c2d, {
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


        /* ---- exports ---- */
        exports["readThemeColors"] = readThemeColors;
        exports["drawSelectionOverlay"] = drawSelectionOverlay;
        exports["drawAnnotationPreview"] = drawAnnotationPreview;
      });

      /* ================= client/export.js ================= */
      __define("client/export.js", function (module, exports, __require) {
        // 浏览器端标注导出：与源图同尺寸的黑白蒙版 PNG、叠加选区/裁切框的标注预览 PNG（均为纯 canonical base64）。
        const { normalizedGeometryToPixelSelection } = __require("shared/normalize.js");
        const { readThemeColors, drawAnnotationPreview } = __require("client/overlay.js");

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
        function renderMaskCanvas(artifact, selection, doc = document) {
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

        function exportMaskPngBase64(artifact, selection) {
          return canvasToPngBase64(renderMaskCanvas(artifact, selection));
        }

        function renderAnnotatedCanvas(imageEl, artifact, selection, geometry = null, doc = document) {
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

        function exportAnnotatedPngBase64(imageEl, artifact, selection, geometry = null) {
          return canvasToPngBase64(renderAnnotatedCanvas(imageEl, artifact, selection, geometry));
        }


        /* ---- exports ---- */
        exports["renderMaskCanvas"] = renderMaskCanvas;
        exports["exportMaskPngBase64"] = exportMaskPngBase64;
        exports["renderAnnotatedCanvas"] = renderAnnotatedCanvas;
        exports["exportAnnotatedPngBase64"] = exportAnnotatedPngBase64;
      });

      /* ================= client/toolview.js ================= */
      __define("client/toolview.js", function (module, exports, __require) {
        // 对话内工具卡片：运行中显示工具名/提示词摘要/不定进度条/已用时间；成功显示图片与右侧预览提示；失败显示本地化原因。
        const React = __require("react");
        const { readToolArgs, readArtifactMeta, firstImageAttachment, errorSummaryFromBlock, truncateText, modelLabelKey, openArtifactPanel } = __require("client/pure.js");

        function ToolAttachmentImage({ loadImage, attachment, alt, onOpen, label }) {
          let peeked = null;
          if (typeof loadImage === 'function' && typeof loadImage.peek === 'function') {
            try {
              peeked = loadImage.peek(attachment) || null;
            } catch {
              peeked = null;
            }
          }
          const [url, setUrl] = React.useState(peeked);
          const [failed, setFailed] = React.useState(false);
          React.useEffect(() => {
            let cancelled = false;
            if (peeked) {
              setUrl(peeked);
              return undefined;
            }
            if (typeof loadImage !== 'function') {
              setFailed(true);
              return undefined;
            }
            Promise.resolve()
              .then(() => loadImage(attachment))
              .then((loaded) => {
                if (!cancelled) setUrl(loaded);
              })
              .catch(() => {
                if (!cancelled) setFailed(true);
              });
            return () => {
              cancelled = true;
            };
          }, [attachment, loadImage, peeked]);
          if (failed || !url) return null;
          return React.createElement(
            'button',
            { type: 'button', className: 'dsh-imgstudio-tool-figure', title: label, onClick: onOpen },
            React.createElement('img', { className: 'dsh-imgstudio-tool-img', src: url, alt, loading: 'lazy', draggable: false }),
          );
        }

        function createImageToolCard(ctx, t) {
          return function ImageToolCard(props) {
            const { phase, block, callId, toolName, sessionId, loadImage } = props;
            const isEdit = toolName === 'edit_image';
            const isResult = phase === 'result';
            const [now, setNow] = React.useState(() => Date.now());

            React.useEffect(() => {
              if (isResult) return undefined;
              setNow(Date.now());
              const timer = setInterval(() => setNow(Date.now()), 1000);
              return () => clearInterval(timer);
            }, [isResult]);

            const args = readToolArgs(block);
            const promptText = isEdit
              ? (typeof args.instruction === 'string' ? args.instruction : '')
              : (typeof args.prompt === 'string' ? args.prompt : '');
            const rootProps = { className: 'dsh-imgstudio-tool', 'data-image-studio-tool': toolName, 'data-call-id': callId };

            if (!isResult) {
              const startedAt = block && typeof block.time === 'number' && Number.isFinite(block.time) ? block.time : now;
              const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
              const title = t(isEdit ? 'toolEditRunning' : 'toolGenerateRunning');
              return React.createElement(
                'div',
                rootProps,
                React.createElement(
                  'div',
                  { className: 'dsh-imgstudio-tool-head' },
                  React.createElement('span', { className: 'dsh-imgstudio-tool-title' }, title),
                  React.createElement('span', { className: 'dsh-imgstudio-tool-meta' }, t('toolElapsed', { seconds })),
                ),
                promptText ? React.createElement('div', { className: 'dsh-imgstudio-tool-prompt' }, truncateText(promptText, 160)) : null,
                React.createElement(
                  'div',
                  { className: 'dsh-imgstudio-progress', role: 'progressbar', 'aria-label': title },
                  React.createElement('div', { className: 'dsh-imgstudio-progress-bar' }),
                ),
              );
            }

            if (block && block.isError) {
              const message = errorSummaryFromBlock(block) || t('toolFailedUnknown');
              return React.createElement(
                'div',
                {
                  className: 'dsh-imgstudio-tool dsh-imgstudio-tool--error',
                  'data-image-studio-tool': toolName,
                  'data-call-id': callId,
                  role: 'alert',
                },
                React.createElement('div', { className: 'dsh-imgstudio-tool-title' }, t('toolFailed')),
                React.createElement('div', { className: 'dsh-imgstudio-tool-error-text' }, truncateText(message, 500)),
              );
            }

            const meta = readArtifactMeta(block ? block.meta : null);
            const attachment = firstImageAttachment(block ? block.content : null);
            const imageUrl = meta && typeof meta.imageUrl === 'string' && meta.imageUrl.length > 0 ? meta.imageUrl : null;
            const artifactId = meta ? meta.artifactId : null;
            const alt = t(isEdit ? 'toolAltEdit' : 'toolAltGenerate', { version: meta && meta.version !== undefined ? meta.version : '' });
            const openHint = t('toolOpenHint');
            const onOpen = artifactId ? () => { openArtifactPanel(ctx, artifactId, sessionId); } : undefined;

            const head = React.createElement(
              'div',
              { className: 'dsh-imgstudio-tool-head' },
              React.createElement('span', { className: 'dsh-imgstudio-tool-title' }, t(isEdit ? 'toolEditDone' : 'toolGenerateDone')),
              meta
                ? React.createElement('span', { className: 'dsh-imgstudio-tool-meta' }, t('toolResultMeta', {
                    model: t(modelLabelKey(meta.model)),
                    width: meta.width,
                    height: meta.height,
                    version: meta.version,
                  }))
                : null,
            );
            const promptLine = promptText ? React.createElement('div', { className: 'dsh-imgstudio-tool-prompt' }, truncateText(promptText, 160)) : null;

            let figure = null;
            if (imageUrl && artifactId) {
              figure = React.createElement(
                'button',
                { type: 'button', className: 'dsh-imgstudio-tool-figure', title: openHint, onClick: onOpen },
                React.createElement('img', { className: 'dsh-imgstudio-tool-img', src: imageUrl, alt, loading: 'lazy', draggable: false }),
              );
            } else if (attachment) {
              figure = React.createElement(ToolAttachmentImage, { loadImage, attachment, alt, onOpen, label: openHint });
            }
            if (!figure) {
              return React.createElement(
                'div',
                rootProps,
                head,
                promptLine,
                React.createElement('div', { className: 'dsh-imgstudio-tool-hint' }, t('toolNoImage')),
              );
            }
            return React.createElement(
              'div',
              rootProps,
              head,
              promptLine,
              figure,
              React.createElement('div', { className: 'dsh-imgstudio-tool-hint' }, openHint),
            );
          };
        }


        /* ---- exports ---- */
        exports["createImageToolCard"] = createImageToolCard;
      });

      /* ================= client/panel.js ================= */
      __define("client/panel.js", function (module, exports, __require) {
        // 右侧栏图片工作面板：加载作品详情、标注（点选/框选/圈选）、导出蒙版与标注预览、创建标注、
        // 通过 session.prompt('queue') 让助手调用 edit_image，并在等待态轮询新作品、订阅 running、自动切版本。
        const React = __require("react");
        const { computeImageDisplayRect, clientPointToNormalized, buildLocalGeometryFromNormalized } = __require("shared/geometry.js");
        const { WAIT_STATUSES, WAIT_EVENTS, DEFAULT_WAIT_OPTIONS, createWaitState, transition, isWaitBusy, canSubmitWait, shouldPollWait, waitDeadlines } = __require("shared/wait-machine.js");
        const { normalizeNormalizedSelection } = __require("shared/normalize.js");
        const { parseArtifactResourceAddress, describeSelection, selectionErrorText, buildEditRequest, buildRegenerateRequest, pickNewArtifact, modelLabelKey, errorMessage, truncateText } = __require("client/pure.js");
        const { createStudioApi } = __require("client/api.js");
        const { drawSelectionOverlay, readThemeColors } = __require("client/overlay.js");
        const { exportMaskPngBase64, exportAnnotatedPngBase64 } = __require("client/export.js");

        function createArtifactTab(ctx, t) {
          return function ArtifactTab(props) {
            const { sessionId, useTabInfo } = props;
            const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : null;
            const contentId = tabInfo && tabInfo.tab && typeof tabInfo.tab.contentId === 'string' ? tabInfo.tab.contentId : '';
            const initialId = parseArtifactResourceAddress(contentId);

            const api = React.useMemo(() => createStudioApi({}), []);
            const [activeId, setActiveId] = React.useState(initialId);
            const activeIdRef = React.useRef(initialId);
            const [detail, setDetail] = React.useState(null);
            const [detailLoading, setDetailLoading] = React.useState(Boolean(initialId));
            const [detailError, setDetailError] = React.useState(null);
            const [reloadKey, setReloadKey] = React.useState(0);
            const [tool, setTool] = React.useState('point');
            const [selection, setSelection] = React.useState(null);
            const [draftPoints, setDraftPoints] = React.useState([]);
            const draftRef = React.useRef([]);
            const [hoverPoint, setHoverPoint] = React.useState(null);
            const [drag, setDrag] = React.useState(null);
            const dragRef = React.useRef(null);
            const [imageStatus, setImageStatus] = React.useState('loading');
            const [imageRetry, setImageRetry] = React.useState(0);
            const [keyCursor, setKeyCursor] = React.useState({ u: 0.5, v: 0.5 });
            const keyCursorRef = React.useRef({ u: 0.5, v: 0.5 });
            const [keyboardFocus, setKeyboardFocus] = React.useState(false);
            const [instruction, setInstruction] = React.useState('');
            const [notice, setNotice] = React.useState(null);
            const [waitState, setWaitState] = React.useState(() => createWaitState({ ...DEFAULT_WAIT_OPTIONS }));
            const waitRef = React.useRef(waitState);
            const baselineRef = React.useRef(new Set());
            const [layout, setLayout] = React.useState(() => ({
              width: 0,
              dpr: 1,
              viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
            }));

            const stageRef = React.useRef(null);
            const canvasRef = React.useRef(null);
            const imageRef = React.useRef(null);

            const artifact = detail && detail.artifact && typeof detail.artifact === 'object' ? detail.artifact : null;
            const lineage = detail && Array.isArray(detail.lineage)
              ? detail.lineage.filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
              : [];
            const currentArtifactRef = React.useRef(null);
            currentArtifactRef.current = artifact;
            const lineageRef = React.useRef([]);
            lineageRef.current = lineage;

            const dispatchWait = React.useCallback((event) => {
              const next = transition(waitRef.current, event, { now: Date.now() });
              if (next !== waitRef.current) {
                waitRef.current = next;
                setWaitState(next);
              }
              return next;
            }, []);

            function resetAnnotationState() {
              setSelection(null);
              setDrag(null);
              dragRef.current = null;
              setDraftPoints([]);
              draftRef.current = [];
              setHoverPoint(null);
              setNotice(null);
            }

            function switchActiveArtifact(id, options = {}) {
              activeIdRef.current = id;
              setActiveId(id);
              setDetail(null);
              setDetailLoading(true);
              setDetailError(null);
              setImageStatus('loading');
              setImageRetry(0);
              resetAnnotationState();
              if (options.clearInstruction) setInstruction('');
            }

            // 同一个 tab 被导航到另一个资源地址时切换作品并重置本次等待。
            const lastContentIdRef = React.useRef(contentId);
            React.useEffect(() => {
              if (contentId === lastContentIdRef.current) return;
              lastContentIdRef.current = contentId;
              const parsed = parseArtifactResourceAddress(contentId);
              if (!parsed || parsed === activeIdRef.current) return;
              dispatchWait({ type: WAIT_EVENTS.RESET });
              switchActiveArtifact(parsed, { clearInstruction: true });
            }, [contentId]);

            // 按 activeId 拉取作品详情。
            React.useEffect(() => {
              if (!activeId) {
                setDetail(null);
                setDetailLoading(false);
                return undefined;
              }
              let cancelled = false;
              const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
              setDetailLoading(true);
              setDetailError(null);
              api.getArtifactDetail(activeId, controller ? { signal: controller.signal } : {})
                .then((data) => {
                  if (cancelled) return;
                  setDetail(data);
                  setDetailLoading(false);
                })
                .catch((error) => {
                  if (cancelled) return;
                  if (error && error.name === 'AbortError') return;
                  setDetailError(errorMessage(error));
                  setDetailLoading(false);
                });
              return () => {
                cancelled = true;
                if (controller) controller.abort();
              };
            }, [activeId, reloadKey, api]);

            const hasArtifact = Boolean(artifact);
            React.useEffect(() => {
              const el = stageRef.current;
              if (!el) return undefined;
              const measure = () => {
                const rect = el.getBoundingClientRect();
                const next = {
                  width: Math.max(0, Math.round(rect.width)),
                  dpr: typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1,
                  viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
                };
                setLayout((prev) => (prev.width === next.width && prev.dpr === next.dpr && prev.viewportHeight === next.viewportHeight ? prev : next));
              };
              measure();
              let observer = null;
              if (typeof ResizeObserver !== 'undefined') {
                observer = new ResizeObserver(measure);
                observer.observe(el);
              }
              if (typeof window !== 'undefined') window.addEventListener('resize', measure);
              return () => {
                if (observer) observer.disconnect();
                if (typeof window !== 'undefined') window.removeEventListener('resize', measure);
              };
            }, [hasArtifact, activeId]);

            const maxStageHeight = Math.max(180, Math.floor((layout.viewportHeight || 720) * 0.56));
            const naturalHeight = artifact && artifact.width > 0
              ? Math.round((layout.width || 320) * (artifact.height / artifact.width))
              : 320;
            const stageHeight = Math.max(120, Math.min(naturalHeight || 320, maxStageHeight));
            const hasLayout = layout.width > 0 && Boolean(artifact) && artifact.width > 0 && artifact.height > 0;
            const displayRectLocal = hasLayout
              ? computeImageDisplayRect({
                  containerWidth: layout.width,
                  containerHeight: stageHeight,
                  containerLeft: 0,
                  containerTop: 0,
                  sourceWidth: artifact.width,
                  sourceHeight: artifact.height,
                })
              : { left: 0, top: 0, width: layout.width, height: stageHeight, scale: 1 };

            const geometry = React.useMemo(() => {
              if (!artifact || !selection) return null;
              try {
                return buildLocalGeometryFromNormalized(selection, artifact.width, artifact.height);
              } catch {
                return null;
              }
            }, [selection, artifact]);

            // 重绘叠加层（选区高亮 + 实际虚线裁切框 + 进行中的框选/圈选草稿）。
            React.useEffect(() => {
              const canvas = canvasRef.current;
              if (!canvas || !artifact || !hasLayout) return;
              const dpr = layout.dpr || 1;
              const wantW = Math.max(1, Math.round(layout.width * dpr));
              const wantH = Math.max(1, Math.round(stageHeight * dpr));
              if (canvas.width !== wantW) canvas.width = wantW;
              if (canvas.height !== wantH) canvas.height = wantH;
              const c2d = canvas.getContext('2d');
              if (!c2d) return;
              drawSelectionOverlay(c2d, {
                dpr,
                displayRect: displayRectLocal,
                sourceWidth: artifact.width,
                sourceHeight: artifact.height,
                selection,
                drag,
                draftPoints,
                hoverPoint: hoverPoint || (keyboardFocus ? keyCursor : null),
                cursorPoint: keyboardFocus ? keyCursor : null,
                colors: readThemeColors(canvas),
              });
            }, [selection, drag, draftPoints, hoverPoint, keyboardFocus, keyCursor, layout.width, layout.dpr, stageHeight, artifact, hasLayout]);

            const checkNewArtifact = React.useCallback(async () => {
              try {
                const list = await api.listSessionArtifacts(sessionId, 100);
                const chosen = pickNewArtifact(list, {
                  baselineIds: baselineRef.current,
                  submittedAtMs: waitRef.current.submittedAt || 0,
                  currentArtifact: currentArtifactRef.current,
                });
                if (chosen) {
                  dispatchWait({ type: WAIT_EVENTS.ARTIFACT_FOUND, artifactId: chosen.id });
                  return { ok: true, artifactId: chosen.id };
                }
                return { ok: true, artifactId: null };
              } catch (error) {
                return { ok: false, error: errorMessage(error) };
              }
            }, [api, sessionId, dispatchWait]);

            // 等待态：轮询本会话提交后的新作品 + 订阅 session.running + 稳定窗口/超时定时器；结束或卸载即清理。
            React.useEffect(() => {
              if (waitState.status !== WAIT_STATUSES.WAITING) return undefined;
              let stopped = false;
              let sawRunningEnd = false;
              const boundSession = (() => {
                try {
                  const binding = ctx.sessions && typeof ctx.sessions.binding === 'function' ? ctx.sessions.binding(sessionId) : null;
                  return binding ? binding.session : null;
                } catch {
                  return null;
                }
              })();
              let unsubscribe = null;
              const query = () => checkNewArtifact().then((result) => {
                if (stopped) return result;
                if (!result.ok) {
                  setNotice({ kind: 'info', text: t('panelPollError') });
                } else {
                  setNotice((prev) => (prev && prev.text === t('panelPollError') ? null : prev));
                }
                return result;
              });
              if (boundSession) {
                let snap = null;
                try {
                  snap = typeof boundSession.getSnapshot === 'function' ? boundSession.getSnapshot() : null;
                } catch {
                  snap = null;
                }
                if (snap && snap.running) dispatchWait({ type: WAIT_EVENTS.SESSION_RUNNING, running: true });
                if (typeof boundSession.subscribe === 'function') {
                  unsubscribe = boundSession.subscribe(() => {
                    if (stopped) return;
                    let state = null;
                    try {
                      state = boundSession.getSnapshot();
                    } catch {
                      state = null;
                    }
                    if (!state) return;
                    if (state.running) {
                      dispatchWait({ type: WAIT_EVENTS.SESSION_RUNNING, running: true });
                      return;
                    }
                    // 观察到 running 由 true→false：先做一次最终作品查询，再根据结果决定切换或“本轮未生成”。
                    sawRunningEnd = true;
                    query().then((result) => {
                      if (stopped || !result.ok || result.artifactId) return;
                      dispatchWait({ type: WAIT_EVENTS.SESSION_RUNNING, running: false });
                    });
                  });
                }
              }
              const interval = setInterval(() => {
                if (stopped) return;
                if (!shouldPollWait(waitRef.current)) return;
                query().then((result) => {
                  if (stopped || !result.ok || result.artifactId) return;
                  if (waitRef.current.status !== WAIT_STATUSES.WAITING) return;
                  if (sawRunningEnd) {
                    dispatchWait({ type: WAIT_EVENTS.SESSION_RUNNING, running: false });
                    return;
                  }
                  const dl = waitDeadlines(waitRef.current);
                  if (dl && !waitRef.current.observedRunning && Date.now() >= dl.settleAt) {
                    dispatchWait({ type: WAIT_EVENTS.SETTLE_ELAPSED });
                  }
                });
              }, waitState.pollIntervalMs);
              const deadlines = waitDeadlines(waitState);
              let settleTimer = null;
              let timeoutTimer = null;
              if (deadlines) {
                settleTimer = setTimeout(() => {
                  if (stopped) return;
                  query().then((result) => {
                    if (stopped || !result.ok || result.artifactId) return;
                    dispatchWait({ type: WAIT_EVENTS.SETTLE_ELAPSED });
                  });
                }, Math.max(0, deadlines.settleAt - Date.now()));
                timeoutTimer = setTimeout(() => {
                  if (stopped) return;
                  query().then(() => {
                    if (stopped) return;
                    dispatchWait({ type: WAIT_EVENTS.TIMEOUT });
                  });
                }, Math.max(0, deadlines.timeoutAt - Date.now()));
              }
              return () => {
                stopped = true;
                clearInterval(interval);
                if (settleTimer) clearTimeout(settleTimer);
                if (timeoutTimer) clearTimeout(timeoutTimer);
                if (typeof unsubscribe === 'function') unsubscribe();
              };
            }, [waitState.status, waitState.attempt, dispatchWait, checkNewArtifact, sessionId, ctx, t]);

            // 本轮结束但仍无新作品：1.2 秒后补一次最终查询（防止作品落盘略晚于 running=false）。
            React.useEffect(() => {
              if (waitState.status !== WAIT_STATUSES.ENDED_NO_ARTIFACT) return undefined;
              let cancelled = false;
              const timer = setTimeout(() => {
                if (!cancelled) checkNewArtifact();
              }, 1200);
              return () => {
                cancelled = true;
                clearTimeout(timer);
              };
            }, [waitState.status, waitState.attempt, checkNewArtifact]);

            // 发现新作品：同面板自动切到新版本、清空选区与输入，并结束本次等待状态。
            React.useEffect(() => {
              if (waitState.status !== WAIT_STATUSES.SWITCHING || !waitState.artifactId) return;
              switchActiveArtifact(waitState.artifactId, { clearInstruction: true });
              setNotice({ kind: 'success', text: t('waitSwitched') });
              dispatchWait({ type: WAIT_EVENTS.RESET });
            }, [waitState.status, waitState.artifactId]);

            function rawPointFromEvent(event) {
              const stageEl = stageRef.current;
              if (!stageEl || !artifact) return { inside: false, point: null };
              const clientX = typeof event.clientX === 'number' ? event.clientX : NaN;
              const clientY = typeof event.clientY === 'number' ? event.clientY : NaN;
              if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return { inside: false, point: null };
              const rect = stageEl.getBoundingClientRect();
              const displayClientRect = {
                left: rect.left + displayRectLocal.left,
                top: rect.top + displayRectLocal.top,
                width: displayRectLocal.width,
                height: displayRectLocal.height,
              };
              if (displayClientRect.width <= 0 || displayClientRect.height <= 0) return { inside: false, point: null };
              const tolerance = 2;
              const inside = clientX >= displayClientRect.left - tolerance
                && clientX <= displayClientRect.left + displayClientRect.width + tolerance
                && clientY >= displayClientRect.top - tolerance
                && clientY <= displayClientRect.top + displayClientRect.height + tolerance;
              if (!inside) return { inside: false, point: null };
              try {
                return { inside: true, point: clientPointToNormalized({ clientX, clientY }, displayClientRect) };
              } catch {
                return { inside: false, point: null };
              }
            }

            // 拖拽进行中允许钳制到图像边缘：指针移出后仍在边缘继续扩展选区。
            function normalizedPointFromEvent(event) {
              const stageEl = stageRef.current;
              if (!stageEl || !artifact) return null;
              const rect = stageEl.getBoundingClientRect();
              const displayClientRect = {
                left: rect.left + displayRectLocal.left,
                top: rect.top + displayRectLocal.top,
                width: displayRectLocal.width,
                height: displayRectLocal.height,
              };
              if (displayClientRect.width <= 0 || displayClientRect.height <= 0) return null;
              try {
                return clientPointToNormalized({ clientX: event.clientX, clientY: event.clientY }, displayClientRect);
              } catch {
                return null;
              }
            }

            function applyCandidateSelection(candidate) {
              if (!artifact || imageStatus !== 'loaded') return false;
              try {
                const normalized = normalizeNormalizedSelection(candidate);
                buildLocalGeometryFromNormalized(normalized, artifact.width, artifact.height);
                setSelection(normalized);
                setDrag(null);
                dragRef.current = null;
                setDraftPoints([]);
                draftRef.current = [];
                setHoverPoint(null);
                setNotice(null);
                return true;
              } catch (error) {
                setNotice({ kind: 'info', text: selectionErrorText(t, error) });
                return false;
              }
            }

            function finishPolygon(points) {
              if (!Array.isArray(points) || points.length < 3) {
                setNotice({ kind: 'info', text: t('panelSelectionTooFew') });
                return false;
              }
              return applyCandidateSelection({ kind: 'polygon', points });
            }

            function handlePointerDown(event) {
              if (busy || !artifact || imageStatus !== 'loaded') return;
              if (typeof event.button === 'number' && event.button !== 0) return;
              if (tool === 'polygon') return;
              const raw = rawPointFromEvent(event);
              if (!raw || !raw.inside) return;
              const point = raw.point;
              if (typeof event.preventDefault === 'function') event.preventDefault();
              if (tool === 'point') {
                applyCandidateSelection({ kind: 'point', point });
                return;
              }
              if (typeof event.currentTarget.setPointerCapture === 'function') {
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  // 忽略指针捕获失败。
                }
              }
              const nextDrag = { anchor: point, current: point };
              dragRef.current = nextDrag;
              setDrag(nextDrag);
              setHoverPoint(null);
              setNotice(null);
            }

            function handlePointerMove(event) {
              if (busy || !artifact || imageStatus !== 'loaded') return;
              if (tool === 'rect' && dragRef.current) {
                const point = normalizedPointFromEvent(event);
                if (!point) return;
                if (typeof event.preventDefault === 'function') event.preventDefault();
                const nextDrag = { anchor: dragRef.current.anchor, current: point };
                dragRef.current = nextDrag;
                setDrag(nextDrag);
              } else if (tool === 'polygon' && draftRef.current.length > 0) {
                const raw = rawPointFromEvent(event);
                setHoverPoint(raw && raw.inside ? raw.point : null);
              }
            }

            function handlePointerUp(event) {
              if (tool !== 'rect' || !dragRef.current) return;
              const current = dragRef.current;
              dragRef.current = null;
              setDrag(null);
              const point = normalizedPointFromEvent(event) || current.current;
              if (typeof event.currentTarget.releasePointerCapture === 'function') {
                try {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                } catch {
                  // 忽略释放失败。
                }
              }
              const x0 = Math.min(current.anchor.u, point.u);
              const x1 = Math.max(current.anchor.u, point.u);
              const y0 = Math.min(current.anchor.v, point.v);
              const y1 = Math.max(current.anchor.v, point.v);
              if (x1 - x0 <= 0 || y1 - y0 <= 0) {
                setNotice({ kind: 'info', text: t('panelSelectionTooSmall') });
                return;
              }
              applyCandidateSelection({ kind: 'rect', rect: { x0, y0, x1, y1 } });
            }

            function handlePointerCancel() {
              dragRef.current = null;
              setDrag(null);
            }

            function handlePointerLeave() {
              if (tool === 'polygon') setHoverPoint(null);
            }

            function handleCanvasClick(event) {
              if (busy || !artifact || imageStatus !== 'loaded' || tool !== 'polygon') return;
              if (typeof event.button === 'number' && event.button !== 0) return;
              const raw = rawPointFromEvent(event);
              if (!raw || !raw.inside) return;
              const point = raw.point;
              if (event.detail >= 2) {
                finishPolygon(draftRef.current);
                return;
              }
              const next = [...draftRef.current, point];
              draftRef.current = next;
              setDraftPoints(next);
              setHoverPoint(point);
              setNotice(null);
            }

            function handleCanvasKeyDown(event) {
              if (event.key === 'Escape') {
                if (draftRef.current.length > 0) {
                  draftRef.current = [];
                  setDraftPoints([]);
                  setHoverPoint(null);
                  setNotice(null);
                } else if (selection) {
                  setSelection(null);
                  setNotice(null);
                }
                return;
              }
              const isArrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown';
              if (isArrow) {
                if (typeof event.preventDefault === 'function') event.preventDefault();
                const delta = event.shiftKey ? 0.1 : 0.02;
                const cur = keyCursorRef.current || { u: 0.5, v: 0.5 };
                const clamp01 = (x) => Math.min(1, Math.max(0, Math.round(x * 1000) / 1000));
                const next = {
                  u: clamp01(cur.u + (event.key === 'ArrowRight' ? delta : event.key === 'ArrowLeft' ? -delta : 0)),
                  v: clamp01(cur.v + (event.key === 'ArrowDown' ? delta : event.key === 'ArrowUp' ? -delta : 0)),
                };
                keyCursorRef.current = next;
                setKeyCursor(next);
                if (tool === 'rect' && dragRef.current) {
                  const nextDrag = { anchor: dragRef.current.anchor, current: next };
                  dragRef.current = nextDrag;
                  setDrag(nextDrag);
                }
                if (tool === 'polygon' && draftRef.current.length > 0) setHoverPoint(next);
                return;
              }
              if (busy || imageStatus !== 'loaded') return;
              const cursor = keyCursorRef.current || { u: 0.5, v: 0.5 };
              if (event.key === 'Enter' || event.key === ' ') {
                if (typeof event.preventDefault === 'function') event.preventDefault();
                if (tool === 'point') {
                  applyCandidateSelection({ kind: 'point', point: cursor });
                } else if (tool === 'rect') {
                  if (!dragRef.current) {
                    const nextDrag = { anchor: cursor, current: cursor };
                    dragRef.current = nextDrag;
                    setDrag(nextDrag);
                    setNotice(null);
                  } else {
                    const anchor = dragRef.current.anchor;
                    dragRef.current = null;
                    setDrag(null);
                    const x0 = Math.min(anchor.u, cursor.u);
                    const x1 = Math.max(anchor.u, cursor.u);
                    const y0 = Math.min(anchor.v, cursor.v);
                    const y1 = Math.max(anchor.v, cursor.v);
                    if (x1 - x0 <= 0 || y1 - y0 <= 0) {
                      setNotice({ kind: 'info', text: t('panelSelectionTooSmall') });
                    } else {
                      applyCandidateSelection({ kind: 'rect', rect: { x0, y0, x1, y1 } });
                    }
                  }
                } else if (tool === 'polygon') {
                  if (draftRef.current.length >= 3 && !event.shiftKey) {
                    finishPolygon(draftRef.current);
                  } else {
                    const next = [...draftRef.current, cursor];
                    draftRef.current = next;
                    setDraftPoints(next);
                    setHoverPoint(cursor);
                    setNotice(null);
                  }
                }
                return;
              }
              if (event.key === 'Backspace' && tool === 'polygon' && draftRef.current.length > 0) {
                if (typeof event.preventDefault === 'function') event.preventDefault();
                const next = draftRef.current.slice(0, -1);
                draftRef.current = next;
                setDraftPoints(next);
                if (next.length === 0) setHoverPoint(null);
              }
            }

            function selectTool(nextTool) {
              if (busy || imageStatus !== 'loaded') return;
              setTool(nextTool);
              draftRef.current = [];
              setDraftPoints([]);
              dragRef.current = null;
              setDrag(null);
              setHoverPoint(null);
              setNotice(null);
            }

            function clearAnnotation() {
              if (busy || imageStatus !== 'loaded') return;
              resetAnnotationState();
            }

            function handlePickVersion(id) {
              if (busy || id === activeIdRef.current) return;
              switchActiveArtifact(id, { clearInstruction: false });
            }

            async function snapshotBaseline(currentArtifact, lineageList) {
              const ids = new Set();
              try {
                const list = await api.listSessionArtifacts(sessionId, 100);
                for (const item of list) {
                  if (item && typeof item.id === 'string') ids.add(item.id);
                }
              } catch {
                // 列表暂不可用时退回到谱系内已知 ID。
              }
              for (const item of lineageList) {
                if (item && typeof item.id === 'string') ids.add(item.id);
              }
              if (currentArtifact && typeof currentArtifact.id === 'string') ids.add(currentArtifact.id);
              return ids;
            }

            async function handleSubmitEdit() {
              if (!artifact || busy) return;
              if (imageStatus !== 'loaded') {
                setNotice({ kind: 'error', text: t('panelImageLoadFailed') });
                return;
              }
              const currentWait = waitRef.current;
              if (!canSubmitWait(currentWait)) return;
              const text = instruction.trim();
              if (text.length === 0) {
                setNotice({ kind: 'info', text: t('panelErrorEmptyInstruction') });
                return;
              }
              let boundSession = null;
              try {
                const binding = ctx.sessions && typeof ctx.sessions.binding === 'function' ? ctx.sessions.binding(sessionId) : null;
                boundSession = binding ? binding.session : null;
              } catch {
                boundSession = null;
              }
              if (!boundSession || typeof boundSession.prompt !== 'function') {
                setNotice({ kind: 'error', text: t('panelErrorNoSession') });
                return;
              }
              setNotice(null);
              dispatchWait({ type: WAIT_EVENTS.SUBMIT_STARTED });
              const attempt = waitRef.current.attempt;
              const stillSubmitting = () => waitRef.current.status === WAIT_STATUSES.SUBMITTING && waitRef.current.attempt === attempt;

              baselineRef.current = await snapshotBaseline(artifact, lineageRef.current);
              if (!stillSubmitting()) return;

              const parts = [];
              const geo = geometry;
              try {
                if (selection) {
                  if (!geo) throw new Error(t('panelSelectionInvalid'));
                  const selectionText = describeSelection(t, geo);
                  const payload = { sessionId, artifactId: artifact.id, kind: selection.kind, geometry: selection };
                  if (selection.kind !== 'point') payload.maskPngBase64 = exportMaskPngBase64(artifact, selection);
                  let annotatedBase64;
                  try {
                    annotatedBase64 = exportAnnotatedPngBase64(imageRef.current, artifact, selection, geo);
                  } catch (error) {
                    if (error && error.code === 'IMAGE_NOT_READY') throw new Error(t('panelErrorImageNotReady'));
                    throw new Error(t('panelErrorExportFailed', { message: errorMessage(error) }));
                  }
                  payload.annotatedPngBase64 = annotatedBase64;
                  const created = await api.createAnnotation(payload);
                  if (!stillSubmitting()) return;
                  const annotationId = created && typeof created.annotationId === 'string' ? created.annotationId : null;
                  if (!annotationId) throw new Error(t('panelSelectionInvalid'));
                  parts.push({
                    type: 'text',
                    text: buildEditRequest(t, {
                      artifactId: artifact.id,
                      version: artifact.version,
                      annotationId,
                      selectionText,
                      instruction: text,
                    }),
                  });
                  parts.push({ type: 'image', mediaType: 'image/png', data: annotatedBase64, name: 'annotation-preview.png' });
                } else {
                  parts.push({
                    type: 'text',
                    text: buildEditRequest(t, {
                      artifactId: artifact.id,
                      version: artifact.version,
                      annotationId: null,
                      selectionText: '',
                      instruction: text,
                    }),
                  });
                }
              } catch (error) {
                if (!stillSubmitting()) return;
                dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'prepare_failed', message: errorMessage(error) });
                return;
              }

              if (!stillSubmitting()) return;
              try {
                const res = await boundSession.prompt(parts, 'queue');
                if (!stillSubmitting()) return;
                if (!res || res.ok !== true) {
                  const err = res && res.error ? res.error : null;
                  const message = err ? (err.message || err.code || String(err)) : t('waitErrorGeneric');
                  dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'submit_rejected', message });
                  return;
                }
                dispatchWait({ type: WAIT_EVENTS.SUBMIT_ACCEPTED, now: Date.now() });
              } catch (error) {
                if (!stillSubmitting()) return;
                dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'submit_failed', message: errorMessage(error) });
              }
            }

            async function handleRegenerate() {
              if (!artifact || busy) return;
              if (imageStatus !== 'loaded') {
                setNotice({ kind: 'error', text: t('panelImageLoadFailed') });
                return;
              }
              const currentWait = waitRef.current;
              if (!canSubmitWait(currentWait)) return;
              let boundSession = null;
              try {
                const binding = ctx.sessions && typeof ctx.sessions.binding === 'function' ? ctx.sessions.binding(sessionId) : null;
                boundSession = binding ? binding.session : null;
              } catch {
                boundSession = null;
              }
              if (!boundSession || typeof boundSession.prompt !== 'function') {
                setNotice({ kind: 'error', text: t('panelErrorNoSession') });
                return;
              }
              setNotice(null);
              dispatchWait({ type: WAIT_EVENTS.SUBMIT_STARTED });
              const attempt = waitRef.current.attempt;
              const stillSubmitting = () => waitRef.current.status === WAIT_STATUSES.SUBMITTING && waitRef.current.attempt === attempt;
              baselineRef.current = await snapshotBaseline(artifact, lineageRef.current);
              if (!stillSubmitting()) return;
              const rootArtifact = lineageRef.current.find((item) => item.version === 1) || null;
              const promptSource = (typeof artifact.prompt === 'string' && artifact.prompt.trim().length > 0)
                ? artifact.prompt
                : (rootArtifact && typeof rootArtifact.prompt === 'string' && rootArtifact.prompt.trim().length > 0
                    ? rootArtifact.prompt
                    : (typeof artifact.instruction === 'string' ? artifact.instruction : ''));
              try {
                const res = await boundSession.prompt([{ type: 'text', text: buildRegenerateRequest(t, promptSource) }], 'queue');
                if (!stillSubmitting()) return;
                if (!res || res.ok !== true) {
                  const err = res && res.error ? res.error : null;
                  const message = err ? (err.message || err.code || String(err)) : t('waitErrorGeneric');
                  dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'submit_rejected', message });
                  return;
                }
                dispatchWait({ type: WAIT_EVENTS.SUBMIT_ACCEPTED, now: Date.now() });
              } catch (error) {
                if (!stillSubmitting()) return;
                dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'submit_failed', message: errorMessage(error) });
              }
            }

            function handleCancelWait() {
              dispatchWait({ type: WAIT_EVENTS.CANCEL_WAIT });
            }

            function handleDismissWait() {
              dispatchWait({ type: WAIT_EVENTS.RESET });
            }

            const h = React.createElement;
            const busy = isWaitBusy(waitState);
            const selectionText = geometry ? describeSelection(t, geometry) : null;
            const hasSelection = Boolean(selection);

            const header = h('div', { className: 'dsh-imgstudio-panel-header' },
              h('div', { className: 'dsh-imgstudio-panel-heading' },
                h('div', { className: 'dsh-imgstudio-panel-title-row' },
                  h('h2', { className: 'dsh-imgstudio-panel-title' }, t('tabTitle')),
                  artifact ? h('span', { className: 'dsh-imgstudio-badge' }, t('panelVersionLabel', { version: artifact.version })) : null,
                ),
                artifact ? h('div', { className: 'dsh-imgstudio-meta-line' },
                  h('span', null, t(artifact.action === 'edit' ? 'panelEdited' : 'panelGenerated')),
                  h('span', null, t(modelLabelKey(artifact.model))),
                  h('span', null, `${artifact.width}×${artifact.height}`),
                  h('span', null, t('panelSeed', { seed: artifact.seed })),
                ) : null,
                artifact ? h('div', {
                  className: 'dsh-imgstudio-prompt',
                  title: typeof (artifact.instruction || artifact.prompt) === 'string' ? (artifact.instruction || artifact.prompt) : '',
                }, truncateText(artifact.instruction || artifact.prompt || '', 160)) : null,
              ),
            );

            let body;
            if (!activeId) {
              body = h('div', { className: 'dsh-imgstudio-notice dsh-imgstudio-notice--error', role: 'alert' }, t('panelNoArtifact'));
            } else if (detailLoading && !artifact) {
              body = h('div', { className: 'dsh-imgstudio-status', role: 'status' }, t('panelLoading'));
            } else if (detailError && !artifact) {
              body = h('div', { className: 'dsh-imgstudio-error-box' },
                h('div', { className: 'dsh-imgstudio-notice dsh-imgstudio-notice--error', role: 'alert' }, t('panelLoadFailed', { message: detailError })),
                h('button', { type: 'button', className: 'dsh-imgstudio-btn', onClick: () => setReloadKey((value) => value + 1) }, t('panelRetry')),
              );
            } else if (!artifact) {
              body = h('div', { className: 'dsh-imgstudio-notice dsh-imgstudio-notice--error', role: 'alert' }, t('panelNoArtifact'));
            } else {
              const imageLoaded = imageStatus === 'loaded';
              const imageFailed = imageStatus === 'error';
              const retryImage = () => {
                setImageStatus('loading');
                setNotice(null);
                setImageRetry((value) => value + 1);
              };
              const toolButton = (id, labelKey) => h('button', {
                key: id,
                type: 'button',
                className: 'dsh-imgstudio-tool-btn',
                'aria-pressed': tool === id ? 'true' : 'false',
                disabled: busy || !imageLoaded,
                onClick: () => selectTool(id),
              }, t(labelKey));

              const stage = h('div', { className: 'dsh-imgstudio-stage', ref: stageRef, style: { height: `${stageHeight}px` } },
                imageFailed
                  ? h('div', { className: 'dsh-imgstudio-stage-error', role: 'alert' },
                      h('span', null, t('panelImageLoadFailed')),
                      h('button', { type: 'button', className: 'dsh-imgstudio-btn dsh-imgstudio-btn--small', onClick: retryImage }, t('panelImageRetry')),
                    )
                  : [
                      h('img', {
                        key: `${artifact.id}:${imageRetry}`,
                        ref: imageRef,
                        className: 'dsh-imgstudio-stage-img',
                        src: artifact.imageUrl,
                        alt: truncateText(artifact.instruction || artifact.prompt || t('tabTitle'), 80),
                        draggable: false,
                        onLoad: () => {
                          setImageStatus('loaded');
                          setNotice((prev) => (prev && prev.kind === 'error' && prev.text === t('panelImageLoadFailed') ? null : prev));
                        },
                        onDragStart: (event) => { if (event && typeof event.preventDefault === 'function') event.preventDefault(); },
                        onError: () => {
                          setImageStatus('error');
                          setNotice({ kind: 'error', text: t('panelImageLoadFailed') });
                        },
                      }),
                      h('canvas', {
                        key: 'canvas',
                        ref: canvasRef,
                        className: 'dsh-imgstudio-canvas',
                        tabIndex: 0,
                        'aria-label': t('panelCanvasLabel'),
                        'aria-disabled': busy || !imageLoaded ? 'true' : 'false',
                        onFocus: () => setKeyboardFocus(true),
                        onBlur: () => { setKeyboardFocus(false); if (tool === 'polygon') setHoverPoint(null); },
                        onPointerDown: handlePointerDown,
                        onPointerMove: handlePointerMove,
                        onPointerUp: handlePointerUp,
                        onPointerCancel: handlePointerCancel,
                        onPointerLeave: handlePointerLeave,
                        onClick: handleCanvasClick,
                        onKeyDown: handleCanvasKeyDown,
                      }),
                    ],
              );

              const toolHintKey = tool === 'point' ? 'panelToolHintPoint' : (tool === 'rect' ? 'panelToolHintRect' : 'panelToolHintPolygon');

              const toolbar = h('div', { className: 'dsh-imgstudio-toolbar', role: 'toolbar', 'aria-label': t('panelToolsLabel') },
                toolButton('point', 'panelToolPoint'),
                toolButton('rect', 'panelToolRect'),
                toolButton('polygon', 'panelToolPolygon'),
                h('button', {
                  type: 'button',
                  className: 'dsh-imgstudio-tool-btn',
                  disabled: busy || !imageLoaded || (!hasSelection && draftPoints.length === 0),
                  onClick: clearAnnotation,
                }, t('panelToolClear')),
                tool === 'polygon' && draftPoints.length >= 3
                  ? h('button', {
                      type: 'button',
                      className: 'dsh-imgstudio-tool-btn',
                      disabled: busy || !imageLoaded,
                      onClick: () => finishPolygon(draftRef.current),
                    }, t('panelSelectionClose'))
                  : null,
              );

              const editor = h('div', { className: 'dsh-imgstudio-editor' },
                h('textarea', {
                  className: 'dsh-imgstudio-textarea',
                  'aria-label': t('panelInstructionLabel'),
                  placeholder: t('panelInstructionPlaceholder'),
                  rows: 3,
                  value: instruction,
                  readOnly: busy,
                  title: busy ? t('panelBusyHint') : undefined,
                  onChange: (event) => setInstruction(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !busy) {
                      if (typeof event.preventDefault === 'function') event.preventDefault();
                      handleSubmitEdit();
                    }
                  },
                }),
                h('div', { className: 'dsh-imgstudio-actions' },
                  h('button', {
                    type: 'button',
                    className: 'dsh-imgstudio-btn dsh-imgstudio-btn--primary',
                    disabled: busy || !imageLoaded || !canSubmitWait(waitState),
                    title: busy ? t('panelBusyHint') : (!imageLoaded ? t('panelImageLoadFailed') : undefined),
                    onClick: handleSubmitEdit,
                  }, t('panelSubmitEdit')),
                  h('button', {
                    type: 'button',
                    className: 'dsh-imgstudio-btn',
                    disabled: busy || !imageLoaded || !canSubmitWait(waitState),
                    title: busy ? t('panelBusyHint') : (!imageLoaded ? t('panelImageLoadFailed') : undefined),
                    onClick: handleRegenerate,
                  }, t('panelSubmitRegenerate')),
                ),
              );

              const versionsWrap = lineage.length > 0 ? h('div', { className: 'dsh-imgstudio-versions-wrap' },
                h('div', { className: 'dsh-imgstudio-section-label' }, t('panelVersions')),
                h('div', { className: 'dsh-imgstudio-versions', role: 'group', 'aria-label': t('panelVersions') },
                  lineage.map((item) => h('button', {
                    key: item.id,
                    type: 'button',
                    className: 'dsh-imgstudio-version',
                    'aria-pressed': item.id === activeId ? 'true' : 'false',
                    'aria-label': item.id === activeId
                      ? t('panelActiveVersionLabel', { version: item.version })
                      : t('panelVersionLabel', { version: item.version }),
                    title: t('panelVersionLabel', { version: item.version }),
                    disabled: busy,
                    onClick: () => handlePickVersion(item.id),
                  },
                    h('img', { src: item.thumbUrl, alt: '', loading: 'lazy', decoding: 'async', draggable: false }),
                    h('span', { className: 'dsh-imgstudio-version-tag', 'aria-hidden': 'true' }, t('panelVersionLabel', { version: item.version })),
                  )),
                ),
              ) : null;

              body = h(React.Fragment, null,
                stage,
                h('div', { className: 'dsh-imgstudio-hint' }, t(toolHintKey)),
                h('div', { className: 'dsh-imgstudio-keyhint' }, t('panelKeyboardHint')),
                h('div', { className: 'dsh-imgstudio-selection-summary', 'aria-live': 'polite' }, hasSelection && selectionText ? selectionText : t('panelNoSelection')),
                toolbar,
                editor,
                versionsWrap,
              );
            }

            let waitBox = null;
            if (waitState.status !== WAIT_STATUSES.IDLE) {
              const status = waitState.status;
              let text = '';
              let showCancel = false;
              let showDismiss = false;
              let showBar = false;
              if (status === WAIT_STATUSES.SUBMITTING) {
                text = t('waitSubmitting');
                showBar = true;
                showCancel = true;
              } else if (status === WAIT_STATUSES.WAITING) {
                text = t('waitWaiting');
                showBar = true;
                showCancel = true;
              } else if (status === WAIT_STATUSES.SWITCHING) {
                text = t('waitSwitched');
              } else if (status === WAIT_STATUSES.CANCELLED) {
                text = t('waitCancelled');
                showDismiss = true;
              } else if (status === WAIT_STATUSES.ENDED_NO_ARTIFACT) {
                text = t('waitEndedNoArtifact');
                showDismiss = true;
              } else if (status === WAIT_STATUSES.TIMED_OUT) {
                text = t('waitTimedOut');
                showDismiss = true;
              } else if (status === WAIT_STATUSES.ERROR) {
                text = t('waitError', { message: waitState.error || t('waitErrorGeneric') });
                showDismiss = true;
              }
              const tone = status === WAIT_STATUSES.ERROR
                ? 'error'
                : (status === WAIT_STATUSES.SWITCHING
                    ? 'success'
                    : (status === WAIT_STATUSES.WAITING || status === WAIT_STATUSES.SUBMITTING ? 'busy' : 'info'));
              waitBox = h('div', {
                className: `dsh-imgstudio-wait dsh-imgstudio-wait--${tone}`,
                role: status === WAIT_STATUSES.ERROR ? 'alert' : 'status',
                'aria-live': 'polite',
                'data-wait-status': status,
              },
                h('div', { className: 'dsh-imgstudio-wait-row' },
                  h('span', { className: 'dsh-imgstudio-wait-text' }, text),
                  showCancel ? h('button', { type: 'button', className: 'dsh-imgstudio-btn dsh-imgstudio-btn--small', onClick: handleCancelWait, title: t('waitCancelHint'), 'aria-description': t('waitCancelHint') }, t('waitCancel')) : null,
                  showDismiss ? h('button', { type: 'button', className: 'dsh-imgstudio-btn dsh-imgstudio-btn--small', onClick: handleDismissWait }, t('waitDismiss')) : null,
                ),
                showBar ? h('div', { className: 'dsh-imgstudio-progress' }, h('div', { className: 'dsh-imgstudio-progress-bar' })) : null,
              );
            }

            const noticeEl = notice
              ? h('div', {
                  className: `dsh-imgstudio-notice dsh-imgstudio-notice--${notice.kind || 'info'}`,
                  role: notice.kind === 'error' ? 'alert' : 'status',
                }, notice.text)
              : null;

            return h('div', {
              className: 'dsh-imgstudio-panel',
              'data-image-studio-panel': '1',
              'data-artifact-id': activeId || '',
            }, header, body, noticeEl, waitBox);
          };
        }


        /* ---- exports ---- */
        exports["createArtifactTab"] = createArtifactTab;
      });

      /* ================= client/styles.js ================= */
      __define("client/styles.js", function (module, exports, __require) {
        // 客户端样式单：只使用 --dsw-alias-*（以及少量 --dsw-focus/radius/shadow）主题变量并附安全 fallback，无外部 CSS 依赖。
        const STYLE_ATTR = 'data-dsh-image-studio-style';

        const STYLE_TEXT = `
        .dsh-imgstudio-panel,
        .dsh-imgstudio-panel *,
        .dsh-imgstudio-tool,
        .dsh-imgstudio-tool * {
          box-sizing: border-box;
        }

        .dsh-imgstudio-panel {
          display: flex;
          flex-direction: column;
          gap: 10px;
          width: 100%;
          min-width: 0;
          padding: 14px 14px 16px;
          color: var(--dsw-alias-label-primary, #e6e6e8);
          font-size: 13px;
          line-height: 1.5;
          text-align: left;
        }

        .dsh-imgstudio-panel-header {
          display: flex;
          flex-direction: column;
          gap: 4px;
          min-width: 0;
        }

        .dsh-imgstudio-panel-title-row {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }

        .dsh-imgstudio-panel-title {
          margin: 0;
          font-size: 15px;
          font-weight: 600;
          line-height: 22px;
          color: var(--dsw-alias-label-primary, #e6e6e8);
        }

        .dsh-imgstudio-badge {
          display: inline-flex;
          align-items: center;
          height: 20px;
          padding: 0 8px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          line-height: 20px;
          color: var(--dsw-alias-label-accent, var(--dsw-alias-brand-primary, #4f8cff));
          background: var(--dsw-alias-interactive-bg-selected, rgba(79, 140, 255, 0.16));
        }

        .dsh-imgstudio-meta-line {
          display: flex;
          flex-wrap: wrap;
          gap: 4px 10px;
          font-size: 12px;
          line-height: 18px;
          color: var(--dsw-alias-label-tertiary, #9a9aa2);
        }

        .dsh-imgstudio-prompt {
          font-size: 12px;
          line-height: 1.5;
          color: var(--dsw-alias-label-secondary, #b8b8c0);
          word-break: break-word;
          display: -webkit-box;
          -webkit-line-clamp: 3;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }

        .dsh-imgstudio-stage {
          position: relative;
          width: 100%;
          min-height: 120px;
          flex: none;
          overflow: hidden;
          border-radius: var(--dsw-radius-lg, 12px);
          border: 0;
          box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
          background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
        }

        .dsh-imgstudio-stage-img {
          position: absolute;
          inset: 0;
          display: block;
          width: 100%;
          height: 100%;
          object-fit: contain;
          pointer-events: none;
          user-select: none;
          -webkit-user-drag: none;
        }

        .dsh-imgstudio-canvas {
          position: absolute;
          inset: 0;
          display: block;
          width: 100%;
          height: 100%;
          cursor: crosshair;
          touch-action: none;
          outline: none;
        }

        .dsh-imgstudio-canvas:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary, #4f8cff));
          outline-offset: -2px;
        }

        .dsh-imgstudio-hint {
          font-size: 12px;
          line-height: 1.55;
          color: var(--dsw-alias-label-tertiary, #9a9aa2);
        }

        .dsh-imgstudio-keyhint {
          font-size: 11px;
          line-height: 1.5;
          color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary, #9a9aa2));
        }

        .dsh-imgstudio-stage-error {
          position: absolute;
          inset: 0;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 10px;
          padding: 16px;
          text-align: center;
          font-size: 13px;
          color: var(--dsw-alias-label-secondary, #b8b8c0);
        }

        .dsh-imgstudio-selection-summary {
          font-size: 12px;
          line-height: 1.5;
          color: var(--dsw-alias-label-secondary, #b8b8c0);
          padding: 6px 8px;
          border-radius: var(--dsw-radius-md, 8px);
          background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.08));
          word-break: break-word;
        }

        .dsh-imgstudio-toolbar {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          align-items: center;
        }

        .dsh-imgstudio-tool-btn {
          appearance: none;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 28px;
          padding: 0 10px;
          border: 1px solid transparent;
          border-radius: var(--dsw-radius-md, 8px);
          background: transparent;
          color: var(--dsw-alias-label-secondary, #b8b8c0);
          font: inherit;
          font-size: 12px;
          line-height: 18px;
          cursor: pointer;
          white-space: nowrap;
          transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
        }

        .dsh-imgstudio-tool-btn:hover:not(:disabled) {
          background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.14));
          color: var(--dsw-alias-label-primary, #e6e6e8);
        }

        .dsh-imgstudio-tool-btn[aria-pressed="true"] {
          color: var(--dsw-alias-label-accent, var(--dsw-alias-brand-primary, #4f8cff));
          background: var(--dsw-alias-interactive-bg-selected, rgba(79, 140, 255, 0.16));
          border-color: var(--dsw-alias-state-business-primary, rgba(79, 140, 255, 0.55));
          font-weight: 600;
        }

        .dsh-imgstudio-tool-btn:focus-visible,
        .dsh-imgstudio-btn:focus-visible,
        .dsh-imgstudio-tool-figure:focus-visible,
        .dsh-imgstudio-version:focus-visible,
        .dsh-imgstudio-textarea:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary, #4f8cff));
          outline-offset: 1px;
        }

        .dsh-imgstudio-tool-btn:disabled,
        .dsh-imgstudio-btn:disabled,
        .dsh-imgstudio-version:disabled {
          opacity: 0.48;
          cursor: not-allowed;
        }

        .dsh-imgstudio-editor {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .dsh-imgstudio-textarea {
          display: block;
          width: 100%;
          min-height: 78px;
          padding: 8px 10px;
          resize: vertical;
          border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
          border-radius: var(--dsw-radius-md, 8px);
          background: var(--dsw-alias-bg-base, rgba(0, 0, 0, 0.12));
          color: var(--dsw-alias-label-primary, #e6e6e8);
          font: inherit;
          font-size: 13px;
          line-height: 1.55;
        }

        .dsh-imgstudio-textarea::placeholder {
          color: var(--dsw-alias-label-tertiary, #9a9aa2);
        }

        .dsh-imgstudio-textarea:disabled {
          opacity: 0.6;
        }

        .dsh-imgstudio-actions {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
        }

        .dsh-imgstudio-btn {
          appearance: none;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 32px;
          padding: 0 12px;
          border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3));
          border-radius: var(--dsw-radius-md, 8px);
          background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12));
          color: var(--dsw-alias-label-primary, #e6e6e8);
          font: inherit;
          font-size: 13px;
          line-height: 20px;
          font-weight: 500;
          cursor: pointer;
          white-space: nowrap;
          transition: background-color 0.15s ease, opacity 0.15s ease, border-color 0.15s ease;
        }

        .dsh-imgstudio-btn:hover:not(:disabled) {
          background: var(--dsw-alias-interactive-bg-active, rgba(127, 127, 127, 0.2));
        }

        .dsh-imgstudio-btn--primary {
          border-color: transparent;
          background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #3b82f6));
          color: var(--dsw-alias-label-primary-foreground, #ffffff);
          font-weight: 600;
        }

        .dsh-imgstudio-btn--primary:hover:not(:disabled) {
          background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #3b82f6));
          filter: brightness(1.08);
        }

        .dsh-imgstudio-btn--small {
          height: 26px;
          padding: 0 8px;
          font-size: 12px;
          line-height: 18px;
        }

        .dsh-imgstudio-status {
          padding: 18px 4px;
          font-size: 13px;
          color: var(--dsw-alias-label-secondary, #b8b8c0);
        }

        .dsh-imgstudio-error-box {
          display: flex;
          flex-direction: column;
          gap: 8px;
          align-items: flex-start;
        }

        .dsh-imgstudio-notice {
          padding: 8px 10px;
          border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
          border-radius: var(--dsw-radius-md, 8px);
          background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
          color: var(--dsw-alias-label-secondary, #b8b8c0);
          font-size: 12px;
          line-height: 1.55;
          word-break: break-word;
        }

        .dsh-imgstudio-notice--error {
          border-color: var(--dsw-alias-state-error-primary, #ef4444);
          background: var(--dsw-alias-state-error-secondary, rgba(239, 68, 68, 0.12));
          color: var(--dsw-alias-state-error-label, var(--dsw-alias-label-primary, #e6e6e8));
        }

        .dsh-imgstudio-notice--success {
          border-color: var(--dsw-alias-state-success-primary, #22c55e);
          background: var(--dsw-alias-state-success-secondary, rgba(34, 197, 94, 0.12));
          color: var(--dsw-alias-label-primary, #e6e6e8);
        }

        .dsh-imgstudio-progress {
          position: relative;
          width: 100%;
          height: 4px;
          overflow: hidden;
          border-radius: 999px;
          background: var(--dsw-alias-bg-mask-1, rgba(127, 127, 127, 0.2));
        }

        .dsh-imgstudio-progress-bar {
          position: absolute;
          top: 0;
          bottom: 0;
          left: 0;
          width: 34%;
          border-radius: 999px;
          background: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #4f8cff));
          animation: dsh-imgstudio-indeterminate 1.35s ease-in-out infinite;
        }

        @keyframes dsh-imgstudio-indeterminate {
          0% { transform: translateX(-110%); }
          100% { transform: translateX(330%); }
        }

        @media (prefers-reduced-motion: reduce) {
          .dsh-imgstudio-progress-bar {
            animation: none;
            width: 100%;
            opacity: 0.55;
          }
        }

        .dsh-imgstudio-wait {
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 10px 12px;
          border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
          border-radius: var(--dsw-radius-md, 8px);
          background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
          color: var(--dsw-alias-label-secondary, #b8b8c0);
          font-size: 12px;
          line-height: 1.55;
        }

        .dsh-imgstudio-wait--busy {
          border-color: var(--dsw-alias-state-business-primary, rgba(79, 140, 255, 0.55));
        }

        .dsh-imgstudio-wait--success {
          border-color: var(--dsw-alias-state-success-primary, #22c55e);
          background: var(--dsw-alias-state-success-secondary, rgba(34, 197, 94, 0.12));
          color: var(--dsw-alias-label-primary, #e6e6e8);
        }

        .dsh-imgstudio-wait--error {
          border-color: var(--dsw-alias-state-error-primary, #ef4444);
          background: var(--dsw-alias-state-error-secondary, rgba(239, 68, 68, 0.12));
          color: var(--dsw-alias-state-error-label, var(--dsw-alias-label-primary, #e6e6e8));
        }

        .dsh-imgstudio-wait-row {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }

        .dsh-imgstudio-wait-text {
          flex: 1 1 160px;
          min-width: 0;
          word-break: break-word;
        }

        .dsh-imgstudio-versions-wrap {
          display: flex;
          flex-direction: column;
          gap: 6px;
          min-width: 0;
        }

        .dsh-imgstudio-section-label {
          font-size: 12px;
          font-weight: 600;
          line-height: 18px;
          color: var(--dsw-alias-label-secondary, #b8b8c0);
        }

        .dsh-imgstudio-versions {
          display: flex;
          gap: 8px;
          padding: 2px 2px 6px;
          overflow-x: auto;
          overflow-y: hidden;
          min-width: 0;
        }

        .dsh-imgstudio-version {
          position: relative;
          flex: none;
          width: 58px;
          height: 58px;
          padding: 0;
          overflow: hidden;
          border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3));
          border-radius: var(--dsw-radius-md, 8px);
          background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
          cursor: pointer;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }

        .dsh-imgstudio-version:hover:not(:disabled) {
          border-color: var(--dsw-alias-state-business-primary, #4f8cff);
        }

        .dsh-imgstudio-version[aria-pressed="true"] {
          border-color: var(--dsw-alias-state-business-primary, #4f8cff);
          box-shadow: 0 0 0 2px var(--dsw-alias-state-business-primary, #4f8cff);
        }

        .dsh-imgstudio-version img {
          display: block;
          width: 100%;
          height: 100%;
          object-fit: cover;
        }

        .dsh-imgstudio-version-tag {
          position: absolute;
          right: 0;
          bottom: 0;
          padding: 0 4px;
          border-top-left-radius: 6px;
          background: rgba(0, 0, 0, 0.66);
          color: #ffffff;
          font-size: 10px;
          line-height: 15px;
          font-weight: 600;
        }

        .dsh-imgstudio-tab-title {
          display: inline-block;
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .dsh-imgstudio-tool {
          display: flex;
          flex-direction: column;
          gap: 8px;
          width: 100%;
          max-width: 100%;
          padding: 12px 14px;
          border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
          border-radius: var(--dsw-radius-lg, 12px);
          background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.08)));
          color: var(--dsw-alias-label-primary, #e6e6e8);
          font-size: 13px;
          line-height: 1.5;
          text-align: left;
        }

        .dsh-imgstudio-tool--error {
          border-color: var(--dsw-alias-state-error-primary, #ef4444);
        }

        .dsh-imgstudio-tool-head {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 4px 12px;
        }

        .dsh-imgstudio-tool-title {
          font-size: 13px;
          font-weight: 600;
          line-height: 20px;
          color: var(--dsw-alias-label-primary, #e6e6e8);
        }

        .dsh-imgstudio-tool--error .dsh-imgstudio-tool-title {
          color: var(--dsw-alias-state-error-label, var(--dsw-alias-label-primary, #e6e6e8));
        }

        .dsh-imgstudio-tool-meta {
          font-size: 12px;
          line-height: 18px;
          color: var(--dsw-alias-label-tertiary, #9a9aa2);
        }

        .dsh-imgstudio-tool-prompt {
          font-size: 12px;
          line-height: 1.55;
          color: var(--dsw-alias-label-secondary, #b8b8c0);
          word-break: break-word;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }

        .dsh-imgstudio-tool-error-text {
          font-size: 12px;
          line-height: 1.55;
          color: var(--dsw-alias-state-error-label, var(--dsw-alias-label-primary, #e6e6e8));
          word-break: break-word;
          white-space: pre-wrap;
        }

        .dsh-imgstudio-tool-figure {
          display: block;
          align-self: flex-start;
          max-width: 100%;
          margin: 0;
          padding: 0;
          overflow: hidden;
          border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
          border-radius: var(--dsw-radius-md, 10px);
          background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
          cursor: zoom-in;
          transition: border-color 0.15s ease;
        }

        .dsh-imgstudio-tool-figure:hover {
          border-color: var(--dsw-alias-state-business-primary, #4f8cff);
        }

        .dsh-imgstudio-tool-img {
          display: block;
          max-width: 100%;
          height: auto;
          max-height: 460px;
          object-fit: contain;
        }

        .dsh-imgstudio-tool-hint {
          font-size: 12px;
          line-height: 1.5;
          color: var(--dsw-alias-label-tertiary, #9a9aa2);
        }

        .dsh-imgstudio-fence {
          display: block;
          align-self: flex-start;
          max-width: 100%;
          margin: 8px 0;
          padding: 0;
          overflow: hidden;
          border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
          border-radius: var(--dsw-radius-md, 10px);
          background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
          cursor: zoom-in;
          text-align: left;
          transition: border-color 0.15s ease;
        }

        .dsh-imgstudio-fence:hover {
          border-color: var(--dsw-alias-state-business-primary, #4f8cff);
        }

        .dsh-imgstudio-fence:focus-visible {
          outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, #4f8cff);
          outline-offset: 2px;
        }

        .dsh-imgstudio-fence-img {
          display: block;
          max-width: 100%;
          height: auto;
          max-height: 460px;
          object-fit: contain;
        }
        `;


        /* ---- exports ---- */
        exports["STYLE_ATTR"] = STYLE_ATTR;
        exports["STYLE_TEXT"] = STYLE_TEXT;
      });

      /* ================= client/index.js ================= */
      __define("client/index.js", function (module, exports, __require) {
        // 浏览器端入口：注册工具卡片、右侧栏作品标签、样式与作品图点击拦截。
        // 不导入任何 @deepseek-ai/* 运行时；唯一的裸导入是加载器提供的 react。
        const React = __require("react");
        const { parseArtifactImageUrl, ARTIFACT_FENCE_LANGUAGE } = __require("shared/manifest.js");
        const { NS, zh, en } = __require("client/labels.js");
        const { TAB_ID, TAB_KIND, ARTIFACT_RESOURCE_PATTERN, openArtifactPanel, isSameOriginImageSrc } = __require("client/pure.js");
        const { STYLE_TEXT, STYLE_ATTR } = __require("client/styles.js");
        const { createImageToolCard } = __require("client/toolview.js");
        const { createArtifactTab } = __require("client/panel.js");
        const { createImageStudioFence } = __require("client/fence.js");

        const inject = ['slots', 'locale', 'sessions', 'uiSession', 'sidebarRight', 'sidebarRightTabs'];

        function apply(ctx) {
          const t = ctx.locale.bind(NS);

          ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'image-studio: dictionaries');

          // 样式只注入一次；重复 apply 时若已有同样式节点则复用。
          ctx.effect(() => {
            if (typeof document === 'undefined' || !document.head) return undefined;
            const existing = typeof document.querySelector === 'function'
              ? document.querySelector(`style[${STYLE_ATTR}]`)
              : null;
            if (existing) return undefined;
            const style = document.createElement('style');
            style.setAttribute(STYLE_ATTR, '');
            style.textContent = STYLE_TEXT;
            document.head.appendChild(style);
            return () => {
              if (typeof style.remove === 'function') style.remove();
            };
          }, 'image-studio: styles');

          const ArtifactTab = createArtifactTab(ctx, t);
          const ImageToolCard = createImageToolCard(ctx, t);
          const ImageStudioFence = createImageStudioFence(ctx, t);
          function ArtifactTabTitle() {
            return React.createElement('span', { className: 'dsh-imgstudio-tab-title' }, t('tabTitle'));
          }

          ctx.effect(() => ctx.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            keepMounted: true,
            patterns: [ARTIFACT_RESOURCE_PATTERN],
            title: () => t('tabTitle'),
          }), 'image-studio: tab definition');

          ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab',
            key: TAB_ID,
            locale: NS,
          }, ArtifactTab)), 'image-studio: artifact tab');

          ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab.title',
            key: TAB_ID,
            locale: NS,
          }, ArtifactTabTitle)), 'image-studio: artifact tab title');

          for (const toolName of ['generate_image', 'edit_image']) {
            ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
              name: 'tool.call.toolview',
              key: toolName,
              locale: NS,
            }, ImageToolCard)), `image-studio: ${toolName} tool card`);
          }

          // 最终答复里的 image-studio-artifact 围栏渲染成可点击图片（DSH 普通 Markdown 图片不支持 /api/... 路径）。
          ctx.effect(() => ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register({
            name: 'conversation.chat.markdown.fence',
            key: ARTIFACT_FENCE_LANGUAGE,
            id: 'dsh-image-studio/fence/image-studio-artifact',
            locale: NS,
          }, ImageStudioFence)), 'image-studio: markdown fence');

          // 对话内（工具卡片、Markdown 内联图）点击本插件作品图 → 在右侧栏打开对应标签。
          // 只拦截左键、无修饰键、未被处理且位于面板之外的 <img>；其他图片与 blob:/data: 一律不碰。
          ctx.effect(() => {
            if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
            const onClickCapture = (event) => {
              if (!event || event.defaultPrevented) return;
              if (event.button !== 0) return;
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              const target = event.target;
              const image = target && typeof target.closest === 'function' ? target.closest('img') : null;
              if (!image) return;
              if (typeof image.closest === 'function' && image.closest('[data-image-studio-panel]')) return;
              const src = image.currentSrc || image.src || '';
              let pageOrigin = null;
              try {
                pageOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : null;
              } catch {
                pageOrigin = null;
              }
              if (!isSameOriginImageSrc(src, pageOrigin)) return;
              const parsed = parseArtifactImageUrl(src);
              if (!parsed) return;
              event.preventDefault();
              if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
              openArtifactPanel(ctx, parsed.artifactId);
            };
            document.addEventListener('click', onClickCapture, true);
            return () => document.removeEventListener('click', onClickCapture, true);
          }, 'image-studio: click capture');
        }


        /* ---- exports ---- */
        exports["inject"] = inject;
        exports["apply"] = apply;
      });

      var entry = __require('client/index.js');
      exports.inject = entry.inject;
      exports.apply = entry.apply;
      return module.exports;
    }
  });
})();
