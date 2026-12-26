// PNG 元数据剥离与媒体类型嗅探单测：保证附件入库前不携带会触发 DSH 重编码为 JPEG 的辅助块。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripPngMetadata, parsePngHeader, detectImageMediaType, decodeBase64Strict } from '../src/host/png.js';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 仅构造结构合法的块序列；解析器不校验 CRC，因此 CRC 用 4 个零占位。
function chunk(type, data = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}

function makePng({ extras = [], width = 1024, height = 768, trailing = Buffer.alloc(0) } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const parts = [SIGNATURE, chunk('IHDR', ihdr)];
  for (const [type, data] of extras) parts.push(chunk(type, data));
  parts.push(chunk('IDAT', Buffer.from([1, 2, 3, 4, 5, 6])));
  parts.push(chunk('IEND'));
  if (trailing.length > 0) parts.push(trailing);
  return Buffer.concat(parts);
}

function chunkTypes(bytes) {
  const types = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    types.push(bytes.subarray(offset + 4, offset + 8).toString('ascii'));
    offset += 12 + length;
  }
  return types;
}

test('stripPngMetadata：剥离 tEXt/iCCP/eXIf/pHYs/tIME，保留 IHDR/PLTE/tRNS/IDAT/IEND', () => {
  const extras = [
    ['tEXt', Buffer.from('prompt\0a cute pikachu', 'utf8')],
    ['iCCP', Buffer.from('icc\0fake-profile', 'utf8')],
    ['eXIf', Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00])],
    ['pHYs', Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1])],
    ['tIME', Buffer.from([0x07, 0xea, 0x0c, 0x1a, 0x0f, 0x1e, 0x00])],
    ['PLTE', Buffer.from([1, 2, 3, 4, 5, 6])],
    ['tRNS', Buffer.from([0, 128])],
  ];
  const original = makePng({ extras });
  assert.ok(chunkTypes(original).includes('tEXt'));
  const stripped = stripPngMetadata(original);
  assert.ok(stripped.length < original.length);
  assert.deepEqual(chunkTypes(stripped), ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);
  assert.deepEqual([...stripped.subarray(0, 8)], [...SIGNATURE]);
  const header = parsePngHeader(stripped);
  assert.equal(header.width, 1024);
  assert.equal(header.height, 768);
  assert.equal(header.bitDepth, 8);
  assert.equal(header.colorType, 2);
  // 幂等：剥离后的字节再次剥离保持完全一致。
  const again = stripPngMetadata(stripped);
  assert.deepEqual(Buffer.from(again), stripped);
  // 原始输入未被修改。
  assert.ok(bufferIndexOf(original, Buffer.from('tEXt')) >= 0);
  // 接受普通 Uint8Array 视图（带 byteOffset 的 subarray 也应正确解析）。
  const padded = Buffer.concat([Buffer.from([9, 9, 9]), original, Buffer.from([7])]);
  const view = new Uint8Array(padded.buffer, padded.byteOffset + 3, original.length);
  const fromView = stripPngMetadata(view);
  assert.deepEqual(Buffer.from(fromView), stripped);
});

function bufferIndexOf(haystack, needle) {
  return Buffer.from(haystack).indexOf(needle);
}

test('stripPngMetadata：无元数据 PNG 内容等价；非 PNG、截断或缺少 IEND 时原样返回', () => {
  const plain = makePng();
  const out = stripPngMetadata(plain);
  assert.deepEqual(Buffer.from(out), plain);
  assert.deepEqual(chunkTypes(out), ['IHDR', 'IDAT', 'IEND']);

  const notPng = Buffer.from('hello world, not a png');
  assert.equal(stripPngMetadata(notPng), notPng);
  assert.equal(stripPngMetadata(null), null);
  assert.equal(stripPngMetadata(undefined), undefined);
  assert.equal(stripPngMetadata('string'), 'string');

  const truncated = plain.subarray(0, plain.length - 5);
  assert.equal(stripPngMetadata(truncated), truncated);

  // 块声明长度超出剩余字节：视为不完整，原样返回。
  const lying = makePng({ extras: [['tEXt', Buffer.from('abc')]] });
  lying.writeUInt32BE(0xffff, 8 + 25); // 破坏 tEXt 块的长度字段（签名 8 字节 + IHDR 块 25 字节之后）
  assert.equal(stripPngMetadata(lying), lying);

  // 没有 IEND 的块序列不剥离。
  const noIend = plain.subarray(0, plain.length - 12);
  assert.equal(stripPngMetadata(noIend), noIend);

  // 尾部附加数据（IEND 之后）会被去掉，仅保留到 IEND 为止。
  const trailing = makePng({ trailing: Buffer.from('TRAILING-GARBAGE') });
  const trimmed = stripPngMetadata(trailing);
  assert.deepEqual(chunkTypes(trimmed), ['IHDR', 'IDAT', 'IEND']);
  assert.equal(trimmed.length, plain.length);
});

test('detectImageMediaType：识别 PNG / JPEG / WebP / GIF，其余返回 null', () => {
  assert.equal(detectImageMediaType(makePng()), 'image/png');
  assert.equal(detectImageMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])), 'image/jpeg');
  assert.equal(detectImageMediaType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.from('VP8 ')] )), 'image/webp');
  assert.equal(detectImageMediaType(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00')), 'image/gif');
  assert.equal(detectImageMediaType(Buffer.from('RIFF\0\0\0\0WAVEfmt ')), null);
  assert.equal(detectImageMediaType(Buffer.from([0x89, 0x50, 0x4e])), null);
  assert.equal(detectImageMediaType(null), null);
  assert.equal(detectImageMediaType('not bytes'), null);
});

test('decodeBase64Strict：支持 data URL 前缀与换行，拒绝畸形输入与超限', () => {
  const bytes = Buffer.from([1, 2, 3, 4, 5]);
  const b64 = bytes.toString('base64');
  assert.deepEqual(Buffer.from(decodeBase64Strict(b64)), bytes);
  assert.deepEqual(Buffer.from(decodeBase64Strict(`data:image/png;base64,${b64}`)), bytes);
  assert.deepEqual(Buffer.from(decodeBase64Strict(`  ${b64.slice(0, 4)}\n${b64.slice(4)}  `)), bytes);
  assert.throws(() => decodeBase64Strict('not base64!!'));
  assert.throws(() => decodeBase64Strict(''));
  assert.throws(() => decodeBase64Strict(123));
  assert.throws(() => decodeBase64Strict(Buffer.alloc(60).toString('base64'), { maxBytes: 10, field: 'mask' }), (error) => error.code === 'PAYLOAD_TOO_LARGE');
});
