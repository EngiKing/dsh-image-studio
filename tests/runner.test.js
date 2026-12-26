// Host 工作流执行器单元测试：全部注入 fake client、fake sleep 与固定时钟，零网络、零子进程、零随机数。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeHistoryEntry,
  pickOutputImage,
  cancelOwnPrompt,
  runComfyWorkflow,
} from '../src/host/runner.js';
import { ImageStudioError, ERROR_CODES } from '../src/host/errors.js';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SIMPLE_WORKFLOW = Object.freeze({
  1: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
  2: { class_type: 'PreviewImage', inputs: { images: ['1', 0] } },
});

function createClock(start = 1000) {
  let current = start;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
    },
  };
}

function createSleeper(clock) {
  const sleeps = [];
  const sleep = async (ms, signal) => {
    sleeps.push({ ms, signal });
    if (clock) clock.advance(ms);
  };
  return { sleep, sleeps };
}

function completedEntry(images = [{ filename: 'DSH_Studio_00001_.png', subfolder: '', type: 'output' }], nodeId = '2') {
  return {
    status: { status_str: 'success', completed: true, messages: [] },
    outputs: { [nodeId]: { images } },
  };
}

function createFakeClient(config = {}) {
  const calls = [];
  const historyList = Array.isArray(config.history) ? [...config.history] : [];
  const submitImpl = typeof config.submit === 'function'
    ? config.submit
    : async () => config.submitResult ?? { promptId: 'pid-1', number: 7, nodeErrors: null };
  const historyImpl = typeof config.history === 'function'
    ? config.history
    : async (promptId, signal, index) => {
      const next = historyList.length === 0 ? {} : historyList[Math.min(index, historyList.length - 1)];
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next(promptId, signal, index) : next;
    };
  const viewDefault = config.view ?? { bytes: PNG_BYTES, contentType: 'image/png' };
  const viewImpl = typeof config.view === 'function'
    ? config.view
    : async () => {
      if (viewDefault instanceof Error) throw viewDefault;
      return viewDefault;
    };
  const queueDefault = config.queue ?? { running: [], pending: [] };
  const queueImpl = typeof config.queue === 'function'
    ? config.queue
    : async () => {
      if (queueDefault instanceof Error) throw queueDefault;
      return queueDefault;
    };
  let historyIndex = 0;
  const client = {
    async submitPrompt(workflow, options) {
      calls.push({ method: 'submitPrompt', workflow, options });
      return submitImpl(workflow, options);
    },
    async getHistory(promptId, signal) {
      calls.push({ method: 'getHistory', promptId, signal });
      const index = historyIndex;
      historyIndex += 1;
      return historyImpl(promptId, signal, index);
    },
    async viewImage(image, signal) {
      calls.push({ method: 'viewImage', image, signal });
      return viewImpl(image, signal);
    },
    async getQueue() {
      calls.push({ method: 'getQueue' });
      return queueImpl();
    },
    async deleteQueued(ids) {
      calls.push({ method: 'deleteQueued', ids });
      if (typeof config.deleteQueued === 'function') return config.deleteQueued(ids);
      return true;
    },
    async interrupt(promptId) {
      calls.push({ method: 'interrupt', promptId });
      if (typeof config.interrupt === 'function') return config.interrupt(promptId);
      return true;
    },
  };
  return { client, calls };
}

function methodNames(calls) {
  return calls.map((call) => call.method);
}

// ---------------------------------------------------------------------------
// analyzeHistoryEntry
// ---------------------------------------------------------------------------

test('analyzeHistoryEntry 对无条目、空对象与进行中状态返回 pending', () => {
  const pending = { state: 'pending' };
  assert.deepEqual(analyzeHistoryEntry(), pending);
  assert.deepEqual(analyzeHistoryEntry(null), pending);
  assert.deepEqual(analyzeHistoryEntry({}), pending);
  assert.deepEqual(analyzeHistoryEntry({ status: null }), pending);
  assert.deepEqual(analyzeHistoryEntry({ status: {} }), pending);
  assert.deepEqual(analyzeHistoryEntry({ status: { completed: false, status_str: 'running' } }), pending);
  assert.deepEqual(analyzeHistoryEntry({ status: { status_str: 'unknown' } }), pending);
  assert.deepEqual(analyzeHistoryEntry({ status: { status_str: 1, messages: 'oops' } }), pending);
  assert.deepEqual(analyzeHistoryEntry({ status: { messages: [['execution_cached', {}], ['execution_start', {}]] } }), pending);
  assert.deepEqual(analyzeHistoryEntry({ status: { completed: 'true' } }), pending);
});

test('analyzeHistoryEntry 在 completed=true 或 status_str=success 时返回 completed', () => {
  assert.deepEqual(analyzeHistoryEntry({ status: { completed: true } }), { state: 'completed' });
  assert.deepEqual(analyzeHistoryEntry({ status: { status_str: 'success' } }), { state: 'completed' });
  assert.deepEqual(analyzeHistoryEntry({ status: { status_str: 'success', completed: false } }), { state: 'completed' });
  assert.deepEqual(
    analyzeHistoryEntry({ status: { status_str: 'success', completed: true, messages: [['execution_start', {}], ['execution_success', {}]] } }),
    { state: 'completed' },
  );
});

