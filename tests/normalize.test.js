// src/shared/normalize.js 的单元测试：闭合环、面积/包围盒、像素与归一化选区校验、像素化转换及错误码。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SELECTION_KINDS,
  MIN_SELECTION_SIDE,
  MIN_POLYGON_AREA,
  SELECTION_ERROR_CODES,
  SelectionError,
  assertImageSize,
  closePolygon,
  polygonArea,
  polygonBBox,
  normalizeSelection,
  normalizeNormalizedSelection,
  normalizedGeometryToPixelSelection,
} from '../src/shared/normalize.js';

const IMAGE = Object.freeze({ width: 800, height: 600 });
const SMALL_IMAGE = Object.freeze({ width: 100, height: 100 });

test('选区常量、最小尺寸与错误码表保持冻结且取值精确', () => {
  assert.ok(Object.isFrozen(SELECTION_KINDS));
  assert.deepEqual(SELECTION_KINDS, { POINT: 'point', RECT: 'rect', POLYGON: 'polygon' });
  assert.equal(MIN_SELECTION_SIDE, 8);
  assert.equal(MIN_POLYGON_AREA, 16);
  assert.ok(Object.isFrozen(SELECTION_ERROR_CODES));
  assert.deepEqual(SELECTION_ERROR_CODES, {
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
});

test('SelectionError 保存错误码、消息与可选 details 并继承 Error', () => {
  const error = new SelectionError(SELECTION_ERROR_CODES.OUT_OF_BOUNDS, '越界', { x: 1 });
  assert.ok(error instanceof Error);
  assert.ok(error instanceof SelectionError);
  assert.equal(error.name, 'SelectionError');
  assert.equal(error.code, 'OUT_OF_BOUNDS');
  assert.equal(error.message, '越界');
  assert.deepEqual(error.details, { x: 1 });
  const bare = new SelectionError(SELECTION_ERROR_CODES.INVALID_SELECTION, '无详情');
  assert.equal(bare.name, 'SelectionError');
  assert.equal(bare.code, 'INVALID_SELECTION');
  assert.equal(bare.message, '无详情');
  assert.equal('details' in bare, false);
});

test('assertImageSize 接受正整数尺寸并拒绝非法尺寸且错误码为 INVALID_IMAGE_SIZE', () => {
  assert.equal(assertImageSize(800, 600), undefined);
  assert.equal(assertImageSize(1, 1), undefined);
  const invalidSizes = [
    [0, 600],
    [800, 0],
    [-1, 600],
    [800, -1],
    [1.5, 600],
    [800, 600.5],
    [NaN, 600],
    [800, Infinity],
    ['800', 600],
    [undefined, 600],
  ];
  for (const [width, height] of invalidSizes) {
    assert.throws(() => assertImageSize(width, height), (err) => err.code === 'INVALID_IMAGE_SIZE');
  }
  try {
    assertImageSize(0, 600);
    assert.fail('应当抛出 SelectionError');
  } catch (error) {
    assert.ok(error instanceof SelectionError);
    assert.deepEqual(error.details, { width: 0, height: 600 });
  }
});

test('closePolygon 为开放或已闭合顶点环补齐首尾闭合且清理连续重复点', () => {
  const open = closePolygon([[10, 20], [30, 20], [30, 40]]);
  assert.deepEqual(open, [{ x: 10, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 40 }, { x: 10, y: 20 }]);
  const closedWithDuplicate = closePolygon([[10, 20], [30, 20], [30, 40], [30, 40], [10, 20]]);
  assert.deepEqual(closedWithDuplicate, open);
  const extraTail = closePolygon([[10, 20], [30, 20], [30, 40], [30, 40], [10, 20], [10, 20]]);
  assert.deepEqual(extraTail, open);
  assert.deepEqual(
    closePolygon([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }]),
    [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 0 }],
  );
});

test('closePolygon 拒绝非数组、空数组、非法顶点与不足 3 个不重复顶点', () => {
  assert.throws(() => closePolygon('not-array'), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => closePolygon({ points: [] }), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => closePolygon([]), (err) => err.code === 'EMPTY_SELECTION');
  assert.throws(() => closePolygon([[0, 0], [5], [10, 10]]), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => closePolygon([[0, 0], { x: 5 }, [10, 10]]), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => closePolygon([[0, 0], [NaN, 0], [10, 10]]), (err) => err.code === 'NON_FINITE_COORDINATE');
  assert.throws(
    () => closePolygon([[0, 0], [10, 10], [0, 0]]),
    (err) => err.code === 'POLYGON_TOO_FEW_POINTS' && err.details.count === 2,
  );
  assert.throws(
    () => closePolygon([[5, 5], [5, 5], [5, 5]]),
    (err) => err.code === 'POLYGON_TOO_FEW_POINTS' && err.details.count === 1,
  );
});

