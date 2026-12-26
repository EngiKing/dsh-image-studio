// Host HTTP 路由匹配、请求处理与注册的单元测试（零真实网络、零真实子进程）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import {
  ROUTE_PREFIX,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_SESSION_LIST_LIMIT,
  MAX_SESSION_LIST_LIMIT,
  matchImageStudioRoute,
  createImageStudioRouteHandler,
  registerImageStudioRoutes,
} from '../src/host/routes.js';
import { ImageStudioError, ERROR_CODES } from '../src/host/errors.js';

const DETAIL_URL = '/api/image-studio/artifacts/art_1';
const IMAGE_URL = '/api/image-studio/artifacts/art_1/image';
const SESSION_URL = '/api/image-studio/sessions/s1/artifacts';
const ANNOTATIONS_URL = '/api/image-studio/annotations';
const OWNER_PEER = Object.freeze({ principal: Object.freeze({ kind: 'owner' }) });

function createFakeRes({ headersSent = false } = {}) {
  return {
    headersSent,
    status: null,
    headers: null,
    body: undefined,
    writeHeadCalls: [],
    endCalls: [],
    writeHead(status, headers) {
      this.headersSent = true;
      this.status = status;
      this.headers = { ...headers };
      this.writeHeadCalls.push({ status, headers: { ...headers } });
      return this;
    },
    end(body) {
      this.endCalls.push(body);
      if (body !== undefined) this.body = body;
      return this;
    },
  };
}

function createFakeReq({ method = 'GET', url = '/', headers = {}, body, chunks, error } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = headers;
  const parts = chunks ?? (body === undefined ? [] : [body]);
  if (error) {
    queueMicrotask(() => req.emit('error', error));
  } else {
    queueMicrotask(() => {
      for (const part of parts) req.emit('data', part);
      req.emit('end');
    });
  }
  return req;
}

function createStreamReq({ method = 'POST', url = '/', headers = {}, chunks = [] } = {}) {
  const req = Readable.from(chunks, { objectMode: false });
  req.method = method;
  req.url = url;
  req.headers = headers;
  return req;
}

function jsonBody(res) {
  assert.equal(typeof res.body, 'string');
  return JSON.parse(res.body);
}

function makeService(handlers = {}) {
  const calls = {
    getArtifactDetail: [],
    readArtifactImage: [],
    listSessionArtifacts: [],
    createAnnotation: [],
  };
  const service = {
    async getArtifactDetail(id) {
      calls.getArtifactDetail.push([id]);
      if (handlers.getArtifactDetail) return handlers.getArtifactDetail(id);
      return { artifact: { id }, annotations: [] };
    },
    async readArtifactImage(id, options) {
      calls.readArtifactImage.push([id, options]);
      if (handlers.readArtifactImage) return handlers.readArtifactImage(id, options);
      return { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/png' };
    },
    async listSessionArtifacts(sessionId, options) {
      calls.listSessionArtifacts.push([sessionId, options]);
      if (handlers.listSessionArtifacts) return handlers.listSessionArtifacts(sessionId, options);
      return [];
    },
    async createAnnotation(body) {
      calls.createAnnotation.push([body]);
      if (handlers.createAnnotation) return handlers.createAnnotation(body);
      return { id: 'ann_1' };
    },
  };
  return { service, calls };
}

async function invoke(handler, reqOptions = {}, peer = OWNER_PEER) {
  const req = createFakeReq(reqOptions);
  const res = createFakeRes();
  await handler(req, res, peer);
  return res;
}

test('路由常量与默认限制符合约定', () => {
  assert.equal(ROUTE_PREFIX, '/api/image-studio');
  assert.equal(DEFAULT_MAX_BODY_BYTES, 48 * 1024 * 1024);
  assert.equal(DEFAULT_MAX_BODY_BYTES, 50331648);
  assert.equal(DEFAULT_SESSION_LIST_LIMIT, 20);
  assert.equal(MAX_SESSION_LIST_LIMIT, 100);
});

test('matchImageStudioRoute 匹配作品详情、原图、会话列表与标注创建四类路由', () => {
  assert.deepStrictEqual(matchImageStudioRoute(['artifacts', 'art_1']), {
    name: 'artifactDetail',
    id: 'art_1',
    methods: ['GET'],
  });
  assert.deepStrictEqual(matchImageStudioRoute(['artifacts', 'art_1', 'image']), {
    name: 'artifactImage',
    id: 'art_1',
    methods: ['GET', 'HEAD'],
  });
  assert.deepStrictEqual(matchImageStudioRoute(['sessions', 's1', 'artifacts']), {
    name: 'sessionArtifacts',
    sessionId: 's1',
    methods: ['GET'],
  });
  assert.deepStrictEqual(matchImageStudioRoute(['annotations']), {
    name: 'createAnnotation',
    methods: ['POST'],
  });
});

test('matchImageStudioRoute 对未知路径、缺失段、多余段与非数组输入返回 null', () => {
  const unmatched = [
    [],
    ['artifacts'],
    ['artifacts', 'art_1', 'meta'],
    ['artifacts', 'art_1', 'thumb'],
    ['artifacts', 'art_1', 'image', 'extra'],
    ['artifacts', 'art_1', 'image', ''],
    ['artifacts', 'art_1', 'other'],
    ['artifacts', 'art_1', ''],
    ['sessions'],
    ['sessions', 's1'],
    ['sessions', 's1', 'artifacts', 'extra'],
    ['sessions', 's1', 'other'],
    ['annotations', 'extra'],
    ['annotations', 'a', 'b'],
    ['ARTIFACTS', 'art_1'],
    ['unknown'],
    ['', 'art_1'],
    null,
    undefined,
    'artifacts',
    42,
    { 0: 'artifacts', 1: 'art_1', length: 2 },
  ];
  for (const segments of unmatched) {
    assert.equal(matchImageStudioRoute(segments), null, JSON.stringify(segments));
  }
});

test('createImageStudioRouteHandler 在缺少 service 时抛 TypeError，在 maxBodyBytes 非法时抛 RangeError', () => {
  const { service } = makeService();
  for (const args of [undefined, {}, { service: null }, { service: undefined }, { service: 0 }, { service: '' }]) {
    assert.throws(
      () => createImageStudioRouteHandler(args),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.equal(error.message, 'service 必填');
        return true;
      },
    );
  }
  for (const maxBodyBytes of [0, -0, -1, -0.5, NaN, Infinity, -Infinity, '16', null, {}, [], true]) {
    assert.throws(
      () => createImageStudioRouteHandler({ service, maxBodyBytes }),
      (error) => {
        assert.ok(error instanceof RangeError);
        assert.equal(error.message, 'maxBodyBytes 必须是正的有限数值');
        return true;
      },
    );
  }
  assert.equal(typeof createImageStudioRouteHandler({ service }), 'function');
  assert.equal(typeof createImageStudioRouteHandler({ service, maxBodyBytes: undefined }), 'function');
  assert.equal(typeof createImageStudioRouteHandler({ service, maxBodyBytes: 1 }), 'function');
  assert.equal(typeof createImageStudioRouteHandler({ service, maxBodyBytes: 0.5 }), 'function');
});