test('analyzeHistoryEntry 解析 execution_error 的节点信息与异常消息', () => {
  const entry = {
    status: {
      completed: false,
      messages: [
        ['execution_start', {}],
        ['execution_error', { node_id: '8', node_type: 'KSampler', exception_message: 'CUDA out of memory' }],
      ],
    },
  };
  assert.deepEqual(analyzeHistoryEntry(entry), {
    state: 'error',
    code: 'COMFY_EXECUTION_ERROR',
    message: 'ComfyUI 执行失败（节点 8 KSampler）：CUDA out of memory',
    details: { nodeId: '8', nodeType: 'KSampler' },
  });

  const trimmed = analyzeHistoryEntry({
    status: { messages: [['execution_error', { node_id: 0, node_type: '', exception_message: '  boom  ' }]] },
  });
  assert.deepEqual(trimmed, {
    state: 'error',
    code: 'COMFY_EXECUTION_ERROR',
    message: 'ComfyUI 执行失败（节点 0 ）：boom',
    details: { nodeId: 0, nodeType: '' },
  });

  const numeric = analyzeHistoryEntry({
    status: { messages: [['execution_error', { exception_message: 500 }]] },
  });
  assert.deepEqual(numeric, {
    state: 'error',
    code: 'COMFY_EXECUTION_ERROR',
    message: 'ComfyUI 执行失败（节点 ? 未知节点）：500',
    details: { nodeId: '?', nodeType: '未知节点' },
  });
});

test('analyzeHistoryEntry 在 execution_error 字段缺失或为空白时回退默认值', () => {
  const expected = {
    state: 'error',
    code: 'COMFY_EXECUTION_ERROR',
    message: 'ComfyUI 执行失败（节点 ? 未知节点）：执行异常',
    details: { nodeId: '?', nodeType: '未知节点' },
  };
  assert.deepEqual(analyzeHistoryEntry({ status: { messages: [['execution_error', {}]] } }), expected);
  // 空白字符串为真值，trim 后得到空串，不会触发「执行异常」回退（按源码现状记录，疑似文案缺陷）。
  assert.deepEqual(analyzeHistoryEntry({ status: { messages: [['execution_error', { exception_message: '   ' }]] } }), {
    state: 'error',
    code: 'COMFY_EXECUTION_ERROR',
    message: 'ComfyUI 执行失败（节点 ? 未知节点）：',
    details: { nodeId: '?', nodeType: '未知节点' },
  });
  assert.deepEqual(analyzeHistoryEntry({ status: { messages: [['execution_error', null]] } }), expected);
  assert.deepEqual(analyzeHistoryEntry({ status: { messages: [['execution_error', 'boom']] } }), expected);
});

test('analyzeHistoryEntry 忽略格式非法的消息项，并按出现顺序采用第一个错误项', () => {
  const recovered = analyzeHistoryEntry({
    status: {
      messages: [
        'execution_error',
        ['execution_error'],
        [null, {}],
        ['execution_error', { node_id: '4', node_type: 'VAEDecode', exception_message: 'decode failed' }],
      ],
    },
  });
  assert.deepEqual(recovered, {
    state: 'error',
    code: 'COMFY_EXECUTION_ERROR',
    message: 'ComfyUI 执行失败（节点 4 VAEDecode）：decode failed',
    details: { nodeId: '4', nodeType: 'VAEDecode' },
  });

  const errorFirst = analyzeHistoryEntry({
    status: {
      completed: true,
      status_str: 'success',
      messages: [
        ['execution_error', { node_id: '8', node_type: 'KSampler', exception_message: 'boom' }],
        ['execution_interrupted', {}],
      ],
    },
  });
  assert.equal(errorFirst.state, 'error');
  assert.equal(errorFirst.code, 'COMFY_EXECUTION_ERROR');

  const interruptedFirst = analyzeHistoryEntry({
    status: {
      messages: [
        ['execution_interrupted', { prompt_id: 'pid-1' }],
        ['execution_error', { node_id: '8', node_type: 'KSampler', exception_message: 'boom' }],
      ],
    },
  });
  assert.equal(interruptedFirst.state, 'error');
  assert.equal(interruptedFirst.code, 'COMFY_INTERRUPTED');
});

test('analyzeHistoryEntry 识别 execution_interrupted 返回 COMFY_INTERRUPTED 且优先于 completed', () => {
  assert.deepEqual(analyzeHistoryEntry({ status: { completed: true, messages: [['execution_interrupted', { prompt_id: 'pid-1' }]] } }), {
    state: 'error',
    code: 'COMFY_INTERRUPTED',
    message: 'ComfyUI 任务已被中断',
    details: {},
  });
});

