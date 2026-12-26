// ComfyUI HTTP 客户端单元测试：全部使用注入的 fake fetchImpl，零真实网络、零随机数、零真实时钟依赖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createComfyClient, normalizeQueue } from '../src/host/comfy-client.js';
import { ImageStudioError, ERROR_CODES } from '../src/host/errors.js';

const BASE = 'http://comfy.test:8188';

function createResponse({
  status = 200,
  ok,
  body = '',
  contentType = 'application/json',
  bytes = null,
  textError = null,
  arrayBufferError = null,
} = {}) {
  return {
    ok: ok ?? (status >= 200 && status < 300),
    status,
    headers: {
      get(name) {
        return String(name).toLowerCase() === 'content-type' ? contentType : null;
      },
    },
    async text() {
      if (textError) throw textError;
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
    async arrayBuffer() {
      if (arrayBufferError) throw arrayBufferError;
      const source = bytes ?? new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body));
      return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
    },
  };
}

function createFetcher(responses) {
  const calls = [];
  const queue = Array.isArray(responses) ? [...responses] : [responses];
  async function fetchImpl(url, init = {}) {
    calls.push({ url, init });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (typeof next === 'function') return next(url, init);
    if (next instanceof Error) throw next;
    return next;
  }
  return { fetchImpl, calls };
}

function createClient(responses, options = {}) {
  const fetcher = createFetcher(responses);
  const client = createComfyClient({ baseUrl: BASE, fetchImpl: fetcher.fetchImpl, ...options });
  return { client, calls: fetcher.calls };
}

test('normalizeQueue 解析数组与对象条目、保留字段与冻结结构', () => {
  const queue = normalizeQueue({
    queue_running: [
      [12, 'run-1', { prompt: 'a' }, {}, ['out']],
      { number: 4, prompt_id: 'run-2', promptId: 'ignored', prompt: { b: 2 }, extra: 'ignored' },
    ],
    queue_pending: [
      [0, '', null],
      { promptId: 'pend-1' },
      { number: 7, prompt_id: 'pend-2', promptId: 'lost', prompt: { c: 3 } },
    ],
  });
  assert.deepEqual(queue, {
    running: [
      { number: 12, promptId: 'run-1', prompt: { prompt: 'a' } },
      { number: 4, promptId: 'run-2', prompt: { b: 2 } },
    ],
    pending: [
      { number: 0, promptId: '', prompt: null },
      { number: null, promptId: 'pend-1', prompt: null },
      { number: 7, promptId: 'pend-2', prompt: { c: 3 } },
    ],
  });
  assert.ok(Object.isFrozen(queue));
  assert.ok(Object.isFrozen(queue.running));
  assert.ok(Object.isFrozen(queue.pending));
});

test('normalizeQueue 对空数据和非法条目返回空列表与全 null 字段', () => {
  assert.deepEqual(normalizeQueue(undefined), { running: [], pending: [] });
  assert.deepEqual(normalizeQueue(null), { running: [], pending: [] });
  assert.deepEqual(normalizeQueue({}), { running: [], pending: [] });
  const queue = normalizeQueue({
    queue_running: [[], null, 'text', 42, {}],
    queue_pending: [{ number: null, prompt_id: null }, [undefined, undefined, undefined]],
  });
  assert.deepEqual(queue.running, [
    { number: null, promptId: null, prompt: null },
    { number: null, promptId: null, prompt: null },
    { number: null, promptId: null, prompt: null },
    { number: null, promptId: null, prompt: null },
    { number: null, promptId: null, prompt: null },
  ]);
  assert.deepEqual(queue.pending, [
    { number: null, promptId: null, prompt: null },
    { number: null, promptId: null, prompt: null },
  ]);
  assert.ok(Object.isFrozen(queue));
});