test('polygonArea 计算开放、闭合、顺逆时针与小数顶点的多边形面积', () => {
  const square = [[0, 0], [10, 0], [10, 5], [0, 5]];
  assert.equal(polygonArea(square), 50);
  assert.equal(polygonArea([...square, [0, 0]]), 50);
  assert.equal(polygonArea([[10, 10], [20, 10], [15, 20]]), 50);
  assert.equal(polygonArea([[0, 0], [3, 0], [3, 4]]), 6);
  assert.equal(polygonArea([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }]), 50);
  assert.equal(polygonArea([[0, 0], [1.5, 0], [1.5, 2]]), 1.5);
  assert.equal(polygonArea([[0, 0], [0, 5], [10, 5], [10, 0]]), 50);
  assert.equal(polygonArea([]), 0);
  assert.equal(polygonArea(null), 0);
  assert.throws(() => polygonArea([[0, 0], [Infinity, 0], [1, 1]]), (err) => err.code === 'NON_FINITE_COORDINATE');
});

test('polygonBBox 返回顶点最小坐标与 max+1 开区间右下边界', () => {
  assert.deepEqual(polygonBBox([[10.5, 20], [30, 20.25], [15, 40]]), { x0: 10.5, y0: 20, x1: 31, y1: 41 });
  assert.deepEqual(polygonBBox([[5, 5]]), { x0: 5, y0: 5, x1: 6, y1: 6 });
  assert.deepEqual(polygonBBox([[0, 0], [7, 0], [7, 7], [0, 7]]), { x0: 0, y0: 0, x1: 8, y1: 8 });
  assert.deepEqual(polygonBBox([{ x: 10, y: 20 }, { x: 30, y: 40 }]), { x0: 10, y0: 20, x1: 31, y1: 41 });
});

test('polygonBBox 拒绝非数组、空数组与非有限坐标', () => {
  assert.throws(() => polygonBBox('points'), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => polygonBBox([]), (err) => err.code === 'EMPTY_SELECTION');
  assert.throws(() => polygonBBox([[0, 0], [Infinity, 0]]), (err) => err.code === 'NON_FINITE_COORDINATE');
  assert.throws(() => polygonBBox([[0, 0], [5]]), (err) => err.code === 'INVALID_SELECTION');
});

test('normalizeSelection 点选将坐标四舍五入到整数并接受对象与数组形式', () => {
  const rounded = normalizeSelection({ kind: 'point', point: { x: 10.4, y: 10.5 } }, IMAGE);
  assert.deepEqual(rounded, { kind: 'point', point: { x: 10, y: 11 } });
  assert.ok(Object.isFrozen(rounded));
  assert.ok(Object.isFrozen(rounded.point));
  assert.deepEqual(
    normalizeSelection({ kind: 'point', point: [2.5, 3.5] }, IMAGE),
    { kind: 'point', point: { x: 3, y: 4 } },
  );
  assert.deepEqual(
    normalizeSelection({ kind: 'point', point: [799, 599] }, IMAGE),
    { kind: 'point', point: { x: 799, y: 599 } },
  );
  assert.deepEqual(
    normalizeSelection({ kind: 'point', point: { x: 99, y: 99 } }, SMALL_IMAGE),
    { kind: 'point', point: { x: 99, y: 99 } },
  );
  assert.deepEqual(
    normalizeSelection({ kind: 'point', point: [0, 0] }, SMALL_IMAGE),
    { kind: 'point', point: { x: 0, y: 0 } },
  );
});

test('normalizeSelection 点选在取整前校验越界并拒绝非法坐标', () => {
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: { x: 99.5, y: 0 } }, SMALL_IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: { x: -0.1, y: 0 } }, SMALL_IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: { x: 0, y: -0.1 } }, SMALL_IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: [800, 0] }, IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: [0, 600] }, IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(() => normalizeSelection({ kind: 'point' }, IMAGE), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: { x: NaN, y: 0 } }, IMAGE),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: { x: '5', y: 0 } }, IMAGE),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: [1, 2, 3] }, IMAGE),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: [Infinity, 2] }, IMAGE),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
});

test('normalizeSelection 矩形自动交换 x0/x1 与 y0/y1 顺序并支持对象和数组', () => {
  const fromObject = normalizeSelection({ kind: 'rect', rect: { x0: 200, y0: 180, x1: 100, y1: 100 } }, IMAGE);
  assert.deepEqual(fromObject, {
    kind: 'rect',
    rect: { x0: 100, y0: 100, x1: 200, y1: 180 },
    bbox: { x0: 100, y0: 100, x1: 200, y1: 180 },
  });
  assert.ok(Object.isFrozen(fromObject));
  assert.ok(Object.isFrozen(fromObject.rect));
  assert.ok(Object.isFrozen(fromObject.bbox));
  const fromArray = normalizeSelection({ kind: 'rect', rect: [200, 180, 100, 100] }, IMAGE);
  assert.deepEqual(fromArray, fromObject);
  assert.equal(fromArray.rect, fromArray.bbox);
});