test('非 owner principal 的请求在路由解析前直接返回 403 FORBIDDEN 且不调用 service 或日志', async () => {
  const { service, calls } = makeService();
  const logs = [];
  const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
  const peers = [
    { principal: { kind: 'guest' } },
    { principal: { kind: 'user' } },
    { principal: { kind: '' } },
    { principal: { kind: null } },
    { principal: { kind: 1 } },
    { principal: { kind: 'OWNER' } },
  ];
  const requests = [
    { method: 'GET', url: DETAIL_URL },
    { method: 'GET', url: '/api/image-studio/unknown' },
    { method: 'POST', url: ANNOTATIONS_URL, headers: {}, body: '{}' },
  ];
  for (const peer of peers) {
    for (const request of requests) {
      const res = await invoke(handler, request, peer);
      assert.equal(res.status, 403);
      assert.deepStrictEqual(res.headers, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(res.body),
        'cache-control': 'no-store',
      });
      assert.deepStrictEqual(jsonBody(res), {
        error: { code: 'FORBIDDEN', message: '仅允许本机所有者访问图片工坊接口' },
      });
    }
  }
  assert.deepStrictEqual(calls, {
    getArtifactDetail: [],
    readArtifactImage: [],
    listSessionArtifacts: [],
    createAnnotation: [],
  });
  assert.deepStrictEqual(logs, []);
});

test('未声明 principal 或 principal.kind 为 owner 时允许访问', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service });
  const peers = [undefined, null, {}, { principal: {} }, { principal: { kind: undefined } }, OWNER_PEER];
  for (const peer of peers) {
    const req = createFakeReq({ method: 'GET', url: DETAIL_URL });
    const res = createFakeRes();
    await handler(req, res, peer);
    assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
  }
  assert.equal(calls.getArtifactDetail.length, peers.length);
  assert.ok(calls.getArtifactDetail.every(([id]) => id === 'art_1'));
});

test('GET 作品详情调用 service.getArtifactDetail 并返回 200 JSON、no-store 与准确 content-length', async () => {
  const detail = {
    artifact: { id: 'art_1', rootId: 'art_1', version: 2, width: 1024, height: 1024 },
    annotations: [{ id: 'ann_1', kind: 'rect', rect: { x0: 1, y0: 2, x1: 3, y1: 4 } }],
  };
  const { service, calls } = makeService({ getArtifactDetail: () => detail });
  const handler = createImageStudioRouteHandler({ service });
  const res = await invoke(handler, { method: 'GET', url: DETAIL_URL });
  assert.deepStrictEqual(calls.getArtifactDetail, [['art_1']]);
  assert.equal(res.status, 200);
  assert.equal(res.headersSent, true);
  assert.equal(res.writeHeadCalls.length, 1);
  assert.equal(res.endCalls.length, 1);
  assert.strictEqual(res.endCalls[0], res.body);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(typeof res.headers['content-length'], 'number');
  assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'));
  assert.deepStrictEqual(jsonBody(res), detail);
});

test('作品详情路由解码路径段并忽略尾斜杠与查询参数', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service });
  const urls = [
    '/api/image-studio/artifacts/art%5F1',
    '/api/image-studio/artifacts/art_1/',
    '/api/image-studio/artifacts/art_1?download=1',
    'http://localhost/api/image-studio/artifacts/art_1',
  ];
  for (const url of urls) {
    const res = await invoke(handler, { method: 'GET', url });
    assert.equal(res.status, 200, url);
  }
  assert.deepStrictEqual(calls.getArtifactDetail, [['art_1'], ['art_1'], ['art_1'], ['art_1']]);
});

