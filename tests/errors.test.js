// Host 错误类型与错误码的单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERROR_CODES,
  ImageStudioError,
  isImageStudioError,
  abortError,
  isAbortError,
  unavailableError,
  toPublicError,
  httpStatusForCode,
} from '../src/host/errors.js';

const EXPECTED_ERROR_CODES = [
  'INVALID_INPUT',
  'CONFIG_INVALID',
  'BACKEND_UNAVAILABLE',
  'BACKEND_START_FAILED',
  'MODEL_MISSING',
  'NODE_MISSING',
  'WORKFLOW_INVALID',
  'COMFY_HTTP_ERROR',
  'COMFY_REJECTED',
  'COMFY_EXECUTION_ERROR',
  'COMFY_INTERRUPTED',
  'TIMEOUT',
  'ABORTED',
  'OUTPUT_MISSING',
  'OUTPUT_INVALID',
  'ARTIFACT_NOT_FOUND',
  'ANNOTATION_NOT_FOUND',
  'ANNOTATION_MISMATCH',
  'SESSION_MISMATCH',
  'MASK_INVALID',
  'ANNOTATED_IMAGE_INVALID',
  'ATTACHMENT_UNAVAILABLE',
  'ATTACHMENT_FAILED',
  'IMAGE_OPS_FAILED',
  'PYTHON_UNAVAILABLE',
  'STORE_FAILED',
  'SELECTION_INVALID',
  'ROUTE_NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
];

const STATUS_CASES = [
  [ERROR_CODES.INVALID_INPUT, 400],
  [ERROR_CODES.WORKFLOW_INVALID, 400],
  [ERROR_CODES.MASK_INVALID, 400],
  [ERROR_CODES.ANNOTATED_IMAGE_INVALID, 400],
  [ERROR_CODES.SELECTION_INVALID, 400],
  [ERROR_CODES.ANNOTATION_MISMATCH, 400],
  [ERROR_CODES.SESSION_MISMATCH, 400],
  [ERROR_CODES.ARTIFACT_NOT_FOUND, 404],
  [ERROR_CODES.ANNOTATION_NOT_FOUND, 404],
  [ERROR_CODES.ROUTE_NOT_FOUND, 404],
  [ERROR_CODES.METHOD_NOT_ALLOWED, 405],
  [ERROR_CODES.PAYLOAD_TOO_LARGE, 413],
  [ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, 415],
  [ERROR_CODES.ABORTED, 499],
  [ERROR_CODES.TIMEOUT, 504],
  [ERROR_CODES.BACKEND_UNAVAILABLE, 502],
  [ERROR_CODES.BACKEND_START_FAILED, 502],
  [ERROR_CODES.MODEL_MISSING, 502],
  [ERROR_CODES.NODE_MISSING, 502],
  [ERROR_CODES.ATTACHMENT_UNAVAILABLE, 502],
  [ERROR_CODES.PYTHON_UNAVAILABLE, 502],
  [ERROR_CODES.IMAGE_OPS_FAILED, 502],
  [ERROR_CODES.COMFY_EXECUTION_ERROR, 502],
  [ERROR_CODES.COMFY_HTTP_ERROR, 502],
  [ERROR_CODES.COMFY_REJECTED, 502],
  [ERROR_CODES.COMFY_INTERRUPTED, 502],
  [ERROR_CODES.OUTPUT_MISSING, 502],
  [ERROR_CODES.OUTPUT_INVALID, 502],
  [ERROR_CODES.ATTACHMENT_FAILED, 502],
  [ERROR_CODES.STORE_FAILED, 502],
  [ERROR_CODES.CONFIG_INVALID, 500],
];

test('ERROR_CODES 定义全部 31 个错误码，每个值等于键名且对象被冻结', () => {
  const keys = Object.keys(ERROR_CODES);
  assert.equal(keys.length, 31);
  assert.deepStrictEqual([...keys].sort(), [...EXPECTED_ERROR_CODES].sort());
  for (const code of EXPECTED_ERROR_CODES) {
    assert.equal(ERROR_CODES[code], code, `${code} 的值应等于键名`);
  }
  assert.equal(Object.isFrozen(ERROR_CODES), true);
});

