// src/shared/geometry.js 的单元测试：显示矩形、坐标换算、点选窗口、外扩裁切、羽化、工作尺寸与整图降级。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PIPELINE,
  EDIT_MODES,
  EDIT_MODE_REASONS,
  clamp,
  roundHalfUp,
  roundHalfToEven,
  alignDown,
  alignUp,
  resolvePipelineOptions,
  computeImageDisplayRect,
  clientPointToNormalized,
  normalizedToClientPoint,
  featherRadiusFor,
  pointWindowRect,
  expandSelectionBBox,
  computeWorkSize,
  exceedsFullEditThreshold,
  buildLocalGeometry,
  buildLocalGeometryFromNormalized,
  resolveEditMode,
} from '../src/shared/geometry.js';
import { SelectionError } from '../src/shared/normalize.js';

function assertClose(actual, expected, epsilon = 1e-9, message = '') {
  assert.ok(Number.isFinite(actual), message || `期望有限数值，实际为 ${actual}`);
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    message || `期望 ${actual} 接近 ${expected}（允许误差 ${epsilon}，实际误差 ${Math.abs(actual - expected)}）`,
  );
}

test('默认流水线常量、编辑模式与降级原因保持冻结且取值正确', () => {
  assert.ok(Object.isFrozen(DEFAULT_PIPELINE));
  assert.deepEqual(DEFAULT_PIPELINE, {
    alignStep: 8,
    contextExpandRatio: 0.4,
    pointWindowFraction: 0.45,
    featherScale: 0.12,
    featherMin: 12,
    featherMax: 48,
    fullEditBboxRatio: 0.6,
    megapixels: 1.0,
    resolutionSteps: 64,
  });
  assert.ok(Object.isFrozen(EDIT_MODES));
  assert.deepEqual(EDIT_MODES, { LOCAL: 'local', FULL: 'full' });
  assert.ok(Object.isFrozen(EDIT_MODE_REASONS));
  assert.deepEqual(EDIT_MODE_REASONS, {
    REQUESTED_LOCAL: 'requested_local',
    REQUESTED_FULL: 'requested_full',
    BBOX_AREA_EXCEEDED: 'bbox_area_exceeds_threshold',
  });
});

test('clamp 将数值限制在闭区间内', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(11, 0, 10), 10);
  assert.equal(clamp(0, 0, 10), 0);
  assert.equal(clamp(10, 0, 10), 10);
  assert.equal(clamp(3, 3, 3), 3);
});

test('alignDown 与 alignUp 按默认 8px 及自定义步长对齐', () => {
  assert.equal(alignDown(17), 16);
  assert.equal(alignDown(16), 16);
  assert.equal(alignDown(0), 0);
  assert.equal(alignUp(17), 24);
  assert.equal(alignUp(16), 16);
  assert.equal(alignUp(0), 0);
  assert.equal(alignDown(100, 16), 96);
  assert.equal(alignUp(100, 16), 112);
  assert.equal(alignDown(119, 12), 108);
  assert.equal(alignUp(109, 12), 120);
});

test('roundHalfUp 与 roundHalfToEven 在 .5 边界上给出不同结果', () => {
  const cases = [
    [2.4, 2, 2],
    [2.6, 3, 3],
    [0.5, 1, 0],
    [1.5, 2, 2],
    [2.5, 3, 2],
    [3.5, 4, 4],
    [4.5, 5, 4],
    [5.5, 6, 6],
    [16.5, 17, 16],
    [-0.5, 0, 0],
    [-1.5, -1, -2],
    [-2.5, -2, -2],
    [-3.5, -3, -4],
  ];
  for (const [value, halfUp, halfEven] of cases) {
    assert.equal(roundHalfUp(value), halfUp, `roundHalfUp(${value})`);
    assert.equal(roundHalfToEven(value), halfEven, `roundHalfToEven(${value})`);
  }
  assert.notEqual(roundHalfUp(2.5), roundHalfToEven(2.5));
  assert.notEqual(roundHalfUp(4.5), roundHalfToEven(4.5));
  assert.notEqual(roundHalfUp(16.5), roundHalfToEven(16.5));
});

test('resolvePipelineOptions 合并默认值与自定义项且不修改默认常量', () => {
  assert.deepEqual(resolvePipelineOptions(), { ...DEFAULT_PIPELINE });
  assert.deepEqual(resolvePipelineOptions(null), { ...DEFAULT_PIPELINE });
  assert.deepEqual(resolvePipelineOptions({ alignStep: 16, featherMax: 64, megapixels: 2 }), {
    ...DEFAULT_PIPELINE,
    alignStep: 16,
    featherMax: 64,
    megapixels: 2,
  });
  assert.equal(DEFAULT_PIPELINE.alignStep, 8);
  assert.equal(DEFAULT_PIPELINE.featherMax, 48);
  assert.equal(DEFAULT_PIPELINE.megapixels, 1);
});

test('resolvePipelineOptions 拒绝非法 alignStep、contextExpandRatio 与 pointWindowFraction', () => {
  for (const alignStep of [0, -8, 1.5, '8', NaN]) {
    assert.throws(() => resolvePipelineOptions({ alignStep }), RangeError);
  }
  for (const contextExpandRatio of [-0.1, NaN, Infinity, '0.4']) {
    assert.throws(() => resolvePipelineOptions({ contextExpandRatio }), RangeError);
  }
  for (const pointWindowFraction of [0, -0.2, 1.01, NaN, '0.45']) {
    assert.throws(() => resolvePipelineOptions({ pointWindowFraction }), RangeError);
  }
});

test('resolvePipelineOptions 拒绝非法羽化、整图阈值、像素目标与分辨率步长', () => {
  for (const featherScale of [0, -0.5, NaN, '0.12']) {
    assert.throws(() => resolvePipelineOptions({ featherScale }), RangeError);
  }
  for (const [featherMin, featherMax] of [[-1, 48], [30, 20], [12, NaN], ['12', 48], [12, Infinity]]) {
    assert.throws(() => resolvePipelineOptions({ featherMin, featherMax }), RangeError);
  }
  for (const fullEditBboxRatio of [0, -0.5, 1.01, NaN, Infinity, '0.6']) {
    assert.throws(() => resolvePipelineOptions({ fullEditBboxRatio }), RangeError);
  }
  for (const megapixels of [0, -1, NaN, Infinity, '1']) {
    assert.throws(() => resolvePipelineOptions({ megapixels }), RangeError);
  }
  for (const resolutionSteps of [0, -1, 1.5, 32.5, NaN, '64']) {
    assert.throws(() => resolvePipelineOptions({ resolutionSteps }), RangeError);
  }
});

test('computeImageDisplayRect 对 1:1 图像在宽容器中水平居中形成 pillarbox', () => {
  const rect = computeImageDisplayRect({
    containerWidth: 800,
    containerHeight: 600,
    sourceWidth: 1000,
    sourceHeight: 1000,
  });
  assert.deepEqual(rect, {
    left: 100,
    top: 0,
    width: 600,
    height: 600,
    scale: 0.6,
    sourceWidth: 1000,
    sourceHeight: 1000,
  });
  assert.ok(Object.isFrozen(rect));
});

test('computeImageDisplayRect 对 16:9 横图垂直居中形成 letterbox 并支持容器偏移', () => {
  const centered = computeImageDisplayRect({
    containerWidth: 800,
    containerHeight: 600,
    sourceWidth: 1600,
    sourceHeight: 900,
  });
  assert.deepEqual(centered, {
    left: 0,
    top: 75,
    width: 800,
    height: 450,
    scale: 0.5,
    sourceWidth: 1600,
    sourceHeight: 900,
  });
  const offset = computeImageDisplayRect({
    containerWidth: 800,
    containerHeight: 600,
    containerLeft: 50,
    containerTop: 30,
    sourceWidth: 1600,
    sourceHeight: 900,
  });
  assert.deepEqual(offset, {
    left: 50,
    top: 105,
    width: 800,
    height: 450,
    scale: 0.5,
    sourceWidth: 1600,
    sourceHeight: 900,
  });
});

test('computeImageDisplayRect 对 9:16 竖图水平居中形成 pillarbox', () => {
  const rect = computeImageDisplayRect({
    containerWidth: 800,
    containerHeight: 600,
    sourceWidth: 900,
    sourceHeight: 1600,
  });
  assert.deepEqual(rect, {
    left: 231.25,
    top: 0,
    width: 337.5,
    height: 600,
    scale: 0.375,
    sourceWidth: 900,
    sourceHeight: 1600,
  });
});