test('createComfyClient 校验 fetchImpl、暴露去尾斜杠的 baseUrl 与默认地址', async () => {
  assert.throws(
    () => createComfyClient({ fetchImpl: 'nope' }),
    (err) => err instanceof TypeError && err.message === 'fetchImpl 必须是函数',
  );
  assert.throws(
    () => createComfyClient({ fetchImpl: null }),
    (err) => err instanceof TypeError && err.message === 'fetchImpl 必须是函数',
  );

  const { client, calls } = createClient([createResponse({ body: { system: {} } })], { baseUrl: 'http://comfy.test:8188///' });
  assert.equal(client.baseUrl, 'http://comfy.test:8188');
  await client.systemStats();
  assert.equal(calls[0].url, 'http://comfy.test:8188/system_stats');

  const defaultCalls = [];
  const defaultClient = createComfyClient({
    fetchImpl: async (url, init) => {
      defaultCalls.push({ url, init });
      return createResponse({ body: { system: {} } });
    },
  });
  assert.equal(defaultClient.baseUrl, 'http://127.0.0.1:8188');
  await defaultClient.systemStats();
  assert.equal(defaultCalls[0].url, 'http://127.0.0.1:8188/system_stats');
});

test('systemStats 以 GET 请求 /system_stats 并返回解析后的 JSON', async () => {
  const payload = { system: { os: 'nt', ram_total: 1024 }, devices: [{ name: 'cuda:0', vram_total: 8192 }] };
  const { client, calls } = createClient([createResponse({ body: payload })]);
  const result = await client.systemStats();
  assert.deepEqual(result, payload);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/system_stats`);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(calls[0].init.headers, undefined);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('objectInfo 以 GET 请求 /object_info 并返回节点定义对象', async () => {
  const payload = {
    UNETLoader: { input: { required: { unet_name: [['z-image-turbo-fp8.safetensors']] } } },
    VAELoader: { input: { required: { vae_name: [['ae.safetensors']] } } },
  };
  const { client, calls } = createClient([createResponse({ body: payload })]);
  const result = await client.objectInfo();
  assert.deepEqual(result, payload);
  assert.equal(calls[0].url, `${BASE}/object_info`);
  assert.equal(calls[0].init.method, 'GET');
});

test('getQueue 以 GET 请求 /queue 并返回归一化后的冻结队列', async () => {
  const payload = {
    queue_running: [[1, 'run-1', {}, {}, []]],
    queue_pending: [[2, 'pend-2', {}], { number: 3, prompt_id: 'pend-3', prompt: {} }],
  };
  const { client, calls } = createClient([createResponse({ body: payload })]);
  const queue = await client.getQueue();
  assert.deepEqual(queue, {
    running: [{ number: 1, promptId: 'run-1', prompt: {} }],
    pending: [
      { number: 2, promptId: 'pend-2', prompt: {} },
      { number: 3, promptId: 'pend-3', prompt: {} },
    ],
  });
  assert.ok(Object.isFrozen(queue));
  assert.ok(Object.isFrozen(queue.running));
  assert.ok(Object.isFrozen(queue.pending));
  assert.equal(calls[0].url, `${BASE}/queue`);
  assert.equal(calls[0].init.method, 'GET');
});

test('getHistory 对 promptId 做 URL 编码并请求 /history/<id>', async () => {
  const payload = { 'p/1 x': { status: { completed: true }, outputs: {} } };
  const { client, calls } = createClient([createResponse({ body: payload })]);
  const result = await client.getHistory('p/1 x');
  assert.deepEqual(result, payload);
  assert.equal(calls[0].url, `${BASE}/history/p%2F1%20x`);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);
});

test('submitPrompt 以 POST JSON 提交 workflow 与 client_id 并返回冻结结果', async () => {
  const workflow = {
    1: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
    2: { class_type: 'PreviewImage', inputs: { images: ['1', 0] } },
  };
  const { client, calls } = createClient([createResponse({ body: { prompt_id: 'p-1', number: 3, node_errors: {} } })]);
  const result = await client.submitPrompt(workflow);
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(result, { promptId: 'p-1', number: 3, nodeErrors: {} });
  const { url, init } = calls[0];
  assert.equal(url, `${BASE}/prompt`);
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'content-type': 'application/json' });
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(init.body), { prompt: workflow, client_id: 'dsh-image-studio' });

  const custom = createClient([createResponse({ body: { prompt_id: 'p-2' } })]);
  const second = await custom.client.submitPrompt(workflow, { clientId: 'client-xyz' });
  assert.deepEqual(second, { promptId: 'p-2', number: null, nodeErrors: null });
  assert.deepEqual(JSON.parse(custom.calls[0].init.body), { prompt: workflow, client_id: 'client-xyz' });
});

test('submitPrompt 将 /prompt 的 HTTP 4xx 映射为 COMFY_REJECTED、HTTP 5xx 映射为 COMFY_HTTP_ERROR', async () => {
  const workflow = { 1: { class_type: 'PreviewImage', inputs: {} } };

  const badRequest = createClient([createResponse({ status: 400, body: { error: { message: 'invalid prompt' }, node_errors: { 2: { errors: ['missing'] } } } })]);
  await assert.rejects(badRequest.client.submitPrompt(workflow), (err) => {
    assert.ok(err instanceof ImageStudioError);
    assert.equal(err.code, 'COMFY_REJECTED');
    assert.equal(err.code, ERROR_CODES.COMFY_REJECTED);
    assert.equal(err.message, 'ComfyUI 返回 HTTP 400：invalid prompt');
    assert.deepEqual(err.details, { status: 400, path: '/prompt' });
    return true;
  });

  const plainText = createClient([createResponse({ status: 403, body: 'Forbidden' })]);
  await assert.rejects(plainText.client.submitPrompt(workflow), (err) => {
    assert.equal(err.code, 'COMFY_REJECTED');
    assert.equal(err.message, 'ComfyUI 返回 HTTP 403：Forbidden');
    assert.deepEqual(err.details, { status: 403, path: '/prompt' });
    return true;
  });

  const stringError = createClient([createResponse({ status: 429, body: { error: 'too many requests' } })]);
  await assert.rejects(stringError.client.submitPrompt(workflow), (err) => {
    assert.equal(err.code, 'COMFY_REJECTED');
    assert.equal(err.message, 'ComfyUI 返回 HTTP 429：too many requests');
    return true;
  });

  const serverError = createClient([createResponse({ status: 500, body: { error: { message: 'internal boom' } } })]);
  await assert.rejects(serverError.client.submitPrompt(workflow), (err) => {
    assert.ok(err instanceof ImageStudioError);
    assert.equal(err.code, 'COMFY_HTTP_ERROR');
    assert.equal(err.code, ERROR_CODES.COMFY_HTTP_ERROR);
    assert.equal(err.message, 'ComfyUI 返回 HTTP 500：internal boom');
    assert.deepEqual(err.details, { status: 500, path: '/prompt' });
    return true;
  });
});

test('submitPrompt 对 node_errors、error 字段、缺失 prompt_id 的响应抛出 COMFY_REJECTED', async () => {
  const workflow = { 1: { class_type: 'PreviewImage', inputs: {} } };

  const nodeErrors = createClient([createResponse({ body: { prompt_id: 'p-1', number: 1, node_errors: { 5: { errors: ['bad input'] } } } })]);
  await assert.rejects(nodeErrors.client.submitPrompt(workflow), (err) => {
    assert.equal(err.code, 'COMFY_REJECTED');
    assert.equal(err.message, 'ComfyUI 拒绝了工作流：节点校验未通过');
    assert.deepEqual(err.details, { nodeErrors: true });
    return true;
  });

  const errorField = createClient([createResponse({ body: { error: { type: 'prompt_outputs_failed_validation', message: 'bad' } } })]);
  await assert.rejects(errorField.client.submitPrompt(workflow), (err) => {
    assert.equal(err.code, 'COMFY_REJECTED');
    assert.equal(err.message, 'ComfyUI 拒绝了工作流：{"type":"prompt_outputs_failed_validation","message":"bad"}');
    assert.equal(err.details, undefined);
    return true;
  });

  const missingId = createClient([createResponse({ body: { number: 2 } })]);
  await assert.rejects(missingId.client.submitPrompt(workflow), (err) => {
    assert.equal(err.code, 'COMFY_REJECTED');
    assert.equal(err.message, 'ComfyUI /prompt 未返回 prompt_id');
    return true;
  });

  const emptyId = createClient([createResponse({ body: { prompt_id: '', number: 2 } })]);
  await assert.rejects(
    emptyId.client.submitPrompt(workflow),
    (err) => err.code === 'COMFY_REJECTED' && err.message === 'ComfyUI /prompt 未返回 prompt_id',
  );
});

test('非 /prompt 路径的 4xx 响应抛出 COMFY_HTTP_ERROR 而非 COMFY_REJECTED', async () => {
  const { client } = createClient([createResponse({ status: 404, body: { error: 'not found' } })]);
  await assert.rejects(client.getHistory('missing-id'), (err) => {
    assert.ok(err instanceof ImageStudioError);
    assert.equal(err.code, 'COMFY_HTTP_ERROR');
    assert.equal(err.message, 'ComfyUI 返回 HTTP 404：not found');
    assert.deepEqual(err.details, { status: 404, path: '/history/missing-id' });
    return true;
  });
});

test('非法 JSON 响应抛 COMFY_HTTP_ERROR，网络异常与读取失败抛 BACKEND_UNAVAILABLE', async () => {
  const invalidJson = createClient([createResponse({ body: 'not-json' })]);
  await assert.rejects(invalidJson.client.systemStats(), (err) => {
    assert.ok(err instanceof ImageStudioError);
    assert.equal(err.code, 'COMFY_HTTP_ERROR');
    assert.equal(err.message, 'ComfyUI 响应不是合法 JSON：/system_stats');
    assert.deepEqual(err.details, { path: '/system_stats' });
    return true;
  });

  const network = createClient([new TypeError('fetch failed')]);
  await assert.rejects(network.client.systemStats(), (err) => {
    assert.ok(err instanceof ImageStudioError);
    assert.equal(err.code, 'BACKEND_UNAVAILABLE');
    assert.equal(err.message, `无法连接 ComfyUI 后端（${BASE}）：fetch failed`);
    assert.equal(err.details, undefined);
    return true;
  });

  const nonErrorThrow = createClient([async () => { throw 'socket down'; }]);
  await assert.rejects(
    nonErrorThrow.client.systemStats(),
    (err) => err.code === 'BACKEND_UNAVAILABLE' && err.message === `无法连接 ComfyUI 后端（${BASE}）：socket down`,
  );

  const readFail = createClient([createResponse({ body: '', textError: new Error('stream closed') })]);
  await assert.rejects(
    readFail.client.systemStats(),
    (err) => err.code === 'BACKEND_UNAVAILABLE' && err.message === '读取 ComfyUI 响应失败',
  );

  const truncated = createClient([createResponse({ status: 500, body: 'x'.repeat(600) })]);
  await assert.rejects(truncated.client.systemStats(), (err) => {
    assert.equal(err.code, 'COMFY_HTTP_ERROR');
    assert.equal(err.message, `ComfyUI 返回 HTTP 500：${'x'.repeat(500)}`);
    assert.deepEqual(err.details, { status: 500, path: '/system_stats' });
    return true;
  });

  const plainMessage = createClient([createResponse({ status: 502, body: { message: 'bad gateway upstream' } })]);
  await assert.rejects(plainMessage.client.systemStats(), (err) => {
    assert.equal(err.code, 'COMFY_HTTP_ERROR');
    assert.equal(err.message, 'ComfyUI 返回 HTTP 502：bad gateway upstream');
    return true;
  });
});

test('传入已中止 signal 时所有方法直接抛 ABORTED 且不发起请求', async () => {
  const controller = new AbortController();
  controller.abort();
  const { client, calls } = createClient([createResponse({ body: {} })]);
  const workflow = { 1: { class_type: 'PreviewImage', inputs: {} } };
  const invocations = [
    () => client.systemStats(controller.signal),
    () => client.objectInfo(controller.signal),
    () => client.getQueue(controller.signal),
    () => client.getHistory('p-1', controller.signal),
    () => client.submitPrompt(workflow, { signal: controller.signal }),
    () => client.uploadImage({ data: new Uint8Array([1]), filename: 'a.png', signal: controller.signal }),
    () => client.viewImage({ filename: 'a.png' }, controller.signal),
    () => client.free(controller.signal),
    () => client.interrupt('p-1', controller.signal),
    () => client.deleteQueued(['p-1'], controller.signal),
  ];
  for (const invoke of invocations) {
    await assert.rejects(invoke(), (err) => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, ERROR_CODES.ABORTED);
      assert.equal(err.code, 'ABORTED');
      assert.equal(err.message, '已取消');
      return true;
    });
  }
  assert.deepEqual(calls, []);
});

test('请求进行中 signal 中止会中止底层 fetch 并抛 ABORTED；fetch 自身抛 AbortError 也映射为 ABORTED', async () => {
  const calls = [];
  let observedSignal = null;
  const fetchImpl = (url, init) => {
    calls.push({ url, init });
    observedSignal = init.signal;
    return new Promise((resolve, reject) => {
      const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (init.signal.aborted) {
        fail();
        return;
      }
      init.signal.addEventListener('abort', fail, { once: true });
    });
  };
  const client = createComfyClient({ baseUrl: BASE, fetchImpl });
  const controller = new AbortController();
  const pending = client.systemStats(controller.signal);
  const assertion = assert.rejects(pending, (err) => {
    assert.equal(err.name, 'AbortError');
    assert.equal(err.code, 'ABORTED');
    assert.equal(err.message, '已取消');
    return true;
  });
  assert.ok(observedSignal instanceof AbortSignal);
  assert.notStrictEqual(observedSignal, controller.signal);
  assert.equal(observedSignal.aborted, false);
  controller.abort();
  await assertion;
  assert.equal(observedSignal.aborted, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/system_stats`);

  const abortLike = Object.assign(new Error('aborted by transport'), { name: 'AbortError' });
  const second = createClient([async () => { throw abortLike; }]);
  await assert.rejects(second.client.getQueue(), (err) => {
    assert.equal(err.name, 'AbortError');
    assert.equal(err.code, 'ABORTED');
    assert.equal(err.message, '已取消');
    return true;
  });
});