test('analyzeHistoryEntry 对 status_str 为 error/failed 返回通用 COMFY_EXECUTION_ERROR', () => {
  for (const statusStr of ['error', 'failed']) {
    assert.deepEqual(analyzeHistoryEntry({ status: { status_str: statusStr, completed: true } }), {
      state: 'error',
      code: 'COMFY_EXECUTION_ERROR',
      message: 'ComfyUI 执行失败',
      details: {},
    });
  }
});

// ---------------------------------------------------------------------------
// pickOutputImage
// ---------------------------------------------------------------------------

test('pickOutputImage 优先选择 outputNodeId 对应节点的图片并补全默认字段', () => {
  const entry = {
    outputs: {
      9: { images: [{ filename: 'other-node.png', subfolder: 'x', type: 'output' }] },
      2: { images: [null, { filename: 'chosen.png', subfolder: 'sub', type: 'temp' }] },
      5: { images: [{ filename: 'later.png' }] },
    },
  };
  const picked = pickOutputImage(entry, '2');
  assert.ok(Object.isFrozen(picked));
  assert.deepEqual(picked, { filename: 'chosen.png', subfolder: 'sub', type: 'temp' });

  const defaults = pickOutputImage({ outputs: { 2: { images: [{ filename: 'plain.png', subfolder: 5, type: '' }] } } }, '2');
  assert.deepEqual(defaults, { filename: 'plain.png', subfolder: '', type: 'output' });
});

test('pickOutputImage 在优先节点缺图时按 outputs 顺序回退，并跳过非法图片项', () => {
  const entry = {
    outputs: {
      2: { images: [{ filename: '' }, { filename: 123 }, null, 'bad'] },
      7: { images: [] },
      8: { images: [null, { filename: 'fallback.png' }] },
    },
  };
  assert.deepEqual(pickOutputImage(entry, '2'), { filename: 'fallback.png', subfolder: '', type: 'output' });

  const noNodeId = { outputs: { 3: { images: [{ filename: 'first.png' }] }, 4: { images: [{ filename: 'second.png' }] } } };
  assert.deepEqual(pickOutputImage(noNodeId, undefined), { filename: 'first.png', subfolder: '', type: 'output' });
  assert.deepEqual(pickOutputImage(noNodeId, 'missing'), { filename: 'first.png', subfolder: '', type: 'output' });
});

test('pickOutputImage 在无有效输出时返回 null', () => {
  assert.equal(pickOutputImage(undefined, '2'), null);
  assert.equal(pickOutputImage(null, '2'), null);
  assert.equal(pickOutputImage({}, '2'), null);
  assert.equal(pickOutputImage({ outputs: null }, '2'), null);
  assert.equal(pickOutputImage({ outputs: 'not-object' }, '2'), null);
  assert.equal(pickOutputImage({ outputs: { 2: null } }, '2'), null);
  assert.equal(pickOutputImage({ outputs: { 2: { images: 'bad' } } }, '2'), null);
  assert.equal(pickOutputImage({ outputs: { 2: { images: [] }, 3: { images: [{ filename: '' }] } } }, '2'), null);
});

// ---------------------------------------------------------------------------
// cancelOwnPrompt
// ---------------------------------------------------------------------------

test('cancelOwnPrompt 对 pending 中的自家 prompt 调用 deleteQueued 并返回 deleted', async () => {
  const { client, calls } = createFakeClient({
    queue: {
      running: [{ number: 9, promptId: 'other-run', prompt: {} }],
      pending: [
        { number: 2, promptId: 'pid-1', prompt: {} },
        { number: 3, promptId: 'other-pending', prompt: {} },
      ],
    },
  });
  assert.equal(await cancelOwnPrompt(client, 'pid-1'), 'deleted');
  assert.deepEqual(methodNames(calls), ['getQueue', 'deleteQueued']);
  assert.deepEqual(calls[1].ids, ['pid-1']);
});

test('cancelOwnPrompt 对 running 中的自家 prompt 调用 interrupt 并返回 interrupted', async () => {
  const { client, calls } = createFakeClient({
    queue: {
      running: [{ number: 2, promptId: 'pid-1', prompt: {} }],
      pending: [{ number: 3, promptId: 'other-pending', prompt: {} }],
    },
  });
  assert.equal(await cancelOwnPrompt(client, 'pid-1'), 'interrupted');
  assert.deepEqual(methodNames(calls), ['getQueue', 'interrupt']);
  assert.equal(calls[1].promptId, 'pid-1');
});

test('cancelOwnPrompt 同时命中 pending 与 running 时优先删除排队任务', async () => {
  const { client, calls } = createFakeClient({
    queue: { running: [{ promptId: 'pid-1' }], pending: [{ promptId: 'pid-1' }] },
  });
  assert.equal(await cancelOwnPrompt(client, 'pid-1'), 'deleted');
  assert.deepEqual(methodNames(calls), ['getQueue', 'deleteQueued']);
  assert.deepEqual(calls[1].ids, ['pid-1']);
});