test('computeImageDisplayRect 对超宽与超窄图像分别受容器宽度与高度约束', () => {
  assert.deepEqual(
    computeImageDisplayRect({ containerWidth: 800, containerHeight: 600, sourceWidth: 4000, sourceHeight: 500 }),
    { left: 0, top: 250, width: 800, height: 100, scale: 0.2, sourceWidth: 4000, sourceHeight: 500 },
  );
  assert.deepEqual(
    computeImageDisplayRect({ containerWidth: 800, containerHeight: 600, sourceWidth: 500, sourceHeight: 4000 }),
    { left: 362.5, top: 0, width: 75, height: 600, scale: 0.15, sourceWidth: 500, sourceHeight: 4000 },
  );
  assert.deepEqual(
    computeImageDisplayRect({ containerWidth: 1200, containerHeight: 400, sourceWidth: 1000, sourceHeight: 1000 }),
    { left: 400, top: 0, width: 400, height: 400, scale: 0.4, sourceWidth: 1000, sourceHeight: 1000 },
  );
});

test('DPR 1、1.25、1.5、2 不改变显示矩形与归一化坐标换算结果', () => {
  const args = {
    containerWidth: 800,
    containerHeight: 600,
    containerLeft: 20,
    containerTop: 10,
    sourceWidth: 1600,
    sourceHeight: 900,
  };
  const baseRect = computeImageDisplayRect(args);
  assert.deepEqual(baseRect, {
    left: 20,
    top: 85,
    width: 800,
    height: 450,
    scale: 0.5,
    sourceWidth: 1600,
    sourceHeight: 900,
  });
  const baseClient = { clientX: 220, clientY: 197.5 };
  assert.deepEqual(clientPointToNormalized(baseClient, baseRect), { u: 0.25, v: 0.25 });
  for (const dpr of [1, 1.25, 1.5, 2]) {
    const withDpr = computeImageDisplayRect({ ...args, dpr });
    assert.deepEqual(withDpr, baseRect, `DPR=${dpr} 时显示矩形应与 DPR 无关`);
    assert.equal('dpr' in withDpr, false);
    const scaledRect = {
      left: baseRect.left * dpr,
      top: baseRect.top * dpr,
      width: baseRect.width * dpr,
      height: baseRect.height * dpr,
    };
    const scaledClient = { clientX: baseClient.clientX * dpr, clientY: baseClient.clientY * dpr };
    const normalized = clientPointToNormalized(scaledClient, scaledRect);
    assertClose(normalized.u, 0.25, 1e-9, `DPR=${dpr} 的 u 不应改变`);
    assertClose(normalized.v, 0.25, 1e-9, `DPR=${dpr} 的 v 不应改变`);
    const back = normalizedToClientPoint(normalized, scaledRect);
    assertClose(back.clientX, scaledClient.clientX, 1e-9, `DPR=${dpr} 的 clientX 往返误差应极小`);
    assertClose(back.clientY, scaledClient.clientY, 1e-9, `DPR=${dpr} 的 clientY 往返误差应极小`);
  }
});

test('computeImageDisplayRect 拒绝非法容器尺寸、源尺寸与偏移', () => {
  assert.throws(() => computeImageDisplayRect({
    containerWidth: 0, containerHeight: 600, sourceWidth: 10, sourceHeight: 10,
  }), RangeError);
  assert.throws(() => computeImageDisplayRect({
    containerWidth: 800, containerHeight: -1, sourceWidth: 10, sourceHeight: 10,
  }), RangeError);
  assert.throws(() => computeImageDisplayRect({
    containerWidth: 800, containerHeight: 600, sourceWidth: NaN, sourceHeight: 10,
  }), RangeError);
  assert.throws(() => computeImageDisplayRect({
    containerWidth: 800, containerHeight: 600, sourceWidth: 10, sourceHeight: Infinity,
  }), RangeError);
  assert.throws(() => computeImageDisplayRect({
    containerWidth: 800, containerHeight: 600, containerLeft: '0', sourceWidth: 10, sourceHeight: 10,
  }), RangeError);
  assert.throws(() => computeImageDisplayRect({
    containerWidth: 800, containerHeight: 600, containerTop: NaN, sourceWidth: 10, sourceHeight: 10,
  }), RangeError);
  assert.throws(() => computeImageDisplayRect(), RangeError);
});

test('clientPointToNormalized 将显示矩形内客户端坐标换算为归一化坐标并冻结结果', () => {
  const displayRect = { left: 50, top: 105, width: 800, height: 450 };
  assert.deepEqual(clientPointToNormalized({ clientX: 450, clientY: 330 }, displayRect), { u: 0.5, v: 0.5 });
  const topLeft = clientPointToNormalized({ clientX: 50, clientY: 105 }, displayRect);
  assert.deepEqual(topLeft, { u: 0, v: 0 });
  assert.ok(Object.isFrozen(topLeft));
  assert.deepEqual(clientPointToNormalized({ clientX: 850, clientY: 555 }, displayRect), { u: 1, v: 1 });
  assert.deepEqual(clientPointToNormalized({ clientX: 250, clientY: 217.5 }, displayRect), { u: 0.25, v: 0.25 });
  assert.deepEqual(clientPointToNormalized({ clientX: 650, clientY: 330 }, displayRect), { u: 0.75, v: 0.5 });
});

test('clientPointToNormalized 将显示区外的客户端坐标夹取到 [0, 1]', () => {
  const displayRect = { left: 100, top: 75, width: 800, height: 450 };
  assert.deepEqual(clientPointToNormalized({ clientX: 0, clientY: 300 }, displayRect), { u: 0, v: 0.5 });
  assert.deepEqual(clientPointToNormalized({ clientX: 500, clientY: 0 }, displayRect), { u: 0.5, v: 0 });
  assert.deepEqual(clientPointToNormalized({ clientX: 500, clientY: 1000 }, displayRect), { u: 0.5, v: 1 });
  assert.deepEqual(clientPointToNormalized({ clientX: 10000, clientY: 300 }, displayRect), { u: 1, v: 0.5 });
  assert.deepEqual(clientPointToNormalized({ clientX: -500, clientY: -500 }, displayRect), { u: 0, v: 0 });
  assert.deepEqual(clientPointToNormalized({ clientX: 10000, clientY: 10000 }, displayRect), { u: 1, v: 1 });
});

test('normalizedToClientPoint 将归一化坐标还原为客户端坐标且往返误差极小', () => {
  const displayRect = { left: 50, top: 105, width: 800, height: 450 };
  const origin = normalizedToClientPoint({ u: 0, v: 0 }, displayRect);
  assert.deepEqual(origin, { clientX: 50, clientY: 105 });
  assert.ok(Object.isFrozen(origin));
  assert.deepEqual(normalizedToClientPoint({ u: 1, v: 1 }, displayRect), { clientX: 850, clientY: 555 });
  assert.deepEqual(normalizedToClientPoint({ u: 0.125, v: 0.25 }, displayRect), { clientX: 150, clientY: 217.5 });
  for (const normalized of [{ u: 0.37, v: 0.62 }, { u: 0.123456, v: 0.987654 }, { u: 0.5, v: 0.5 }]) {
    const client = normalizedToClientPoint(normalized, displayRect);
    const roundTrip = clientPointToNormalized(client, displayRect);
    assertClose(roundTrip.u, normalized.u, 1e-12);
    assertClose(roundTrip.v, normalized.v, 1e-12);
  }
});

test('clientPointToNormalized 与 normalizedToClientPoint 拒绝非法坐标与显示矩形', () => {
  const rect = { left: 0, top: 0, width: 10, height: 10 };
  assert.throws(() => clientPointToNormalized(null, rect), RangeError);
  assert.throws(() => clientPointToNormalized({ clientX: NaN, clientY: 0 }, rect), RangeError);
  assert.throws(() => clientPointToNormalized({ clientX: '1', clientY: 0 }, rect), RangeError);
  assert.throws(() => clientPointToNormalized({ clientX: 1, clientY: 2 }), RangeError);
  assert.throws(() => clientPointToNormalized({ clientX: 1, clientY: 2 }, { left: 0, top: 0, width: 0, height: 10 }), RangeError);
  assert.throws(() => clientPointToNormalized({ clientX: 1, clientY: 2 }, { left: NaN, top: 0, width: 10, height: 10 }), RangeError);
  assert.throws(() => normalizedToClientPoint({ u: -0.01, v: 0 }, rect), RangeError);
  assert.throws(() => normalizedToClientPoint({ u: 0, v: 1.01 }, rect), RangeError);
  assert.throws(() => normalizedToClientPoint({ u: NaN, v: 0 }, rect), RangeError);
  assert.throws(() => normalizedToClientPoint(undefined, rect), RangeError);
  assert.throws(() => normalizedToClientPoint({ u: 0.5, v: 0.5 }), RangeError);
  assert.throws(() => normalizedToClientPoint({ u: 0.5, v: 0.5 }, { left: 0, top: 0, width: 10, height: 0 }), RangeError);
});