test('ImageStudioError 设置 name、message、code、details 并继承 Error', () => {
  const details = { field: 'prompt', expected: 'non-empty string' };
  const error = new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'prompt 无效', details);
  assert.ok(error instanceof Error);
  assert.ok(error instanceof ImageStudioError);
  assert.equal(error.name, 'ImageStudioError');
  assert.equal(error.message, 'prompt 无效');
  assert.equal(error.code, 'INVALID_INPUT');
  assert.strictEqual(error.details, details);
});

test('ImageStudioError 省略 details 时不定义 details 属性并透传 options.cause', () => {
  const cause = new Error('底层原因');
  const error = new ImageStudioError('CUSTOM_CODE', '自定义消息', undefined, { cause });
  assert.equal(error.code, 'CUSTOM_CODE');
  assert.equal(Object.hasOwn(error, 'details'), false);
  assert.strictEqual(error.cause, cause);
});

test('isImageStudioError 识别实例与跨实现形状对象，拒绝普通 Error、空值和非字符串 code', () => {
  assert.equal(isImageStudioError(new ImageStudioError('INVALID_INPUT', '参数无效')), true);
  assert.equal(isImageStudioError({ name: 'ImageStudioError', code: 'TIMEOUT', message: '超时' }), true);
  assert.equal(isImageStudioError(new Error('普通错误')), false);
  assert.equal(isImageStudioError({ name: 'ImageStudioError', code: 123 }), false);
  assert.equal(isImageStudioError({ name: 'ImageStudioError' }), false);
  assert.equal(isImageStudioError({ name: 'Error', code: 'ABORTED' }), false);
  assert.equal(isImageStudioError(null), false);
  assert.equal(isImageStudioError(undefined), false);
  assert.equal(isImageStudioError('ImageStudioError'), false);
});

test('abortError 默认返回 name 为 AbortError、code 为 ABORTED、消息为已取消的错误', () => {
  const error = abortError();
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'AbortError');
  assert.equal(error.message, '已取消');
  assert.equal(error.code, ERROR_CODES.ABORTED);
  assert.equal(error.code, 'ABORTED');
  assert.equal(isAbortError(error), true);
});

test('abortError 使用传入的自定义消息', () => {
  const error = abortError('用户点击了停止');
  assert.equal(error.message, '用户点击了停止');
  assert.equal(error.name, 'AbortError');
  assert.equal(error.code, 'ABORTED');
});

test('isAbortError 按 name 或 code 识别取消错误，拒绝空值、非对象与普通错误', () => {
  assert.equal(isAbortError({ name: 'AbortError' }), true);
  assert.equal(isAbortError({ code: 'ABORT_ERR' }), true);
  assert.equal(isAbortError({ code: 'ABORTED' }), true);
  assert.equal(isAbortError({ name: 'Error', code: 'ABORT_ERR' }), true);
  assert.equal(isAbortError(new Error('普通错误')), false);
  assert.equal(isAbortError(null), false);
  assert.equal(isAbortError(undefined), false);
  assert.equal(isAbortError('ABORTED'), false);
  assert.equal(isAbortError(0), false);
});

test('unavailableError 返回带指定 code、message、details 的 ImageStudioError', () => {
  const details = { service: 'comfyui', attempt: 1 };
  const error = unavailableError(ERROR_CODES.BACKEND_UNAVAILABLE, '后端不可用', details);
  assert.ok(error instanceof ImageStudioError);
  assert.equal(error.name, 'ImageStudioError');
  assert.equal(error.code, 'BACKEND_UNAVAILABLE');
  assert.equal(error.message, '后端不可用');
  assert.strictEqual(error.details, details);
});