test('cancelOwnPrompt 在队列中只有他人任务时不调用取消接口并返回 none', async () => {
  const { client, calls } = createFakeClient({
    queue: { running: [{ promptId: 'other-run' }], pending: [{ promptId: 'other-pending' }] },
  });
  assert.equal(await cancelOwnPrompt(client, 'pid-1'), 'none');
  assert.deepEqual(methodNames(calls), ['getQueue']);

  const empty = createFakeClient();
  assert.equal(await cancelOwnPrompt(empty.client, 'pid-1'), 'none');
  assert.deepEqual(methodNames(empty.calls), ['getQueue']);
});

test('cancelOwnPrompt 吞掉队列查询或取消失败并返回 none', async () => {
  const queueFail = createFakeClient({ queue: new Error('queue unavailable') });
  assert.equal(await cancelOwnPrompt(queueFail.client, 'pid-1'), 'none');
  assert.deepEqual(methodNames(queueFail.calls), ['getQueue']);

  const deleteFail = createFakeClient({
    queue: { running: [], pending: [{ promptId: 'pid-1' }] },
    deleteQueued: async () => {
      throw new Error('delete failed');
    },
  });
  assert.equal(await cancelOwnPrompt(deleteFail.client, 'pid-1'), 'none');
  assert.deepEqual(methodNames(deleteFail.calls), ['getQueue', 'deleteQueued']);

  const interruptFail = createFakeClient({
    queue: { running: [{ promptId: 'pid-1' }], pending: [] },
    interrupt: async () => {
      throw new Error('interrupt failed');
    },
  });
  assert.equal(await cancelOwnPrompt(interruptFail.client, 'pid-1'), 'none');
  assert.deepEqual(methodNames(interruptFail.calls), ['getQueue', 'interrupt']);
});

// ---------------------------------------------------------------------------
// runComfyWorkflow
// ---------------------------------------------------------------------------

test('runComfyWorkflow 缺少 client 时以 TypeError 拒绝', async () => {
  await assert.rejects(runComfyWorkflow(), (err) => err instanceof TypeError && err.message === 'client 必填');
  await assert.rejects(
    runComfyWorkflow({ workflow: SIMPLE_WORKFLOW }),
    (err) => err instanceof TypeError && err.message === 'client 必填',
  );
});

test('runComfyWorkflow 在 signal 已中止时直接抛 ABORTED，不校验工作流也不调用 client', async () => {
  const controller = new AbortController();
  controller.abort();
  const { client, calls } = createFakeClient();
  await assert.rejects(
    runComfyWorkflow({ client, workflow: null, signal: controller.signal, sleep: async () => {}, now: createClock().now }),
    (err) => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, ERROR_CODES.ABORTED);
      assert.equal(err.code, 'ABORTED');
      assert.equal(err.message, '已取消');
      return true;
    },
  );
  assert.deepEqual(calls, []);
});

test('runComfyWorkflow 在提交前校验工作流连接与唯一输出节点', async () => {
  const cases = [
    {
      workflow: {
        1: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
        2: { class_type: 'PreviewImage', inputs: { images: ['9', 0] } },
      },
      message: '工作流连接非法：节点 2.images 引用了不存在的节点 9',
    },
    {
      workflow: { 1: { inputs: {} }, 2: { class_type: 'PreviewImage', inputs: {} } },
      message: '工作流连接非法：节点 1 缺少 class_type 或 inputs',
    },
    { workflow: null, message: '工作流必须是对象' },
    {
      workflow: { 1: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } } },
      message: '工作流必须恰好包含一个输出节点，实际 0 个',
    },
    {
      workflow: { 1: { class_type: 'PreviewImage', inputs: {} }, 2: { class_type: 'SaveImage', inputs: {} } },
      message: '工作流必须恰好包含一个输出节点，实际 2 个',
    },
  ];
  for (const { workflow, message } of cases) {
    const { client, calls } = createFakeClient();
    await assert.rejects(
      runComfyWorkflow({ client, workflow, sleep: async () => {}, now: createClock().now }),
      (err) => {
        assert.ok(err instanceof ImageStudioError);
        assert.equal(err.code, ERROR_CODES.WORKFLOW_INVALID);
        assert.equal(err.message, message);
        return true;
      },
    );
    assert.deepEqual(calls, []);
  }
});