test('GET 作品图片返回 Uint8Array 字节与图片响应头（immutable、nosniff）', async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { service, calls } = makeService({
    readArtifactImage: () => ({ bytes, contentType: 'image/png' }),
  });
  const handler = createImageStudioRouteHandler({ service });
  const res = await invoke(handler, { method: 'GET', url: IMAGE_URL });
  assert.deepStrictEqual(calls.readArtifactImage, [['art_1', { thumb: false }]]);
  assert.equal(res.status, 200);
  assert.equal(res.headersSent, true);
  assert.deepStrictEqual(Object.keys(res.headers).sort(), [
    'cache-control',
    'content-length',
    'content-type',
    'x-content-type-options',
  ]);
  assert.equal(res.headers['content-type'], 'image/png');
  assert.equal(res.headers['content-length'], 8);
  assert.equal(res.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.ok(Buffer.isBuffer(res.body));
  assert.equal(res.body.length, 8);
  assert.deepStrictEqual(res.body, Buffer.from(bytes));
  assert.equal(res.endCalls.length, 1);
});

test('GET 作品图片把非 Uint8Array 字节转为 Buffer，并按 byteOffset/byteLength 截取 subarray', async () => {
  const cases = [
    {
      name: '普通数组 + 自定义 content-type',
      result: { bytes: [255, 0, 16], contentType: 'image/webp' },
      expectedType: 'image/webp',
      expectedBytes: [255, 0, 16],
    },
    {
      name: 'Uint8Array.subarray 带非零 byteOffset',
      result: { bytes: new Uint8Array([9, 9, 1, 2, 3, 9]).subarray(2, 5), contentType: 'image/jpeg' },
      expectedType: 'image/jpeg',
      expectedBytes: [1, 2, 3],
    },
    {
      name: '省略 contentType 时默认 image/png',
      result: { bytes: [4, 5] },
      expectedType: 'image/png',
      expectedBytes: [4, 5],
    },
  ];
  for (const { name, result, expectedType, expectedBytes } of cases) {
    const { service, calls } = makeService({ readArtifactImage: () => result });
    const handler = createImageStudioRouteHandler({ service });
    const res = await invoke(handler, { method: 'GET', url: IMAGE_URL });
    assert.equal(res.status, 200, name);
    assert.equal(res.headers['content-type'], expectedType, name);
    assert.equal(res.headers['content-length'], expectedBytes.length, name);
    assert.equal(res.headers['cache-control'], 'private, max-age=31536000, immutable', name);
    assert.equal(res.headers['x-content-type-options'], 'nosniff', name);
    assert.ok(Buffer.isBuffer(res.body), name);
    assert.deepStrictEqual(res.body, Buffer.from(expectedBytes), name);
    assert.equal(calls.readArtifactImage.length, 1, name);
  }
});

test('GET 作品图片仅在 thumb=1 或 thumb=true 时向 service 传递 {thumb:true}', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service });
  const cases = [
    [IMAGE_URL, false],
    [`${IMAGE_URL}?thumb=1`, true],
    [`${IMAGE_URL}?thumb=true`, true],
    [`${IMAGE_URL}?thumb=0`, false],
    [`${IMAGE_URL}?thumb=false`, false],
    [`${IMAGE_URL}?thumb=TRUE`, false],
    [`${IMAGE_URL}?thumb=yes`, false],
    [`${IMAGE_URL}?thumb=`, false],
    [`${IMAGE_URL}?thumb`, false],
    [`${IMAGE_URL}?thumb=1&v=2`, true],
    [`${IMAGE_URL}?thumb=true&thumb=0`, true],
  ];
  for (const [url, expectedThumb] of cases) {
    const res = await invoke(handler, { method: 'GET', url });
    assert.equal(res.status, 200, url);
    const lastCall = calls.readArtifactImage[calls.readArtifactImage.length - 1];
    assert.deepStrictEqual(lastCall, ['art_1', { thumb: expectedThumb }], url);
    assert.deepStrictEqual(Object.keys(lastCall[1]), ['thumb'], url);
  }
  assert.equal(calls.readArtifactImage.length, cases.length);
});

test('HEAD 作品图片返回 200 与相同响应头但没有响应体', async () => {
  const { service, calls } = makeService({
    readArtifactImage: () => ({ bytes: [1, 2, 3, 4], contentType: 'image/jpeg' }),
  });
  const handler = createImageStudioRouteHandler({ service });
  const res = await invoke(handler, { method: 'HEAD', url: `${IMAGE_URL}?thumb=1` });
  assert.deepStrictEqual(calls.readArtifactImage, [['art_1', { thumb: true }]]);
  assert.equal(res.status, 200);
  assert.deepStrictEqual(res.headers, {
    'content-type': 'image/jpeg',
    'content-length': 4,
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
  assert.strictEqual(res.body, undefined);
  assert.deepStrictEqual(res.endCalls, [undefined]);
});

test('作品图片在响应头已发送时只结束响应，不重复 writeHead 也不发送字节', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service });
  const req = createFakeReq({ method: 'GET', url: IMAGE_URL });
  const res = createFakeRes({ headersSent: true });
  await handler(req, res, OWNER_PEER);
  assert.equal(calls.readArtifactImage.length, 1);
  assert.equal(res.writeHeadCalls.length, 0);
  assert.deepStrictEqual(res.endCalls, [undefined]);
  assert.equal(res.status, null);
  assert.strictEqual(res.body, undefined);
});