test('uploadImage 构造包含 type/subfolder/overwrite/image 的 FormData 并解析返回的 name/subfolder/type', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const { client, calls } = createClient([
    createResponse({ body: { name: 'srv_name.png', subfolder: 'returned\\sub\\dir/', type: 'input' } }),
  ]);
  const result = await client.uploadImage({ data: bytes, filename: 'input_001.png', subfolder: 'batch/one', overwrite: false });
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(result, { name: 'srv_name.png', subfolder: 'returned/sub/dir', type: 'input' });

  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, `${BASE}/upload/image`);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers, undefined);
  assert.ok(init.signal instanceof AbortSignal);
  const body = init.body;
  assert.ok(body instanceof FormData);
  assert.deepEqual([...body.keys()], ['type', 'subfolder', 'overwrite', 'image']);
  assert.equal(body.get('type'), 'input');
  assert.equal(body.get('subfolder'), 'batch/one');
  assert.equal(body.get('overwrite'), 'false');
  const file = body.get('image');
  assert.equal(file.name, 'input_001.png');
  assert.equal(file.type, 'image/png');
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
});

test('uploadImage 在服务端响应缺字段时回退入参或默认值，并保留服务端返回的空 subfolder', async () => {
  const first = createClient([createResponse({ body: {} })]);
  const fallback = await first.client.uploadImage({ data: new Uint8Array([9, 8]), filename: 'fallback.png', subfolder: 'pre/sub' });
  assert.deepEqual(fallback, { name: 'fallback.png', subfolder: 'pre/sub', type: 'input' });
  const firstBody = first.calls[0].init.body;
  assert.equal(firstBody.get('overwrite'), 'true');
  assert.equal(firstBody.get('image').name, 'fallback.png');
  assert.deepEqual(new Uint8Array(await firstBody.get('image').arrayBuffer()), new Uint8Array([9, 8]));

  const second = createClient([createResponse({ body: { name: '', subfolder: '', type: 'temp' } })]);
  const explicit = await second.client.uploadImage({ data: new Uint8Array([1]), filename: 'x.png', subfolder: 'pre' });
  assert.deepEqual(explicit, { name: 'x.png', subfolder: '', type: 'temp' });
  assert.equal(second.calls[0].init.body.get('subfolder'), 'pre');
});

