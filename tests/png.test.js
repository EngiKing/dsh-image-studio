import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PNG_SIGNATURE,
  toUint8Array,
  isPngBytes,
  parsePngHeader,
  decodeBase64Strict,
  detectImageMediaType,
} from '../src/host/png.js';
import { ImageStudioError, ERROR_CODES } from '../src/host/errors.js';

function concatBytes(...parts) {
  const arrays = parts.map((part) => (part instanceof Uint8Array ? part : Uint8Array.from(part)));
  const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

function u32be(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

function ascii(text) {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
}

// 自造最小 PNG：8 字节签名 + IHDR 长度(13) + 类型 + 宽高 + 位深/颜色/压缩/滤波/隔行 + 4 字节 CRC 占位。
function makePngBytes({
  width = 1024,
  height = 768,
  bitDepth = 8,
  colorType = 6,
  compression = 0,
  filter = 0,
  interlace = 0,
  ihdrLength = 13,
  ihdrType = 'IHDR',
  crc = [0, 0, 0, 0],
} = {}) {
  return concatBytes(
    PNG_SIGNATURE,
    u32be(ihdrLength),
    ascii(ihdrType),
    u32be(width),
    u32be(height),
    [bitDepth, colorType, compression, filter, interlace],
    crc,
  );
}

function hasCode(code) {
  return (error) => error instanceof ImageStudioError && error.code === code;
}

test('PNG_SIGNATURE：固定 8 字节签名且被冻结', () => {
  assert.ok(Object.isFrozen(PNG_SIGNATURE));
  assert.equal(PNG_SIGNATURE.length, 8);
  assert.deepEqual([...PNG_SIGNATURE], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test('toUint8Array：原样返回 Uint8Array，转换 ArrayBuffer 与带偏移视图，非二进制返回 null', () => {
  const u8 = new Uint8Array([1, 2, 3]);
  assert.equal(toUint8Array(u8), u8);

  const buffer = new ArrayBuffer(4);
  new Uint8Array(buffer).set([10, 20, 30, 40]);
  const fromBuffer = toUint8Array(buffer);
  assert.ok(fromBuffer instanceof Uint8Array);
  assert.equal(fromBuffer.buffer, buffer);
  assert.equal(fromBuffer.byteOffset, 0);
  assert.deepEqual([...fromBuffer], [10, 20, 30, 40]);

  const view = new DataView(buffer, 1, 2);
  const fromView = toUint8Array(view);
  assert.ok(fromView instanceof Uint8Array);
  assert.equal(fromView.buffer, buffer);
  assert.equal(fromView.byteOffset, 1);
  assert.equal(fromView.byteLength, 2);
  assert.deepEqual([...fromView], [20, 30]);

  const subarray = new Uint8Array(buffer, 2, 2);
  assert.equal(toUint8Array(subarray), subarray);

  const int16 = new Int16Array(buffer);
  const fromInt16 = toUint8Array(int16);
  assert.equal(fromInt16.byteLength, 4);
  assert.equal(fromInt16.buffer, buffer);

  for (const bad of [null, undefined, 'abc', 123, 0, true, {}, [1, 2, 3], () => {}]) {
    assert.equal(toUint8Array(bad), null, `应返回 null：${String(bad)}`);
  }
});

test('isPngBytes：仅当长度至少 8 且前 8 字节完全匹配签名时为 true', () => {
  const signature = Uint8Array.from(PNG_SIGNATURE);
  assert.equal(isPngBytes(signature), true);
  assert.equal(isPngBytes(makePngBytes()), true);
  assert.equal(isPngBytes(Buffer.from(PNG_SIGNATURE)), true);
  assert.equal(isPngBytes(Uint8Array.from([...PNG_SIGNATURE, 0, 0, 0, 0]).buffer), true);

  const padded = concatBytes([0, 0], signature, [1]);
  assert.equal(isPngBytes(new DataView(padded.buffer, 2, 8)), true);
  assert.equal(isPngBytes(padded.subarray(2, 10)), true);

  assert.equal(isPngBytes(new Uint8Array(0)), false);
  assert.equal(isPngBytes(signature.subarray(0, 7)), false);
  const lastWrong = signature.slice();
  lastWrong[7] = 0x0b;
  assert.equal(isPngBytes(lastWrong), false);
  const firstWrong = signature.slice();
  firstWrong[0] = 0x88;
  assert.equal(isPngBytes(firstWrong), false);
  assert.equal(isPngBytes(ascii('PNG\r\n\x1a\n')), false);
  assert.equal(isPngBytes(new Uint8Array(12)), false);

  assert.equal(isPngBytes([...PNG_SIGNATURE]), false, '普通数组不被当作二进制数据');
  for (const bad of [null, undefined, 'PNG', 123, {}]) {
    assert.equal(isPngBytes(bad), false);
  }
});

test('parsePngHeader：解析自造最小 PNG 的宽高、位深、颜色类型与隔行字段', () => {
  const bytes = makePngBytes({ width: 1024, height: 768, bitDepth: 8, colorType: 6, interlace: 0 });
  assert.equal(bytes.length, 33);
  const header = parsePngHeader(bytes);
  assert.ok(Object.isFrozen(header));
  assert.deepEqual({ ...header }, { width: 1024, height: 768, bitDepth: 8, colorType: 6, interlace: 0 });
  assert.deepEqual(Object.keys(header).sort(), ['bitDepth', 'colorType', 'height', 'interlace', 'width']);

  const maxWidth = parsePngHeader(makePngBytes({ width: 65535, height: 1, bitDepth: 16, colorType: 2, interlace: 1 }));
  assert.deepEqual({ ...maxWidth }, { width: 65535, height: 1, bitDepth: 16, colorType: 2, interlace: 1 });

  const maxHeight = parsePngHeader(makePngBytes({ width: 1, height: 65535, bitDepth: 4, colorType: 3, interlace: 1 }));
  assert.deepEqual({ ...maxHeight }, { width: 1, height: 65535, bitDepth: 4, colorType: 3, interlace: 1 });

  // 带非零 byteOffset 的视图与 ArrayBuffer 均可解析
  const padded = concatBytes([9, 8, 7], bytes, [0, 0]);
  const fromView = parsePngHeader(padded.subarray(3, 3 + bytes.length));
  assert.equal(fromView.width, 1024);
  assert.equal(fromView.height, 768);
  const fromArrayBuffer = parsePngHeader(bytes.buffer);
  assert.equal(fromArrayBuffer.width, 1024);
});

test('parsePngHeader：非 PNG、数据过短、IHDR 非法或尺寸越界时抛出指定错误码', () => {
  assert.throws(
    () => parsePngHeader(new Uint8Array(0)),
    (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.OUTPUT_INVALID);
      assert.equal(error.message, '不是有效的 PNG 数据（签名不匹配）');
      return true;
    },
  );
  assert.throws(() => parsePngHeader(new Uint8Array(40)), hasCode(ERROR_CODES.OUTPUT_INVALID));
  assert.throws(() => parsePngHeader(null), hasCode(ERROR_CODES.OUTPUT_INVALID));

  const signature = Uint8Array.from(PNG_SIGNATURE);
  assert.throws(
    () => parsePngHeader(signature),
    (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.OUTPUT_INVALID);
      assert.equal(error.message, 'PNG 数据不完整（缺少 IHDR）');
      return true;
    },
  );
  assert.throws(() => parsePngHeader(makePngBytes().subarray(0, 32)), hasCode(ERROR_CODES.OUTPUT_INVALID));

  assert.throws(
    () => parsePngHeader(makePngBytes({ ihdrType: 'IDAT' })),
    (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.OUTPUT_INVALID);
      assert.equal(error.message, 'PNG 缺少合法的 IHDR 块');
      return true;
    },
  );
  assert.throws(() => parsePngHeader(makePngBytes({ ihdrLength: 12 })), hasCode(ERROR_CODES.OUTPUT_INVALID));
  assert.throws(() => parsePngHeader(makePngBytes({ ihdrLength: 14 })), hasCode(ERROR_CODES.OUTPUT_INVALID));

  assert.throws(
    () => parsePngHeader(makePngBytes({ width: 0, height: 100 })),
    (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.OUTPUT_INVALID);
      assert.equal(error.message, 'PNG 尺寸非法');
      assert.deepEqual(error.details, { width: 0, height: 100 });
      return true;
    },
  );
  assert.throws(() => parsePngHeader(makePngBytes({ width: 100, height: 0 })), hasCode(ERROR_CODES.OUTPUT_INVALID));
  assert.throws(
    () => parsePngHeader(makePngBytes({ width: 65536, height: 10 })),
    (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.OUTPUT_INVALID);
      assert.equal(error.message, 'PNG 尺寸非法');
      assert.deepEqual(error.details, { width: 65536, height: 10 });
      return true;
    },
  );
  assert.throws(() => parsePngHeader(makePngBytes({ width: 10, height: 65536 })), hasCode(ERROR_CODES.OUTPUT_INVALID));
  assert.throws(() => parsePngHeader(makePngBytes({ width: 0xffffffff, height: 1 })), hasCode(ERROR_CODES.OUTPUT_INVALID));

  // 传入自定义 code 时所有错误分支均使用该 code
  assert.throws(
    () => parsePngHeader(new Uint8Array([1, 2, 3]), ERROR_CODES.MASK_INVALID),
    (error) => error instanceof ImageStudioError && error.code === ERROR_CODES.MASK_INVALID && error.message === '不是有效的 PNG 数据（签名不匹配）',
  );
  assert.throws(() => parsePngHeader(signature, ERROR_CODES.MASK_INVALID), hasCode(ERROR_CODES.MASK_INVALID));
  assert.throws(() => parsePngHeader(makePngBytes({ ihdrType: 'IDAT' }), 'CUSTOM_PARSE_CODE'), hasCode('CUSTOM_PARSE_CODE'));
  assert.throws(() => parsePngHeader(makePngBytes({ width: 0 }), ERROR_CODES.MASK_INVALID), hasCode(ERROR_CODES.MASK_INVALID));
});