test('normalizeSelection 矩形按 roundHalfUp 取整并在空矩形或短边不足 8px 时报错', () => {
  assert.deepEqual(
    normalizeSelection({ kind: 'rect', rect: { x0: 10.5, y0: 20.49, x1: 100.5, y1: 80.5 } }, IMAGE),
    {
      kind: 'rect',
      rect: { x0: 11, y0: 20, x1: 101, y1: 81 },
      bbox: { x0: 11, y0: 20, x1: 101, y1: 81 },
    },
  );
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 10, y0: 10, x1: 10, y1: 50 } }, IMAGE),
    (err) => err.code === 'EMPTY_SELECTION',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 10.1, y0: 10, x1: 10.2, y1: 50 } }, IMAGE),
    (err) => err.code === 'EMPTY_SELECTION',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 7, y1: 50 } }, IMAGE),
    (err) => err.code === 'SELECTION_TOO_SMALL' && err.details.width === 7 && err.details.height === 50 && err.details.minSide === 8,
  );
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 50, y1: 7 } }, IMAGE),
    (err) => err.code === 'SELECTION_TOO_SMALL' && err.details.width === 50 && err.details.height === 7 && err.details.minSide === 8,
  );
  assert.deepEqual(
    normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 8, y1: 8 } }, IMAGE),
    { kind: 'rect', rect: { x0: 0, y0: 0, x1: 8, y1: 8 }, bbox: { x0: 0, y0: 0, x1: 8, y1: 8 } },
  );
});

test('normalizeSelection 矩形拒绝越界、非有限坐标与非法 rect 形状', () => {
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 801, y1: 50 } }, IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 800.4, y1: 50 } }, IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 100, y0: 50, x1: -5, y1: 0 } }, IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: Infinity, y1: 10 } }, IMAGE),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: [1, 2, 3] }, IMAGE),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(() => normalizeSelection({ kind: 'rect' }, IMAGE), (err) => err.code === 'INVALID_SELECTION');
  assert.deepEqual(
    normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 800, y1: 600 } }, IMAGE),
    { kind: 'rect', rect: { x0: 0, y0: 0, x1: 800, y1: 600 }, bbox: { x0: 0, y0: 0, x1: 800, y1: 600 } },
  );
});

test('normalizeSelection 矩形支持自定义 minSide 阈值并保持冻结结构', () => {
  assert.throws(
    () => normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 8, y1: 8 } }, IMAGE, { minSide: 16 }),
    (err) => err.code === 'SELECTION_TOO_SMALL' && err.details.minSide === 16,
  );
  const accepted = normalizeSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 16, y1: 16 } }, IMAGE, { minSide: 16 });
  assert.deepEqual(accepted, {
    kind: 'rect',
    rect: { x0: 0, y0: 0, x1: 16, y1: 16 },
    bbox: { x0: 0, y0: 0, x1: 16, y1: 16 },
  });
  assert.ok(Object.isFrozen(accepted.rect));
});

test('normalizeSelection 多边形去重闭合环并生成 max+1 包围盒与冻结结构', () => {
  const polygon = normalizeSelection({
    kind: 'polygon',
    points: [[10, 10], [100, 10], [100, 60], [10, 60]],
  }, IMAGE);
  assert.equal(polygon.kind, 'polygon');
  assert.deepEqual(polygon.points, [
    { x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 60 }, { x: 10, y: 60 },
  ]);
  assert.deepEqual(polygon.ring, [
    { x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 60 }, { x: 10, y: 60 }, { x: 10, y: 10 },
  ]);
  assert.deepEqual(polygon.bbox, { x0: 10, y0: 10, x1: 101, y1: 61 });
  assert.equal(polygon.ring[4], polygon.points[0]);
  assert.ok(Object.isFrozen(polygon));
  assert.ok(Object.isFrozen(polygon.points));
  assert.ok(Object.isFrozen(polygon.points[0]));
  assert.ok(Object.isFrozen(polygon.ring));
  assert.ok(Object.isFrozen(polygon.bbox));

  const withDuplicates = normalizeSelection({
    kind: 'polygon',
    points: [[10, 10], [10, 10], [100, 10], [100, 60], [10, 60], [10, 10]],
  }, IMAGE);
  assert.deepEqual(withDuplicates, polygon);

  const mixed = normalizeSelection({
    kind: 'polygon',
    points: [{ x: 10, y: 10 }, [100, 10], { x: 100, y: 60 }, [10, 60]],
  }, IMAGE);
  assert.deepEqual(mixed, polygon);
});