test('runComfyWorkflow 提交后轮询到完成并返回 promptId/output/bytes/contentType/durationMs', async () => {
  const clock = createClock(1000);
  const { sleep, sleeps } = createSleeper(clock);
  const controller = new AbortController();
  const view = { bytes: PNG_BYTES, contentType: 'image/png' };
  const { client, calls } = createFakeClient({
    submitResult: { promptId: 'pid-9', number: 12, nodeErrors: null },
    history: [{}, { 'pid-9': completedEntry() }],
    view,
  });
  const result = await runComfyWorkflow({
    client,
    workflow: SIMPLE_WORKFLOW,
    clientId: 'client-abc',
    signal: controller.signal,
    timeoutMs: 60000,
    pollIntervalMs: 800,
    sleep,
    now: clock.now,
    onSubmitted: (promptId) => calls.push({ method: 'onSubmitted', promptId }),
  });
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(Object.keys(result).sort(), ['bytes', 'contentType', 'durationMs', 'output', 'promptId']);
  assert.equal(result.promptId, 'pid-9');
  assert.ok(Object.isFrozen(result.output));
  assert.deepEqual(result.output, { filename: 'DSH_Studio_00001_.png', subfolder: '', type: 'output' });
  assert.strictEqual(result.bytes, PNG_BYTES);
  assert.equal(result.contentType, 'image/png');
  assert.equal(result.durationMs, 800);

  assert.deepEqual(methodNames(calls), ['submitPrompt', 'onSubmitted', 'getHistory', 'getHistory', 'viewImage']);
  const submitCall = calls[0];
  assert.strictEqual(submitCall.workflow, SIMPLE_WORKFLOW);
  assert.deepEqual(Object.keys(submitCall.options).sort(), ['clientId', 'signal']);
  assert.equal(submitCall.options.clientId, 'client-abc');
  assert.strictEqual(submitCall.options.signal, controller.signal);
  assert.deepEqual(calls[1], { method: 'onSubmitted', promptId: 'pid-9' });
  const historyCalls = calls.filter((call) => call.method === 'getHistory');
  assert.equal(historyCalls.length, 2);
  assert.equal(historyCalls[0].promptId, 'pid-9');
  assert.equal(historyCalls[1].promptId, 'pid-9');
  assert.strictEqual(historyCalls[0].signal, controller.signal);
  const viewCall = calls.at(-1);
  assert.strictEqual(viewCall.image, result.output);
  assert.strictEqual(viewCall.signal, controller.signal);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0].ms, 800);
  assert.strictEqual(sleeps[0].signal, controller.signal);
});

test('runComfyWorkflow 忽略其它 prompt 的历史条目并按输出节点选图、累计 durationMs', async () => {
  const clock = createClock(5000);
  const { sleep, sleeps } = createSleeper(clock);
  const history = [
    { 'other-prompt': completedEntry([{ filename: 'wrong-prompt.png', subfolder: '', type: 'output' }]) },
    {},
    {
      'pid-1': {
        status: { status_str: 'success', completed: true, messages: [] },
        outputs: {
          9: { images: [{ filename: 'other-node.png', subfolder: '', type: 'output' }] },
          2: { images: [{ filename: 'chosen.png', subfolder: 'sub', type: 'temp' }] },
        },
      },
    },
  ];
  const { client, calls } = createFakeClient({ history });
  const result = await runComfyWorkflow({
    client,
    workflow: SIMPLE_WORKFLOW,
    timeoutMs: 60000,
    pollIntervalMs: 800,
    sleep,
    now: clock.now,
  });
  assert.equal(result.promptId, 'pid-1');
  assert.deepEqual(result.output, { filename: 'chosen.png', subfolder: 'sub', type: 'temp' });
  assert.equal(result.durationMs, 1600);
  assert.deepEqual(sleeps.map((item) => item.ms), [800, 800]);
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory', 'getHistory', 'getHistory', 'viewImage']);
  const historyCalls = calls.filter((call) => call.method === 'getHistory');
  assert.ok(historyCalls.every((call) => call.promptId === 'pid-1'));
  const viewCall = calls.at(-1);
  assert.deepEqual(viewCall.image, { filename: 'chosen.png', subfolder: 'sub', type: 'temp' });
});

test('runComfyWorkflow 忽略 onSubmitted 回调抛出的异常', async () => {
  const clock = createClock(0);
  const { sleep } = createSleeper(clock);
  const { client } = createFakeClient({ history: [{ 'pid-1': completedEntry() }] });
  const result = await runComfyWorkflow({
    client,
    workflow: SIMPLE_WORKFLOW,
    sleep,
    now: clock.now,
    onSubmitted: () => {
      throw new Error('callback boom');
    },
  });
  assert.equal(result.promptId, 'pid-1');
  assert.equal(result.durationMs, 0);
});

test('runComfyWorkflow 透传 submitPrompt 的失败且不开始轮询、不回调 onSubmitted', async () => {
  const rejection = new ImageStudioError(ERROR_CODES.COMFY_REJECTED, 'ComfyUI 拒绝了工作流：节点校验未通过', { nodeErrors: true });
  let callbackCalled = false;
  const { client, calls } = createFakeClient({
    submit: async () => {
      throw rejection;
    },
  });
  await assert.rejects(
    runComfyWorkflow({
      client,
      workflow: SIMPLE_WORKFLOW,
      sleep: async () => {},
      now: createClock().now,
      onSubmitted: () => {
        callbackCalled = true;
      },
    }),
    (err) => err === rejection,
  );
  assert.deepEqual(methodNames(calls), ['submitPrompt']);
  assert.equal(callbackCalled, false);
});