test('GET 会话作品列表默认 limit 为 20 并把 service 结果包装为 { artifacts }', async () => {
  const artifacts = [{ id: 'art_1', version: 1 }, { id: 'art_2', version: 2 }];
  const { service, calls } = makeService({ listSessionArtifacts: () => artifacts });
  const handler = createImageStudioRouteHandler({ service });
  const res = await invoke(handler, { method: 'GET', url: SESSION_URL });
  assert.deepStrictEqual(calls.listSessionArtifacts, [['s1', { limit: 20 }]]);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'));
  assert.deepStrictEqual(jsonBody(res), { artifacts });
  assert.deepStrictEqual(Object.keys(jsonBody(res)), ['artifacts']);
});

test('GET 会话作品列表接受 1..100 的合法 limit 且空 limit 回落到默认 20', async () => {
  const { service, calls } = makeService({ listSessionArtifacts: () => [] });
  const handler = createImageStudioRouteHandler({ service });
  const cases = [
    ['?limit=1', 1],
    ['?limit=5', 5],
    ['?limit=37', 37],
    ['?limit=100', 100],
    ['?limit=', 20],
    ['', 20],
  ];
  for (const [query, expectedLimit] of cases) {
    const res = await invoke(handler, { method: 'GET', url: `${SESSION_URL}${query}` });
    assert.equal(res.status, 200, query);
    assert.deepStrictEqual(jsonBody(res), { artifacts: [] }, query);
    const lastCall = calls.listSessionArtifacts[calls.listSessionArtifacts.length - 1];
    assert.deepStrictEqual(lastCall, ['s1', { limit: expectedLimit }], query);
  }
  assert.equal(calls.listSessionArtifacts.length, cases.length);
});

test('GET 会话作品列表对非数字、0 与越界 limit 返回 400 INVALID_INPUT 且不调用 service', async () => {
  const { service, calls } = makeService();
  const logs = [];
  const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
  const rangeMessage = `limit 必须在 1..${MAX_SESSION_LIST_LIMIT} 之间`;
  const cases = [
    ['?limit=abc', 'limit 必须是正整数'],
    ['?limit=-1', 'limit 必须是正整数'],
    ['?limit=1.5', 'limit 必须是正整数'],
    ['?limit=1e2', 'limit 必须是正整数'],
    ['?limit=5px', 'limit 必须是正整数'],
    ['?limit=%205', 'limit 必须是正整数'],
    ['?limit=0', rangeMessage],
    ['?limit=000', rangeMessage],
    ['?limit=101', rangeMessage],
    ['?limit=1000', rangeMessage],
    ['?limit=999999999999999999999999', rangeMessage],
  ];
  for (const [query, expectedMessage] of cases) {
    const res = await invoke(handler, { method: 'GET', url: `${SESSION_URL}${query}` });
    assert.equal(res.status, 400, query);
    assert.equal(res.headers['cache-control'], 'no-store', query);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8', query);
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'), query);
    assert.deepStrictEqual(
      jsonBody(res),
      { error: { code: 'INVALID_INPUT', message: expectedMessage } },
      query,
    );
  }
  assert.equal(calls.listSessionArtifacts.length, 0);
  assert.deepStrictEqual(logs, []);
});

test('POST 标注在 content-type 非 application/json 时返回 415 UNSUPPORTED_MEDIA_TYPE', async () => {
  const { service, calls } = makeService();
  const logs = [];
  const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
  const cases = [
    { headers: {} },
    { headers: { 'content-type': '' } },
    { headers: { 'content-type': 'text/plain' } },
    { headers: { 'content-type': 'application/x-www-form-urlencoded' } },
    { headers: { 'content-type': 'multipart/form-data; boundary=abc' } },
    { headers: { 'content-type': 'application/xml' } },
  ];
  for (const { headers } of cases) {
    const res = await invoke(handler, {
      method: 'POST',
      url: ANNOTATIONS_URL,
      headers,
      body: '{"artifactId":"art_1"}',
    });
    assert.equal(res.status, 415, JSON.stringify(headers));
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'));
    assert.deepStrictEqual(jsonBody(res), {
      error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: '请求体必须是 application/json' },
    });
  }
  assert.equal(calls.createAnnotation.length, 0);
  assert.deepStrictEqual(logs, []);
});

test('POST 标注在 content-length 声明超过 maxBodyBytes 时返回 413 且不调用 service', async () => {
  const { service, calls } = makeService();
  const logs = [];
  const handler = createImageStudioRouteHandler({
    service,
    maxBodyBytes: 16,
    log: (line) => logs.push(line),
  });
  const expected = {
    error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大（上限 16 字节）' },
  };

  const oversized = await invoke(handler, {
    method: 'POST',
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json', 'content-length': '17' },
    body: '{"artifactId":"art_1"}',
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.headers['cache-control'], 'no-store');
  assert.equal(oversized.headers['content-type'], 'application/json; charset=utf-8');
  assert.deepStrictEqual(jsonBody(oversized), expected);

  const muchLarger = await invoke(handler, {
    method: 'POST',
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json', 'content-length': '999' },
  });
  assert.equal(muchLarger.status, 413);
  assert.deepStrictEqual(jsonBody(muchLarger), expected);

  assert.equal(calls.createAnnotation.length, 0);
  assert.deepStrictEqual(logs, []);
});

test('POST 标注的 content-length 等于上限或不是数字时不触发 413，仍按实际请求体校验', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service, maxBodyBytes: 16 });
  for (const contentLength of ['16', 'abc']) {
    const res = await invoke(handler, {
      method: 'POST',
      url: ANNOTATIONS_URL,
      headers: { 'content-type': 'application/json', 'content-length': contentLength },
      body: '{"a":1}',
    });
    assert.equal(res.status, 201, contentLength);
    const lastCall = calls.createAnnotation[calls.createAnnotation.length - 1];
    assert.deepStrictEqual(lastCall, [{ a: 1 }], contentLength);
  }
  assert.equal(calls.createAnnotation.length, 2);
});