test('featherRadiusFor 默认将短边 12% 四舍五入后夹取到 [12, 48]', () => {
  const cases = [
    [1, 12], [25, 12], [99, 12], [100, 12], [104, 12],
    [105, 13], [112.5, 14], [137.5, 17], [150, 18],
    [200, 24], [250, 30], [300, 36],
    [395, 47], [396, 48], [400, 48], [500, 48], [1000, 48],
  ];
  for (const [shortSide, expected] of cases) {
    assert.equal(featherRadiusFor(shortSide), expected, `shortSide=${shortSide}`);
  }
  assert.equal(featherRadiusFor(100), 12);
  assert.equal(featherRadiusFor(500), 48);
  assert.equal(featherRadiusFor(200), 24);
});

test('featherRadiusFor 支持自定义缩放与上下界并拒绝非法 shortSide', () => {
  assert.equal(featherRadiusFor(500, { featherMax: 64 }), 60);
  assert.equal(featherRadiusFor(50, { featherMin: 4 }), 6);
  assert.equal(featherRadiusFor(1000, { featherScale: 0.2 }), 48);
  assert.equal(featherRadiusFor(200, { featherMax: 20 }), 20);
  assert.equal(featherRadiusFor(200, { featherMin: 30 }), 30);
  for (const shortSide of [0, -5, NaN, Infinity, '100']) {
    assert.throws(() => featherRadiusFor(shortSide), RangeError);
  }
  assert.throws(() => featherRadiusFor(100, { featherScale: 0 }), RangeError);
  assert.throws(() => featherRadiusFor(100, { featherMin: 50, featherMax: 40 }), RangeError);
});

test('pointWindowRect 以点为中心生成短边 45% 对齐 8px 的 272×272 窗口', () => {
  const win = pointWindowRect({ x: 400, y: 300 }, 800, 600);
  assert.deepEqual(win, { x0: 264, y0: 160, x1: 536, y1: 432 });
  assert.ok(Object.isFrozen(win));
  assert.equal(win.x1 - win.x0, 272);
  assert.equal(win.y1 - win.y0, 272);
  assert.ok(win.x0 <= 400 && 400 < win.x1);
  assert.ok(win.y0 <= 300 && 300 < win.y1);
});

test('pointWindowRect 在中心、四条贴边与四个角落均保持窗口在界内并覆盖点选像素', () => {
  const cases = [
    [{ x: 400, y: 300 }, { x0: 264, y0: 160, x1: 536, y1: 432 }],
    [{ x: 0, y: 300 }, { x0: 0, y0: 160, x1: 272, y1: 432 }],
    [{ x: 799, y: 300 }, { x0: 528, y0: 160, x1: 800, y1: 432 }],
    [{ x: 400, y: 0 }, { x0: 264, y0: 0, x1: 536, y1: 272 }],
    [{ x: 400, y: 599 }, { x0: 264, y0: 328, x1: 536, y1: 600 }],
    [{ x: 0, y: 0 }, { x0: 0, y0: 0, x1: 272, y1: 272 }],
    [{ x: 799, y: 0 }, { x0: 528, y0: 0, x1: 800, y1: 272 }],
    [{ x: 0, y: 599 }, { x0: 0, y0: 328, x1: 272, y1: 600 }],
    [{ x: 799, y: 599 }, { x0: 528, y0: 328, x1: 800, y1: 600 }],
  ];
  for (const [point, expected] of cases) {
    const win = pointWindowRect(point, 800, 600);
    assert.deepEqual(win, expected, `点 (${point.x}, ${point.y})`);
    assert.equal(win.x0 % 8, 0);
    assert.equal(win.y0 % 8, 0);
    assert.equal(win.x1 % 8, 0);
    assert.equal(win.y1 % 8, 0);
    assert.ok(win.x0 >= 0 && win.y0 >= 0 && win.x1 <= 800 && win.y1 <= 600);
    assert.ok(win.x0 <= point.x && point.x < win.x1, 'x1 为开区间，点选 x 应落在窗口内');
    assert.ok(win.y0 <= point.y && point.y < win.y1, 'y1 为开区间，点选 y 应落在窗口内');
  }
});

test('pointWindowRect 按短边 45% 四舍五入（.5 向上）到 8px 网格计算窗口边长', () => {
  const cases = [
    [800, 600, 272],
    [200, 100, 48],
    [100, 200, 48],
    [160, 80, 40],
    [80, 80, 40],
    [60, 60, 24],
    [240, 240, 112],
    [200, 200, 88],
  ];
  for (const [width, height, expectedSide] of cases) {
    const point = { x: Math.floor(width / 2), y: Math.floor(height / 2) };
    const win = pointWindowRect(point, width, height);
    assert.equal(win.x1 - win.x0, expectedSide, `${width}×${height} 的窗口宽`);
    assert.equal(win.y1 - win.y0, expectedSide, `${width}×${height} 的窗口高`);
    assert.equal(win.x1 - win.x0, win.y1 - win.y0);
    assert.equal(win.x0 % 8, 0);
    assert.equal(win.y0 % 8, 0);
    assert.ok(win.x0 >= 0 && win.y0 >= 0 && win.x1 <= width && win.y1 <= height);
    assert.ok(win.x0 <= point.x && point.x < win.x1);
    assert.ok(win.y0 <= point.y && point.y < win.y1);
  }
  assert.deepEqual(pointWindowRect({ x: 100, y: 50 }, 200, 100), { x0: 72, y0: 24, x1: 120, y1: 72 });
  assert.deepEqual(pointWindowRect({ x: 50, y: 100 }, 100, 200), { x0: 24, y0: 72, x1: 72, y1: 120 });
  assert.deepEqual(pointWindowRect({ x: 80, y: 40 }, 160, 80), { x0: 56, y0: 16, x1: 96, y1: 56 });
  assert.deepEqual(pointWindowRect({ x: 40, y: 40 }, 80, 80), { x0: 16, y0: 16, x1: 56, y1: 56 });
  assert.deepEqual(pointWindowRect({ x: 30, y: 30 }, 60, 60), { x0: 16, y0: 16, x1: 40, y1: 40 });
  assert.deepEqual(pointWindowRect({ x: 120, y: 120 }, 240, 240), { x0: 64, y0: 64, x1: 176, y1: 176 });
  assert.deepEqual(pointWindowRect({ x: 100, y: 100 }, 200, 200), { x0: 56, y0: 56, x1: 144, y1: 144 });
});

test('pointWindowRect 支持自定义 alignStep 并在对齐后保持窗口在界内', () => {
  const win = pointWindowRect({ x: 100, y: 50 }, 200, 100, { alignStep: 16 });
  assert.deepEqual(win, { x0: 64, y0: 16, x1: 112, y1: 64 });
  for (const value of [win.x0, win.y0, win.x1, win.y1]) assert.equal(value % 16, 0);
  assert.ok(win.x0 <= 100 && 100 < win.x1);
  assert.ok(win.y0 <= 50 && 50 < win.y1);
});

test('pointWindowRect 对短边小于 8px 的极小图退化为短边全幅且不越界', () => {
  const cases = [
    [{ x: 3, y: 4 }, 5, 5, { x0: 0, y0: 0, x1: 5, y1: 5 }],
    [{ x: 3, y: 4 }, 6, 10, { x0: 0, y0: 0, x1: 6, y1: 6 }],
    [{ x: 3, y: 4 }, 10, 6, { x0: 0, y0: 0, x1: 6, y1: 6 }],
    [{ x: 3, y: 4 }, 7, 7, { x0: 0, y0: 0, x1: 7, y1: 7 }],
  ];
  for (const [point, width, height, expected] of cases) {
    const win = pointWindowRect(point, width, height);
    assert.deepEqual(win, expected, `${width}×${height}`);
    assert.ok(win.x0 >= 0 && win.y0 >= 0 && win.x1 <= width && win.y1 <= height);
    assert.ok(win.x0 <= point.x && point.x < win.x1);
    assert.ok(win.y0 <= point.y && point.y < win.y1);
  }
  const boundary = pointWindowRect({ x: 4, y: 4 }, 8, 8);
  assert.deepEqual(boundary, { x0: 0, y0: 0, x1: 8, y1: 8 });
  assert.equal(boundary.x1 - boundary.x0, 8);
});

test('pointWindowRect 截断小数坐标并将越界点夹到有效像素范围', () => {
  assert.deepEqual(pointWindowRect({ x: 400.9, y: 300.9 }, 800, 600), { x0: 264, y0: 160, x1: 536, y1: 432 });
  assert.deepEqual(pointWindowRect({ x: -10, y: 99999 }, 800, 600), { x0: 0, y0: 328, x1: 272, y1: 600 });
  assert.ok(Object.isFrozen(pointWindowRect({ x: 400.9, y: 300.9 }, 800, 600)));
});