test('runComfyWorkflow 在历史为 execution_error 时抛 COMFY_EXECUTION_ERROR 且不取消任务', async () => {
  const entry = {
    status: {
      messages: [['execution_error', { node_id: '8', node_type: 'KSampler', exception_message: 'CUDA out of memory' }]],
    },
    outputs: {},
  };
  const { client, calls } = createFakeClient({ history: [{ 'pid-1': entry }] });
  await assert.rejects(
    runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
    (err) => {
      assert.ok(err instanceof ImageStudioError);
      assert.equal(err.code, ERROR_CODES.COMFY_EXECUTION_ERROR);
      assert.equal(err.code, 'COMFY_EXECUTION_ERROR');
      assert.equal(err.message, 'ComfyUI 执行失败（节点 8 KSampler）：CUDA out of memory');
      assert.deepEqual(err.details, { nodeId: '8', nodeType: 'KSampler' });
      return true;
    },
  );
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory']);
});

test('runComfyWorkflow 在历史为 execution_interrupted 时抛 COMFY_INTERRUPTED', async () => {
  const entry = {
    status: { messages: [['execution_interrupted', { prompt_id: 'pid-1' }]] },
    outputs: {},
  };
  const { client, calls } = createFakeClient({ history: [{ 'pid-1': entry }] });
  await assert.rejects(
    runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
    (err) => {
      assert.equal(err.code, 'COMFY_INTERRUPTED');
      assert.equal(err.message, 'ComfyUI 任务已被中断');
      assert.deepEqual(err.details, {});
      return true;
    },
  );
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory']);
});

test('runComfyWorkflow 在 status_str=error 时抛通用 COMFY_EXECUTION_ERROR', async () => {
  const entry = { status: { status_str: 'error', completed: false, messages: [] }, outputs: {} };
  const { client, calls } = createFakeClient({ history: [{ 'pid-1': entry }] });
  await assert.rejects(
    runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
    (err) => {
      assert.equal(err.code, 'COMFY_EXECUTION_ERROR');
      assert.equal(err.message, 'ComfyUI 执行失败');
      assert.deepEqual(err.details, {});
      return true;
    },
  );
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory']);
});

test('runComfyWorkflow 在完成但缺少输出图片时抛 OUTPUT_MISSING 且不调用 viewImage', async () => {
  const entries = [
    { status: { status_str: 'success', completed: true, messages: [] }, outputs: {} },
    { status: { completed: true }, outputs: { 2: { images: [] } } },
    { status: { completed: true }, outputs: { 2: { images: [{ filename: '' }] } } },
  ];
  for (const entry of entries) {
    const { client, calls } = createFakeClient({ history: [{ 'pid-1': entry }] });
    await assert.rejects(
      runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
      (err) => {
        assert.ok(err instanceof ImageStudioError);
        assert.equal(err.code, ERROR_CODES.OUTPUT_MISSING);
        assert.equal(err.code, 'OUTPUT_MISSING');
        assert.equal(err.message, 'ComfyUI 执行完成但没有返回输出图片');
        return true;
      },
    );
    assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory']);
  }
});

test('runComfyWorkflow 原样返回 viewImage 的 bytes 与 contentType，不在此层校验 PNG 内容', async () => {
  const notPng = new Uint8Array([0x6e, 0x6f, 0x74, 0x20, 0x70, 0x6e, 0x67]);
  const clock = createClock(100);
  const { sleep } = createSleeper(clock);
  const { client, calls } = createFakeClient({
    history: [{ 'pid-1': completedEntry() }],
    view: { bytes: notPng, contentType: 'text/plain' },
  });
  const result = await runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, sleep, now: clock.now });
  assert.strictEqual(result.bytes, notPng);
  assert.equal(result.contentType, 'text/plain');
  assert.equal(result.durationMs, 0);
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory', 'viewImage']);
});

test('runComfyWorkflow 透传 viewImage 的非取消错误且不取消任务', async () => {
  const viewError = new ImageStudioError(ERROR_CODES.COMFY_HTTP_ERROR, 'ComfyUI 返回 HTTP 500：view failed', { status: 500, path: '/view' });
  const { client, calls } = createFakeClient({
    history: [{ 'pid-1': completedEntry() }],
    view: async () => {
      throw viewError;
    },
  });
  await assert.rejects(
    runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
    (err) => err === viewError,
  );
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory', 'viewImage']);
});