test('POST 标注在流式请求体累计超过 maxBodyBytes 时返回 413 PAYLOAD_TOO_LARGE', async () => {
  const { service, calls } = makeService();
  const logs = [];
  const handler = createImageStudioRouteHandler({
    service,
    maxBodyBytes: 32,
    log: (line) => logs.push(line),
  });
  const expected = {
    error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大（上限 32 字节）' },
  };

  const bufferReq = createStreamReq({
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json' },
    chunks: [Buffer.alloc(20, 0x61), Buffer.alloc(12, 0x62), Buffer.alloc(1, 0x63)],
  });
  const bufferRes = createFakeRes();
  await handler(bufferReq, bufferRes, OWNER_PEER);
  assert.equal(bufferRes.status, 413);
  assert.equal(bufferRes.headers['cache-control'], 'no-store');
  assert.deepStrictEqual(jsonBody(bufferRes), expected);

  const stringReq = createStreamReq({
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json' },
    chunks: ['{"text":"', 'x'.repeat(30), '"}'],
  });
  const stringRes = createFakeRes();
  await handler(stringReq, stringRes, OWNER_PEER);
  assert.equal(stringRes.status, 413);
  assert.deepStrictEqual(jsonBody(stringRes), expected);

  assert.equal(calls.createAnnotation.length, 0);
  assert.deepStrictEqual(logs, []);
});

test('POST 标注的分块请求体恰好等于 maxBodyBytes 时成功并拼接所有分块', async () => {
  const body = `{"note":"${'x'.repeat(21)}"}`;
  assert.equal(Buffer.byteLength(body, 'utf8'), 32);
  const created = { id: 'ann_boundary', note: 'x'.repeat(21) };
  const { service, calls } = makeService({ createAnnotation: () => created });
  const handler = createImageStudioRouteHandler({ service, maxBodyBytes: 32 });
  const req = createStreamReq({
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json', 'content-length': '32' },
    chunks: [body.slice(0, 10), body.slice(10, 25), body.slice(25)],
  });
  const res = createFakeRes();
  await handler(req, res, OWNER_PEER);
  assert.equal(res.status, 201);
  assert.deepStrictEqual(calls.createAnnotation, [[{ note: 'x'.repeat(21) }]]);
  assert.deepStrictEqual(jsonBody(res), created);
});

test('POST 标注的请求体为空或仅空白时返回 400 INVALID_INPUT 且不调用 service', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service });
  const cases = [{ chunks: [] }, { body: '' }, { body: '   \n\t  ' }, { chunks: ['  ', '\n\t'] }];
  for (const payload of cases) {
    const res = await invoke(handler, {
      method: 'POST',
      url: ANNOTATIONS_URL,
      headers: { 'content-type': 'application/json' },
      ...payload,
    });
    assert.equal(res.status, 400, JSON.stringify(payload));
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepStrictEqual(jsonBody(res), {
      error: { code: 'INVALID_INPUT', message: '请求体不能为空' },
    });
  }
  assert.equal(calls.createAnnotation.length, 0);
});

test('POST 标注的请求体不是合法 JSON 时返回 400 INVALID_INPUT', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service });
  const bodies = ['{bad json', '{"artifactId": }', '{"a":1} trailing', "{'a':1}", 'undefined', '{"a":1'];
  for (const body of bodies) {
    const res = await invoke(handler, {
      method: 'POST',
      url: ANNOTATIONS_URL,
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(res.status, 400, body);
    assert.equal(res.headers['cache-control'], 'no-store', body);
    assert.deepStrictEqual(
      jsonBody(res),
      { error: { code: 'INVALID_INPUT', message: '请求体不是合法 JSON' } },
      body,
    );
  }
  assert.equal(calls.createAnnotation.length, 0);
});

test('POST 标注的请求体是合法 JSON 但非对象时返回 400 INVALID_INPUT', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service });
  const bodies = ['null', '[]', '[{"artifactId":"art_1"}]', '"text"', '123', '0', 'true', 'false'];
  for (const body of bodies) {
    const res = await invoke(handler, {
      method: 'POST',
      url: ANNOTATIONS_URL,
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(res.status, 400, body);
    assert.deepStrictEqual(
      jsonBody(res),
      { error: { code: 'INVALID_INPUT', message: '请求体必须是 JSON 对象' } },
      body,
    );
  }
  assert.equal(calls.createAnnotation.length, 0);
});