test('viewImage 返回 Uint8Array 字节与 contentType，并正确编码查询参数', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { client, calls } = createClient([createResponse({ bytes: png, contentType: 'image/png' })]);
  const result = await client.viewImage({ filename: 'out 1.png', subfolder: 'sub/dir', type: 'temp' });
  assert.ok(Object.isFrozen(result));
  assert.ok(result.bytes instanceof Uint8Array);
  assert.deepEqual(result.bytes, png);
  assert.equal(result.contentType, 'image/png');
  assert.equal(calls[0].url, `${BASE}/view?filename=out+1.png&subfolder=sub%2Fdir&type=temp`);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);

  const defaults = createClient([createResponse({ bytes: png, contentType: 'image/png' })]);
  const second = await defaults.client.viewImage({ filename: 'x.png' });
  assert.deepEqual(second.bytes, png);
  assert.equal(second.contentType, 'image/png');
  assert.equal(defaults.calls[0].url, `${BASE}/view?filename=x.png&subfolder=&type=output`);
});

test('viewImage 缺少 filename 时抛 OUTPUT_MISSING 且不发起请求', async () => {
  const { client, calls } = createClient([createResponse({ bytes: new Uint8Array([1]) })]);
  for (const bad of [undefined, null, '', 123, {}, []]) {
    await assert.rejects(client.viewImage({ filename: bad }), (err) => {
      assert.ok(err instanceof ImageStudioError);
      assert.equal(err.code, 'OUTPUT_MISSING');
      assert.equal(err.code, ERROR_CODES.OUTPUT_MISSING);
      assert.equal(err.message, 'ComfyUI 输出缺少文件名');
      return true;
    });
  }
  await assert.rejects(client.viewImage(), (err) => err.code === 'OUTPUT_MISSING' && err.message === 'ComfyUI 输出缺少文件名');
  assert.deepEqual(calls, []);
});