test('normalizeSelection 多边形将小数顶点按 roundHalfUp 取整并同步更新环与包围盒', () => {
  const halfUp = normalizeSelection({
    kind: 'polygon',
    points: [[10.5, 10.5], [100.5, 10.5], [100.5, 60.5]],
  }, IMAGE);
  assert.deepEqual(halfUp.points, [{ x: 11, y: 11 }, { x: 101, y: 11 }, { x: 101, y: 61 }]);
  assert.deepEqual(halfUp.ring, [{ x: 11, y: 11 }, { x: 101, y: 11 }, { x: 101, y: 61 }, { x: 11, y: 11 }]);
  assert.deepEqual(halfUp.bbox, { x0: 11, y0: 11, x1: 102, y1: 62 });

  const roundedDown = normalizeSelection({
    kind: 'polygon',
    points: [[10.4, 10.4], [100.4, 10.4], [100.4, 60.4]],
  }, IMAGE);
  assert.deepEqual(roundedDown.points, [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 60 }]);
  assert.deepEqual(roundedDown.bbox, { x0: 10, y0: 10, x1: 101, y1: 61 });
});

test('normalizeSelection 多边形拒绝不足 3 个不重复顶点与共线退化多边形', () => {
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10, 10], [20, 20], [10, 10]] }, IMAGE),
    (err) => err.code === 'POLYGON_TOO_FEW_POINTS' && err.details.count === 2,
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10.1, 10.4], [10.4, 10.1], [50, 50]] }, IMAGE),
    (err) => err.code === 'POLYGON_TOO_FEW_POINTS' && err.details.count === 2,
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10, 10], [20, 20], [30, 30]] }, IMAGE),
    (err) => err.code === 'POLYGON_DEGENERATE',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10.1, 10.4], [20.1, 20.4], [30.1, 30.4]] }, IMAGE),
    (err) => err.code === 'POLYGON_DEGENERATE',
  );
});

test('normalizeSelection 多边形按包围盒短边与面积阈值判定过小选区', () => {
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10, 10], [16, 10], [16, 12]] }, IMAGE),
    (err) => err.code === 'SELECTION_TOO_SMALL'
      && err.details.width === 7
      && err.details.height === 3
      && err.details.area === 6
      && err.details.minSide === 8
      && err.details.minPolygonArea === 16,
  );
  const lShape = [[10, 10], [18, 10], [18, 11], [11, 11], [11, 18], [10, 18]];
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: lShape }, IMAGE),
    (err) => err.code === 'SELECTION_TOO_SMALL' && err.details.width === 9 && err.details.height === 9 && err.details.area === 15,
  );
  const acceptedWithArea15 = normalizeSelection({ kind: 'polygon', points: lShape }, IMAGE, { minPolygonArea: 15 });
  assert.deepEqual(acceptedWithArea15.bbox, { x0: 10, y0: 10, x1: 19, y1: 19 });

  const square = [[10, 10], [18, 10], [18, 17], [10, 17]];
  const acceptedSquare = normalizeSelection({ kind: 'polygon', points: square }, IMAGE);
  assert.deepEqual(acceptedSquare.bbox, { x0: 10, y0: 10, x1: 19, y1: 18 });
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: square }, IMAGE, { minPolygonArea: 60 }),
    (err) => err.code === 'SELECTION_TOO_SMALL' && err.details.area === 56 && err.details.minPolygonArea === 60,
  );

  const boundary = normalizeSelection({ kind: 'polygon', points: [[0, 0], [7, 0], [7, 7], [0, 7]] }, IMAGE);
  assert.deepEqual(boundary.bbox, { x0: 0, y0: 0, x1: 8, y1: 8 });
  assert.equal(boundary.points.length, 4);
});

test('normalizeSelection 多边形拒绝越界顶点、非法/空 points 与非有限坐标', () => {
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10, 10], [800, 10], [100, 60]] }, IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10, 10], [99.6, 10], [100, 60]] }, SMALL_IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[-1, 0], [10, 0], [10, 10]] }, IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10, 10], [20, 10], [20, 20]] }, { width: 20, height: 20 }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(() => normalizeSelection({ kind: 'polygon' }, IMAGE), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: 'bad' }, IMAGE),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [] }, IMAGE),
    (err) => err.code === 'EMPTY_SELECTION',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10, 10], [NaN, 10], [50, 50]] }, IMAGE),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'polygon', points: [[10, 10], [50, 10], [5]] }, IMAGE),
    (err) => err.code === 'INVALID_SELECTION',
  );
});