test('decodeBase64Strict：解码合法 base64（含填充、空白换行与 data URL 前缀）', () => {
  const png = decodeBase64Strict('UE5H');
  assert.ok(Buffer.isBuffer(png));
  assert.deepEqual(png, Buffer.from([0x50, 0x4e, 0x47]));

  assert.deepEqual(decodeBase64Strict('YQ=='), Buffer.from('a'));
  assert.deepEqual(decodeBase64Strict('YWI='), Buffer.from('ab'));
  assert.deepEqual(decodeBase64Strict('YWJj'), Buffer.from('abc'));
  assert.deepEqual(decodeBase64Strict('aGVsbG8='), Buffer.from('hello'));

  assert.deepEqual(decodeBase64Strict('  UE5H \n'), Buffer.from('PNG'));
  assert.deepEqual(decodeBase64Strict('UE\n5H'), Buffer.from('PNG'));
  assert.deepEqual(decodeBase64Strict('\tYQ ==\r\n'), Buffer.from('a'));

  assert.deepEqual(decodeBase64Strict('data:image/png;base64,UE5H'), Buffer.from('PNG'));
  assert.deepEqual(decodeBase64Strict('DATA:IMAGE/PNG;BASE64,UE5H'), Buffer.from('PNG'));
  assert.deepEqual(decodeBase64Strict('data:image/jpeg;base64,YQ=='), Buffer.from('a'));
  assert.deepEqual(decodeBase64Strict('data:image/svg+xml;base64,UE5H'), Buffer.from('PNG'));
  assert.deepEqual(decodeBase64Strict('  data:image/png;base64,UE\n5H  '), Buffer.from('PNG'));

  const payload = Uint8Array.from([0, 1, 2, 127, 128, 253, 254, 255]);
  const encoded = Buffer.from(payload).toString('base64');
  assert.deepEqual(decodeBase64Strict(encoded), Buffer.from(payload));
});

