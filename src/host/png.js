// 纯 JS 的 PNG 头解析与 base64 解码工具（Host 校验附件/蒙版用）。
import { ImageStudioError, ERROR_CODES } from './errors.js';

export const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

export function isPngBytes(bytes) {
  const data = toUint8Array(bytes);
  if (!data || data.byteLength < 8) return false;
  for (let i = 0; i < 8; i += 1) {
    if (data[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

// 解析 PNG 签名与 IHDR：返回 {width,height,bitDepth,colorType,interlace}。
export function parsePngHeader(bytes, code = ERROR_CODES.OUTPUT_INVALID) {
  const data = toUint8Array(bytes);
  if (!isPngBytes(data)) {
    throw new ImageStudioError(code, '不是有效的 PNG 数据（签名不匹配）');
  }
  if (data.byteLength < 33) {
    throw new ImageStudioError(code, 'PNG 数据不完整（缺少 IHDR）');
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const length = view.getUint32(8, false);
  const type = String.fromCharCode(data[12], data[13], data[14], data[15]);
  if (type !== 'IHDR' || length !== 13) {
    throw new ImageStudioError(code, 'PNG 缺少合法的 IHDR 块');
  }
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width <= 0 || height <= 0 || width > 65535 || height > 65535) {
    throw new ImageStudioError(code, 'PNG 尺寸非法', { width, height });
  }
  return Object.freeze({
    width,
    height,
    bitDepth: data[24],
    colorType: data[25],
    interlace: data[28],
  });
}

// DSH 附件库遇到带 tEXt/iCCP/eXIf 等辅助块的 PNG 会重编码为 JPEG；入库前只保留解码所需块，保证 PNG 原样透传。
const PNG_KEEP_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS']);

export function stripPngMetadata(bytes) {
  const data = toUint8Array(bytes);
  if (!data || !isPngBytes(data)) return bytes;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const kept = [data.subarray(0, 8)];
  let offset = 8;
  let complete = false;
  while (offset + 12 <= data.byteLength) {
    const length = view.getUint32(offset, false);
    const end = offset + 12 + length;
    if (end > data.byteLength) return bytes;
    const type = String.fromCharCode(data[offset + 4], data[offset + 5], data[offset + 6], data[offset + 7]);
    if (PNG_KEEP_CHUNKS.has(type)) kept.push(data.subarray(offset, end));
    offset = end;
    if (type === 'IEND') {
      complete = true;
      break;
    }
  }
  if (!complete) return bytes;
  const total = kept.reduce((sum, part) => sum + part.byteLength, 0);
  const out = Buffer.allocUnsafe(total);
  let pos = 0;
  for (const part of kept) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

const BASE64_BODY_RE = /^[A-Za-z0-9+/]+={0,2}$/;

// 严格解码 base64（允许 data URL 前缀与空白换行）；非法或超限抛 INVALID_INPUT / PAYLOAD_TOO_LARGE。
export function decodeBase64Strict(input, { maxBytes = 32 * 1024 * 1024, field = 'base64', code = ERROR_CODES.INVALID_INPUT } = {}) {
  if (typeof input !== 'string') {
    throw new ImageStudioError(code, `${field} 必须是 base64 字符串`);
  }
  let text = input.trim();
  const dataUrl = /^data:image\/[a-z0-9.+-]+;base64,/i.exec(text);
  if (dataUrl) text = text.slice(dataUrl[0].length);
  text = text.replace(/\s+/g, '');
  if (text.length === 0 || text.length % 4 !== 0 || !BASE64_BODY_RE.test(text)) {
    throw new ImageStudioError(code, `${field} 不是合法的 base64 数据`);
  }
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const byteLength = (text.length / 4) * 3 - padding;
  if (byteLength > maxBytes) {
    throw new ImageStudioError(ERROR_CODES.PAYLOAD_TOO_LARGE, `${field} 过大（${byteLength} 字节，上限 ${maxBytes}）`, { field, maxBytes });
  }
  const bytes = Buffer.from(text, 'base64');
  if (bytes.byteLength !== byteLength || bytes.byteLength === 0) {
    throw new ImageStudioError(code, `${field} base64 解码失败`);
  }
  return bytes;
}

// 粗粒度校验附件服务返回的图片字节类型。
export function detectImageMediaType(bytes) {
  const data = toUint8Array(bytes);
  if (!data || data.byteLength < 12) return null;
  if (isPngBytes(data)) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (String.fromCharCode(data[0], data[1], data[2], data[3]) === 'RIFF'
    && String.fromCharCode(data[8], data[9], data[10], data[11]) === 'WEBP') return 'image/webp';
  if (String.fromCharCode(data[0], data[1], data[2], data[3]) === 'GIF8') return 'image/gif';
  return null;
}