test('pointWindowRect 拒绝非法点、非法图像尺寸与非法对齐步长', () => {
  assert.throws(() => pointWindowRect(null, 800, 600), TypeError);
  assert.throws(() => pointWindowRect({ x: NaN, y: 0 }, 800, 600), TypeError);
  assert.throws(() => pointWindowRect({ x: 0, y: Infinity }, 800, 600), TypeError);
  assert.throws(() => pointWindowRect('point', 800, 600), TypeError);
  assert.throws(() => pointWindowRect({ x: 0, y: 0 }, 0, 600), (err) => err.code === 'INVALID_IMAGE_SIZE');
  assert.throws(() => pointWindowRect({ x: 0, y: 0 }, 800, 600.5), (err) => err.code === 'INVALID_IMAGE_SIZE');
  assert.throws(() => pointWindowRect({ x: 0, y: 0 }, 800, 600, { alignStep: 0 }), RangeError);
  assert.throws(() => pointWindowRect({ x: 0, y: 0 }, 800, 600, { pointWindowFraction: 1.2 }), RangeError);
});

test('expandSelectionBBox 按 0.40 比例外扩上下文并执行半入取整与 8px 对齐', () => {
  const expanded = expandSelectionBBox({ x0: 100, y0: 100, x1: 200, y1: 180 }, 800, 600);
  assert.deepEqual(expanded, { x0: 56, y0: 64, x1: 240, y1: 216 });
  assert.ok(Object.isFrozen(expanded));
  assert.equal(expanded.x1 - expanded.x0, 184);
  assert.equal(expanded.y1 - expanded.y0, 152);
  // 宽 11.25 的 0.40 倍为 4.5，roundHalfUp 取 5；11.2 的 0.40 倍为 4.48，取 4。
  assert.deepEqual(expandSelectionBBox({ x0: 100, y0: 100, x1: 111.25, y1: 120 }, 800, 600), { x0: 88, y0: 88, x1: 120, y1: 128 });
  assert.deepEqual(expandSelectionBBox({ x0: 100, y0: 100, x1: 111.2, y1: 120 }, 800, 600), { x0: 96, y0: 88, x1: 120, y1: 128 });
});

test('expandSelectionBBox 在四条贴边与四个角落夹取到图像边界且不产生负坐标', () => {
  const cases = [
    [{ x0: 4, y0: 2, x1: 60, y1: 50 }, { x0: 0, y0: 0, x1: 88, y1: 72 }],
    [{ x0: 740, y0: 540, x1: 796, y1: 598 }, { x0: 712, y0: 512, x1: 800, y1: 600 }],
    [{ x0: 0, y0: 0, x1: 800, y1: 600 }, { x0: 0, y0: 0, x1: 800, y1: 600 }],
    [{ x0: 2, y0: 100, x1: 100, y1: 180 }, { x0: 0, y0: 64, x1: 144, y1: 216 }],
    [{ x0: 100, y0: 0, x1: 200, y1: 50 }, { x0: 56, y0: 0, x1: 240, y1: 72 }],
    [{ x0: 100, y0: 550, x1: 200, y1: 600 }, { x0: 56, y0: 528, x1: 240, y1: 600 }],
    [{ x0: 750, y0: 100, x1: 800, y1: 180 }, { x0: 728, y0: 64, x1: 800, y1: 216 }],
    [{ x0: 740, y0: 2, x1: 796, y1: 50 }, { x0: 712, y0: 0, x1: 800, y1: 72 }],
    [{ x0: 4, y0: 540, x1: 60, y1: 598 }, { x0: 0, y0: 512, x1: 88, y1: 600 }],
  ];
  for (const [bbox, expected] of cases) {
    const actual = expandSelectionBBox(bbox, 800, 600);
    assert.deepEqual(actual, expected);
    assert.ok(actual.x0 >= 0 && actual.y0 >= 0 && actual.x1 <= 800 && actual.y1 <= 600);
    assert.ok(actual.x1 > actual.x0 && actual.y1 > actual.y0);
    assert.ok(actual.x0 <= bbox.x0 && actual.y0 <= bbox.y0 && actual.x1 >= bbox.x1 && actual.y1 >= bbox.y1);
    for (const value of [actual.x0, actual.y0, actual.x1, actual.y1]) assert.equal(value % 8, 0);
  }
});

test('expandSelectionBBox 支持自定义外扩比例、对齐步长与非 8px 倍数图像边界', () => {
  assert.deepEqual(
    expandSelectionBBox({ x0: 100, y0: 100, x1: 200, y1: 180 }, 800, 600, { contextExpandRatio: 0 }),
    { x0: 96, y0: 96, x1: 200, y1: 184 },
  );
  assert.deepEqual(
    expandSelectionBBox({ x0: 100, y0: 100, x1: 200, y1: 180 }, 800, 600, { alignStep: 16 }),
    { x0: 48, y0: 64, x1: 240, y1: 224 },
  );
  assert.deepEqual(
    expandSelectionBBox({ x0: 700, y0: 100, x1: 950, y1: 200 }, 1001, 600),
    { x0: 600, y0: 56, x1: 1001, y1: 240 },
  );
});

test('expandSelectionBBox 拒绝非法 bbox、空裁切框、非法图像尺寸与非法选项', () => {
  assert.throws(() => expandSelectionBBox(null, 800, 600), TypeError);
  assert.throws(() => expandSelectionBBox({ x0: 10, y0: 10, x1: 50 }, 800, 600), RangeError);
  assert.throws(() => expandSelectionBBox({ x0: 50, y0: 10, x1: 50, y1: 50 }, 800, 600), RangeError);
  assert.throws(() => expandSelectionBBox({ x0: 50, y0: 50, x1: 10, y1: 10 }, 800, 600), RangeError);
  assert.throws(() => expandSelectionBBox({ x0: 0, y0: 0, x1: Infinity, y1: 10 }, 800, 600), RangeError);
  assert.throws(() => expandSelectionBBox({ x0: 0, y0: 0, x1: 50, y1: 50 }, 0, 600), (err) => err.code === 'INVALID_IMAGE_SIZE');
  assert.throws(() => expandSelectionBBox({ x0: 0, y0: 0, x1: 50, y1: 50 }, 800, 600, { alignStep: 0 }), RangeError);
  assert.throws(() => expandSelectionBBox({ x0: 0, y0: 0, x1: 50, y1: 50 }, 800, 600, { contextExpandRatio: -0.1 }), RangeError);
  assert.throws(() => expandSelectionBBox({ x0: 900, y0: 900, x1: 1000, y1: 1000 }, 800, 600), RangeError);
});

test('computeWorkSize 将 1MP 目标下的方形图像对齐到 64px 并保持 1024×1024', () => {
  const cases = [
    [1024, 1024],
    [512, 512],
    [100, 100],
    [272, 272],
    [1000, 1000],
    [4096, 4096],
  ];
  for (const [width, height] of cases) {
    const work = computeWorkSize(width, height);
    assert.deepEqual(work, { width: 1024, height: 1024 }, `${width}×${height}`);
    assert.ok(Object.isFrozen(work));
  }
});

test('computeWorkSize 对 16:9、4:3、2:1 与竖图按公式对齐到 64px', () => {
  const cases = [
    [1920, 1080, { width: 1344, height: 768 }],
    [1280, 720, { width: 1344, height: 768 }],
    [800, 600, { width: 1152, height: 896 }],
    [800, 640, { width: 1152, height: 896 }],
    [2048, 1024, { width: 1472, height: 704 }],
    [720, 1280, { width: 768, height: 1344 }],
    [192, 152, { width: 1152, height: 896 }],
    [184, 152, { width: 1152, height: 960 }],
  ];
  for (const [width, height, expected] of cases) {
    const work = computeWorkSize(width, height);
    assert.deepEqual(work, expected, `${width}×${height}`);
    assert.equal(work.width % 64, 0);
    assert.equal(work.height % 64, 0);
  }
});

test('computeWorkSize 处理超窄、超宽与极大长宽比并保证最小边为 64px', () => {
  assert.deepEqual(computeWorkSize(25, 1024), { width: 128, height: 6528 });
  assert.deepEqual(computeWorkSize(32, 32768), { width: 64, height: 32768 });
  assert.deepEqual(computeWorkSize(1, 1048576), { width: 64, height: 1048576 });
  assert.deepEqual(computeWorkSize(16, 1048576), { width: 64, height: 262144 });
  assert.deepEqual(computeWorkSize(4096, 320, { megapixels: 0.3125 }), { width: 2048, height: 128 });
  assert.deepEqual(computeWorkSize(320, 4096, { megapixels: 0.3125 }), { width: 128, height: 2048 });
});

test('computeWorkSize 使用 roundHalfToEven 处理 .5 个 64px 块的边界', () => {
  // 1089×1024 缩放到 1MP 后宽约 16.5 块：half-even 取 16 块（1024），而非 half-up 的 17 块（1088）。
  assert.deepEqual(computeWorkSize(1089, 1024), { width: 1024, height: 1024 });
  assert.deepEqual(computeWorkSize(1024, 1089), { width: 1024, height: 1024 });
  // 1225×1024 缩放后宽约 17.5 块：half-even 取 18 块（1152）。
  assert.deepEqual(computeWorkSize(1225, 1024), { width: 1152, height: 960 });
  assert.deepEqual(computeWorkSize(1024, 1225), { width: 960, height: 1152 });
  // 576×4096 在 0.5625MP 下短边为 4.5 块：half-even 取 4 块（256）。
  assert.deepEqual(computeWorkSize(576, 4096, { megapixels: 0.5625 }), { width: 256, height: 2048 });
  // 4096×320 在 0.3125MP 下短边为 2.5 块：half-even 取 2 块（128）。
  assert.deepEqual(computeWorkSize(4096, 320, { megapixels: 0.3125 }), { width: 2048, height: 128 });
});