test('decodeBase64Strict：非法字符、错误长度与非字符串按指定错误码拒绝', () => {
  for (const bad of ['UE5H!', 'UE5$', 'UE5*', 'UE5_', 'UE5-', '====', 'A===', 'AA=A', 'AB=C', 'UE5', 'A', 'UE5HA', 'ABCDE', '', '   ', '\n\t']) {
    assert.throws(
      () => decodeBase64Strict(bad),
      (error) => {
        assert.ok(error instanceof ImageStudioError);
        assert.equal(error.code, ERROR_CODES.INVALID_INPUT);
        assert.equal(error.message, 'base64 不是合法的 base64 数据');
        return true;
      },
      `应拒绝 ${JSON.stringify(bad)}`,
    );
  }

  for (const bad of [null, undefined, 123, 0, true, {}, [], Buffer.from('UE5H'), () => {}]) {
    assert.throws(
      () => decodeBase64Strict(bad),
      (error) => {
        assert.ok(error instanceof ImageStudioError);
        assert.equal(error.code, ERROR_CODES.INVALID_INPUT);
        assert.equal(error.message, 'base64 必须是 base64 字符串');
        return true;
      },
      `应拒绝 ${String(bad)}`,
    );
  }

  // 非图片 data URL 不会被剥掉前缀，因而含非法字符被拒绝
  assert.throws(() => decodeBase64Strict('data:text/plain;base64,UE5H'), hasCode(ERROR_CODES.INVALID_INPUT));
  assert.throws(() => decodeBase64Strict('data:image/png;base64'), hasCode(ERROR_CODES.INVALID_INPUT));
  assert.throws(() => decodeBase64Strict('data:image/png;base64,'), hasCode(ERROR_CODES.INVALID_INPUT));

  // 自定义 field 与 code 应用于非字符串与非法 base64
  assert.throws(
    () => decodeBase64Strict(null, { field: 'maskBase64', code: ERROR_CODES.MASK_INVALID }),
    (error) => error instanceof ImageStudioError && error.code === ERROR_CODES.MASK_INVALID && error.message === 'maskBase64 必须是 base64 字符串',
  );
  assert.throws(
    () => decodeBase64Strict('!!!', { field: 'maskBase64', code: ERROR_CODES.MASK_INVALID }),
    (error) => error instanceof ImageStudioError && error.code === ERROR_CODES.MASK_INVALID && error.message === 'maskBase64 不是合法的 base64 数据',
  );
});