test('normalizeSelection 拒绝非对象输入、未知 kind 与非法图像尺寸', () => {
  assert.throws(() => normalizeSelection(null, IMAGE), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => normalizeSelection([], IMAGE), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => normalizeSelection('point', IMAGE), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => normalizeSelection(undefined, IMAGE), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => normalizeSelection({}, IMAGE), (err) => err.code === 'UNKNOWN_SELECTION_KIND');
  assert.throws(() => normalizeSelection({ kind: 'circle' }, IMAGE), (err) => err.code === 'UNKNOWN_SELECTION_KIND');
  assert.throws(() => normalizeSelection({ kind: 'line' }, IMAGE), (err) => err.code === 'UNKNOWN_SELECTION_KIND');
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: { x: 0, y: 0 } }, { width: 0, height: 100 }),
    (err) => err.code === 'INVALID_IMAGE_SIZE',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: { x: 0, y: 0 } }, { width: 100.5, height: 100 }),
    (err) => err.code === 'INVALID_IMAGE_SIZE',
  );
  assert.throws(
    () => normalizeSelection({ kind: 'point', point: { x: 0, y: 0 } }),
    (err) => err.code === 'INVALID_IMAGE_SIZE',
  );
});

test('normalizeNormalizedSelection 点选兼容 u/v、[u,v] 与 x/y 并保留 [0,1] 边界值', () => {
  const uv = normalizeNormalizedSelection({ kind: 'point', point: { u: 0.25, v: 0.75 } });
  assert.deepEqual(uv, { kind: 'point', point: { u: 0.25, v: 0.75 } });
  assert.ok(Object.isFrozen(uv));
  assert.ok(Object.isFrozen(uv.point));
  assert.deepEqual(
    normalizeNormalizedSelection({ kind: 'point', point: [0.5, 1] }),
    { kind: 'point', point: { u: 0.5, v: 1 } },
  );
  assert.deepEqual(
    normalizeNormalizedSelection({ kind: 'point', point: { x: 0, y: 1 } }),
    { kind: 'point', point: { u: 0, v: 1 } },
  );
  assert.deepEqual(
    normalizeNormalizedSelection({ kind: 'point', point: { u: 0, v: 0 } }),
    { kind: 'point', point: { u: 0, v: 0 } },
  );
  assert.deepEqual(
    normalizeNormalizedSelection({ kind: 'point', point: { u: 1, v: 1 } }),
    { kind: 'point', point: { u: 1, v: 1 } },
  );
});

test('normalizeNormalizedSelection 点选拒绝 [0,1] 越界、非有限坐标与非法形状', () => {
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: { u: 1.0001, v: 0 } }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: { u: 0, v: -0.0001 } }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: { x: 0, y: -0.0001 } }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: { x: 1.1, y: 0 } }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: { u: NaN, v: 0 } }),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: { u: '0.5', v: 0 } }),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: [0.1, 0.2, 0.3] }),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: [0.1] }),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point' }),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'point', point: { u: 0.5 } }),
    (err) => err.code === 'INVALID_SELECTION',
  );
});

test('normalizeNormalizedSelection 矩形自动交换顺序并保留 [0,1] 边界与微小矩形', () => {
  const swapped = normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0.8, y0: 0.7, x1: 0.2, y1: 0.1 } });
  assert.deepEqual(swapped, { kind: 'rect', rect: { x0: 0.2, y0: 0.1, x1: 0.8, y1: 0.7 } });
  assert.ok(Object.isFrozen(swapped));
  assert.ok(Object.isFrozen(swapped.rect));
  assert.deepEqual(
    normalizeNormalizedSelection({ kind: 'rect', rect: [0.8, 0.7, 0.2, 0.1] }),
    swapped,
  );
  assert.deepEqual(
    normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: 1, y1: 1 } }),
    { kind: 'rect', rect: { x0: 0, y0: 0, x1: 1, y1: 1 } },
  );
  assert.deepEqual(
    normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0.5, y0: 0.5, x1: 0.5001, y1: 0.5002 } }),
    { kind: 'rect', rect: { x0: 0.5, y0: 0.5, x1: 0.5001, y1: 0.5002 } },
  );
});

test('normalizeNormalizedSelection 矩形拒绝空矩形、[0,1] 越界与非有限/非法输入', () => {
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0.2, y0: 0.2, x1: 0.2, y1: 0.6 } }),
    (err) => err.code === 'EMPTY_SELECTION',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0.1, y0: 0.5, x1: 0.8, y1: 0.5 } }),
    (err) => err.code === 'EMPTY_SELECTION',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0.2, y0: 0.2, x1: 1.01, y1: 0.6 } }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0.8, y0: 0.5, x1: -0.01, y1: 0 } }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0.1, y0: 0.5, x1: 0.8, y1: -0.1 } }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'rect', rect: { x0: 0, y0: 0, x1: NaN, y1: 0.5 } }),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'rect', rect: [0.1, 0.2, 0.3] }),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(() => normalizeNormalizedSelection({ kind: 'rect' }), (err) => err.code === 'INVALID_SELECTION');
});