test('computeWorkSize 支持自定义 megapixels 与 resolutionSteps', () => {
  assert.deepEqual(computeWorkSize(1024, 1024, { megapixels: 0.25 }), { width: 512, height: 512 });
  assert.deepEqual(computeWorkSize(1024, 1024, { megapixels: 2 }), { width: 1472, height: 1472 });
  assert.deepEqual(computeWorkSize(2048, 2048, { megapixels: 4 }), { width: 2048, height: 2048 });
  assert.deepEqual(computeWorkSize(800, 600, { resolutionSteps: 32 }), { width: 1184, height: 896 });
  assert.deepEqual(computeWorkSize(800, 600, { megapixels: 0.5 }), { width: 832, height: 640 });
});

test('computeWorkSize 拒绝非法图像尺寸与非法流水线选项', () => {
  assert.throws(() => computeWorkSize(0, 100), (err) => err.code === 'INVALID_IMAGE_SIZE');
  assert.throws(() => computeWorkSize(100, 100.5), (err) => err.code === 'INVALID_IMAGE_SIZE');
  assert.throws(() => computeWorkSize(100), (err) => err.code === 'INVALID_IMAGE_SIZE');
  assert.throws(() => computeWorkSize(100, 100, { megapixels: 0 }), RangeError);
  assert.throws(() => computeWorkSize(100, 100, { resolutionSteps: 0 }), RangeError);
  assert.throws(() => computeWorkSize(100, 100, { resolutionSteps: 32.5 }), RangeError);
});

test('exceedsFullEditThreshold 仅在包围盒面积严格大于阈值时返回 true', () => {
  assert.equal(exceedsFullEditThreshold(600000, 1000000), false);
  assert.equal(exceedsFullEditThreshold(600001, 1000000), true);
  assert.equal(exceedsFullEditThreshold(599999, 1000000), false);
  assert.equal(exceedsFullEditThreshold(1000000, 1000000, 1), false);
  assert.equal(exceedsFullEditThreshold(1000001, 1000000, 1), true);
  assert.equal(exceedsFullEditThreshold(500, 1000, 0.5), false);
  assert.equal(exceedsFullEditThreshold(501, 1000, 0.5), true);
  assert.equal(exceedsFullEditThreshold(0, 1000, 0), false);
  assert.equal(exceedsFullEditThreshold(1, 1000, 0), true);
});

test('exceedsFullEditThreshold 拒绝负数与非法数值', () => {
  assert.throws(() => exceedsFullEditThreshold(-1, 1000), RangeError);
  assert.throws(() => exceedsFullEditThreshold(0, 0), RangeError);
  assert.throws(() => exceedsFullEditThreshold(0, -5), RangeError);
  assert.throws(() => exceedsFullEditThreshold(NaN, 1000), RangeError);
  assert.throws(() => exceedsFullEditThreshold(0, Infinity), RangeError);
  assert.throws(() => exceedsFullEditThreshold(0, 1000, NaN), RangeError);
  assert.throws(() => exceedsFullEditThreshold(0, 1000, Infinity), RangeError);
  assert.throws(() => exceedsFullEditThreshold('600', 1000), RangeError);
});

test('buildLocalGeometry 对矩形选区生成外扩裁切、羽化、工作尺寸与边界标记', () => {
  const geo = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 200, y1: 180 } }, 800, 600);
  assert.equal(geo.kind, 'rect');
  assert.deepEqual(geo.selection, {
    kind: 'rect',
    rect: { x0: 100, y0: 100, x1: 200, y1: 180 },
    bbox: { x0: 100, y0: 100, x1: 200, y1: 180 },
  });
  assert.deepEqual(geo.bbox, { x0: 100, y0: 100, x1: 200, y1: 180 });
  assert.deepEqual(geo.cropRect, { x0: 56, y0: 64, x1: 240, y1: 216 });
  assert.deepEqual(geo.cropSize, { width: 184, height: 152 });
  assert.equal(geo.shortSide, 80);
  assert.equal(geo.featherRadius, 12);
  assert.deepEqual(geo.workSize, { width: 1152, height: 960 });
  assert.equal(geo.point, null);
  assert.equal(geo.bboxArea, 8000);
  assert.equal(geo.imageArea, 480000);
  assert.equal(geo.bboxAreaRatio, 8000 / 480000);
  assert.equal(geo.autoFullEdit, false);
  assert.equal(geo.cropAligned8, true);
  assert.equal(geo.cropWithinBounds, true);
  assert.equal(geo.selectionInsideCrop, true);
  assert.deepEqual(geo.touchesImageEdges, { left: false, top: false, right: false, bottom: false });
  assert.ok(Object.isFrozen(geo));
  assert.ok(Object.isFrozen(geo.bbox));
  assert.ok(Object.isFrozen(geo.cropRect));
  assert.ok(Object.isFrozen(geo.cropSize));
  assert.ok(Object.isFrozen(geo.workSize));
  assert.ok(Object.isFrozen(geo.touchesImageEdges));
  assert.ok(Object.isFrozen(geo.selection.rect));
});

test('buildLocalGeometry 对点选生成点窗口作为 bbox 与 cropRect 并记录半径、羽化与工作尺寸', () => {
  const geo = buildLocalGeometry({ kind: 'point', point: { x: 400, y: 300 } }, 800, 600);
  assert.equal(geo.kind, 'point');
  assert.deepEqual(geo.selection, { kind: 'point', point: { x: 400, y: 300 } });
  assert.deepEqual(geo.bbox, { x0: 264, y0: 160, x1: 536, y1: 432 });
  assert.deepEqual(geo.cropRect, { x0: 264, y0: 160, x1: 536, y1: 432 });
  assert.deepEqual(geo.cropSize, { width: 272, height: 272 });
  assert.equal(geo.shortSide, 272);
  assert.equal(geo.featherRadius, 33);
  assert.deepEqual(geo.workSize, { width: 1024, height: 1024 });
  assert.deepEqual(geo.point, { radius: 136, windowSide: 272 });
  assert.equal(geo.bboxArea, 73984);
  assert.equal(geo.imageArea, 480000);
  assert.equal(geo.bboxAreaRatio, 73984 / 480000);
  assert.equal(geo.autoFullEdit, false);
  assert.equal(geo.cropAligned8, true);
  assert.equal(geo.cropWithinBounds, true);
  assert.equal(geo.selectionInsideCrop, true);
  assert.deepEqual(geo.touchesImageEdges, { left: false, top: false, right: false, bottom: false });
  assert.ok(Object.isFrozen(geo));
  assert.ok(Object.isFrozen(geo.point));
  assert.ok(Object.isFrozen(geo.selection.point));
  assert.ok(Object.isFrozen(geo.bbox));
  assert.ok(Object.isFrozen(geo.cropRect));
});

test('buildLocalGeometry 对贴边与角落的点选、矩形正确标记 touchesImageEdges', () => {
  const topLeftPoint = buildLocalGeometry({ kind: 'point', point: { x: 0, y: 0 } }, 800, 600);
  assert.deepEqual(topLeftPoint.bbox, { x0: 0, y0: 0, x1: 272, y1: 272 });
  assert.deepEqual(topLeftPoint.cropRect, { x0: 0, y0: 0, x1: 272, y1: 272 });
  assert.deepEqual(topLeftPoint.point, { radius: 136, windowSide: 272 });
  assert.equal(topLeftPoint.shortSide, 272);
  assert.equal(topLeftPoint.featherRadius, 33);
  assert.deepEqual(topLeftPoint.workSize, { width: 1024, height: 1024 });
  assert.equal(topLeftPoint.bboxArea, 73984);
  assert.equal(topLeftPoint.bboxAreaRatio, 73984 / 480000);
  assert.equal(topLeftPoint.autoFullEdit, false);
  assert.deepEqual(topLeftPoint.touchesImageEdges, { left: true, top: true, right: false, bottom: false });
  const bottomRightPoint = buildLocalGeometry({ kind: 'point', point: { x: 799, y: 599 } }, 800, 600);
  assert.deepEqual(bottomRightPoint.bbox, { x0: 528, y0: 328, x1: 800, y1: 600 });
  assert.deepEqual(bottomRightPoint.cropRect, { x0: 528, y0: 328, x1: 800, y1: 600 });
  assert.deepEqual(bottomRightPoint.point, { radius: 136, windowSide: 272 });
  assert.deepEqual(bottomRightPoint.touchesImageEdges, { left: false, top: false, right: true, bottom: true });
  assert.equal(bottomRightPoint.cropWithinBounds, true);
  assert.equal(bottomRightPoint.selectionInsideCrop, true);
  const edgeRect = buildLocalGeometry({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 100, y1: 80 } }, 800, 600);
  assert.deepEqual(edgeRect.bbox, { x0: 0, y0: 0, x1: 100, y1: 80 });
  assert.deepEqual(edgeRect.cropRect, { x0: 0, y0: 0, x1: 144, y1: 112 });
  assert.deepEqual(edgeRect.cropSize, { width: 144, height: 112 });
  assert.equal(edgeRect.point, null);
  assert.equal(edgeRect.shortSide, 80);
  assert.equal(edgeRect.featherRadius, 12);
  assert.deepEqual(edgeRect.workSize, { width: 1152, height: 896 });
  assert.equal(edgeRect.bboxArea, 8000);
  assert.equal(edgeRect.bboxAreaRatio, 8000 / 480000);
  assert.equal(edgeRect.autoFullEdit, false);
  assert.equal(edgeRect.cropAligned8, true);
  assert.equal(edgeRect.cropWithinBounds, true);
  assert.equal(edgeRect.selectionInsideCrop, true);
  assert.deepEqual(edgeRect.touchesImageEdges, { left: true, top: true, right: false, bottom: false });
});