test('POST 标注成功时调用 service.createAnnotation 并返回 201 与创建结果', async () => {
  const requestBody = {
    artifactId: 'art_1',
    kind: 'rect',
    rect: { x0: 10, y0: 20, x1: 110, y1: 120 },
    instruction: '把框内杯子改成蓝色',
    tags: ['cup', 'blue'],
  };
  const created = { id: 'ann_42', artifactId: 'art_1', kind: 'rect', revision: 1 };
  const { service, calls } = makeService({ createAnnotation: () => created });
  const logs = [];
  const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
  const res = await invoke(handler, {
    method: 'POST',
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(requestBody),
  });
  assert.equal(res.status, 201);
  assert.deepStrictEqual(calls.createAnnotation, [[requestBody]]);
  assert.deepStrictEqual(jsonBody(res), created);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'));
  assert.deepStrictEqual(logs, []);
});

test('POST 标注接受大小写混合的 content-type、首尾空白与字符串分块请求体', async () => {
  const payload = { artifactId: 'art_1', kind: 'point', point: { x: 12, y: 34 }, label: '改成绿色' };
  const created = { id: 'ann_7', artifactId: 'art_1' };
  const { service, calls } = makeService({ createAnnotation: () => created });
  const handler = createImageStudioRouteHandler({ service });
  const text = `  ${JSON.stringify(payload)}  \n`;
  const res = await invoke(handler, {
    method: 'POST',
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'Application/JSON; charset=UTF-8' },
    chunks: [text.slice(0, 8), text.slice(8, 23), text.slice(23)],
  });
  assert.equal(res.status, 201);
  assert.deepStrictEqual(calls.createAnnotation, [[payload]]);
  assert.deepStrictEqual(jsonBody(res), created);
});

test('POST 标注在读取请求体出错或请求不可读时返回 400 INVALID_INPUT', async () => {
  const { service, calls } = makeService();
  const handler = createImageStudioRouteHandler({ service });

  const errored = await invoke(handler, {
    method: 'POST',
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json' },
    error: new Error('socket 中断'),
  });
  assert.equal(errored.status, 400);
  assert.equal(errored.headers['cache-control'], 'no-store');
  assert.deepStrictEqual(jsonBody(errored), {
    error: { code: 'INVALID_INPUT', message: '读取请求体失败' },
  });

  const notReadableReq = {
    method: 'POST',
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json' },
  };
  const notReadableRes = createFakeRes();
  await handler(notReadableReq, notReadableRes, OWNER_PEER);
  assert.equal(notReadableRes.status, 400);
  assert.deepStrictEqual(jsonBody(notReadableRes), {
    error: { code: 'INVALID_INPUT', message: '无法读取请求体' },
  });

  assert.equal(calls.createAnnotation.length, 0);
});