test('toPublicError 对 ImageStudioError 仅保留标量 details 并丢弃嵌套对象、数组、函数和 undefined', () => {
  const error = new ImageStudioError(ERROR_CODES.MASK_INVALID, '蒙版无效', {
    width: 1024,
    opacity: 0.5,
    ok: false,
    nothing: null,
    reason: 'empty',
    nested: { a: 1 },
    list: [1, 2],
    fn: () => {},
    undef: undefined,
  });
  const pub = toPublicError(error);
  assert.deepStrictEqual(pub, {
    code: 'MASK_INVALID',
    message: '蒙版无效',
    details: { width: 1024, opacity: 0.5, ok: false, nothing: null, reason: 'empty' },
  });
  assert.notStrictEqual(pub.details, error.details);
  assert.strictEqual(error.details.nested.a, 1);
});

test('toPublicError 在 details 缺失、非对象或没有标量字段时省略 details', () => {
  const cases = [
    new ImageStudioError(ERROR_CODES.INVALID_INPUT, '无 details'),
    new ImageStudioError(ERROR_CODES.INVALID_INPUT, '字符串 details', 'raw'),
    new ImageStudioError(ERROR_CODES.INVALID_INPUT, '空 details 对象', {}),
    new ImageStudioError(ERROR_CODES.INVALID_INPUT, '仅嵌套 details', { nested: { a: 1 }, list: [1, 2] }),
  ];
  for (const error of cases) {
    assert.deepStrictEqual(toPublicError(error), {
      code: 'INVALID_INPUT',
      message: error.message,
    });
  }
});

test('toPublicError 对数组 details 按 Object.entries 取标量，实际输出为带数字索引键的普通对象', () => {
  // 源码直接对 error.details 使用 Object.entries，数组会退化为索引键对象，而非数组或整体丢弃。
  const error = new ImageStudioError(ERROR_CODES.INVALID_INPUT, '数组细节', [1, { nested: true }, 'two', false, null, [3]]);
  assert.deepStrictEqual(toPublicError(error), {
    code: 'INVALID_INPUT',
    message: '数组细节',
    details: { 0: 1, 2: 'two', 3: false, 4: null },
  });
});

test('toPublicError 把普通 Error 与非错误值归一化为 INTERNAL_ERROR 且不泄露内部消息', () => {
  const expected = { code: 'INTERNAL_ERROR', message: '插件内部错误，请查看对话或重试' };
  assert.deepStrictEqual(toPublicError(new Error('敏感路径 \x46:\\secret\\file.png')), expected);
  assert.deepStrictEqual(toPublicError(new TypeError('类型错误')), expected);
  assert.deepStrictEqual(toPublicError(null), expected);
  assert.deepStrictEqual(toPublicError(undefined), expected);
  assert.deepStrictEqual(toPublicError('boom'), expected);
  assert.deepStrictEqual(toPublicError({ code: 'SOMETHING', message: '普通对象' }), expected);
});

test('toPublicError 把 AbortError 形状或 ABORT_ERR/ABORTED 错误码归一化为 ABORTED', () => {
  const expected = { code: ERROR_CODES.ABORTED, message: '操作已取消' };
  assert.deepStrictEqual(toPublicError(abortError('自定义取消原因')), expected);
  assert.deepStrictEqual(toPublicError({ name: 'AbortError' }), expected);
  assert.deepStrictEqual(toPublicError(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })), expected);
  assert.deepStrictEqual(toPublicError({ code: 'ABORTED' }), expected);
});

test('httpStatusForCode 覆盖 ERROR_CODES 全部错误码的状态映射', () => {
  assert.deepStrictEqual(
    STATUS_CASES.map(([code]) => code).sort(),
    Object.keys(ERROR_CODES).sort(),
  );
  for (const [code, expectedStatus] of STATUS_CASES) {
    assert.equal(httpStatusForCode(code), expectedStatus, `${code} 应映射为 ${expectedStatus}`);
  }
});

test('httpStatusForCode 对未知错误码与非字符串默认返回 500', () => {
  const values = ['NOT_A_CODE', 'INTERNAL_ERROR', 'FORBIDDEN', '', null, undefined, 400, {}, 'toString'];
  for (const value of values) {
    assert.equal(httpStatusForCode(value), 500, `未知输入 ${String(value)} 应默认返回 500`);
  }
});