test('buildLocalGeometry 对多边形使用闭合环与 max+1 包围盒计算裁切、羽化与工作尺寸', () => {
  const geo = buildLocalGeometry({
    kind: 'polygon',
    points: [[100, 100], [200, 100], [200, 180], [100, 180]],
  }, 800, 600);
  assert.equal(geo.kind, 'polygon');
  assert.deepEqual(geo.selection.points, [
    { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 180 }, { x: 100, y: 180 },
  ]);
  assert.deepEqual(geo.selection.ring, [
    { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 180 }, { x: 100, y: 180 }, { x: 100, y: 100 },
  ]);
  assert.deepEqual(geo.selection.bbox, { x0: 100, y0: 100, x1: 201, y1: 181 });
  assert.deepEqual(geo.bbox, { x0: 100, y0: 100, x1: 201, y1: 181 });
  assert.deepEqual(geo.cropRect, { x0: 56, y0: 64, x1: 248, y1: 216 });
  assert.deepEqual(geo.cropSize, { width: 192, height: 152 });
  assert.equal(geo.shortSide, 81);
  assert.equal(geo.featherRadius, 12);
  assert.deepEqual(geo.workSize, { width: 1152, height: 896 });
  assert.equal(geo.point, null);
  assert.equal(geo.bboxArea, 8181);
  assert.equal(geo.imageArea, 480000);
  assert.equal(geo.bboxAreaRatio, 8181 / 480000);
  assert.equal(geo.autoFullEdit, false);
  assert.equal(geo.cropAligned8, true);
  assert.equal(geo.cropWithinBounds, true);
  assert.equal(geo.selectionInsideCrop, true);
  assert.deepEqual(geo.touchesImageEdges, { left: false, top: false, right: false, bottom: false });
  assert.ok(Object.isFrozen(geo.selection.points));
  assert.ok(Object.isFrozen(geo.selection.ring));
  assert.ok(Object.isFrozen(geo.selection.points[0]));
  assert.ok(Object.isFrozen(geo.selection.bbox));
});

test('buildLocalGeometry 在选区超过 60% 时标记 autoFullEdit 而恰好 60% 不标记', () => {
  const big = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 900, y1: 900 } }, 1000, 1000);
  assert.deepEqual(big.cropRect, { x0: 0, y0: 0, x1: 1000, y1: 1000 });
  assert.deepEqual(big.cropSize, { width: 1000, height: 1000 });
  assert.equal(big.shortSide, 800);
  assert.equal(big.featherRadius, 48);
  assert.deepEqual(big.workSize, { width: 1024, height: 1024 });
  assert.equal(big.bboxArea, 640000);
  assert.equal(big.imageArea, 1000000);
  assert.equal(big.bboxAreaRatio, 0.64);
  assert.equal(big.autoFullEdit, true);
  assert.equal(big.cropAligned8, true);
  assert.equal(big.cropWithinBounds, true);
  assert.equal(big.selectionInsideCrop, true);
  assert.deepEqual(big.touchesImageEdges, { left: false, top: false, right: false, bottom: false });
  const exact60 = buildLocalGeometry({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 600, y1: 1000 } }, 1000, 1000);
  assert.deepEqual(exact60.cropRect, { x0: 0, y0: 0, x1: 840, y1: 1000 });
  assert.deepEqual(exact60.cropSize, { width: 840, height: 1000 });
  assert.equal(exact60.shortSide, 600);
  assert.equal(exact60.featherRadius, 48);
  assert.deepEqual(exact60.workSize, { width: 960, height: 1088 });
  assert.equal(exact60.bboxArea, 600000);
  assert.equal(exact60.bboxAreaRatio, 0.6);
  assert.equal(exact60.autoFullEdit, false);
  assert.equal(exact60.cropAligned8, true);
  assert.equal(exact60.cropWithinBounds, true);
  assert.equal(exact60.selectionInsideCrop, true);
  assert.deepEqual(exact60.touchesImageEdges, { left: true, top: true, right: false, bottom: true });
  const over60 = buildLocalGeometry({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 601, y1: 1000 } }, 1000, 1000);
  assert.deepEqual(over60.cropRect, { x0: 0, y0: 0, x1: 848, y1: 1000 });
  assert.deepEqual(over60.cropSize, { width: 848, height: 1000 });
  assert.equal(over60.shortSide, 601);
  assert.equal(over60.featherRadius, 48);
  assert.deepEqual(over60.workSize, { width: 960, height: 1088 });
  assert.equal(over60.bboxArea, 601000);
  assert.equal(over60.bboxAreaRatio, 0.601);
  assert.equal(over60.autoFullEdit, true);
  assert.equal(over60.cropAligned8, true);
  assert.equal(over60.cropWithinBounds, true);
  assert.equal(over60.selectionInsideCrop, true);
  assert.deepEqual(over60.touchesImageEdges, { left: true, top: true, right: false, bottom: true });
});

test('buildLocalGeometry 支持自定义 alignStep 与 fullEditBboxRatio', () => {
  const customStep = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 200, y1: 180 } }, 800, 600, { alignStep: 16 });
  assert.deepEqual(customStep.cropRect, { x0: 48, y0: 64, x1: 240, y1: 224 });
  assert.deepEqual(customStep.cropSize, { width: 192, height: 160 });
  assert.equal(customStep.shortSide, 80);
  assert.equal(customStep.featherRadius, 12);
  assert.deepEqual(customStep.workSize, { width: 1152, height: 960 });
  assert.equal(customStep.autoFullEdit, false);
  assert.equal(customStep.cropAligned8, true);
  assert.equal(customStep.cropWithinBounds, true);
  assert.equal(customStep.selectionInsideCrop, true);
  const customRatio = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 200, y1: 180 } }, 800, 600, { fullEditBboxRatio: 0.01 });
  assert.equal(customRatio.autoFullEdit, true);
  assert.equal(customRatio.bboxAreaRatio, 8000 / 480000);
  assert.deepEqual(customRatio.cropRect, { x0: 56, y0: 64, x1: 240, y1: 216 });
});

test('buildLocalGeometry 在图像尺寸非 8px 倍数时正确标记 cropAligned8=false 且裁切不越界', () => {
  const geo = buildLocalGeometry({ kind: 'rect', rect: { x0: 700, y0: 100, x1: 950, y1: 200 } }, 1001, 600);
  assert.deepEqual(geo.bbox, { x0: 700, y0: 100, x1: 950, y1: 200 });
  assert.deepEqual(geo.cropRect, { x0: 600, y0: 56, x1: 1001, y1: 240 });
  assert.deepEqual(geo.cropSize, { width: 401, height: 184 });
  assert.equal(geo.shortSide, 100);
  assert.equal(geo.featherRadius, 12);
  assert.deepEqual(geo.workSize, { width: 1536, height: 704 });
  assert.equal(geo.bboxArea, 25000);
  assert.equal(geo.imageArea, 600600);
  assert.equal(geo.bboxAreaRatio, 25000 / 600600);
  assert.equal(geo.autoFullEdit, false);
  assert.equal(geo.cropAligned8, false);
  assert.equal(geo.cropWithinBounds, true);
  assert.equal(geo.selectionInsideCrop, true);
  assert.deepEqual(geo.touchesImageEdges, { left: false, top: false, right: false, bottom: false });
});