test('runComfyWorkflow 在 viewImage 抛 AbortError 或 signal 已中止时抛 ABORTED 且不再查询队列取消', async () => {
  const abortLike = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const first = createFakeClient({
    history: [{ 'pid-1': completedEntry() }],
    view: async () => {
      throw abortLike;
    },
  });
  await assert.rejects(
    runComfyWorkflow({ client: first.client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
    (err) => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, 'ABORTED');
      assert.equal(err.message, '已取消');
      return true;
    },
  );
  assert.deepEqual(methodNames(first.calls), ['submitPrompt', 'getHistory', 'viewImage']);

  const controller = new AbortController();
  const second = createFakeClient({
    history: [{ 'pid-1': completedEntry() }],
    view: async () => {
      controller.abort();
      throw new Error('view interrupted');
    },
  });
  await assert.rejects(
    runComfyWorkflow({
      client: second.client,
      workflow: SIMPLE_WORKFLOW,
      signal: controller.signal,
      sleep: async () => {},
      now: createClock().now,
    }),
    (err) => err.name === 'AbortError' && err.code === 'ABORTED' && err.message === '已取消',
  );
  assert.deepEqual(methodNames(second.calls), ['submitPrompt', 'getHistory', 'viewImage']);
});

test('runComfyWorkflow 透传 getHistory 的非取消错误且不取消任务', async () => {
  const httpError = new ImageStudioError(ERROR_CODES.COMFY_HTTP_ERROR, 'ComfyUI 返回 HTTP 500：history failed', {
    status: 500,
    path: '/history/pid-1',
  });
  const first = createFakeClient({
    history: async () => {
      throw httpError;
    },
  });
  await assert.rejects(
    runComfyWorkflow({ client: first.client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
    (err) => err === httpError,
  );
  assert.deepEqual(methodNames(first.calls), ['submitPrompt', 'getHistory']);

  const network = new Error('socket hang up');
  const second = createFakeClient({
    history: async () => {
      throw network;
    },
  });
  await assert.rejects(
    runComfyWorkflow({ client: second.client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
    (err) => err === network,
  );
  assert.deepEqual(methodNames(second.calls), ['submitPrompt', 'getHistory']);
});

test('runComfyWorkflow 在 getHistory 抛 AbortError 时转为 ABORTED 并取消自家排队 prompt', async () => {
  const abortLike = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const { client, calls } = createFakeClient({
    history: async () => {
      throw abortLike;
    },
    queue: { running: [], pending: [{ number: 1, promptId: 'pid-1', prompt: {} }] },
  });
  await assert.rejects(
    runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, sleep: async () => {}, now: createClock().now }),
    (err) => err.name === 'AbortError' && err.code === 'ABORTED' && err.message === '已取消',
  );
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory', 'getQueue', 'deleteQueued']);
  assert.deepEqual(calls.at(-1).ids, ['pid-1']);
});

test('runComfyWorkflow 轮询中 signal 中止时抛 ABORTED 并仅删除自家排队 prompt', async () => {
  const clock = createClock(1000);
  const { sleep, sleeps } = createSleeper(clock);
  const controller = new AbortController();
  const { client, calls } = createFakeClient({
    history: async () => {
      controller.abort();
      return {};
    },
    queue: {
      running: [{ number: 9, promptId: 'other-run', prompt: {} }],
      pending: [
        { number: 2, promptId: 'pid-1', prompt: {} },
        { number: 3, promptId: 'other-pending', prompt: {} },
      ],
    },
  });
  await assert.rejects(
    runComfyWorkflow({
      client,
      workflow: SIMPLE_WORKFLOW,
      signal: controller.signal,
      pollIntervalMs: 500,
      sleep,
      now: clock.now,
    }),
    (err) => {
      assert.equal(err.name, 'AbortError');
      assert.equal(err.code, 'ABORTED');
      assert.equal(err.message, '已取消');
      return true;
    },
  );
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory', 'getQueue', 'deleteQueued']);
  assert.deepEqual(calls.at(-1).ids, ['pid-1']);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0].ms, 500);
  assert.strictEqual(sleeps[0].signal, controller.signal);
});

test('runComfyWorkflow 中止时对运行中的自家 prompt 调用 interrupt，对他人任务不调用取消接口', async () => {
  const runAborted = async (queue) => {
    const clock = createClock(1000);
    const { sleep } = createSleeper(clock);
    const controller = new AbortController();
    const { client, calls } = createFakeClient({
      history: async () => {
        controller.abort();
        return {};
      },
      queue,
    });
    await assert.rejects(
      runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, signal: controller.signal, pollIntervalMs: 500, sleep, now: clock.now }),
      (err) => err.name === 'AbortError' && err.code === 'ABORTED',
    );
    return calls;
  };

  const runningCalls = await runAborted({
    running: [{ number: 2, promptId: 'pid-1', prompt: {} }],
    pending: [{ number: 3, promptId: 'other-pending', prompt: {} }],
  });
  assert.deepEqual(methodNames(runningCalls), ['submitPrompt', 'getHistory', 'getQueue', 'interrupt']);
  assert.equal(runningCalls.at(-1).promptId, 'pid-1');

  const otherCalls = await runAborted({
    running: [{ number: 2, promptId: 'other-run', prompt: {} }],
    pending: [{ number: 3, promptId: 'other-pending', prompt: {} }],
  });
  assert.deepEqual(methodNames(otherCalls), ['submitPrompt', 'getHistory', 'getQueue']);
});