test('decodeBase64Strict：超过 maxBytes 时抛 PAYLOAD_TOO_LARGE 并保留字节数与上限详情', () => {
  assert.throws(
    () => decodeBase64Strict('UE5H', { maxBytes: 2 }),
    (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.PAYLOAD_TOO_LARGE);
      assert.equal(error.message, 'base64 过大（3 字节，上限 2）');
      assert.deepEqual(error.details, { field: 'base64', maxBytes: 2 });
      return true;
    },
  );
  assert.throws(
    () => decodeBase64Strict('UE5H', { maxBytes: 2, field: 'maskBase64', code: ERROR_CODES.MASK_INVALID }),
    (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.PAYLOAD_TOO_LARGE);
      assert.equal(error.message, 'maskBase64 过大（3 字节，上限 2）');
      assert.deepEqual(error.details, { field: 'maskBase64', maxBytes: 2 });
      return true;
    },
  );
  assert.throws(
    () => decodeBase64Strict('QUJD', { maxBytes: 2 }),
    (error) => error instanceof ImageStudioError && error.code === ERROR_CODES.PAYLOAD_TOO_LARGE && error.message === 'base64 过大（3 字节，上限 2）',
  );
  assert.throws(
    () => decodeBase64Strict('YQ==', { maxBytes: 0 }),
    (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.PAYLOAD_TOO_LARGE);
      assert.equal(error.message, 'base64 过大（1 字节，上限 0）');
      assert.deepEqual(error.details, { field: 'base64', maxBytes: 0 });
      return true;
    },
  );

  // 等于上限时允许
  assert.deepEqual(decodeBase64Strict('UE5H', { maxBytes: 3 }), Buffer.from('PNG'));
  assert.deepEqual(decodeBase64Strict('YQ==', { maxBytes: 1 }), Buffer.from('a'));
});

test('detectImageMediaType：识别 PNG/JPEG/WebP/GIF，未知或不足 12 字节返回 null', () => {
  const png12 = concatBytes(PNG_SIGNATURE, [0, 0, 0, 0]);
  assert.equal(png12.length, 12);
  assert.equal(detectImageMediaType(png12), 'image/png');
  assert.equal(detectImageMediaType(makePngBytes()), 'image/png');
  assert.equal(detectImageMediaType(png12.buffer), 'image/png');

  // 虽然前 8 字节是 PNG 签名，但总长度不足 12 时整体返回 null
  assert.equal(detectImageMediaType(Uint8Array.from(PNG_SIGNATURE)), null);
  assert.equal(detectImageMediaType(concatBytes(PNG_SIGNATURE, [0, 0, 0])), null);

  const jpeg = concatBytes([0xff, 0xd8, 0xff, 0xe0], new Uint8Array(8));
  assert.equal(jpeg.length, 12);
  assert.equal(detectImageMediaType(jpeg), 'image/jpeg');
  assert.equal(detectImageMediaType(concatBytes([0xff, 0xd8, 0xff, 0xe1], new Uint8Array(7))), null);
  assert.equal(detectImageMediaType(concatBytes([0xff, 0xd8], new Uint8Array(10))), null);

  const webp = concatBytes(ascii('RIFF'), [0x24, 0x00, 0x00, 0x00], ascii('WEBP'));
  assert.equal(webp.length, 12);
  assert.equal(detectImageMediaType(webp), 'image/webp');
  assert.equal(detectImageMediaType(concatBytes(ascii('RIFF'), [0x24, 0x00, 0x00, 0x00], ascii('WAVE'))), null);
  assert.equal(detectImageMediaType(concatBytes(ascii('RIFF'), [0x24, 0x00, 0x00, 0x00], ascii('WEB'))), null);

  assert.equal(detectImageMediaType(concatBytes(ascii('GIF87a'), new Uint8Array(6))), 'image/gif');
  assert.equal(detectImageMediaType(concatBytes(ascii('GIF89a'), new Uint8Array(6))), 'image/gif');
  assert.equal(detectImageMediaType(concatBytes(ascii('GIF8'), new Uint8Array(8))), 'image/gif');

  const unknown = [
    new Uint8Array(12),
    ascii('hello world!'),
    concatBytes(ascii('BM'), new Uint8Array(10)),
    concatBytes(ascii('RIFF'), [0, 0, 0, 0], ascii('AVI ')),
  ];
  for (const bytes of unknown) {
    assert.equal(detectImageMediaType(bytes), null);
  }
  for (const bad of [null, undefined, 'RIFF....WEBP', 123, {}, [...png12]]) {
    assert.equal(detectImageMediaType(bad), null);
  }
});