test('buildLocalGeometry 对极小图点选生成不越界窗口并按短边记录羽化与 60% 边界', () => {
  const geo = buildLocalGeometry({ kind: 'point', point: { x: 3, y: 4 } }, 6, 10);
  assert.equal(geo.kind, 'point');
  assert.deepEqual(geo.selection, { kind: 'point', point: { x: 3, y: 4 } });
  assert.deepEqual(geo.bbox, { x0: 0, y0: 0, x1: 6, y1: 6 });
  assert.deepEqual(geo.cropRect, { x0: 0, y0: 0, x1: 6, y1: 6 });
  assert.deepEqual(geo.cropSize, { width: 6, height: 6 });
  assert.equal(geo.shortSide, 6);
  assert.equal(geo.featherRadius, 12);
  assert.deepEqual(geo.workSize, { width: 1024, height: 1024 });
  assert.deepEqual(geo.point, { radius: 3, windowSide: 6 });
  assert.equal(geo.bboxArea, 36);
  assert.equal(geo.imageArea, 60);
  assert.equal(geo.bboxAreaRatio, 0.6);
  assert.equal(geo.autoFullEdit, false);
  assert.equal(geo.cropAligned8, false);
  assert.equal(geo.cropWithinBounds, true);
  assert.equal(geo.selectionInsideCrop, true);
  assert.deepEqual(geo.touchesImageEdges, { left: true, top: true, right: true, bottom: false });
});

test('buildLocalGeometry 拒绝非法选区、非法图像尺寸与非法选项', () => {
  assert.throws(() => buildLocalGeometry({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 801, y1: 50 } }, 800, 600), (err) => err.code === 'OUT_OF_BOUNDS');
  assert.throws(() => buildLocalGeometry({ kind: 'rect', rect: { x0: 10, y0: 10, x1: 10, y1: 50 } }, 800, 600), (err) => err.code === 'EMPTY_SELECTION');
  assert.throws(() => buildLocalGeometry({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 7, y1: 50 } }, 800, 600), (err) => err.code === 'SELECTION_TOO_SMALL');
  assert.throws(() => buildLocalGeometry({ kind: 'circle', center: { x: 0, y: 0 } }, 800, 600), (err) => err.code === 'UNKNOWN_SELECTION_KIND');
  assert.throws(() => buildLocalGeometry({ kind: 'point', point: { x: 0, y: 0 } }, 0, 600), (err) => err.code === 'INVALID_IMAGE_SIZE');
  assert.throws(() => buildLocalGeometry({ kind: 'point', point: { x: 0, y: 0 } }, 800, 600, { alignStep: 0 }), RangeError);
  assert.throws(() => buildLocalGeometry({ kind: 'point', point: { x: 0, y: 0 } }, 800, 600, { megapixels: 0 }), RangeError);
});

test('buildLocalGeometryFromNormalized 对点选生成与像素版完全一致的几何', () => {
  const normalized = buildLocalGeometryFromNormalized({ kind: 'point', point: { u: 0.5, v: 0.5 } }, 800, 640);
  const pixel = buildLocalGeometry({ kind: 'point', point: { x: 400, y: 320 } }, 800, 640);
  assert.deepEqual(normalized, pixel);
  assert.deepEqual(normalized.selection.point, { x: 400, y: 320 });
  assert.deepEqual(normalized.bbox, { x0: 256, y0: 176, x1: 544, y1: 464 });
  assert.deepEqual(normalized.cropRect, { x0: 256, y0: 176, x1: 544, y1: 464 });
  assert.deepEqual(normalized.cropSize, { width: 288, height: 288 });
  assert.equal(normalized.shortSide, 288);
  assert.equal(normalized.featherRadius, 35);
  assert.deepEqual(normalized.workSize, { width: 1024, height: 1024 });
  assert.deepEqual(normalized.point, { radius: 144, windowSide: 288 });
  assert.equal(normalized.bboxArea, 82944);
  assert.equal(normalized.imageArea, 512000);
  assert.equal(normalized.bboxAreaRatio, 0.162);
  assert.equal(normalized.autoFullEdit, false);
  assert.equal(normalized.cropAligned8, true);
  assert.equal(normalized.cropWithinBounds, true);
  assert.equal(normalized.selectionInsideCrop, true);
  assert.deepEqual(normalized.touchesImageEdges, { left: false, top: false, right: false, bottom: false });
});

test('buildLocalGeometryFromNormalized 对矩形生成与像素版完全一致的几何', () => {
  const normalized = buildLocalGeometryFromNormalized({
    kind: 'rect',
    rect: { x0: 0.125, y0: 0.15625, x1: 0.25, y1: 0.28125 },
  }, 800, 640);
  const pixel = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 200, y1: 180 } }, 800, 640);
  assert.deepEqual(normalized, pixel);
  assert.deepEqual(normalized.selection.rect, { x0: 100, y0: 100, x1: 200, y1: 180 });
  assert.deepEqual(normalized.bbox, { x0: 100, y0: 100, x1: 200, y1: 180 });
  assert.deepEqual(normalized.cropRect, { x0: 56, y0: 64, x1: 240, y1: 216 });
  assert.deepEqual(normalized.cropSize, { width: 184, height: 152 });
  assert.equal(normalized.shortSide, 80);
  assert.equal(normalized.featherRadius, 12);
  assert.deepEqual(normalized.workSize, { width: 1152, height: 960 });
  assert.equal(normalized.point, null);
  assert.equal(normalized.bboxArea, 8000);
  assert.equal(normalized.imageArea, 512000);
  assert.equal(normalized.bboxAreaRatio, 0.015625);
  assert.equal(normalized.autoFullEdit, false);
  assert.equal(normalized.cropAligned8, true);
  assert.equal(normalized.cropWithinBounds, true);
  assert.equal(normalized.selectionInsideCrop, true);
  assert.deepEqual(normalized.touchesImageEdges, { left: false, top: false, right: false, bottom: false });
});

test('buildLocalGeometryFromNormalized 对多边形生成与像素版完全一致的几何并保留 max+1 包围盒', () => {
  const normalized = buildLocalGeometryFromNormalized({
    kind: 'polygon',
    points: [[0.125, 0.15625], [0.25, 0.15625], [0.25, 0.28125], [0.125, 0.28125]],
  }, 800, 640);
  const pixel = buildLocalGeometry({
    kind: 'polygon',
    points: [[100, 100], [200, 100], [200, 180], [100, 180]],
  }, 800, 640);
  assert.deepEqual(normalized, pixel);
  assert.equal(normalized.kind, 'polygon');
  assert.deepEqual(normalized.selection.bbox, { x0: 100, y0: 100, x1: 201, y1: 181 });
  assert.deepEqual(normalized.bbox, { x0: 100, y0: 100, x1: 201, y1: 181 });
  assert.deepEqual(normalized.cropRect, { x0: 56, y0: 64, x1: 248, y1: 216 });
  assert.deepEqual(normalized.cropSize, { width: 192, height: 152 });
  assert.equal(normalized.shortSide, 81);
  assert.equal(normalized.featherRadius, 12);
  assert.deepEqual(normalized.workSize, { width: 1152, height: 896 });
  assert.equal(normalized.point, null);
  assert.equal(normalized.bboxArea, 8181);
  assert.equal(normalized.imageArea, 512000);
  assert.equal(normalized.bboxAreaRatio, 8181 / 512000);
  assert.equal(normalized.autoFullEdit, false);
  assert.equal(normalized.cropAligned8, true);
  assert.equal(normalized.cropWithinBounds, true);
  assert.equal(normalized.selectionInsideCrop, true);
  assert.deepEqual(normalized.touchesImageEdges, { left: false, top: false, right: false, bottom: false });
});

test('buildLocalGeometryFromNormalized 将归一化 (1,1) 映射到最后像素并保持在界内', () => {
  const geo = buildLocalGeometryFromNormalized({ kind: 'point', point: { u: 1, v: 1 } }, 800, 640);
  assert.deepEqual(geo.selection, { kind: 'point', point: { x: 799, y: 639 } });
  assert.deepEqual(geo.bbox, { x0: 512, y0: 352, x1: 800, y1: 640 });
  assert.deepEqual(geo.cropRect, { x0: 512, y0: 352, x1: 800, y1: 640 });
  assert.deepEqual(geo.cropSize, { width: 288, height: 288 });
  assert.equal(geo.shortSide, 288);
  assert.equal(geo.featherRadius, 35);
  assert.deepEqual(geo.workSize, { width: 1024, height: 1024 });
  assert.deepEqual(geo.point, { radius: 144, windowSide: 288 });
  assert.equal(geo.bboxArea, 82944);
  assert.equal(geo.bboxAreaRatio, 0.162);
  assert.equal(geo.autoFullEdit, false);
  assert.equal(geo.cropAligned8, true);
  assert.equal(geo.cropWithinBounds, true);
  assert.equal(geo.selectionInsideCrop, true);
  assert.deepEqual(geo.touchesImageEdges, { left: false, top: false, right: true, bottom: true });
});