test('runComfyWorkflow 中止时 getQueue 失败仍抛 ABORTED 且不调用取消接口', async () => {
  const clock = createClock(1000);
  const { sleep } = createSleeper(clock);
  const controller = new AbortController();
  const { client, calls } = createFakeClient({
    history: async () => {
      controller.abort();
      return {};
    },
    queue: new Error('queue down'),
  });
  await assert.rejects(
    runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, signal: controller.signal, pollIntervalMs: 500, sleep, now: clock.now }),
    (err) => err.name === 'AbortError' && err.code === 'ABORTED' && err.message === '已取消',
  );
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory', 'getQueue']);
});

test('runComfyWorkflow 超时抛 TIMEOUT，按 pollIntervalMs 轮询并仅取消自家 prompt', async () => {
  const runTimeout = async (queue) => {
    const clock = createClock(1000);
    const { sleep, sleeps } = createSleeper(clock);
    const controller = new AbortController();
    const { client, calls } = createFakeClient({ history: [{}], queue });
    let caught;
    try {
      await runComfyWorkflow({
        client,
        workflow: SIMPLE_WORKFLOW,
        signal: controller.signal,
        timeoutMs: 3000,
        pollIntervalMs: 1000,
        sleep,
        now: clock.now,
      });
      assert.fail('应抛出超时错误');
    } catch (err) {
      caught = err;
    }
    return { caught, calls, sleeps, controller };
  };

  const pendingRun = await runTimeout({ running: [], pending: [{ number: 2, promptId: 'pid-1', prompt: {} }] });
  assert.ok(pendingRun.caught instanceof ImageStudioError);
  assert.equal(pendingRun.caught.code, ERROR_CODES.TIMEOUT);
  assert.equal(pendingRun.caught.code, 'TIMEOUT');
  assert.equal(pendingRun.caught.message, '等待 ComfyUI 生成超时（3 秒）');
  assert.equal(pendingRun.caught.details, undefined);
  assert.deepEqual(pendingRun.sleeps.map((item) => item.ms), [1000, 1000, 1000]);
  assert.ok(pendingRun.sleeps.every((item) => item.signal === pendingRun.controller.signal));
  assert.deepEqual(methodNames(pendingRun.calls), [
    'submitPrompt',
    'getHistory',
    'getHistory',
    'getHistory',
    'getHistory',
    'getQueue',
    'deleteQueued',
  ]);
  assert.deepEqual(pendingRun.calls.at(-1).ids, ['pid-1']);

  const runningRun = await runTimeout({ running: [{ number: 2, promptId: 'pid-1', prompt: {} }], pending: [] });
  assert.equal(runningRun.caught.code, 'TIMEOUT');
  assert.deepEqual(methodNames(runningRun.calls.slice(-2)), ['getQueue', 'interrupt']);
  assert.equal(runningRun.calls.at(-1).promptId, 'pid-1');
  assert.equal(runningRun.calls.some((call) => call.method === 'deleteQueued'), false);

  const emptyRun = await runTimeout({ running: [], pending: [] });
  assert.equal(emptyRun.caught.code, 'TIMEOUT');
  assert.deepEqual(methodNames(emptyRun.calls.slice(-1)), ['getQueue']);
  assert.equal(emptyRun.calls.some((call) => call.method === 'deleteQueued' || call.method === 'interrupt'), false);
});

test('runComfyWorkflow 在达到超时边界时仍优先返回已完成结果', async () => {
  const clock = createClock(1000);
  const { sleep, sleeps } = createSleeper(clock);
  const { client, calls } = createFakeClient({ history: [{}, { 'pid-1': completedEntry() }] });
  const result = await runComfyWorkflow({
    client,
    workflow: SIMPLE_WORKFLOW,
    timeoutMs: 3000,
    pollIntervalMs: 3000,
    sleep,
    now: clock.now,
  });
  assert.equal(result.promptId, 'pid-1');
  assert.equal(result.durationMs, 3000);
  assert.deepEqual(sleeps.map((item) => item.ms), [3000]);
  assert.deepEqual(methodNames(calls), ['submitPrompt', 'getHistory', 'getHistory', 'viewImage']);
});

test('runComfyWorkflow 使用注入时钟计算 durationMs 并将负值钳制为 0', async () => {
  const values = [5000, 5000, 4000];
  let index = 0;
  const now = () => values[Math.min(index++, values.length - 1)];
  const { sleep } = createSleeper(null);
  const { client } = createFakeClient({ history: [{}, { 'pid-1': completedEntry() }] });
  const result = await runComfyWorkflow({ client, workflow: SIMPLE_WORKFLOW, sleep, now, pollIntervalMs: 800 });
  assert.equal(result.promptId, 'pid-1');
  assert.equal(result.durationMs, 0);
});