test('normalizeNormalizedSelection 多边形兼容 u/v、[u,v] 与 x/y 混合顶点并去重闭合', () => {
  const uv = normalizeNormalizedSelection({
    kind: 'polygon',
    points: [{ u: 0.1, v: 0.1 }, { u: 0.9, v: 0.1 }, { u: 0.9, v: 0.9 }],
  });
  assert.deepEqual(uv, {
    kind: 'polygon',
    points: [{ u: 0.1, v: 0.1 }, { u: 0.9, v: 0.1 }, { u: 0.9, v: 0.9 }],
    ring: [{ u: 0.1, v: 0.1 }, { u: 0.9, v: 0.1 }, { u: 0.9, v: 0.9 }, { u: 0.1, v: 0.1 }],
  });
  assert.ok(Object.isFrozen(uv));
  assert.ok(Object.isFrozen(uv.points));
  assert.ok(Object.isFrozen(uv.points[0]));
  assert.ok(Object.isFrozen(uv.ring));
  assert.equal(uv.ring[3], uv.points[0]);

  const fromArrays = normalizeNormalizedSelection({
    kind: 'polygon',
    points: [[0.1, 0.1], [0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.9, 0.9], [0.1, 0.1]],
  });
  assert.deepEqual(fromArrays, uv);

  const fromXY = normalizeNormalizedSelection({
    kind: 'polygon',
    points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.5, y: 0.9 }],
  });
  assert.deepEqual(fromXY.points, [{ u: 0.1, v: 0.1 }, { u: 0.9, v: 0.1 }, { u: 0.5, v: 0.9 }]);
  assert.deepEqual(fromXY.ring, [
    { u: 0.1, v: 0.1 }, { u: 0.9, v: 0.1 }, { u: 0.5, v: 0.9 }, { u: 0.1, v: 0.1 },
  ]);

  const mixed = normalizeNormalizedSelection({
    kind: 'polygon',
    points: [{ u: 0.1, v: 0.1 }, { x: 0.9, y: 0.1 }, [0.9, 0.9]],
  });
  assert.deepEqual(mixed, uv);
});

test('normalizeNormalizedSelection 多边形拒绝过少顶点、退化面积与越界/非有限坐标', () => {
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0.1, 0.1], [0.9, 0.9]] }),
    (err) => err.code === 'POLYGON_TOO_FEW_POINTS' && err.details.count === 2,
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]] }),
    (err) => err.code === 'POLYGON_TOO_FEW_POINTS' && err.details.count === 1,
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0, 0], [0.5, 0.5], [1, 1]] }),
    (err) => err.code === 'POLYGON_DEGENERATE',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0, 0], [1e-7, 0], [0, 1e-6]] }),
    (err) => err.code === 'POLYGON_DEGENERATE',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0, 0], [1e-6, 0], [0, 2e-6]] }),
    (err) => err.code === 'POLYGON_DEGENERATE',
  );
  const tinyButValid = normalizeNormalizedSelection({
    kind: 'polygon',
    points: [[0, 0], [1.1e-6, 0], [0, 2e-6]],
  });
  assert.equal(tinyButValid.points.length, 3);
  assert.deepEqual(tinyButValid.ring[3], { u: 0, v: 0 });
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0, 0], [1.1, 0], [0.5, 0.5]] }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0, 0], [-0.01, 0], [0.5, 0.5]] }),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon' }),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: 'bad' }),
    (err) => err.code === 'INVALID_SELECTION',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [] }),
    (err) => err.code === 'EMPTY_SELECTION',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0.1, 0.1], [NaN, 0.2], [0.3, 0.4]] }),
    (err) => err.code === 'NON_FINITE_COORDINATE',
  );
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'polygon', points: [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9, 1]] }),
    (err) => err.code === 'INVALID_SELECTION',
  );
});

test('normalizeNormalizedSelection 拒绝非对象输入与未知 kind', () => {
  assert.throws(() => normalizeNormalizedSelection(null), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => normalizeNormalizedSelection([]), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => normalizeNormalizedSelection('point'), (err) => err.code === 'INVALID_SELECTION');
  assert.throws(() => normalizeNormalizedSelection({}), (err) => err.code === 'UNKNOWN_SELECTION_KIND');
  assert.throws(() => normalizeNormalizedSelection({ kind: 'line' }), (err) => err.code === 'UNKNOWN_SELECTION_KIND');
  assert.throws(
    () => normalizeNormalizedSelection({ kind: 'circle', point: { u: 0, v: 0 } }),
    (err) => err.code === 'UNKNOWN_SELECTION_KIND',
  );
});