test('viewImage 在 HTTP 错误与二进制读取失败时抛出 COMFY_HTTP_ERROR 与 BACKEND_UNAVAILABLE', async () => {
  const serverError = createClient([createResponse({ status: 500, body: 'server error' })]);
  await assert.rejects(serverError.client.viewImage({ filename: 'x.png' }), (err) => {
    assert.ok(err instanceof ImageStudioError);
    assert.equal(err.code, 'COMFY_HTTP_ERROR');
    assert.equal(err.message, 'ComfyUI 返回 HTTP 500：/view?filename=x.png&subfolder=&type=output');
    assert.deepEqual(err.details, { status: 500, path: '/view?filename=x.png&subfolder=&type=output' });
    return true;
  });

  const broken = createClient([createResponse({ bytes: new Uint8Array([1]), arrayBufferError: new Error('stream broken') })]);
  await assert.rejects(broken.client.viewImage({ filename: 'x.png' }), (err) => {
    assert.ok(err instanceof ImageStudioError);
    assert.equal(err.code, 'BACKEND_UNAVAILABLE');
    assert.equal(err.message, '读取 ComfyUI 响应失败');
    return true;
  });
});

test('free/interrupt/deleteQueued 使用正确的路径、方法与 JSON 请求体并返回 true', async () => {
  const { client, calls } = createClient([createResponse({ body: '' })]);
  const controller = new AbortController();

  assert.equal(await client.free(controller.signal), true);
  assert.equal(await client.interrupt('pid-9', controller.signal), true);
  assert.equal(await client.interrupt('', controller.signal), true);
  assert.equal(await client.interrupt(undefined, controller.signal), true);
  assert.equal(await client.deleteQueued(['p-1', 'p-2'], controller.signal), true);
  assert.equal(await client.deleteQueued('p-3', controller.signal), true);

  assert.deepEqual(calls.map((c) => c.url), [
    `${BASE}/free`,
    `${BASE}/interrupt`,
    `${BASE}/interrupt`,
    `${BASE}/interrupt`,
    `${BASE}/queue`,
    `${BASE}/queue`,
  ]);
  for (const call of calls) {
    assert.equal(call.init.method, 'POST');
    assert.deepEqual(call.init.headers, { 'content-type': 'application/json' });
    assert.ok(call.init.signal instanceof AbortSignal);
  }
  assert.deepEqual(calls.map((c) => c.init.body), [
    '{"unload_models":true,"free_memory":true}',
    '{"prompt_id":"pid-9"}',
    '{}',
    '{}',
    '{"delete":["p-1","p-2"]}',
    '{"delete":["p-3"]}',
  ]);
});