test('路由方法不允许时返回 405 并在 allow 头列出允许的方法', async () => {
  const { service, calls } = makeService();
  const logs = [];
  const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
  const cases = [
    { method: 'POST', url: DETAIL_URL, allow: 'GET', shown: 'POST' },
    { method: 'HEAD', url: DETAIL_URL, allow: 'GET', shown: 'HEAD' },
    { method: 'DELETE', url: DETAIL_URL, allow: 'GET', shown: 'DELETE' },
    { method: 'post', url: DETAIL_URL, allow: 'GET', shown: 'POST' },
    { method: 'POST', url: IMAGE_URL, allow: 'GET, HEAD', shown: 'POST' },
    { method: 'PUT', url: IMAGE_URL, allow: 'GET, HEAD', shown: 'PUT' },
    { method: 'DELETE', url: IMAGE_URL, allow: 'GET, HEAD', shown: 'DELETE' },
    { method: 'POST', url: SESSION_URL, allow: 'GET', shown: 'POST' },
    { method: 'GET', url: ANNOTATIONS_URL, allow: 'POST', shown: 'GET' },
    { method: 'PUT', url: ANNOTATIONS_URL, allow: 'POST', shown: 'PUT' },
    { method: 'DELETE', url: ANNOTATIONS_URL, allow: 'POST', shown: 'DELETE' },
  ];
  for (const { method, url, allow, shown } of cases) {
    const res = await invoke(handler, {
      method,
      url,
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const label = `${method} ${url}`;
    assert.equal(res.status, 405, label);
    assert.equal(res.headers.allow, allow, label);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8', label);
    assert.equal(res.headers['cache-control'], 'no-store', label);
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'), label);
    assert.deepStrictEqual(
      jsonBody(res),
      { error: { code: 'METHOD_NOT_ALLOWED', message: `不支持的请求方法：${shown}` } },
      label,
    );
  }
  assert.equal(calls.getArtifactDetail.length, 0);
  assert.equal(calls.readArtifactImage.length, 0);
  assert.equal(calls.listSessionArtifacts.length, 0);
  assert.equal(calls.createAnnotation.length, 0);
  assert.deepStrictEqual(logs, []);
});

test('未知路径、缺失段、多余段与超出前缀边界的请求返回 404 ROUTE_NOT_FOUND', async () => {
  const { service, calls } = makeService();
  const logs = [];
  const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
  const urls = [
    '/api/image-studio',
    '/api/image-studio/',
    '/api/image-studio/unknown',
    '/api/image-studio/artifacts',
    '/api/image-studio/artifacts/art_1/meta',
    '/api/image-studio/artifacts/art_1/image/extra',
    '/api/image-studio/sessions/s1',
    '/api/image-studio/sessions/s1/other',
    '/api/image-studio/annotations/extra',
    '/api/image-studio-other/artifacts/art_1',
    '/api/image-studioX',
    '/api/other/path',
    '/',
    '',
  ];
  for (const url of urls) {
    const res = await invoke(handler, { method: 'GET', url });
    assert.equal(res.status, 404, url);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8', url);
    assert.equal(res.headers['cache-control'], 'no-store', url);
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'), url);
    assert.deepStrictEqual(
      jsonBody(res),
      { error: { code: 'ROUTE_NOT_FOUND', message: '接口不存在' } },
      url,
    );
  }
  assert.equal(calls.getArtifactDetail.length, 0);
  assert.equal(calls.readArtifactImage.length, 0);
  assert.equal(calls.listSessionArtifacts.length, 0);
  assert.equal(calls.createAnnotation.length, 0);
  assert.deepStrictEqual(logs, []);
});

test('非法 URL 编码返回 400 INVALID_INPUT 且消息为 URL 编码非法', async () => {
  const { service, calls } = makeService();
  const logs = [];
  const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
  const urls = [
    '/api/image-studio/artifacts/%E0%A4%A',
    '/api/image-studio/artifacts/art_1/image/%',
    '/api/image-studio/sessions/%ZZ/artifacts',
    '/api/image-studio/%C0%AF',
    '/api/image-studio/artifacts/art_1%',
  ];
  for (const url of urls) {
    const res = await invoke(handler, { method: 'GET', url });
    assert.equal(res.status, 400, url);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8', url);
    assert.equal(res.headers['cache-control'], 'no-store', url);
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'), url);
    assert.deepStrictEqual(
      jsonBody(res),
      { error: { code: 'INVALID_INPUT', message: 'URL 编码非法' } },
      url,
    );
  }
  assert.equal(calls.getArtifactDetail.length, 0);
  assert.equal(calls.readArtifactImage.length, 0);
  assert.equal(calls.listSessionArtifacts.length, 0);
  assert.deepStrictEqual(logs, []);
});

test('service 抛出 ImageStudioError 时按错误码映射状态码，仅 5xx 记录日志并只公开标量 details', async () => {
  const cases = [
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
  assert.equal(cases.length, Object.keys(ERROR_CODES).length);
  for (const [code, expectedStatus] of cases) {
    const thrown = new ImageStudioError(code, `错误-${code}`, {
      field: 'x',
      count: 2,
      flag: false,
      empty: null,
      nested: { a: 1 },
      list: [1, 2],
      fn: () => {},
    });
    const { service } = makeService({
      getArtifactDetail: () => {
        throw thrown;
      },
    });
    const logs = [];
    const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
    const res = await invoke(handler, { method: 'GET', url: DETAIL_URL });
    assert.equal(res.status, expectedStatus, code);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8', code);
    assert.equal(res.headers['cache-control'], 'no-store', code);
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'), code);
    assert.deepStrictEqual(
      jsonBody(res),
      {
        error: {
          code,
          message: `错误-${code}`,
          details: { field: 'x', count: 2, flag: false, empty: null },
        },
      },
      code,
    );
    if (expectedStatus >= 500) {
      assert.deepStrictEqual(logs, [`图片工坊路由处理失败：${thrown.stack}`], code);
    } else {
      assert.deepStrictEqual(logs, [], code);
    }
  }
});

test('图片、会话列表与标注路由的 service 异常同样经统一错误处理返回精确错误体', async () => {
  const thrownImage = new ImageStudioError(ERROR_CODES.ATTACHMENT_FAILED, '读取附件失败', {
    artifactId: 'art_1',
    retryable: true,
    reason: 'missing',
    nested: { path: '\x43:\\secret\\x.png' },
    list: [1],
  });
  {
    const { service } = makeService({
      readArtifactImage: () => {
        throw thrownImage;
      },
    });
    const logs = [];
    const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
    const res = await invoke(handler, { method: 'GET', url: IMAGE_URL });
    assert.equal(res.status, 502);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepStrictEqual(jsonBody(res), {
      error: {
        code: 'ATTACHMENT_FAILED',
        message: '读取附件失败',
        details: { artifactId: 'art_1', retryable: true, reason: 'missing' },
      },
    });
    assert.equal(res.body.includes('secret'), false);
    assert.deepStrictEqual(logs, [`图片工坊路由处理失败：${thrownImage.stack}`]);
  }

  {
    const thrownSession = new ImageStudioError(ERROR_CODES.SESSION_MISMATCH, '会话不匹配');
    const { service } = makeService({
      listSessionArtifacts: () => {
        throw thrownSession;
      },
    });
    const logs = [];
    const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
    const res = await invoke(handler, { method: 'GET', url: SESSION_URL });
    assert.equal(res.status, 400);
    assert.deepStrictEqual(jsonBody(res), {
      error: { code: 'SESSION_MISMATCH', message: '会话不匹配' },
    });
    assert.deepStrictEqual(logs, []);
  }

  {
    const thrownAnnotation = new ImageStudioError(ERROR_CODES.ANNOTATION_MISMATCH, '标注与作品不匹配');
    const { service, calls } = makeService({
      createAnnotation: () => {
        throw thrownAnnotation;
      },
    });
    const logs = [];
    const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
    const res = await invoke(handler, {
      method: 'POST',
      url: ANNOTATIONS_URL,
      headers: { 'content-type': 'application/json' },
      body: '{"artifactId":"art_1"}',
    });
    assert.equal(res.status, 400);
    assert.deepStrictEqual(calls.createAnnotation, [[{ artifactId: 'art_1' }]]);
    assert.deepStrictEqual(jsonBody(res), {
      error: { code: 'ANNOTATION_MISMATCH', message: '标注与作品不匹配' },
    });
    assert.deepStrictEqual(logs, []);
  }
});

test('service 抛出普通 Error 或非错误值时返回 500 INTERNAL_ERROR，日志记录原始信息且响应不泄露内部细节', async () => {
  const secretPath = '\x46:\\secret\\private\\db.sqlite';
  const cases = [
    { thrown: new Error(`连接失败 ${secretPath}`) },
    { thrown: new TypeError(`类型异常 ${secretPath}`) },
    { thrown: 'raw failure string' },
    { thrown: 42 },
    { thrown: null },
  ];
  for (const { thrown } of cases) {
    const { service } = makeService({
      getArtifactDetail: () => {
        throw thrown;
      },
    });
    const logs = [];
    const handler = createImageStudioRouteHandler({ service, log: (line) => logs.push(line) });
    const res = await invoke(handler, { method: 'GET', url: DETAIL_URL });
    assert.equal(res.status, 500);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['content-length'], Buffer.byteLength(res.body, 'utf8'));
    assert.deepStrictEqual(jsonBody(res), {
      error: { code: 'INTERNAL_ERROR', message: '插件内部错误，请查看对话或重试' },
    });
    assert.equal(res.body.includes('secret'), false);
    assert.equal(res.body.includes('INTERNAL_ERROR'), true);
    assert.deepStrictEqual(logs, [`图片工坊路由处理失败：${thrown?.stack || thrown}`]);
  }
});

test('日志函数抛错时不影响 500 错误响应返回', async () => {
  const thrown = new Error('service 崩溃');
  const { service } = makeService({
    getArtifactDetail: () => {
      throw thrown;
    },
  });
  const logCalls = [];
  const handler = createImageStudioRouteHandler({
    service,
    log: (line) => {
      logCalls.push(line);
      throw new Error('日志写入失败');
    },
  });
  const res = await invoke(handler, { method: 'GET', url: DETAIL_URL });
  assert.deepStrictEqual(logCalls, [`图片工坊路由处理失败：${thrown.stack}`]);
  assert.equal(logCalls.length, 1);
  assert.equal(res.status, 500);
  assert.deepStrictEqual(jsonBody(res), {
    error: { code: 'INTERNAL_ERROR', message: '插件内部错误，请查看对话或重试' },
  });
});

test('registerImageStudioRoutes 调用 webServer.register 一次并注册 prefix 路由、返回 disposer', async () => {
  const registered = [];
  const disposer = () => {};
  const webServer = {
    register(definition) {
      registered.push(definition);
      return disposer;
    },
  };
  const detail = { artifact: { id: 'art_1', version: 1 } };
  const logs = [];
  const { service, calls } = makeService({
    getArtifactDetail: () => detail,
    createAnnotation: () => ({ id: 'ann_1' }),
  });
  const returned = registerImageStudioRoutes(webServer, service, {
    maxBodyBytes: 8,
    log: (line) => logs.push(line),
  });
  assert.strictEqual(returned, disposer);
  assert.equal(registered.length, 1);
  const definition = registered[0];
  assert.deepStrictEqual(Object.keys(definition).sort(), ['auth', 'handler', 'kind', 'path']);
  assert.equal(definition.kind, 'prefix');
  assert.equal(definition.path, '/api/image-studio');
  assert.equal(definition.path, ROUTE_PREFIX);
  assert.equal(definition.auth, 'required');
  assert.equal(typeof definition.handler, 'function');

  const detailReq = createFakeReq({ method: 'GET', url: DETAIL_URL });
  const detailRes = createFakeRes();
  await definition.handler(detailReq, detailRes, OWNER_PEER);
  assert.equal(detailRes.status, 200);
  assert.deepStrictEqual(jsonBody(detailRes), detail);
  assert.deepStrictEqual(calls.getArtifactDetail, [['art_1']]);

  const tooLargeReq = createFakeReq({
    method: 'POST',
    url: ANNOTATIONS_URL,
    headers: { 'content-type': 'application/json', 'content-length': '9' },
  });
  const tooLargeRes = createFakeRes();
  await definition.handler(tooLargeReq, tooLargeRes, OWNER_PEER);
  assert.equal(tooLargeRes.status, 413);
  assert.deepStrictEqual(jsonBody(tooLargeRes), {
    error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大（上限 8 字节）' },
  });
  assert.equal(calls.createAnnotation.length, 0);
  assert.deepStrictEqual(logs, []);
});

test('registerImageStudioRoutes 拒绝非法 webServer 或 service，且不调用 register', () => {
  const { service } = makeService();
  const invalidWebServers = [undefined, null, {}, { register: null }, { register: 'fn' }];
  for (const webServer of invalidWebServers) {
    assert.throws(
      () => registerImageStudioRoutes(webServer, service),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.equal(error.message, 'webServer 必填');
        return true;
      },
    );
  }
  let registerCalls = 0;
  const webServer = {
    register() {
      registerCalls += 1;
      return () => {};
    },
  };
  for (const missingService of [undefined, null, 0]) {
    assert.throws(
      () => registerImageStudioRoutes(webServer, missingService),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.equal(error.message, 'service 必填');
        return true;
      },
    );
  }
  assert.equal(registerCalls, 0);
  assert.equal(typeof registerImageStudioRoutes(webServer, service), 'function');
  assert.equal(registerCalls, 1);
});