test('normalizedGeometryToPixelSelection 点选按 floor 映射到像素坐标并用 clamp 处理上边界', () => {
  const center = normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.5, v: 0.5 } }, IMAGE);
  assert.deepEqual(center, { kind: 'point', point: { x: 400, y: 300 } });
  assert.ok(Object.isFrozen(center));
  assert.ok(Object.isFrozen(center.point));
  assert.deepEqual(
    normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.9999, v: 0.9999 } }, IMAGE),
    { kind: 'point', point: { x: 799, y: 599 } },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 1, v: 1 } }, IMAGE),
    { kind: 'point', point: { x: 799, y: 599 } },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.501, v: 0.501 } }, IMAGE),
    { kind: 'point', point: { x: 400, y: 300 } },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.333, v: 0.666 } }, { width: 1000, height: 1000 }),
    { kind: 'point', point: { x: 333, y: 666 } },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.129, v: 0.129 } }, SMALL_IMAGE),
    { kind: 'point', point: { x: 12, y: 12 } },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection({ kind: 'point', point: [0, 0] }, IMAGE),
    { kind: 'point', point: { x: 0, y: 0 } },
  );
});

test('normalizedGeometryToPixelSelection 矩形按 roundHalfUp 映射到像素边界并支持顺序交换', () => {
  const rect = normalizedGeometryToPixelSelection(
    { kind: 'rect', rect: { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 } },
    IMAGE,
  );
  assert.deepEqual(rect, {
    kind: 'rect',
    rect: { x0: 200, y0: 150, x1: 600, y1: 450 },
    bbox: { x0: 200, y0: 150, x1: 600, y1: 450 },
  });
  assert.ok(Object.isFrozen(rect));
  assert.ok(Object.isFrozen(rect.rect));
  assert.deepEqual(
    normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0.125, y0: 0.125, x1: 0.625, y1: 0.875 } },
      SMALL_IMAGE,
    ),
    {
      kind: 'rect',
      rect: { x0: 13, y0: 13, x1: 63, y1: 88 },
      bbox: { x0: 13, y0: 13, x1: 63, y1: 88 },
    },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0.129, y0: 0.129, x1: 0.5, y1: 0.5 } },
      SMALL_IMAGE,
    ),
    {
      kind: 'rect',
      rect: { x0: 13, y0: 13, x1: 50, y1: 50 },
      bbox: { x0: 13, y0: 13, x1: 50, y1: 50 },
    },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0.123, y0: 0.2, x1: 0.568, y1: 0.9 } },
      { width: 1000, height: 1000 },
    ),
    {
      kind: 'rect',
      rect: { x0: 123, y0: 200, x1: 568, y1: 900 },
      bbox: { x0: 123, y0: 200, x1: 568, y1: 900 },
    },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0.8, y0: 0.7, x1: 0.2, y1: 0.1 } },
      IMAGE,
    ),
    {
      kind: 'rect',
      rect: { x0: 160, y0: 60, x1: 640, y1: 420 },
      bbox: { x0: 160, y0: 60, x1: 640, y1: 420 },
    },
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0, y0: 0, x1: 1, y1: 1 } },
      SMALL_IMAGE,
    ),
    {
      kind: 'rect',
      rect: { x0: 0, y0: 0, x1: 100, y1: 100 },
      bbox: { x0: 0, y0: 0, x1: 100, y1: 100 },
    },
  );
});

test('normalizedGeometryToPixelSelection 像素化后执行空选区、最小尺寸与多边形退化校验', () => {
  assert.throws(
    () => normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0.001, y0: 0, x1: 0.002, y1: 0.5 } },
      SMALL_IMAGE,
    ),
    (err) => err.code === 'EMPTY_SELECTION',
  );
  assert.throws(
    () => normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0.1, y0: 0.1, x1: 0.12, y1: 0.5 } },
      SMALL_IMAGE,
    ),
    (err) => err.code === 'SELECTION_TOO_SMALL' && err.details.width === 2 && err.details.height === 40,
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0.1, y0: 0.1, x1: 0.12, y1: 0.5 } },
      SMALL_IMAGE,
      { minSide: 2 },
    ),
    {
      kind: 'rect',
      rect: { x0: 10, y0: 10, x1: 12, y1: 50 },
      bbox: { x0: 10, y0: 10, x1: 12, y1: 50 },
    },
  );
  assert.throws(
    () => normalizedGeometryToPixelSelection(
      { kind: 'polygon', points: [[0.1, 0.1], [0.101, 0.1], [0.1, 0.101]] },
      SMALL_IMAGE,
    ),
    (err) => err.code === 'POLYGON_TOO_FEW_POINTS' && err.details.count === 1,
  );
  assert.throws(
    () => normalizedGeometryToPixelSelection(
      { kind: 'polygon', points: [[0.1, 0.1], [0.13, 0.1], [0.13, 0.14]] },
      SMALL_IMAGE,
    ),
    (err) => err.code === 'SELECTION_TOO_SMALL'
      && err.details.width === 4
      && err.details.height === 5
      && err.details.area === 6,
  );
});