test('buildLocalGeometryFromNormalized 在取整边界上与像素版生成同一几何', () => {
  const normalizedPoint = buildLocalGeometryFromNormalized({ kind: 'point', point: { u: 0.501, v: 0.501 } }, 800, 600);
  const pixelPoint = buildLocalGeometry({ kind: 'point', point: { x: 400, y: 300 } }, 800, 600);
  assert.deepEqual(normalizedPoint, pixelPoint);
  const normalizedRect = buildLocalGeometryFromNormalized({
    kind: 'rect',
    rect: { x0: 0.501, y0: 0.501, x1: 0.75, y1: 0.75 },
  }, 800, 600);
  const pixelRect = buildLocalGeometry({ kind: 'rect', rect: { x0: 401, y0: 301, x1: 600, y1: 450 } }, 800, 600);
  assert.deepEqual(normalizedRect, pixelRect);
  assert.deepEqual(normalizedRect.selection.rect, { x0: 401, y0: 301, x1: 600, y1: 450 });
});

test('buildLocalGeometryFromNormalized 拒绝越界归一化点、过小/空矩形与非法尺寸', () => {
  assert.throws(
    () => buildLocalGeometryFromNormalized({ kind: 'point', point: { u: 1.5, v: 0.5 } }, 800, 640),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => buildLocalGeometryFromNormalized({ kind: 'rect', rect: { x0: 0.1, y0: 0.1, x1: 0.12, y1: 0.5 } }, 100, 100),
    (err) => err.code === 'SELECTION_TOO_SMALL',
  );
  assert.throws(
    () => buildLocalGeometryFromNormalized({ kind: 'rect', rect: { x0: 0.001, y0: 0, x1: 0.002, y1: 0.5 } }, 100, 100),
    (err) => err.code === 'EMPTY_SELECTION',
  );
  assert.throws(
    () => buildLocalGeometryFromNormalized({ kind: 'point', point: { u: 0.5, v: 0.5 } }, 0, 100),
    (err) => err.code === 'INVALID_IMAGE_SIZE',
  );
  assert.throws(
    () => buildLocalGeometryFromNormalized({ kind: 'point', point: { u: 0.5, v: 0.5 } }, 800, 640, { alignStep: 0 }),
    RangeError,
  );
});

test('resolveEditMode 按显式请求返回 local 或 full 及对应 reason', () => {
  const geo = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 200, y1: 180 } }, 800, 600);
  const local = resolveEditMode(geo, 'local');
  assert.deepEqual(local, {
    editMode: 'local',
    autoFallback: false,
    reason: 'requested_local',
    bboxAreaRatio: geo.bboxAreaRatio,
  });
  assert.ok(Object.isFrozen(local));
  assert.deepEqual(resolveEditMode(geo), local);
  assert.deepEqual(resolveEditMode(geo, undefined), local);
  const full = resolveEditMode(geo, 'full');
  assert.deepEqual(full, {
    editMode: 'full',
    autoFallback: false,
    reason: 'requested_full',
    bboxAreaRatio: geo.bboxAreaRatio,
  });
  assert.ok(Object.isFrozen(full));
  const big = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 900, y1: 900 } }, 1000, 1000);
  assert.deepEqual(resolveEditMode(big, 'full'), {
    editMode: 'full',
    autoFallback: false,
    reason: 'requested_full',
    bboxAreaRatio: 0.64,
  });
  assert.deepEqual(resolveEditMode(null, 'full'), {
    editMode: 'full',
    autoFallback: false,
    reason: 'requested_full',
    bboxAreaRatio: null,
  });
});

test('resolveEditMode 在局部选区包围盒超过 60% 时自动降级整图并给出原因', () => {
  const big = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 900, y1: 900 } }, 1000, 1000);
  assert.deepEqual(resolveEditMode(big, 'local'), {
    editMode: 'full',
    autoFallback: true,
    reason: 'bbox_area_exceeds_threshold',
    bboxAreaRatio: 0.64,
  });
  const exact60 = buildLocalGeometry({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 600, y1: 1000 } }, 1000, 1000);
  assert.deepEqual(resolveEditMode(exact60, 'local'), {
    editMode: 'local',
    autoFallback: false,
    reason: 'requested_local',
    bboxAreaRatio: 0.6,
  });
  assert.equal(resolveEditMode({ bboxAreaRatio: 0.5 }, 'local').editMode, 'local');
  assert.equal(resolveEditMode({ bboxAreaRatio: 0.6 }, 'local').editMode, 'local');
  assert.deepEqual(resolveEditMode({ bboxAreaRatio: 0.600001 }, 'local'), {
    editMode: 'full',
    autoFallback: true,
    reason: 'bbox_area_exceeds_threshold',
    bboxAreaRatio: 0.600001,
  });
  assert.deepEqual(resolveEditMode({ bboxArea: 600, imageArea: 1000 }, 'local'), {
    editMode: 'local',
    autoFallback: false,
    reason: 'requested_local',
    bboxAreaRatio: null,
  });
  assert.deepEqual(resolveEditMode({ bboxArea: 601, imageArea: 1000 }, 'local'), {
    editMode: 'full',
    autoFallback: true,
    reason: 'bbox_area_exceeds_threshold',
    bboxAreaRatio: null,
  });
  assert.deepEqual(resolveEditMode({}, 'local'), {
    editMode: 'local',
    autoFallback: false,
    reason: 'requested_local',
    bboxAreaRatio: null,
  });
});

test('resolveEditMode 支持自定义阈值并在 ratio 路径按严格大于判定', () => {
  assert.deepEqual(resolveEditMode({ bboxAreaRatio: 0.7 }, 'local', { fullEditBboxRatio: 0.8 }), {
    editMode: 'local',
    autoFallback: false,
    reason: 'requested_local',
    bboxAreaRatio: 0.7,
  });
  assert.deepEqual(resolveEditMode({ bboxAreaRatio: 0.154 }, 'local', { fullEditBboxRatio: 0.1 }), {
    editMode: 'full',
    autoFallback: true,
    reason: 'bbox_area_exceeds_threshold',
    bboxAreaRatio: 0.154,
  });
  const geo = buildLocalGeometry({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 200, y1: 180 } }, 800, 600);
  const fallback = resolveEditMode(geo, 'local', { fullEditBboxRatio: 0.01 });
  assert.equal(fallback.editMode, 'full');
  assert.equal(fallback.autoFallback, true);
  assert.equal(fallback.reason, 'bbox_area_exceeds_threshold');
  assert.equal(fallback.bboxAreaRatio, 8000 / 480000);
  assert.ok(Object.isFrozen(fallback));
});

test('resolveEditMode 对非法 editMode 抛出 SelectionError 且错误码为 INVALID_EDIT_MODE', () => {
  for (const mode of ['auto', null, 'FULL', '', 'LOCAL']) {
    assert.throws(() => resolveEditMode({}, mode), (err) => err.code === 'INVALID_EDIT_MODE');
  }
  assert.throws(() => resolveEditMode(null, 'auto'), (err) => err.code === 'INVALID_EDIT_MODE');
  try {
    resolveEditMode({}, 'auto');
    assert.fail('应当抛出 SelectionError');
  } catch (error) {
    assert.ok(error instanceof SelectionError);
    assert.equal(error.name, 'SelectionError');
    assert.equal(error.code, 'INVALID_EDIT_MODE');
    assert.deepEqual(error.details, { requestedMode: 'auto' });
  }
});

test('resolveEditMode 在局部模式下要求有效几何对象并校验面积与阈值', () => {
  assert.throws(() => resolveEditMode(null, 'local'), TypeError);
  assert.throws(() => resolveEditMode(undefined, 'local'), TypeError);
  assert.throws(() => resolveEditMode('x', 'local'), TypeError);
  assert.throws(() => resolveEditMode({ bboxArea: 1, imageArea: 10 }, 'local', { fullEditBboxRatio: NaN }), RangeError);
  assert.throws(() => resolveEditMode({ bboxArea: 1, imageArea: 10 }, 'local', { fullEditBboxRatio: 'x' }), RangeError);
  assert.throws(() => resolveEditMode({ bboxArea: -1, imageArea: 10 }, 'local'), RangeError);
  assert.throws(() => resolveEditMode({ bboxArea: 1, imageArea: 0 }, 'local'), RangeError);
  // 仅提供 bboxAreaRatio 的路径同样校验阈值，不允许非法阈值静默降级为 local。
  assert.throws(() => resolveEditMode({ bboxAreaRatio: 0.7 }, 'local', { fullEditBboxRatio: NaN }), RangeError);
  assert.throws(() => resolveEditMode({ bboxAreaRatio: 0.7 }, 'local', { fullEditBboxRatio: 'x' }), RangeError);
  assert.throws(() => resolveEditMode({ bboxAreaRatio: 0.7 }, 'local', { fullEditBboxRatio: Infinity }), RangeError);
  assert.deepEqual(resolveEditMode({ bboxAreaRatio: 0.6000000001 }, 'local'), {
    editMode: 'full',
    autoFallback: true,
    reason: 'bbox_area_exceeds_threshold',
    bboxAreaRatio: 0.6000000001,
  });
});
