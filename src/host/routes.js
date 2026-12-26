// Host HTTP 路由：/api/image-studio/...（auth: required；仅 owner 可访问；不向浏览器暴露宿主机路径）。
import {
  ImageStudioError,
  ERROR_CODES,
  toPublicError,
  httpStatusForCode,
} from './errors.js';

export const ROUTE_PREFIX = '/api/image-studio';
export const DEFAULT_MAX_BODY_BYTES = 48 * 1024 * 1024;
export const DEFAULT_SESSION_LIST_LIMIT = 20;
export const MAX_SESSION_LIST_LIMIT = 100;

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) {
    try { res.end(); } catch { /* 忽略 */ }
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function parseSegments(url) {
  const pathname = url.pathname;
  if (!pathname.startsWith(ROUTE_PREFIX)) return null;
  const rest = pathname.slice(ROUTE_PREFIX.length);
  if (rest !== '' && !rest.startsWith('/')) return null;
  const raw = rest.split('/').filter((part) => part.length > 0);
  const out = [];
  for (const part of raw) {
    try {
      out.push(decodeURIComponent(part));
    } catch {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'URL 编码非法');
    }
  }
  return out;
}

export function matchImageStudioRoute(segments) {
  if (!Array.isArray(segments)) return null;
  const [a, b, c] = segments;
  if (a === 'artifacts' && segments.length === 2) return { name: 'artifactDetail', id: b, methods: ['GET'] };
  if (a === 'artifacts' && segments.length === 3 && c === 'image') return { name: 'artifactImage', id: b, methods: ['GET', 'HEAD'] };
  if (a === 'sessions' && segments.length === 3 && c === 'artifacts') return { name: 'sessionArtifacts', sessionId: b, methods: ['GET'] };
  if (a === 'annotations' && segments.length === 1) return { name: 'createAnnotation', methods: ['POST'] };
  return null;
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    if (typeof req.on !== 'function') {
      finish(rejectPromise, new ImageStudioError(ERROR_CODES.INVALID_INPUT, '无法读取请求体'));
      return;
    }
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        finish(rejectPromise, new ImageStudioError(ERROR_CODES.PAYLOAD_TOO_LARGE, `请求体过大（上限 ${maxBytes} 字节）`));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text.length === 0) {
        finish(rejectPromise, new ImageStudioError(ERROR_CODES.INVALID_INPUT, '请求体不能为空'));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        finish(rejectPromise, new ImageStudioError(ERROR_CODES.INVALID_INPUT, '请求体不是合法 JSON'));
        return;
      }
      finish(resolvePromise, parsed);
    });
    req.on('error', () => finish(rejectPromise, new ImageStudioError(ERROR_CODES.INVALID_INPUT, '读取请求体失败')));
  });
}

export function createImageStudioRouteHandler({
  service,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  log = () => {},
} = {}) {
  if (!service) throw new TypeError('service 必填');
  if (typeof maxBodyBytes !== 'number' || !Number.isFinite(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new RangeError('maxBodyBytes 必须是正的有限数值');
  }
  return async function imageStudioRouteHandler(req, res, peer) {
    try {
      const principalKind = peer?.principal?.kind;
      if (principalKind !== undefined && principalKind !== 'owner') {
        sendJson(res, 403, { error: { code: 'FORBIDDEN', message: '仅允许本机所有者访问图片工坊接口' } });
        return;
      }
      const method = String(req.method || 'GET').toUpperCase();
      const url = new URL(String(req.url || '/'), 'http://localhost');
      const segments = parseSegments(url);
      if (!segments) throw new ImageStudioError(ERROR_CODES.ROUTE_NOT_FOUND, '接口不存在');
      const route = matchImageStudioRoute(segments);
      if (!route) throw new ImageStudioError(ERROR_CODES.ROUTE_NOT_FOUND, '接口不存在');
      if (!route.methods.includes(method)) {
        sendJson(
          res,
          405,
          { error: { code: ERROR_CODES.METHOD_NOT_ALLOWED, message: `不支持的请求方法：${method}` } },
          { allow: route.methods.join(', ') },
        );
        return;
      }

      if (route.name === 'artifactDetail') {
        const detail = await service.getArtifactDetail(route.id);
        sendJson(res, 200, detail);
        return;
      }

      if (route.name === 'artifactImage') {
        const thumbParam = url.searchParams.get('thumb');
        const thumb = thumbParam === '1' || thumbParam === 'true';
        const result = await service.readArtifactImage(route.id, { thumb });
        const bytes = result.bytes instanceof Uint8Array ? result.bytes : new Uint8Array(result.bytes);
        if (res.headersSent) {
          res.end();
          return;
        }
        res.writeHead(200, {
          'content-type': result.contentType || 'image/png',
          'content-length': bytes.byteLength,
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
        });
        if (method === 'HEAD') {
          res.end();
        } else {
          res.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        }
        return;
      }

      if (route.name === 'sessionArtifacts') {
        const rawLimit = url.searchParams.get('limit');
        let limit = DEFAULT_SESSION_LIST_LIMIT;
        if (rawLimit !== null && rawLimit !== '') {
          if (!/^\d+$/.test(rawLimit)) {
            throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'limit 必须是正整数');
          }
          limit = Number(rawLimit);
          if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SESSION_LIST_LIMIT) {
            throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `limit 必须在 1..${MAX_SESSION_LIST_LIMIT} 之间`);
          }
        }
        const artifacts = await service.listSessionArtifacts(route.sessionId, { limit });
        sendJson(res, 200, { artifacts });
        return;
      }

      // POST /annotations
      const contentType = String(req.headers?.['content-type'] ?? '').toLowerCase();
      if (!contentType.startsWith('application/json')) {
        throw new ImageStudioError(ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, '请求体必须是 application/json');
      }
      const declaredLength = Number(req.headers?.['content-length']);
      if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
        throw new ImageStudioError(ERROR_CODES.PAYLOAD_TOO_LARGE, `请求体过大（上限 ${maxBodyBytes} 字节）`);
      }
      const body = await readJsonBody(req, maxBodyBytes);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, '请求体必须是 JSON 对象');
      }
      const created = await service.createAnnotation(body);
      sendJson(res, 201, created);
    } catch (error) {
      const pub = toPublicError(error);
      const status = httpStatusForCode(pub.code);
      if (status >= 500) {
        try {
          log(`图片工坊路由处理失败：${error?.stack || error}`);
        } catch {
          // 日志失败不影响响应。
        }
      }
      sendJson(res, status, { error: pub });
    }
  };
}

// 在 ctx.webServer 上注册插件私有前缀路由，返回 disposer。
export function registerImageStudioRoutes(webServer, service, options = {}) {
  if (!webServer || typeof webServer.register !== 'function') throw new TypeError('webServer 必填');
  const handler = createImageStudioRouteHandler({ service, ...options });
  return webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'required',
    handler,
  });
}