test('normalizedGeometryToPixelSelection 多边形按 floor 映射顶点、clamp 上边界并生成 max+1 包围盒', () => {
  const triangle = normalizedGeometryToPixelSelection({
    kind: 'polygon',
    points: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]],
  }, SMALL_IMAGE);
  assert.equal(triangle.kind, 'polygon');
  assert.deepEqual(triangle.points, [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }]);
  assert.deepEqual(triangle.ring, [
    { x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }, { x: 10, y: 10 },
  ]);
  assert.deepEqual(triangle.bbox, { x0: 10, y0: 10, x1: 91, y1: 91 });
  assert.ok(Object.isFrozen(triangle));
  assert.ok(Object.isFrozen(triangle.points));

  const full = normalizedGeometryToPixelSelection({
    kind: 'polygon',
    points: [[0, 0], [1, 0], [1, 1], [0, 1]],
  }, SMALL_IMAGE);
  assert.deepEqual(full.points, [{ x: 0, y: 0 }, { x: 99, y: 0 }, { x: 99, y: 99 }, { x: 0, y: 99 }]);
  assert.deepEqual(full.bbox, { x0: 0, y0: 0, x1: 100, y1: 100 });

  const floorPoint = normalizedGeometryToPixelSelection({
    kind: 'polygon',
    points: [[0.129, 0.129], [0.9, 0.129], [0.9, 0.9]],
  }, SMALL_IMAGE);
  assert.deepEqual(floorPoint.points, [{ x: 12, y: 12 }, { x: 90, y: 12 }, { x: 90, y: 90 }]);
  assert.deepEqual(floorPoint.bbox, { x0: 12, y0: 12, x1: 91, y1: 91 });

  const grid = normalizedGeometryToPixelSelection({
    kind: 'polygon',
    points: [[0.123, 0.2], [0.568, 0.2], [0.568, 0.9]],
  }, { width: 1000, height: 1000 });
  assert.deepEqual(grid.points, [{ x: 123, y: 200 }, { x: 568, y: 200 }, { x: 568, y: 900 }]);
  assert.deepEqual(grid.bbox, { x0: 123, y0: 200, x1: 569, y1: 901 });
});

test('normalizedGeometryToPixelSelection 与像素版 normalizeSelection 对点、矩形、多边形往返一致', () => {
  const size = { width: 800, height: 640 };
  assert.deepEqual(
    normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.5, v: 0.5 } }, size),
    normalizeSelection({ kind: 'point', point: { x: 400, y: 320 } }, size),
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection(
      { kind: 'rect', rect: { x0: 0.125, y0: 0.15625, x1: 0.25, y1: 0.28125 } },
      size,
    ),
    normalizeSelection({ kind: 'rect', rect: { x0: 100, y0: 100, x1: 200, y1: 180 } }, size),
  );
  assert.deepEqual(
    normalizedGeometryToPixelSelection(
      {
        kind: 'polygon',
        points: [[0.125, 0.15625], [0.25, 0.15625], [0.25, 0.28125], [0.125, 0.28125]],
      },
      size,
    ),
    normalizeSelection(
      { kind: 'polygon', points: [[100, 100], [200, 100], [200, 180], [100, 180]] },
      size,
    ),
  );
});

test('normalizedGeometryToPixelSelection 拒绝非法图像尺寸、越界归一化输入、未知 kind 与非对象输入', () => {
  assert.throws(
    () => normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.5, v: 0.5 } }, { width: 0, height: 100 }),
    (err) => err.code === 'INVALID_IMAGE_SIZE',
  );
  assert.throws(
    () => normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.5, v: 0.5 } }, { width: 100, height: 100.5 }),
    (err) => err.code === 'INVALID_IMAGE_SIZE',
  );
  assert.throws(
    () => normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 0.5, v: 0.5 } }),
    (err) => err.code === 'INVALID_IMAGE_SIZE',
  );
  assert.throws(
    () => normalizedGeometryToPixelSelection({ kind: 'point', point: { u: 2, v: 0 } }, IMAGE),
    (err) => err.code === 'OUT_OF_BOUNDS',
  );
  assert.throws(
    () => normalizedGeometryToPixelSelection({ kind: 'circle', point: { u: 0, v: 0 } }, IMAGE),
    (err) => err.code === 'UNKNOWN_SELECTION_KIND',
  );
  assert.throws(
    () => normalizedGeometryToPixelSelection(null, IMAGE),
    (err) => err.code === 'INVALID_SELECTION',
  );
});
