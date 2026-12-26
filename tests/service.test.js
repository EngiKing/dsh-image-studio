// src/host/service.js 的 Host 侧单元测试：全部通过可注入依赖与 fake Comfy 客户端驱动，无真实网络/子进程/Pillow。
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { createImageStudioService } from '../src/host/service.js';
import { createArtifactStore } from '../src/host/artifact-store.js';
import { REQUIRED_NODES, DEFAULT_NEGATIVE_PROMPT } from '../src/host/models.js';
import { parsePngHeader } from '../src/host/png.js';
import { workflowOutputNodeId } from '../src/host/workflows.js';
import {
  buildLocalGeometryFromNormalized,
  EDIT_MODE_REASONS,
} from '../src/shared/geometry.js';
import { normalizeNormalizedSelection } from '../src/shared/normalize.js';
import {
  SEED_MAX,
  createAnnotationId,
  createArtifactId,
  createDerivedArtifact,
  createRootArtifact,
} from '../src/shared/manifest.js';
import { ERROR_CODES } from '../src/host/errors.js';

const FIXED_NOW = Date.parse('2026-12-25T12:00:00.000Z');
const MISSING_ARTIFACT_ID = 'art_ffffffff-ffff-4fff-8fff-ffffffffffff';
const MISSING_ANNOTATION_ID = 'ann_ffffffff-ffff-4fff-8fff-ffffffffffff';
const FAKE_THUMB_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('FAKE-THUMB', 'ascii'),
]);

// ---------- 合法 PNG 生成（带 CRC，可被 parsePngHeader 与真实解码器解析） ----------
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

const pngCache = new Map();
function makePng(width, height, { fill = 0 } = {}) {
  assert.ok(Number.isInteger(width) && width > 0, `PNG 宽度非法：${width}`);
  assert.ok(Number.isInteger(height) && height > 0, `PNG 高度非法：${height}`);
  const key = `${width}x${height}:${fill}`;
  const cached = pngCache.get(key);
  if (cached) return cached;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowLength = width * 4;
  const raw = Buffer.allocUnsafe((rowLength + 1) * height);
  const pixelRow = Buffer.allocUnsafe(rowLength);
  for (let x = 0; x < width; x += 1) {
    pixelRow[x * 4] = fill & 0xff;
    pixelRow[x * 4 + 1] = fill & 0xff;
    pixelRow[x * 4 + 2] = fill & 0xff;
    pixelRow[x * 4 + 3] = 0xff;
  }
  for (let y = 0; y < height; y += 1) {
    const offset = y * (rowLength + 1);
    raw[offset] = 0;
    pixelRow.copy(raw, offset + 1);
  }
  const idat = deflateSync(raw, { level: 1 });
  const png = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  pngCache.set(key, png);
  return png;
}

// ---------- 通用小工具 ----------
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function uuidFromInt(n) {
  return `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
}

function makeUuidSeq(start = 0x1000) {
  let n = start;
  const calls = [];
  const fn = () => {
    n += 1;
    const uuid = uuidFromInt(n);
    calls.push(uuid);
    return uuid;
  };
  fn.calls = calls;
  return fn;
}

function expectedShortId(uuid) {
  return uuid.replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
}

function createSteppingClock(start, step) {
  let current = start;
  let count = 0;
  const now = () => {
    const value = current;
    current += step;
    count += 1;
    return value;
  };
  now.getCallCount = () => count;
  return now;
}

async function expectRejectCode(fn, expectedCode, check) {
  await assert.rejects(fn, (error) => {
    assert.equal(
      error?.code,
      expectedCode,
      `期望错误码 ${expectedCode}，实际 ${error?.code}（${error?.message}）`,
    );
    if (check) check(error);
    return true;
  });
}

// ---------- /object_info fixture ----------
const ALL_REQUIRED_NODES = [...new Set(Object.values(REQUIRED_NODES).flat())];

function makeObjectInfo(options = {}) {
  const {
    unetSaver = ['z-image-turbo-fp8.safetensors', 'z-image-turbo-bf16.safetensors'],
    unetGguf = ['flux-2-klein-4b-Q4_K_M.gguf', 'chroma1-HD-Q4_K_M.gguf'],
    clips = ['qwen_3_4b.safetensors', 't5xxl_fp8_e4m3fn_scaled.safetensors'],
    vaes = ['ae.safetensors', 'flux2-vae.safetensors'],
    omitNodes = [],
  } = options;
  const info = {};
  for (const node of ALL_REQUIRED_NODES) {
    if (!omitNodes.includes(node)) info[node] = { input: { required: {} } };
  }
  if (!omitNodes.includes('UNETLoader')) {
    info.UNETLoader = { input: { required: { unet_name: [unetSaver] } } };
  }
  if (!omitNodes.includes('UnetLoaderGGUF')) {
    info.UnetLoaderGGUF = { input: { required: { unet_name: [unetGguf] } } };
  }
  if (!omitNodes.includes('CLIPLoader')) {
    info.CLIPLoader = { input: { required: { clip_name: [clips] } } };
  }
  if (!omitNodes.includes('VAELoader')) {
    info.VAELoader = { input: { required: { vae_name: [vaes] } } };
  }
  return info;
}

// ---------- fakes ----------
function createFakeAttachments() {
  const files = new Map();
  const saves = [];
  const reads = [];
  let seq = 0;
  return {
    files,
    saves,
    reads,
    async saveImage({ data, mediaType, name } = {}) {
      seq += 1;
      const bytes = Buffer.from(data);
      const ref = { attachmentId: `att_${seq}`, mediaType, name };
      saves.push({ data: bytes, mediaType, name, ref });
      files.set(ref.attachmentId, bytes);
      return ref;
    },
    async readImage(ref, signal) {
      reads.push({ ref, signal });
      const bytes = files.get(ref?.attachmentId);
      if (!bytes) throw new Error(`模拟附件不存在：${ref?.attachmentId}`);
      return { data: Buffer.from(bytes) };
    },
  };
}

function createFsSpy() {
  const calls = { writeFile: [], readFile: [], unlink: [], rmdir: [] };
  return {
    calls,
    async writeFile(filePath, data, options) {
      calls.writeFile.push({ path: filePath, bytes: Buffer.from(data), options });
      return fsp.writeFile(filePath, data, options);
    },
    async readFile(filePath, options) {
      calls.readFile.push({ path: filePath, options });
      return fsp.readFile(filePath, options);
    },
    async unlink(filePath) {
      calls.unlink.push(filePath);
      return fsp.unlink(filePath);
    },
    async rmdir(dirPath) {
      calls.rmdir.push(dirPath);
      return fsp.rmdir(dirPath);
    },
  };
}

function createFakeOps() {
  const calls = { makeThumb: [], validateMask: [], cropToPng: [], stitchLocal: [] };
  const handlers = {};
  return {
    calls,
    handlers,
    async makeThumb(args, ctx) {
      const inputBytes = await fsp.readFile(args.input);
      calls.makeThumb.push({ ...args, inputBytes, ctx });
      if (handlers.makeThumb) return handlers.makeThumb(args, ctx, calls.makeThumb.length, inputBytes);
      await fsp.writeFile(args.output, FAKE_THUMB_BYTES);
      return { width: args.width };
    },
    async validateMask(args, ctx) {
      const maskBytes = await fsp.readFile(args.path);
      calls.validateMask.push({ ...args, maskBytes, ctx });
      if (handlers.validateMask) return handlers.validateMask(args, ctx, calls.validateMask.length, maskBytes);
      return { empty: false, tooSmall: false };
    },
    async cropToPng(args, ctx) {
      const inputBytes = await fsp.readFile(args.input);
      const cropRect = { ...args.cropRect };
      calls.cropToPng.push({ ...args, cropRect, inputBytes, ctx });
      if (handlers.cropToPng) return handlers.cropToPng(args, ctx, calls.cropToPng.length, inputBytes);
      const width = cropRect.x1 - cropRect.x0;
      const height = cropRect.y1 - cropRect.y0;
      await fsp.writeFile(args.output, makePng(width, height, { fill: 1 }));
      return { width, height };
    },
    async stitchLocal(args, ctx) {
      const sourceBytes = await fsp.readFile(args.source);
      const generatedBytes = await fsp.readFile(args.generated);
      calls.stitchLocal.push({
        ...args,
        cropRect: { ...args.cropRect },
        selection: structuredClone(args.selection),
        sourceBytes,
        generatedBytes,
        ctx,
      });
      if (handlers.stitchLocal) {
        return handlers.stitchLocal(args, ctx, calls.stitchLocal.length, { sourceBytes, generatedBytes });
      }
      const header = parsePngHeader(sourceBytes);
      await fsp.writeFile(args.output, makePng(header.width, header.height, { fill: 2 }));
      return {
        width: header.width,
        height: header.height,
        alphaZeroDiffPixels: 0,
        outsideCropDiffPixels: 0,
        outPath: args.output,
      };
    },
  };
}

function createFakeComfyClient({ inputDir = null, handlers = {} } = {}) {
  const calls = {
    objectInfo: [],
    submitPrompt: [],
    getHistory: [],
    viewImage: [],
    uploadImage: [],
    getQueue: [],
    free: [],
    deleteQueued: [],
    interrupt: [],
  };
  const promptWorkflows = new Map();
  let promptSeq = 0;
  let uploadSeq = 0;
  const client = {
    calls,
    handlers,
    promptWorkflows,
    async objectInfo(signal) {
      calls.objectInfo.push({ signal });
      if (handlers.objectInfo) return handlers.objectInfo(signal, calls.objectInfo.length);
      return makeObjectInfo();
    },
    async submitPrompt(workflow, options = {}) {
      calls.submitPrompt.push({ workflow, options });
      let submitted;
      if (handlers.submitPrompt) {
        submitted = await handlers.submitPrompt(workflow, options, calls.submitPrompt.length);
      } else {
        promptSeq += 1;
        submitted = { promptId: `prompt-${promptSeq}`, number: promptSeq, nodeErrors: null };
      }
      if (submitted && typeof submitted.promptId === 'string') {
        promptWorkflows.set(submitted.promptId, workflow);
      }
      return submitted;
    },
    async getHistory(promptId, signal) {
      calls.getHistory.push({ promptId, signal });
      if (handlers.getHistory) return handlers.getHistory(promptId, signal, calls.getHistory.length);
      const workflow = promptWorkflows.get(promptId);
      const outputNodeId = workflowOutputNodeId(workflow);
      return {
        [promptId]: {
          status: { completed: true, status_str: 'success' },
          outputs: {
            [outputNodeId]: { images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }] },
          },
        },
      };
    },
    async viewImage(image, signal) {
      calls.viewImage.push({ image, signal });
      if (handlers.viewImage) return handlers.viewImage(image, signal, calls.viewImage.length);
      const promptId = typeof image?.filename === 'string' ? image.filename.replace(/\.png$/i, '') : '';
      const workflow = promptWorkflows.get(promptId);
      let size = { width: 1024, height: 1024 };
      for (const node of Object.values(workflow ?? {})) {
        if (node?.class_type === 'EmptySD3LatentImage') {
          size = { width: node.inputs.width, height: node.inputs.height };
          break;
        }
      }
      return { bytes: makePng(size.width, size.height, { fill: 1 }), contentType: 'image/png' };
    },
    async uploadImage(args = {}) {
      const { data, filename, subfolder = '', overwrite = true, signal } = args;
      const dataCopy = Buffer.from(data);
      calls.uploadImage.push({ data: dataCopy, filename, subfolder, overwrite, signal });
      if (handlers.uploadImage) {
        return handlers.uploadImage(
          { data: dataCopy, filename, subfolder, overwrite, signal },
          calls.uploadImage.length,
        );
      }
      uploadSeq += 1;
      const name = `uploaded-${uploadSeq}.png`;
      const sub = typeof subfolder === 'string' ? subfolder : '';
      if (inputDir) {
        const dir = join(inputDir, ...sub.split('/').filter(Boolean));
        await fsp.mkdir(dir, { recursive: true });
        await fsp.writeFile(join(dir, name), dataCopy);
      }
      return { name, subfolder: sub, type: 'input' };
    },
    async getQueue(signal) {
      calls.getQueue.push({ signal });
      if (handlers.getQueue) return handlers.getQueue(signal, calls.getQueue.length);
      return { running: [], pending: [] };
    },
    async free(signal) {
      calls.free.push({ signal });
      if (handlers.free) return handlers.free(signal, calls.free.length);
      return true;
    },
    async deleteQueued(ids, signal) {
      calls.deleteQueued.push({ ids, signal });
      if (handlers.deleteQueued) return handlers.deleteQueued(ids, signal);
      return true;
    },
    async interrupt(promptId, signal) {
      calls.interrupt.push({ promptId, signal });
      if (handlers.interrupt) return handlers.interrupt(promptId, signal);
      return true;
    },
  };
  return client;
}

async function createHarness(options = {}) {
  const root = await fsp.mkdtemp(join(tmpdir(), 'dsh-image-studio-service-'));
  const dataDir = join(root, 'data');
  const inputDir = join(root, 'comfy-input');
  await fsp.mkdir(inputDir, { recursive: true });
  const store = createArtifactStore({ dataDir });
  await store.init();
  const attachments = options.attachments ?? createFakeAttachments();
  let attachmentProvider = options.attachmentProvider ?? (() => attachments);
  const uuidGen = makeUuidSeq(options.uuidStart ?? 0x1000);
  const ops = options.ops ?? createFakeOps();
  let opsFactoryCalls = 0;
  const opsFactory = async () => {
    opsFactoryCalls += 1;
    return ops;
  };
  const handlers = { ...(options.clientHandlers ?? {}) };
  if (options.objectInfo !== undefined) {
    handlers.objectInfo = typeof options.objectInfo === 'function'
      ? options.objectInfo
      : () => options.objectInfo;
  }
  const client = createFakeComfyClient({ inputDir, handlers });
  const backend = {
    ensureCalls: [],
    gcCalls: [],
    ensureImpl: null,
    current: { baseUrl: 'http://fake-comfy.local:8188', client, inputDir },
    async ensureBackend(ensureOptions = {}) {
      this.ensureCalls.push(ensureOptions);
      if (this.ensureImpl) return this.ensureImpl(ensureOptions, this.ensureCalls.length);
      return this.current;
    },
    getCurrent() {
      return this.current;
    },
    async gcUploads(args) {
      this.gcCalls.push(args);
      return { removed: 0 };
    },
  };
  const logs = [];
  const fsSpy = options.fs ?? createFsSpy();
  const service = createImageStudioService({
    config: options.config ?? {},
    store,
    backend,
    getAttachments: () => attachmentProvider(),
    opsFactory,
    fs: fsSpy,
    now: options.now ?? (() => FIXED_NOW),
    generateUuid: uuidGen,
    random: options.random ?? (() => 0.5),
    sleep: options.sleep ?? (async () => {}),
    log: (message) => logs.push(message),
  });
  return {
    root,
    dataDir,
    inputDir,
    store,
    attachments,
    client,
    backend,
    service,
    ops,
    fsSpy,
    logs,
    uuidGen,
    get opsFactoryCalls() {
      return opsFactoryCalls;
    },
    setAttachmentProvider(fn) {
      attachmentProvider = fn;
    },
    async cleanup() {
      await fsp.rm(root, { recursive: true, force: true });
    },
  };
}

async function seedRootArtifact(h, options = {}) {
  const {
    idNumber,
    sessionId = 'sess-seed',
    model = 'zimage',
    prompt = '预置源图',
    width = 1024,
    height = 1024,
    seed = 7,
    createdAt = '2026-12-25T00:00:00.000Z',
    durationMs = 5,
    fill = 10,
    writeThumb = false,
    attach = true,
  } = options;
  assert.ok(Number.isInteger(idNumber), 'idNumber 必填');
  const uuid = uuidFromInt(idNumber);
  const id = createArtifactId(uuid);
  const png = makePng(width, height, { fill });
  const ref = { attachmentId: `seed-att-${idNumber}`, mediaType: 'image/png', name: `${id}.png` };
  if (attach) h.attachments.files.set(ref.attachmentId, png);
  const manifest = createRootArtifact({
    id,
    sessionId,
    model,
    prompt,
    width,
    height,
    seed,
    attachmentRef: ref,
    taskId: `seed-task-${idNumber}`,
    createdAt,
    durationMs,
  }, { now: Date.parse(createdAt) });
  await h.store.saveArtifact(manifest);
  if (writeThumb) await h.store.writeThumb(id, FAKE_THUMB_BYTES);
  return { id, uuid, manifest, png, ref };
}

// =====================================================================
// 测试用例
// =====================================================================

test('依赖校验与配置默认值：缺少 store/backend 同步抛 TypeError，config 冻结并合并默认值', () => {
  assert.throws(
    () => createImageStudioService(),
    (error) => error instanceof TypeError && error.message === 'store 必填',
  );
  const store = { async getArtifact() { throw new Error('not used'); } };
  assert.throws(
    () => createImageStudioService({ store }),
    (error) => error instanceof TypeError && error.message === 'backend 必填',
  );
  const backend = { async ensureBackend() { return null; } };
  const service = createImageStudioService({ store, backend });
  assert.ok(Object.isFrozen(service.config));
  assert.deepEqual(service.config, {
    keepComfyOutput: false,
    runTimeoutMs: 600000,
    pollIntervalMs: 800,
    clientId: 'dsh-image-studio',
    thumbWidth: 256,
    maskMinPixels: 16,
    maskMinSide: 8,
  });
  assert.equal(service.store, store);
  assert.equal(service.backend, backend);
  assert.equal(service.isBusy(), false);
  for (const method of ['generateImage', 'editImage', 'createAnnotation', 'gcUploads', 'readArtifactImage', 'getArtifactDetail', 'listSessionArtifacts', 'listArtifacts', 'ensureInit']) {
    assert.equal(typeof service[method], 'function', method);
  }
  const custom = createImageStudioService({
    store,
    backend,
    config: { thumbWidth: 128, pollIntervalMs: 5, maxAnnotationBytes: 999 },
  });
  assert.ok(Object.isFrozen(custom.config));
  assert.equal(custom.config.thumbWidth, 128);
  assert.equal(custom.config.pollIntervalMs, 5);
  assert.equal(custom.config.maxAnnotationBytes, 999);
  assert.equal(custom.config.clientId, 'dsh-image-studio');
  assert.equal(custom.config.keepComfyOutput, false);
});

test('文生图成功全链路：Z-Image 工作流、附件保存、缩略图与 meta 持久化及返回值字段完整', async () => {
  const clock = createSteppingClock(FIXED_NOW, 10);
  const h = await createHarness({ now: clock });
  try {
    const prompt = '晨雾中的江南水乡，水墨风格';
    const result = await h.service.generateImage({
      sessionId: 'sess-main',
      prompt,
      model: 'auto',
      aspect: 'portrait',
      seed: 424242,
    });
    assert.equal(h.uuidGen.calls.length, 2);
    const id = result.manifest.id;
    assert.equal(id, `art_${h.uuidGen.calls[1]}`);
    const expectedRef = { attachmentId: 'att_1', mediaType: 'image/png', name: `${id}.png` };
    const expectedCreatedAt = new Date(FIXED_NOW + 20).toISOString();
    const expectedPng = makePng(720, 1280, { fill: 1 });
    const expectedManifest = {
      id,
      rootId: id,
      parentId: null,
      version: 1,
      sessionId: 'sess-main',
      action: 'generate',
      model: 'zimage',
      prompt,
      instruction: null,
      width: 720,
      height: 1280,
      seed: 424242,
      sourceArtifactId: null,
      annotationId: null,
      editMode: null,
      cropRect: null,
      featherRadius: null,
      attachmentRef: expectedRef,
      taskId: 'prompt-1',
      createdAt: expectedCreatedAt,
      durationMs: 10,
    };
    const expectedSummary = {
      id,
      rootId: id,
      parentId: null,
      version: 1,
      sessionId: 'sess-main',
      action: 'generate',
      model: 'zimage',
      prompt,
      instruction: null,
      width: 720,
      height: 1280,
      seed: 424242,
      sourceArtifactId: null,
      annotationId: null,
      editMode: null,
      cropRect: null,
      featherRadius: null,
      taskId: 'prompt-1',
      createdAt: expectedCreatedAt,
      durationMs: 10,
      imageUrl: `/api/image-studio/artifacts/${id}/image`,
      thumbUrl: `/api/image-studio/artifacts/${id}/image?thumb=1`,
      metaUrl: `/api/image-studio/artifacts/${id}`,
    };
    assert.equal(Object.isFrozen(result.manifest), true);
    assert.deepEqual(result.manifest, expectedManifest);
    assert.equal(Object.isFrozen(result.summary), true);
    assert.deepEqual(result.summary, expectedSummary);
    assert.equal('attachmentRef' in result.summary, false);
    assert.deepEqual(Object.keys(result).sort(), ['attachmentRef', 'autoFullEdit', 'manifest', 'reason', 'summary']);
    assert.deepEqual(result.attachmentRef, expectedRef);
    assert.equal(result.autoFullEdit, false);
    assert.equal(result.reason, null);

    assert.equal(h.attachments.saves.length, 1);
    const saved = h.attachments.saves[0];
    assert.deepEqual(saved.data, expectedPng);
    assert.equal(saved.mediaType, 'image/png');
    assert.equal(saved.name, `${id}.png`);
    assert.deepEqual(saved.ref, expectedRef);

    const metaText = await fsp.readFile(h.store.metaPath(id), 'utf8');
    assert.deepEqual(JSON.parse(metaText), expectedManifest);
    assert.deepEqual(await h.store.getArtifact(id), expectedManifest);
    assert.deepEqual(await fsp.readFile(h.store.thumbPath(id)), FAKE_THUMB_BYTES);
    assert.deepEqual(await h.store.readThumb(id), FAKE_THUMB_BYTES);

    assert.equal(h.opsFactoryCalls, 1);
    assert.equal(h.ops.calls.makeThumb.length, 1);
    const thumbCall = h.ops.calls.makeThumb[0];
    assert.equal(thumbCall.width, 256);
    assert.match(thumbCall.input, /thumb-src\.png$/);
    assert.equal(thumbCall.output, `${thumbCall.input}.webp`);
    assert.deepEqual(thumbCall.inputBytes, expectedPng);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);

    const expectedWorkflow = {
      1: { class_type: 'UNETLoader', inputs: { unet_name: 'z-image-turbo-fp8.safetensors', weight_dtype: 'default' } },
      2: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'qwen_image', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      4: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3, sampling: 'flow' } },
      5: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
      6: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
      7: { class_type: 'EmptySD3LatentImage', inputs: { width: 720, height: 1280, batch_size: 1 } },
      8: {
        class_type: 'KSampler',
        inputs: {
          model: ['4', 0],
          seed: 424242,
          steps: 8,
          cfg: 2,
          sampler_name: 'euler',
          scheduler: 'simple',
          positive: ['5', 0],
          negative: ['6', 0],
          latent_image: ['7', 0],
          denoise: 1,
        },
      },
      9: { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
      10: { class_type: 'PreviewImage', inputs: { images: ['9', 0] } },
    };
    assert.equal(h.client.calls.objectInfo.length, 1);
    assert.equal(h.client.calls.submitPrompt.length, 1);
    assert.deepEqual(h.client.calls.submitPrompt[0].workflow, expectedWorkflow);
    assert.equal(h.client.calls.submitPrompt[0].options.clientId, 'dsh-image-studio');
    assert.equal(h.client.calls.submitPrompt[0].options.signal, undefined);
    assert.deepEqual(h.client.calls.getHistory.map((call) => call.promptId), ['prompt-1']);
    assert.deepEqual(h.client.calls.viewImage[0].image, { filename: 'prompt-1.png', subfolder: '', type: 'output' });
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.client.calls.free.length, 0);

    assert.equal(h.backend.ensureCalls.length, 1);
    assert.equal(h.backend.ensureCalls[0].signal, undefined);
    assert.equal(h.backend.gcCalls.length, 0);
    assert.equal(clock.getCallCount(), 3);
    assert.equal(h.service.isBusy(), false);
    assert.deepEqual(h.logs, []);
  } finally {
    await h.cleanup();
  }
});

test('文生图参数校验：缺失会话、空 prompt、非法模型/画幅/种子/负向提示均抛 INVALID_INPUT', async () => {
  const h = await createHarness();
  try {
    const base = { sessionId: 'sess-validate', prompt: '一只猫', model: 'zimage', aspect: 'square', seed: 1 };
    const cases = [
      ['缺少 sessionId', { ...base, sessionId: undefined }],
      ['空白 sessionId', { ...base, sessionId: '   ' }],
      ['非字符串 sessionId', { ...base, sessionId: 123 }],
      ['空 prompt', { ...base, prompt: '' }],
      ['空白 prompt', { ...base, prompt: '   ' }],
      ['非字符串 prompt', { ...base, prompt: 42 }],
      ['未知模型', { ...base, model: 'sdxl' }],
      ['编辑模型用于文生图', { ...base, model: 'klein' }],
      ['非法画幅', { ...base, aspect: 'wide' }],
      ['seed=0', { ...base, seed: 0 }],
      ['seed 负数', { ...base, seed: -1 }],
      ['seed 小数', { ...base, seed: 1.5 }],
      ['seed 超上限', { ...base, seed: SEED_MAX + 1 }],
      ['seed 字符串', { ...base, seed: '123' }],
      ['seed NaN', { ...base, seed: Number.NaN }],
      ['negativePrompt 非字符串', { ...base, negativePrompt: 123 }],
    ];
    for (const [label, args] of cases) {
      await expectRejectCode(
        () => h.service.generateImage(args),
        ERROR_CODES.INVALID_INPUT,
        (error) => {
          assert.equal(error.name, 'ImageStudioError', label);
          if (label.startsWith('seed')) {
            assert.deepEqual(error.details, { field: 'seed' }, label);
          }
        },
      );
    }
    assert.equal(h.backend.ensureCalls.length, 0);
    assert.equal(h.client.calls.objectInfo.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    assert.equal(h.uuidGen.calls.length, 0);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('文生图 Chroma 分支：提交 UnetLoaderGGUF 与 CFGGuider 工作流并使用默认负向提示', async () => {
  const h = await createHarness();
  try {
    const prompt = '一座漂浮在云端的玻璃城堡';
    const result = await h.service.generateImage({
      sessionId: 'sess-chroma',
      prompt,
      model: 'chroma',
      aspect: 'landscape',
    });
    const expectedWorkflow = {
      1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'chroma1-HD-Q4_K_M.gguf' } },
      2: { class_type: 'CLIPLoader', inputs: { clip_name: 't5xxl_fp8_e4m3fn_scaled.safetensors', type: 'chroma', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      4: { class_type: 'T5TokenizerOptions', inputs: { clip: ['2', 0], min_padding: 0, min_length: 0 } },
      5: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 1 } },
      6: { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 0], text: prompt } },
      7: { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 0], text: DEFAULT_NEGATIVE_PROMPT } },
      8: { class_type: 'EmptySD3LatentImage', inputs: { width: 1280, height: 720, batch_size: 1 } },
      9: { class_type: 'RandomNoise', inputs: { noise_seed: 1073741824 } },
      10: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      11: { class_type: 'CFGGuider', inputs: { model: ['5', 0], positive: ['6', 0], negative: ['7', 0], cfg: 3.5 } },
      12: { class_type: 'BasicScheduler', inputs: { model: ['5', 0], scheduler: 'beta', steps: 26, denoise: 1 } },
      13: {
        class_type: 'SamplerCustomAdvanced',
        inputs: { noise: ['9', 0], guider: ['11', 0], sampler: ['10', 0], sigmas: ['12', 0], latent_image: ['8', 0] },
      },
      14: { class_type: 'VAEDecode', inputs: { samples: ['13', 0], vae: ['3', 0] } },
      15: { class_type: 'PreviewImage', inputs: { images: ['14', 0] } },
    };
    assert.equal(h.client.calls.submitPrompt.length, 1);
    assert.deepEqual(h.client.calls.submitPrompt[0].workflow, expectedWorkflow);
    const workflow = h.client.calls.submitPrompt[0].workflow;
    assert.equal(workflow[1].class_type, 'UnetLoaderGGUF');
    assert.equal(workflow[1].inputs.unet_name, 'chroma1-HD-Q4_K_M.gguf');
    assert.equal(workflow[11].class_type, 'CFGGuider');
    assert.equal(workflow[11].inputs.cfg, 3.5);
    assert.equal(workflow[7].inputs.text, DEFAULT_NEGATIVE_PROMPT);
    assert.equal(result.manifest.model, 'chroma');
    assert.equal(result.manifest.width, 1280);
    assert.equal(result.manifest.height, 720);
    assert.equal(result.manifest.seed, 1073741824);
    assert.equal(result.manifest.action, 'generate');
    assert.equal(result.manifest.version, 1);
    assert.equal(result.manifest.rootId, result.manifest.id);
    assert.equal(result.manifest.taskId, 'prompt-1');
    assert.equal(result.manifest.createdAt, new Date(FIXED_NOW).toISOString());
    assert.equal(result.manifest.durationMs, 0);
    assert.equal(result.autoFullEdit, false);
    assert.equal(result.reason, null);
    assert.equal(h.attachments.saves.length, 1);
    assert.deepEqual(h.attachments.saves[0].data, makePng(1280, 720, { fill: 1 }));
    assert.equal(h.attachments.saves[0].name, `${result.manifest.id}.png`);
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.client.calls.free.length, 0);
  } finally {
    await h.cleanup();
  }
});

test('文生图模型与节点校验：缺失节点报 NODE_MISSING、缺模型文件报 MODEL_MISSING、无可用后端报 BACKEND_UNAVAILABLE', async () => {
  const h = await createHarness();
  try {
    h.client.handlers.objectInfo = () => makeObjectInfo({ omitNodes: ['CFGGuider'] });
    await expectRejectCode(
      () => h.service.generateImage({ sessionId: 'sess-missing', prompt: '测试', model: 'chroma', aspect: 'square', seed: 1 }),
      ERROR_CODES.NODE_MISSING,
      (error) => {
        assert.equal(error.name, 'ImageStudioError');
        assert.deepEqual(error.details, { family: 'chroma', missingNodes: ['CFGGuider'] });
        assert.match(error.message, /Chroma1-HD/);
        assert.match(error.message, /CFGGuider/);
      },
    );
    h.client.handlers.objectInfo = () => makeObjectInfo({ unetGguf: ['flux-2-klein-4b-Q4_K_M.gguf'] });
    await expectRejectCode(
      () => h.service.generateImage({ sessionId: 'sess-missing', prompt: '测试', model: 'chroma', aspect: 'square', seed: 1 }),
      ERROR_CODES.MODEL_MISSING,
      (error) => {
        assert.deepEqual(error.details, { family: 'chroma', missing: ['unet'] });
        assert.match(error.message, /未找到 Chroma1-HD 所需模型文件（unet）/);
      },
    );
    h.client.handlers.objectInfo = () => makeObjectInfo({ clips: ['t5xxl_fp8_e4m3fn_scaled.safetensors'] });
    await expectRejectCode(
      () => h.service.generateImage({ sessionId: 'sess-missing', prompt: '测试', model: 'zimage', aspect: 'square', seed: 1 }),
      ERROR_CODES.MODEL_MISSING,
      (error) => {
        assert.deepEqual(error.details, { family: 'zimage', missing: ['clip'] });
        assert.match(error.message, /未找到 Z-Image-Turbo 所需模型文件（clip）/);
      },
    );
    h.backend.ensureImpl = () => null;
    await expectRejectCode(
      () => h.service.generateImage({ sessionId: 'sess-missing', prompt: '测试', model: 'zimage', aspect: 'square', seed: 1 }),
      ERROR_CODES.BACKEND_UNAVAILABLE,
      (error) => {
        assert.equal(error.message, '未检测到可用的 ComfyUI 后端');
        assert.equal(error.details, undefined);
      },
    );
    assert.equal(h.backend.ensureCalls.length, 4);
    assert.equal(h.client.calls.objectInfo.length, 3);
    assert.equal(h.client.calls.submitPrompt.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    assert.equal(h.uuidGen.calls.length, 0);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('文生图与编辑的已中止信号：预先 abort 的 signal 立即以 ABORTED 拒绝且不访问后端', async () => {
  const h = await createHarness();
  try {
    const controller = new AbortController();
    controller.abort();
    await expectRejectCode(
      () => h.service.generateImage({
        sessionId: 'sess-abort',
        prompt: '不会提交',
        model: 'zimage',
        aspect: 'square',
        seed: 1,
        signal: controller.signal,
      }),
      ERROR_CODES.ABORTED,
      (error) => {
        assert.equal(error.name, 'AbortError');
        assert.equal(error.message, '已取消');
      },
    );
    await expectRejectCode(
      () => h.service.editImage({
        sessionId: 'sess-abort',
        instruction: '不会执行',
        seed: 1,
        signal: controller.signal,
      }),
      ERROR_CODES.ABORTED,
      (error) => {
        assert.equal(error.name, 'AbortError');
        assert.equal(error.message, '已取消');
      },
    );
    assert.equal(h.backend.ensureCalls.length, 0);
    assert.equal(h.client.calls.objectInfo.length, 0);
    assert.equal(h.client.calls.submitPrompt.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    assert.equal(h.uuidGen.calls.length, 0);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('Comfy 执行错误：抛 COMFY_EXECUTION_ERROR、不落盘且释放忙状态后可继续生成', async () => {
  const h = await createHarness();
  try {
    h.client.handlers.getHistory = (promptId) => ({
      [promptId]: {
        status: {
          messages: [['execution_error', {
            node_id: '8',
            node_type: 'KSampler',
            exception_message: 'CUDA out of memory',
          }]],
        },
        outputs: {},
      },
    });
    await expectRejectCode(
      () => h.service.generateImage({ sessionId: 'sess-error', prompt: '失败的生成', seed: 1 }),
      ERROR_CODES.COMFY_EXECUTION_ERROR,
      (error) => {
        assert.equal(error.name, 'ImageStudioError');
        assert.equal(error.message, 'ComfyUI 执行失败（节点 8 KSampler）：CUDA out of memory');
        assert.deepEqual(error.details, { nodeId: '8', nodeType: 'KSampler' });
      },
    );
    assert.equal(h.service.isBusy(), false);
    assert.equal(h.attachments.saves.length, 0);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.opsFactoryCalls, 0);
    assert.equal(h.ops.calls.makeThumb.length, 0);
    assert.equal(h.client.calls.submitPrompt.length, 1);
    assert.equal(h.client.calls.getHistory.length, 1);
    assert.equal(h.client.calls.viewImage.length, 0);
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);

    delete h.client.handlers.getHistory;
    const retry = await h.service.generateImage({ sessionId: 'sess-error', prompt: '恢复后生成', seed: 2 });
    assert.equal(retry.manifest.prompt, '恢复后生成');
    assert.equal(retry.manifest.taskId, 'prompt-2');
    assert.equal(retry.manifest.version, 1);
    assert.equal(h.attachments.saves.length, 1);
    assert.equal((await h.store.listArtifacts()).length, 1);
    assert.equal(h.ops.calls.makeThumb.length, 1);
    assert.equal(h.client.calls.submitPrompt.length, 2);
    assert.equal(h.client.calls.getHistory.length, 2);
    assert.equal(h.client.calls.viewImage.length, 1);
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('任务串行执行：首个任务挂起时第二个不会并发提交，释放后按提交顺序完成', async () => {
  const h = await createHarness();
  try {
    const firstEntered = deferred();
    const firstRelease = deferred();
    let activeSubmits = 0;
    let maxActiveSubmits = 0;
    h.client.handlers.submitPrompt = async (workflow, options, callNo) => {
      activeSubmits += 1;
      maxActiveSubmits = Math.max(maxActiveSubmits, activeSubmits);
      try {
        if (callNo === 1) {
          firstEntered.resolve();
          await firstRelease.promise;
        }
        return { promptId: `serial-${callNo}`, number: callNo, nodeErrors: null };
      } finally {
        activeSubmits -= 1;
      }
    };
    const firstPromise = h.service.generateImage({ sessionId: 'sess-serial', prompt: '第一个任务', seed: 1 });
    await firstEntered.promise;
    assert.equal(h.service.isBusy(), true);
    assert.equal(h.client.calls.objectInfo.length, 1);
    assert.equal(h.client.calls.submitPrompt.length, 1);

    let secondSettled = false;
    const secondPromise = h.service.generateImage({ sessionId: 'sess-serial', prompt: '第二个任务', seed: 2 });
    secondPromise.then(() => { secondSettled = true; }, () => { secondSettled = true; });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(secondSettled, false);
    assert.equal(h.client.calls.objectInfo.length, 1);
    assert.equal(h.client.calls.submitPrompt.length, 1);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.service.isBusy(), true);

    firstRelease.resolve();
    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(maxActiveSubmits, 1);
    assert.equal(firstResult.manifest.prompt, '第一个任务');
    assert.equal(secondResult.manifest.prompt, '第二个任务');
    assert.equal(firstResult.manifest.taskId, 'serial-1');
    assert.equal(secondResult.manifest.taskId, 'serial-2');
    assert.notEqual(firstResult.manifest.id, secondResult.manifest.id);
    assert.equal(h.client.calls.objectInfo.length, 2);
    assert.equal(h.client.calls.submitPrompt.length, 2);
    assert.equal(h.client.calls.submitPrompt[0].workflow[5].inputs.text, '第一个任务');
    assert.equal(h.client.calls.submitPrompt[1].workflow[5].inputs.text, '第二个任务');
    assert.equal((await h.store.listArtifacts()).length, 2);
    assert.equal(h.attachments.saves.length, 2);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('模型族切换显存释放：同族不调用 /free，仅切换且队列为空时调用', async () => {
  const h = await createHarness();
  try {
    const gen = (index, model) => h.service.generateImage({
      sessionId: 'sess-free',
      prompt: `第${index}次生成`,
      model,
      aspect: 'square',
      seed: index,
    });
    await gen(1, 'zimage');
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.client.calls.free.length, 0);
    await gen(2, 'zimage');
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.client.calls.free.length, 0);

    await gen(3, 'chroma');
    assert.equal(h.client.calls.getQueue.length, 1);
    assert.equal(h.client.calls.free.length, 1);
    await gen(4, 'chroma');
    assert.equal(h.client.calls.getQueue.length, 1);
    assert.equal(h.client.calls.free.length, 1);

    h.client.handlers.getQueue = () => ({
      running: [{ number: 1, promptId: 'other-running', prompt: null }],
      pending: [],
    });
    await gen(5, 'zimage');
    assert.equal(h.client.calls.getQueue.length, 2);
    assert.equal(h.client.calls.free.length, 1);

    h.client.handlers.getQueue = () => ({
      running: [],
      pending: [{ number: 2, promptId: 'other-pending', prompt: null }],
    });
    await gen(6, 'chroma');
    assert.equal(h.client.calls.getQueue.length, 3);
    assert.equal(h.client.calls.free.length, 1);

    delete h.client.handlers.getQueue;
    await gen(7, 'zimage');
    assert.equal(h.client.calls.getQueue.length, 4);
    assert.equal(h.client.calls.free.length, 2);

    assert.equal(h.client.calls.submitPrompt.length, 7);
    assert.equal(h.attachments.saves.length, 7);
    assert.equal((await h.store.listArtifacts()).length, 7);
    assert.equal(h.client.calls.free.every((call) => call.signal === undefined), true);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('整图编辑：先文生图再以 Klein 工作流派生 version 2，继承谱系并上传整图', async () => {
  const h = await createHarness();
  try {
    const source = await h.service.generateImage({
      sessionId: 'sess-edit-full',
      prompt: '一只坐在窗台上的橘猫',
      seed: 101,
    });
    assert.equal(h.uuidGen.calls.length, 2);
    const sourcePng = h.attachments.saves[0].data;
    assert.deepEqual(sourcePng, makePng(1024, 1024, { fill: 1 }));
    const instruction = '把背景换成黄昏的海滩';
    const edited = await h.service.editImage({
      sessionId: 'sess-edit-full',
      sourceArtifactId: source.manifest.id,
      instruction,
      seed: 77,
    });
    assert.equal(h.uuidGen.calls.length, 7);
    const nonce = h.uuidGen.calls[2];
    const uploadShort = expectedShortId(h.uuidGen.calls[3]);
    const expectedId = `art_${h.uuidGen.calls[5]}`;
    assert.equal(edited.manifest.id, expectedId);
    const subfolder = `image-studio-tmp/${nonce}`;
    const expectedInputName = `${subfolder}/uploaded-1.png`;
    const expectedCreatedAt = new Date(FIXED_NOW).toISOString();
    const expectedRef = { attachmentId: 'att_2', mediaType: 'image/png', name: `${expectedId}.png` };
    const outputPng = makePng(1024, 1024, { fill: 1 });
    const expectedManifest = {
      id: expectedId,
      rootId: source.manifest.id,
      parentId: source.manifest.id,
      version: 2,
      sessionId: 'sess-edit-full',
      action: 'edit',
      model: 'klein',
      prompt: source.manifest.prompt,
      instruction,
      width: 1024,
      height: 1024,
      seed: 77,
      sourceArtifactId: source.manifest.id,
      annotationId: null,
      editMode: 'full',
      cropRect: null,
      featherRadius: null,
      attachmentRef: expectedRef,
      taskId: 'prompt-2',
      createdAt: expectedCreatedAt,
      durationMs: 0,
    };
    assert.equal(Object.isFrozen(edited.manifest), true);
    assert.deepEqual(edited.manifest, expectedManifest);
    assert.equal(edited.manifest.rootId, source.manifest.id);
    assert.equal(edited.manifest.version, 2);
    assert.equal(edited.manifest.parentId, source.manifest.id);
    assert.equal(edited.manifest.editMode, 'full');
    assert.equal(edited.manifest.cropRect, null);
    assert.equal(edited.manifest.featherRadius, null);
    assert.equal(edited.manifest.action, 'edit');
    assert.equal(edited.autoFullEdit, false);
    assert.equal(edited.reason, EDIT_MODE_REASONS.REQUESTED_FULL);
    assert.equal(edited.summary.version, 2);
    assert.equal(edited.summary.imageUrl, `/api/image-studio/artifacts/${expectedId}/image`);
    assert.equal(edited.summary.metaUrl, `/api/image-studio/artifacts/${expectedId}`);

    const uploadCall = h.client.calls.uploadImage[0];
    assert.equal(h.client.calls.uploadImage.length, 1);
    assert.deepEqual(uploadCall.data, sourcePng);
    assert.equal(uploadCall.filename, `${uploadShort}.png`);
    assert.equal(uploadCall.subfolder, subfolder);
    assert.equal(uploadCall.overwrite, true);
    assert.equal(uploadCall.signal, undefined);

    const expectedWorkflow = {
      1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'flux-2-klein-4b-Q4_K_M.gguf' } },
      2: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'flux2', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
      4: { class_type: 'LoadImage', inputs: { image: expectedInputName } },
      5: {
        class_type: 'ImageScaleToTotalPixels',
        inputs: { image: ['4', 0], upscale_method: 'nearest-exact', megapixels: 1, resolution_steps: 64 },
      },
      6: { class_type: 'GetImageSize', inputs: { image: ['5', 0] } },
      7: { class_type: 'CLIPTextEncode', inputs: { text: instruction, clip: ['2', 0] } },
      8: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } },
      9: { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['3', 0] } },
      10: { class_type: 'ReferenceLatent', inputs: { conditioning: ['11', 0], latent: ['9', 0] } },
      11: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['8', 0] } },
      12: { class_type: 'ReferenceLatent', inputs: { conditioning: ['7', 0], latent: ['9', 0] } },
      13: { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['12', 0], negative: ['10', 0], cfg: 1 } },
      14: { class_type: 'RandomNoise', inputs: { noise_seed: 77 } },
      15: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      16: { class_type: 'Flux2Scheduler', inputs: { steps: 4, width: ['6', 0], height: ['6', 1] } },
      17: { class_type: 'EmptyFlux2LatentImage', inputs: { width: ['6', 0], height: ['6', 1], batch_size: 1 } },
      18: {
        class_type: 'SamplerCustomAdvanced',
        inputs: { noise: ['14', 0], guider: ['13', 0], sampler: ['15', 0], sigmas: ['16', 0], latent_image: ['17', 0] },
      },
      19: { class_type: 'VAEDecode', inputs: { samples: ['18', 0], vae: ['3', 0] } },
      20: { class_type: 'PreviewImage', inputs: { images: ['19', 0] } },
    };
    assert.equal(h.client.calls.submitPrompt.length, 2);
    assert.deepEqual(h.client.calls.submitPrompt[1].workflow, expectedWorkflow);
    assert.equal(h.client.calls.submitPrompt[1].workflow[4].class_type, 'LoadImage');
    assert.equal(h.client.calls.submitPrompt[1].workflow[4].inputs.image, expectedInputName);
    assert.deepEqual(h.client.calls.getHistory.map((call) => call.promptId), ['prompt-1', 'prompt-2']);
    assert.equal(h.client.calls.getQueue.length, 1);
    assert.equal(h.client.calls.free.length, 1);

    assert.equal(h.attachments.saves.length, 2);
    const editedSave = h.attachments.saves[1];
    assert.equal(editedSave.name, `${expectedId}.png`);
    assert.equal(editedSave.mediaType, 'image/png');
    assert.deepEqual(editedSave.ref, expectedRef);
    assert.deepEqual(editedSave.data, outputPng);
    assert.equal(h.opsFactoryCalls, 1);
    assert.equal(h.ops.calls.makeThumb.length, 2);
    assert.equal(h.ops.calls.makeThumb[1].width, 256);
    assert.deepEqual(h.ops.calls.makeThumb[1].inputBytes, outputPng);
    assert.equal(h.ops.calls.cropToPng.length, 0);
    assert.equal(h.ops.calls.stitchLocal.length, 0);
    assert.equal(h.ops.calls.validateMask.length, 0);

    assert.equal((await h.store.listArtifacts()).length, 2);
    assert.deepEqual(await h.store.getArtifact(expectedId), expectedManifest);
    assert.deepEqual(await h.store.readThumb(expectedId), FAKE_THUMB_BYTES);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);

    const uploadTarget = join(h.inputDir, 'image-studio-tmp', nonce, 'uploaded-1.png');
    const uploadDir = join(h.inputDir, 'image-studio-tmp', nonce);
    assert.equal(existsSync(uploadTarget), false);
    assert.equal(existsSync(uploadDir), false);
    assert.deepEqual(h.fsSpy.calls.unlink, [uploadTarget]);
    assert.deepEqual(h.fsSpy.calls.rmdir, [uploadDir]);
    assert.deepEqual(h.backend.gcCalls, [{ nowMs: FIXED_NOW, inputDir: h.inputDir }]);
    assert.equal(h.service.isBusy(), false);
    assert.deepEqual(h.logs, []);
  } finally {
    await h.cleanup();
  }
});

test('局部编辑：标注驱动裁切上传与贴回，派生 local 版本且输出保持源尺寸', async () => {
  const h = await createHarness();
  try {
    const source = await seedRootArtifact(h, {
      idNumber: 0x1101,
      sessionId: 'sess-local',
      prompt: '海边的灯塔',
      fill: 10,
    });
    const geometry = { rect: { x0: 0.25, y0: 0.25, x1: 0.5, y1: 0.5 } };
    const annotation = await h.service.createAnnotation({
      sessionId: 'sess-local',
      artifactId: source.id,
      kind: 'rect',
      geometry,
    });
    const expectedAnnotationId = createAnnotationId(h.uuidGen.calls[0]);
    assert.equal(annotation.annotationId, expectedAnnotationId);
    const geo = buildLocalGeometryFromNormalized({ kind: 'rect', rect: geometry.rect }, 1024, 1024);
    assert.deepEqual(geo.bbox, { x0: 256, y0: 256, x1: 512, y1: 512 });
    assert.deepEqual(geo.cropRect, { x0: 152, y0: 152, x1: 616, y1: 616 });
    assert.deepEqual(geo.cropSize, { width: 464, height: 464 });
    assert.equal(geo.featherRadius, 31);
    assert.deepEqual(annotation.bbox, geo.bbox);
    assert.deepEqual(annotation.cropRect, geo.cropRect);
    assert.equal(annotation.featherRadius, 31);

    const instruction = '把灯塔涂成红色';
    const edited = await h.service.editImage({
      sessionId: 'sess-local',
      sourceArtifactId: source.id,
      annotationId: annotation.annotationId,
      instruction,
      seed: 99,
    });
    assert.equal(h.uuidGen.calls.length, 6);
    const nonce = h.uuidGen.calls[1];
    const uploadShort = expectedShortId(h.uuidGen.calls[2]);
    const expectedId = `art_${h.uuidGen.calls[4]}`;
    assert.equal(edited.manifest.id, expectedId);
    const subfolder = `image-studio-tmp/${nonce}`;
    const expectedInputName = `${subfolder}/uploaded-1.png`;
    const expectedCropPng = makePng(464, 464, { fill: 1 });
    const expectedGeneratedPng = makePng(1024, 1024, { fill: 1 });
    const expectedStitchedPng = makePng(1024, 1024, { fill: 2 });
    const expectedRef = { attachmentId: 'att_1', mediaType: 'image/png', name: `${expectedId}.png` };
    const expectedManifest = {
      id: expectedId,
      rootId: source.id,
      parentId: source.id,
      version: 2,
      sessionId: 'sess-local',
      action: 'edit',
      model: 'klein',
      prompt: source.manifest.prompt,
      instruction,
      width: 1024,
      height: 1024,
      seed: 99,
      sourceArtifactId: source.id,
      annotationId: expectedAnnotationId,
      editMode: 'local',
      cropRect: geo.cropRect,
      featherRadius: 31,
      attachmentRef: expectedRef,
      taskId: 'prompt-1',
      createdAt: new Date(FIXED_NOW).toISOString(),
      durationMs: 0,
    };
    assert.equal(Object.isFrozen(edited.manifest), true);
    assert.deepEqual(edited.manifest, expectedManifest);
    assert.equal(edited.manifest.version, 2);
    assert.equal(edited.manifest.parentId, source.id);
    assert.equal(edited.manifest.rootId, source.id);
    assert.equal(edited.manifest.editMode, 'local');
    assert.deepEqual(edited.manifest.cropRect, geo.cropRect);
    assert.equal(edited.manifest.featherRadius, 31);
    assert.equal(edited.manifest.action, 'edit');
    assert.equal(edited.manifest.width, source.manifest.width);
    assert.equal(edited.manifest.height, source.manifest.height);
    assert.equal(edited.autoFullEdit, false);
    assert.equal(edited.reason, EDIT_MODE_REASONS.REQUESTED_LOCAL);
    assert.equal(edited.summary.editMode, 'local');
    assert.equal('stitchMetrics' in edited, false);

    assert.equal(h.opsFactoryCalls, 1);
    assert.equal(h.ops.calls.cropToPng.length, 1);
    const cropCall = h.ops.calls.cropToPng[0];
    assert.match(cropCall.input, /-source\.png$/);
    assert.match(cropCall.output, /-crop\.png$/);
    assert.deepEqual(cropCall.cropRect, geo.cropRect);
    assert.deepEqual(cropCall.inputBytes, source.png);
    assert.equal(existsSync(cropCall.input), false);
    assert.equal(existsSync(cropCall.output), false);

    assert.equal(h.client.calls.uploadImage.length, 1);
    const uploadCall = h.client.calls.uploadImage[0];
    assert.deepEqual(uploadCall.data, expectedCropPng);
    assert.equal(uploadCall.filename, `${uploadShort}.png`);
    assert.equal(uploadCall.subfolder, subfolder);
    assert.equal(uploadCall.overwrite, true);
    assert.equal(h.client.calls.submitPrompt.length, 1);
    const workflow = h.client.calls.submitPrompt[0].workflow;
    assert.equal(workflow[1].inputs.unet_name, 'flux-2-klein-4b-Q4_K_M.gguf');
    assert.equal(workflow[2].inputs.clip_name, 'qwen_3_4b.safetensors');
    assert.equal(workflow[2].inputs.type, 'flux2');
    assert.equal(workflow[3].inputs.vae_name, 'flux2-vae.safetensors');
    assert.equal(workflow[4].class_type, 'LoadImage');
    assert.equal(workflow[4].inputs.image, expectedInputName);
    assert.equal(workflow[7].inputs.text, instruction);
    assert.equal(workflow[14].inputs.noise_seed, 99);
    assert.equal(workflow[20].class_type, 'PreviewImage');

    assert.equal(h.ops.calls.stitchLocal.length, 1);
    const stitchCall = h.ops.calls.stitchLocal[0];
    assert.equal(stitchCall.source, cropCall.input);
    assert.match(stitchCall.generated, /-generated\.png$/);
    assert.match(stitchCall.output, /-stitched\.png$/);
    assert.deepEqual(stitchCall.cropRect, geo.cropRect);
    assert.deepEqual(stitchCall.selection, { kind: 'rect', rect: { x0: 256, y0: 256, x1: 512, y1: 512 } });
    assert.equal(stitchCall.featherRadius, 31);
    assert.deepEqual(stitchCall.sourceBytes, source.png);
    assert.deepEqual(stitchCall.generatedBytes, expectedGeneratedPng);
    assert.equal(stitchCall.ctx.signal, undefined);
    assert.equal(existsSync(stitchCall.output), false);

    assert.equal(h.ops.calls.makeThumb.length, 1);
    assert.equal(h.ops.calls.makeThumb[0].width, 256);
    assert.deepEqual(h.ops.calls.makeThumb[0].inputBytes, expectedStitchedPng);
    assert.equal(h.ops.calls.validateMask.length, 0);
    assert.equal(h.attachments.saves.length, 1);
    assert.deepEqual(h.attachments.saves[0].data, expectedStitchedPng);
    assert.equal(h.attachments.saves[0].name, `${expectedId}.png`);
    assert.deepEqual(h.attachments.saves[0].ref, expectedRef);

    assert.equal((await h.store.listArtifacts()).length, 2);
    assert.deepEqual(await h.store.getArtifact(expectedId), expectedManifest);
    assert.deepEqual(await h.store.readThumb(expectedId), FAKE_THUMB_BYTES);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);
    assert.deepEqual(await fsp.readdir(join(h.inputDir, 'image-studio-tmp')), []);
    const uploadTarget = join(h.inputDir, 'image-studio-tmp', nonce, 'uploaded-1.png');
    const uploadDir = join(h.inputDir, 'image-studio-tmp', nonce);
    assert.equal(existsSync(uploadTarget), false);
    assert.equal(existsSync(uploadDir), false);
    assert.deepEqual(h.fsSpy.calls.unlink, [uploadTarget]);
    assert.deepEqual(h.fsSpy.calls.rmdir, [uploadDir]);
    assert.deepEqual(h.backend.gcCalls, [{ nowMs: FIXED_NOW, inputDir: h.inputDir }]);
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.client.calls.free.length, 0);
    assert.equal(h.service.isBusy(), false);
    assert.deepEqual(h.logs, []);
  } finally {
    await h.cleanup();
  }
});

test('局部贴回校验失败：alphaZeroDiffPixels/outsideCropDiffPixels 非零或尺寸不符均抛 OUTPUT_INVALID', async () => {
  const h = await createHarness();
  try {
    const source = await seedRootArtifact(h, {
      idNumber: 0x1201,
      sessionId: 'sess-stitch',
      prompt: '海边的灯塔',
      fill: 10,
    });
    const annotation = await h.service.createAnnotation({
      sessionId: 'sess-stitch',
      artifactId: source.id,
      kind: 'rect',
      geometry: { rect: { x0: 0.25, y0: 0.25, x1: 0.5, y1: 0.5 } },
    });
    const scenarios = [
      {
        name: 'alphaZeroDiffPixels 非零',
        metrics: { width: 1024, height: 1024, alphaZeroDiffPixels: 2, outsideCropDiffPixels: 0 },
        pngSize: { width: 1024, height: 1024 },
        expectedDetails: {
          expectedWidth: 1024, expectedHeight: 1024,
          actualWidth: 1024, actualHeight: 1024,
          alphaZeroDiffPixels: 2, outsideCropDiffPixels: 0,
        },
      },
      {
        name: 'outsideCropDiffPixels 非零',
        metrics: { width: 1024, height: 1024, alphaZeroDiffPixels: 0, outsideCropDiffPixels: 5 },
        pngSize: { width: 1024, height: 1024 },
        expectedDetails: {
          expectedWidth: 1024, expectedHeight: 1024,
          actualWidth: 1024, actualHeight: 1024,
          alphaZeroDiffPixels: 0, outsideCropDiffPixels: 5,
        },
      },
      {
        name: '贴回尺寸与源尺寸不一致',
        metrics: { width: 1023, height: 1024, alphaZeroDiffPixels: 0, outsideCropDiffPixels: 0 },
        pngSize: { width: 1024, height: 1024 },
        expectedDetails: {
          expectedWidth: 1024, expectedHeight: 1024,
          actualWidth: 1023, actualHeight: 1024,
          alphaZeroDiffPixels: 0, outsideCropDiffPixels: 0,
        },
      },
      {
        name: 'stitchLocal 返回空指标',
        metrics: null,
        pngSize: { width: 1024, height: 1024 },
        expectedDetails: {
          expectedWidth: 1024, expectedHeight: 1024,
          actualWidth: 0, actualHeight: 0,
          alphaZeroDiffPixels: -1, outsideCropDiffPixels: -1,
        },
      },
      {
        name: '指标通过但贴回 PNG 尺寸错误',
        metrics: { width: 1024, height: 1024, alphaZeroDiffPixels: 0, outsideCropDiffPixels: 0 },
        pngSize: { width: 512, height: 512 },
        expectedDetails: undefined,
        expectedMessage: '局部贴回输出尺寸与源图不一致',
      },
    ];
    let currentScenario = null;
    h.ops.handlers.stitchLocal = async (args) => {
      const scenario = currentScenario;
      assert.ok(scenario, '必须在设置场景后调用 stitchLocal');
      await fsp.writeFile(args.output, makePng(scenario.pngSize.width, scenario.pngSize.height, { fill: 2 }));
      return scenario.metrics;
    };
    for (const scenario of scenarios) {
      currentScenario = scenario;
      await expectRejectCode(
        () => h.service.editImage({
          sessionId: 'sess-stitch',
          sourceArtifactId: source.id,
          annotationId: annotation.annotationId,
          instruction: `失败场景：${scenario.name}`,
          seed: 21,
        }),
        ERROR_CODES.OUTPUT_INVALID,
        (error) => {
          assert.equal(error.name, 'ImageStudioError', scenario.name);
          if (scenario.expectedDetails) {
            assert.deepEqual(error.details, scenario.expectedDetails, scenario.name);
          } else {
            assert.equal(error.details, undefined, scenario.name);
            assert.equal(error.message, scenario.expectedMessage, scenario.name);
          }
          assert.equal(h.service.isBusy(), false, `${scenario.name} 失败后应释放忙状态`);
        },
      );
    }
    assert.equal(h.ops.calls.cropToPng.length, scenarios.length);
    assert.equal(h.ops.calls.stitchLocal.length, scenarios.length);
    assert.equal(h.ops.calls.makeThumb.length, 0);
    assert.equal(h.ops.calls.validateMask.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    assert.equal(h.client.calls.uploadImage.length, scenarios.length);
    assert.equal(h.client.calls.submitPrompt.length, scenarios.length);
    assert.equal(h.backend.gcCalls.length, scenarios.length);
    assert.equal(h.backend.gcCalls.every((call) => call.inputDir === h.inputDir && call.nowMs === FIXED_NOW), true);
    assert.equal((await h.store.listArtifacts()).length, 1);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);
    assert.deepEqual(await fsp.readdir(join(h.inputDir, 'image-studio-tmp')), []);
    assert.equal(h.fsSpy.calls.unlink.length, scenarios.length);
    assert.equal(h.fsSpy.calls.rmdir.length, scenarios.length);
    for (let i = 0; i < scenarios.length; i += 1) {
      const uploadCall = h.client.calls.uploadImage[i];
      const expectedName = `uploaded-${i + 1}.png`;
      assert.equal(existsSync(join(h.inputDir, ...uploadCall.subfolder.split('/').filter(Boolean), expectedName)), false);
    }
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.client.calls.free.length, 0);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('局部编辑大选区自动降级整图：包围盒超过 60% 时跳过裁切贴回并返回 autoFullEdit', async () => {
  const h = await createHarness();
  try {
    const source = await seedRootArtifact(h, {
      idNumber: 0x1301,
      sessionId: 'sess-auto-full',
      prompt: '街角咖啡店',
      fill: 10,
    });
    const geometry = { rect: { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.9 } };
    const geo = buildLocalGeometryFromNormalized({ kind: 'rect', rect: geometry.rect }, 1024, 1024);
    assert.deepEqual(geo.bbox, { x0: 102, y0: 102, x1: 922, y1: 922 });
    assert.equal(geo.autoFullEdit, true);
    const annotation = await h.service.createAnnotation({
      sessionId: 'sess-auto-full',
      artifactId: source.id,
      kind: 'rect',
      geometry,
    });
    assert.equal(annotation.autoFullEdit, true);
    const edited = await h.service.editImage({
      sessionId: 'sess-auto-full',
      sourceArtifactId: source.id,
      annotationId: annotation.annotationId,
      instruction: '把画面整体调暖',
      seed: 8,
    });
    const expectedId = `art_${h.uuidGen.calls[4]}`;
    assert.equal(edited.manifest.id, expectedId);
    assert.equal(edited.manifest.parentId, source.id);
    assert.equal(edited.manifest.rootId, source.id);
    assert.equal(edited.manifest.version, 2);
    assert.equal(edited.manifest.model, 'klein');
    assert.equal(edited.manifest.editMode, 'full');
    assert.equal(edited.manifest.annotationId, annotation.annotationId);
    assert.equal(edited.manifest.cropRect, null);
    assert.equal(edited.manifest.featherRadius, null);
    assert.equal(edited.manifest.width, 1024);
    assert.equal(edited.manifest.height, 1024);
    assert.equal(edited.manifest.sourceArtifactId, source.id);
    assert.equal(edited.manifest.instruction, '把画面整体调暖');
    assert.equal(edited.manifest.seed, 8);
    assert.equal(edited.manifest.taskId, 'prompt-1');
    assert.equal(edited.manifest.createdAt, new Date(FIXED_NOW).toISOString());
    assert.equal(edited.attachmentRef.name, `${expectedId}.png`);
    assert.equal(edited.autoFullEdit, true);
    assert.equal(edited.reason, EDIT_MODE_REASONS.BBOX_AREA_EXCEEDED);
    assert.deepEqual(h.client.calls.uploadImage[0].data, source.png);
    assert.equal(h.ops.calls.cropToPng.length, 0);
    assert.equal(h.ops.calls.stitchLocal.length, 0);
    assert.equal(h.ops.calls.makeThumb.length, 1);
    assert.equal(h.attachments.saves.length, 1);
    assert.equal((await h.store.listArtifacts()).length, 2);
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.client.calls.free.length, 0);
    assert.equal(h.backend.gcCalls.length, 1);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('editImage 参数校验：缺失会话、空指令、非法种子与非法 ID 类型均抛 INVALID_INPUT', async () => {
  const h = await createHarness();
  try {
    const base = {
      sessionId: 'sess-edit-validate',
      instruction: '把猫变成狗',
      sourceArtifactId: 'art_00000000-0000-4000-8000-000000000001',
      seed: 5,
    };
    const cases = [
      ['缺少 sessionId', { ...base, sessionId: undefined }],
      ['空白 sessionId', { ...base, sessionId: '  ' }],
      ['空 instruction', { ...base, instruction: '' }],
      ['空白 instruction', { ...base, instruction: '   ' }],
      ['非字符串 instruction', { ...base, instruction: 123 }],
      ['sourceArtifactId 非字符串', { ...base, sourceArtifactId: 123 }],
      ['annotationId 非字符串', { ...base, annotationId: 123 }],
      ['seed=0', { ...base, seed: 0 }],
      ['seed 小数', { ...base, seed: 1.5 }],
      ['seed 超上限', { ...base, seed: SEED_MAX + 1 }],
    ];
    for (const [label, args] of cases) {
      await expectRejectCode(
        () => h.service.editImage(args),
        ERROR_CODES.INVALID_INPUT,
        (error) => {
          assert.equal(error.name, 'ImageStudioError', label);
          if (label.startsWith('seed')) assert.deepEqual(error.details, { field: 'seed' }, label);
        },
      );
    }
    assert.equal(h.backend.ensureCalls.length, 0);
    assert.equal(h.client.calls.objectInfo.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    assert.equal(h.uuidGen.calls.length, 0);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('editImage 源作品解析：不存在/跨会话报错，缺省 sourceArtifactId 取本会话最近作品', async () => {
  const h = await createHarness();
  try {
    const a1 = await seedRootArtifact(h, {
      idNumber: 0x1501,
      sessionId: 'sess-A',
      prompt: 'A1 较早',
      fill: 11,
      createdAt: '2026-12-25T01:00:00.000Z',
    });
    const a2 = await seedRootArtifact(h, {
      idNumber: 0x1502,
      sessionId: 'sess-A',
      prompt: 'A2 最近',
      fill: 12,
      createdAt: '2026-12-25T03:00:00.000Z',
    });
    const b1 = await seedRootArtifact(h, {
      idNumber: 0x1503,
      sessionId: 'sess-B',
      prompt: 'B 会话最新',
      fill: 13,
      createdAt: '2026-12-25T04:00:00.000Z',
    });
    const base = { sessionId: 'sess-A', instruction: '修改', seed: 5 };
    await expectRejectCode(
      () => h.service.editImage({ ...base, sourceArtifactId: MISSING_ARTIFACT_ID }),
      ERROR_CODES.ARTIFACT_NOT_FOUND,
      (error) => assert.equal(error.message, `作品不存在：${MISSING_ARTIFACT_ID}`),
    );
    await expectRejectCode(
      () => h.service.editImage({ ...base, sourceArtifactId: 'not-an-artifact-id' }),
      ERROR_CODES.ARTIFACT_NOT_FOUND,
      (error) => assert.equal(error.message, '作品不存在：not-an-artifact-id'),
    );
    await expectRejectCode(
      () => h.service.editImage({ ...base, sourceArtifactId: b1.id }),
      ERROR_CODES.SESSION_MISMATCH,
      (error) => assert.equal(error.message, '只能修改当前会话中的作品'),
    );
    await expectRejectCode(
      () => h.service.editImage({ sessionId: 'sess-empty', instruction: '修改', seed: 5 }),
      ERROR_CODES.ARTIFACT_NOT_FOUND,
      (error) => assert.equal(error.message, '当前会话还没有可修改的图片，请先生成一张'),
    );
    assert.equal(h.backend.ensureCalls.length, 0);
    assert.equal(h.client.calls.objectInfo.length, 0);
    assert.equal(h.attachments.saves.length, 0);

    const firstEdit = await h.service.editImage({ ...base, instruction: '基于最近作品修改' });
    const firstId = `art_${h.uuidGen.calls[3]}`;
    assert.equal(firstEdit.manifest.id, firstId);
    assert.equal(firstEdit.manifest.parentId, a2.id);
    assert.equal(firstEdit.manifest.rootId, a2.id);
    assert.equal(firstEdit.manifest.version, 2);
    assert.equal(firstEdit.manifest.sourceArtifactId, a2.id);
    assert.equal(firstEdit.manifest.prompt, 'A2 最近');
    assert.equal(firstEdit.manifest.instruction, '基于最近作品修改');
    assert.equal(firstEdit.manifest.editMode, 'full');
    assert.equal(firstEdit.manifest.model, 'klein');
    assert.deepEqual(h.client.calls.uploadImage[0].data, a2.png);
    assert.equal(h.backend.ensureCalls.length, 1);
    assert.equal(h.attachments.saves.length, 1);
    assert.equal(h.backend.gcCalls.length, 1);

    const secondEdit = await h.service.editImage({
      sessionId: 'sess-A',
      sourceArtifactId: '',
      instruction: '以空 sourceArtifactId 继续修改',
      seed: 6,
    });
    const secondId = `art_${h.uuidGen.calls[8]}`;
    assert.equal(secondEdit.manifest.id, secondId);
    assert.equal(secondEdit.manifest.parentId, firstId);
    assert.equal(secondEdit.manifest.rootId, a2.id);
    assert.equal(secondEdit.manifest.version, 3);
    assert.equal(secondEdit.manifest.sourceArtifactId, firstId);
    assert.equal(secondEdit.manifest.prompt, 'A2 最近');
    assert.deepEqual(h.client.calls.uploadImage[1].data, h.attachments.saves[0].data);
    assert.equal(h.attachments.saves.length, 2);
    assert.equal(h.backend.ensureCalls.length, 2);
    assert.equal(h.backend.gcCalls.length, 2);
    assert.equal((await h.store.listArtifacts()).length, 5);
    assert.equal(h.service.isBusy(), false);
    assert.deepEqual(await fsp.readdir(join(h.inputDir, 'image-studio-tmp')), []);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);
  } finally {
    await h.cleanup();
  }
});

test('editImage 标注解析：标注不存在、属于其他作品或会话均返回对应错误码', async () => {
  const h = await createHarness();
  try {
    const srcA = await seedRootArtifact(h, {
      idNumber: 0x1601, sessionId: 'sess-1', prompt: 'A 作品', fill: 11,
      createdAt: '2026-12-25T01:00:00.000Z',
    });
    const srcB = await seedRootArtifact(h, {
      idNumber: 0x1602, sessionId: 'sess-1', prompt: 'B 作品', fill: 12,
      createdAt: '2026-12-25T02:00:00.000Z',
    });
    const srcC = await seedRootArtifact(h, {
      idNumber: 0x1603, sessionId: 'sess-2', prompt: 'C 作品', fill: 13,
      createdAt: '2026-12-25T03:00:00.000Z',
    });
    const geometry = { rect: { x0: 0.25, y0: 0.25, x1: 0.5, y1: 0.5 } };
    const annA = await h.service.createAnnotation({ sessionId: 'sess-1', artifactId: srcA.id, kind: 'rect', geometry });
    const annB = await h.service.createAnnotation({ sessionId: 'sess-1', artifactId: srcB.id, kind: 'rect', geometry });
    const annC = await h.service.createAnnotation({ sessionId: 'sess-2', artifactId: srcC.id, kind: 'rect', geometry });
    assert.equal(annA.annotationId, `ann_${h.uuidGen.calls[0]}`);
    assert.equal(annB.annotationId, `ann_${h.uuidGen.calls[1]}`);
    assert.equal(annC.annotationId, `ann_${h.uuidGen.calls[2]}`);
    const base = { sessionId: 'sess-1', sourceArtifactId: srcA.id, instruction: '局部修改', seed: 9 };
    await expectRejectCode(
      () => h.service.editImage({ ...base, annotationId: MISSING_ANNOTATION_ID }),
      ERROR_CODES.ANNOTATION_NOT_FOUND,
      (error) => assert.equal(error.message, `标注不存在：${MISSING_ANNOTATION_ID}`),
    );
    await expectRejectCode(
      () => h.service.editImage({ ...base, annotationId: 'not-an-ann' }),
      ERROR_CODES.ANNOTATION_NOT_FOUND,
      (error) => assert.equal(error.message, '标注不存在：not-an-ann'),
    );
    await expectRejectCode(
      () => h.service.editImage({ ...base, annotationId: annC.annotationId }),
      ERROR_CODES.ANNOTATION_MISMATCH,
      (error) => assert.equal(error.message, '标注与源作品或会话不匹配'),
    );
    await expectRejectCode(
      () => h.service.editImage({ ...base, annotationId: annB.annotationId }),
      ERROR_CODES.ANNOTATION_MISMATCH,
      (error) => assert.equal(error.message, '标注与源作品或会话不匹配'),
    );
    assert.equal(h.backend.ensureCalls.length, 0);
    assert.equal(h.client.calls.objectInfo.length, 0);
    assert.equal(h.client.calls.submitPrompt.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    assert.equal(h.uuidGen.calls.length, 3);
    assert.equal((await h.store.listArtifacts()).length, 3);
    assert.equal((await fsp.readdir(h.store.annotationsDir)).length, 3);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('createAnnotation 合法几何与蒙版：校验蒙版/标注预览并持久化，返回 ann_ 标识、bbox 与几何字段', async () => {
  const h = await createHarness();
  try {
    const source = await seedRootArtifact(h, {
      idNumber: 0x1701,
      sessionId: 'sess-annot',
      prompt: '窗台上的橘猫',
      fill: 10,
    });
    const maskPng = makePng(1024, 1024, { fill: 255 });
    const annotatedPng = makePng(1024, 1024, { fill: 128 });
    const geometry = { rect: { x0: 0.25, y0: 0.25, x1: 0.5, y1: 0.5 } };
    const annotation = await h.service.createAnnotation({
      sessionId: 'sess-annot',
      artifactId: source.id,
      kind: 'rect',
      geometry,
      maskPngBase64: maskPng.toString('base64'),
      annotatedPngBase64: `data:image/png;base64,${annotatedPng.toString('base64')}`,
    });
    const expectedAnnotationId = createAnnotationId(h.uuidGen.calls[0]);
    assert.equal(h.uuidGen.calls.length, 1);
    assert.equal(annotation.annotationId, expectedAnnotationId);
    assert.match(annotation.annotationId, /^ann_/);
    const normalizedGeometry = normalizeNormalizedSelection({ kind: 'rect', rect: geometry.rect });
    const geo = buildLocalGeometryFromNormalized(normalizedGeometry, 1024, 1024);
    const expectedGeometry = { kind: 'rect', rect: { x0: 0.25, y0: 0.25, x1: 0.5, y1: 0.5 } };
    const expectedBbox = { x0: 256, y0: 256, x1: 512, y1: 512 };
    const expectedCropRect = { x0: 152, y0: 152, x1: 616, y1: 616 };
    assert.deepEqual(geo.bbox, expectedBbox);
    assert.deepEqual(geo.cropRect, expectedCropRect);
    assert.equal(geo.featherRadius, 31);
    assert.equal(geo.autoFullEdit, false);
    const expectedMaskRef = { attachmentId: 'att_1', mediaType: 'image/png', name: `${expectedAnnotationId}-mask.png` };
    const expectedAnnotatedRef = { attachmentId: 'att_2', mediaType: 'image/png', name: `${expectedAnnotationId}-annotated.png` };
    assert.equal(Object.isFrozen(annotation), true);
    assert.deepEqual(annotation, {
      annotationId: expectedAnnotationId,
      artifactId: source.id,
      sessionId: 'sess-annot',
      kind: 'rect',
      bbox: expectedBbox,
      cropRect: expectedCropRect,
      featherRadius: 31,
      autoFullEdit: false,
    });

    assert.equal(h.attachments.saves.length, 2);
    assert.deepEqual(h.attachments.saves[0].data, maskPng);
    assert.equal(h.attachments.saves[0].mediaType, 'image/png');
    assert.equal(h.attachments.saves[0].name, `${expectedAnnotationId}-mask.png`);
    assert.deepEqual(h.attachments.saves[0].ref, expectedMaskRef);
    assert.deepEqual(h.attachments.saves[1].data, annotatedPng);
    assert.equal(h.attachments.saves[1].mediaType, 'image/png');
    assert.equal(h.attachments.saves[1].name, `${expectedAnnotationId}-annotated.png`);
    assert.deepEqual(h.attachments.saves[1].ref, expectedAnnotatedRef);

    assert.equal(h.opsFactoryCalls, 1);
    assert.equal(h.ops.calls.validateMask.length, 1);
    const maskCall = h.ops.calls.validateMask[0];
    assert.equal(maskCall.minPixels, 16);
    assert.equal(maskCall.minSide, 8);
    assert.match(maskCall.path, /mask\.png$/);
    assert.deepEqual(maskCall.maskBytes, maskPng);
    assert.equal(maskCall.ctx.signal, undefined);
    assert.equal(existsSync(maskCall.path), false);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);

    const expectedCreatedAt = new Date(FIXED_NOW).toISOString();
    const stored = await h.store.getAnnotation(expectedAnnotationId);
    assert.deepEqual(stored, {
      id: expectedAnnotationId,
      sessionId: 'sess-annot',
      artifactId: source.id,
      kind: 'rect',
      geometry: expectedGeometry,
      bbox: expectedBbox,
      cropRect: expectedCropRect,
      featherRadius: 31,
      autoFullEdit: false,
      maskAttachmentRef: expectedMaskRef,
      annotatedAttachmentRef: expectedAnnotatedRef,
      createdAt: expectedCreatedAt,
    });
    assert.equal(existsSync(h.store.annotationMetaPath(expectedAnnotationId)), true);
    assert.equal(h.backend.ensureCalls.length, 0);
    assert.equal(h.service.isBusy(), false);
    assert.deepEqual(h.logs, []);
  } finally {
    await h.cleanup();
  }
});

test('createAnnotation 非法几何：越界、空选区、过小选区与非有限坐标映射为 SELECTION_INVALID 并保留 selectionCode', async () => {
  const h = await createHarness();
  try {
    const source = await seedRootArtifact(h, {
      idNumber: 0x1801,
      sessionId: 'sess-annot-err',
      fill: 10,
    });
    const base = { sessionId: 'sess-annot-err', artifactId: source.id };
    const cases = [
      { label: '未知选区类型', args: { ...base, kind: 'circle', geometry: {} }, selectionCode: null },
      { label: 'geometry 为空', args: { ...base, kind: 'rect', geometry: null }, selectionCode: null },
      { label: 'geometry 为数组', args: { ...base, kind: 'rect', geometry: [] }, selectionCode: null },
      {
        label: 'kind 与 geometry.kind 不一致',
        args: { ...base, kind: 'rect', geometry: { kind: 'point', point: { u: 0.5, v: 0.5 } } },
        selectionCode: null,
      },
      {
        label: '矩形下界越界',
        args: { ...base, kind: 'rect', geometry: { rect: { x0: -0.1, y0: 0.1, x1: 0.5, y1: 0.5 } } },
        selectionCode: 'OUT_OF_BOUNDS',
      },
      {
        label: '矩形上界越界',
        args: { ...base, kind: 'rect', geometry: { rect: { x0: 0.1, y0: 0.1, x1: 1.2, y1: 0.5 } } },
        selectionCode: 'OUT_OF_BOUNDS',
      },
      {
        label: '矩形为空',
        args: { ...base, kind: 'rect', geometry: { rect: { x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.8 } } },
        selectionCode: 'EMPTY_SELECTION',
      },
      {
        label: '矩形过小',
        args: { ...base, kind: 'rect', geometry: { rect: { x0: 0.1, y0: 0.1, x1: 0.102, y1: 0.102 } } },
        selectionCode: 'SELECTION_TOO_SMALL',
      },
      {
        label: '点越界',
        args: { ...base, kind: 'point', geometry: { point: { u: 1.1, v: 0.5 } } },
        selectionCode: 'OUT_OF_BOUNDS',
      },
      {
        label: '多边形顶点不足',
        args: { ...base, kind: 'polygon', geometry: { points: [{ u: 0.1, v: 0.1 }, { u: 0.5, v: 0.5 }] } },
        selectionCode: 'POLYGON_TOO_FEW_POINTS',
      },
      {
        label: '非有限坐标',
        args: { ...base, kind: 'rect', geometry: { rect: { x0: Number.NaN, y0: 0.1, x1: 0.5, y1: 0.5 } } },
        selectionCode: 'NON_FINITE_COORDINATE',
      },
    ];
    for (const item of cases) {
      await expectRejectCode(
        () => h.service.createAnnotation(item.args),
        ERROR_CODES.SELECTION_INVALID,
        (error) => {
          assert.equal(error.name, 'ImageStudioError', item.label);
          if (item.selectionCode === null) {
            assert.equal(error.details, undefined, item.label);
          } else {
            assert.deepEqual(error.details, { selectionCode: item.selectionCode }, item.label);
          }
        },
      );
    }
    assert.equal(h.uuidGen.calls.length, 0);
    assert.equal(h.ops.calls.validateMask.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    assert.deepEqual(await fsp.readdir(h.store.annotationsDir), []);
    assert.equal(h.backend.ensureCalls.length, 0);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('createAnnotation 蒙版与标注预览校验：非 PNG、尺寸不符、空/过小蒙版及非法 base64 报对应错误码', async () => {
  const h = await createHarness();
  try {
    const source = await seedRootArtifact(h, {
      idNumber: 0x1901,
      sessionId: 'sess-mask',
      fill: 10,
    });
    const base = {
      sessionId: 'sess-mask',
      artifactId: source.id,
      kind: 'rect',
      geometry: { rect: { x0: 0.25, y0: 0.25, x1: 0.5, y1: 0.5 } },
    };
    const validMask = makePng(1024, 1024, { fill: 255 });
    await expectRejectCode(
      () => h.service.createAnnotation({ ...base, maskPngBase64: Buffer.from('not-a-png').toString('base64') }),
      ERROR_CODES.MASK_INVALID,
      (error) => assert.match(error.message, /蒙版不是合法的 PNG 数据/),
    );
    assert.equal(h.ops.calls.validateMask.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    await expectRejectCode(
      () => h.service.createAnnotation({ ...base, maskPngBase64: makePng(512, 512, { fill: 255 }).toString('base64') }),
      ERROR_CODES.MASK_INVALID,
      (error) => {
        assert.match(error.message, /蒙版尺寸（512×512）必须与源图（1024×1024）一致/);
        assert.deepEqual(error.details, { width: 512, height: 512 });
      },
    );
    assert.equal(h.ops.calls.validateMask.length, 0);
    await expectRejectCode(
      () => h.service.createAnnotation({ ...base, maskPngBase64: '!!!!' }),
      ERROR_CODES.MASK_INVALID,
      (error) => assert.match(error.message, /不是合法的 base64 数据/),
    );

    h.ops.handlers.validateMask = () => ({ empty: true, tooSmall: false });
    await expectRejectCode(
      () => h.service.createAnnotation({ ...base, maskPngBase64: validMask.toString('base64') }),
      ERROR_CODES.MASK_INVALID,
      (error) => assert.equal(error.message, '蒙版为空（没有白色可修改区域）'),
    );
    assert.equal(h.ops.calls.validateMask.length, 1);
    h.ops.handlers.validateMask = () => ({ empty: false, tooSmall: true });
    await expectRejectCode(
      () => h.service.createAnnotation({ ...base, maskPngBase64: validMask.toString('base64') }),
      ERROR_CODES.MASK_INVALID,
      (error) => assert.equal(error.message, '蒙版可修改区域过小'),
    );
    assert.equal(h.ops.calls.validateMask.length, 2);
    for (const call of h.ops.calls.validateMask) {
      assert.deepEqual(call.maskBytes, validMask);
      assert.equal(call.minPixels, 16);
      assert.equal(call.minSide, 8);
      assert.equal(existsSync(call.path), false);
    }
    assert.equal(h.attachments.saves.length, 0);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);
    delete h.ops.handlers.validateMask;

    await expectRejectCode(
      () => h.service.createAnnotation({ ...base, annotatedPngBase64: Buffer.from('not-a-png').toString('base64') }),
      ERROR_CODES.ANNOTATED_IMAGE_INVALID,
      (error) => assert.match(error.message, /标注预览图不是合法的 PNG 数据/),
    );
    await expectRejectCode(
      () => h.service.createAnnotation({ ...base, annotatedPngBase64: makePng(64, 64, { fill: 128 }).toString('base64') }),
      ERROR_CODES.ANNOTATED_IMAGE_INVALID,
      (error) => {
        assert.match(error.message, /标注预览图尺寸必须与源图一致/);
        assert.deepEqual(error.details, { width: 64, height: 64 });
      },
    );
    await expectRejectCode(
      () => h.service.createAnnotation({ ...base, annotatedPngBase64: '@@@' }),
      ERROR_CODES.ANNOTATED_IMAGE_INVALID,
      (error) => assert.match(error.message, /不是合法的 base64 数据/),
    );
    assert.equal(h.attachments.saves.length, 0);
    assert.deepEqual(await fsp.readdir(h.store.annotationsDir), []);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);
    assert.equal(h.backend.ensureCalls.length, 0);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('createAnnotation 作品与会话校验：作品不存在报 ARTIFACT_NOT_FOUND，会话不匹配报 SESSION_MISMATCH', async () => {
  const h = await createHarness();
  try {
    const srcA = await seedRootArtifact(h, {
      idNumber: 0x2001,
      sessionId: 'sess-A',
      fill: 10,
    });
    const geometry = { rect: { x0: 0.25, y0: 0.25, x1: 0.5, y1: 0.5 } };
    await expectRejectCode(
      () => h.service.createAnnotation({ artifactId: srcA.id, kind: 'rect', geometry }),
      ERROR_CODES.INVALID_INPUT,
      (error) => assert.match(error.message, /sessionId 缺失/),
    );
    await expectRejectCode(
      () => h.service.createAnnotation({ sessionId: '   ', artifactId: srcA.id, kind: 'rect', geometry }),
      ERROR_CODES.INVALID_INPUT,
      (error) => assert.match(error.message, /sessionId 缺失/),
    );
    await expectRejectCode(
      () => h.service.createAnnotation({ sessionId: 'sess-A', artifactId: 'not-an-artifact', kind: 'rect', geometry }),
      ERROR_CODES.INVALID_INPUT,
      (error) => assert.equal(error.message, 'artifactId 非法'),
    );
    await expectRejectCode(
      () => h.service.createAnnotation({ sessionId: 'sess-A', artifactId: MISSING_ARTIFACT_ID, kind: 'rect', geometry }),
      ERROR_CODES.ARTIFACT_NOT_FOUND,
      (error) => assert.equal(error.message, `作品不存在：${MISSING_ARTIFACT_ID}`),
    );
    await expectRejectCode(
      () => h.service.createAnnotation({ sessionId: 'sess-B', artifactId: srcA.id, kind: 'rect', geometry }),
      ERROR_CODES.SESSION_MISMATCH,
      (error) => assert.equal(error.message, '标注必须属于作品所在会话'),
    );
    assert.equal(h.uuidGen.calls.length, 0);
    assert.equal(h.attachments.saves.length, 0);
    assert.equal(h.ops.calls.validateMask.length, 0);
    assert.deepEqual(await fsp.readdir(h.store.annotationsDir), []);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('readArtifactImage：缩略图优先返回 webp、无缩略图回退原图，作品不存在与附件不可用报对应错误码', async () => {
  const h = await createHarness();
  try {
    const artWithThumb = await seedRootArtifact(h, {
      idNumber: 0x2101, sessionId: 'sess-read', fill: 31, writeThumb: true,
    });
    const artNoThumb = await seedRootArtifact(h, {
      idNumber: 0x2102, sessionId: 'sess-read', fill: 32,
    });
    const artBroken = await seedRootArtifact(h, {
      idNumber: 0x2103, sessionId: 'sess-read', fill: 33, attach: false,
    });
    const thumbResult = await h.service.readArtifactImage(artWithThumb.id, { thumb: true });
    assert.deepEqual(thumbResult, { bytes: FAKE_THUMB_BYTES, contentType: 'image/webp', source: 'thumb' });
    assert.equal(h.attachments.reads.length, 0);

    const fullResult = await h.service.readArtifactImage(artWithThumb.id, { thumb: false });
    assert.deepEqual(fullResult, { bytes: artWithThumb.png, contentType: 'image/png', source: 'full' });
    assert.equal(h.attachments.reads.length, 1);
    assert.deepEqual(h.attachments.reads[0].ref, artWithThumb.ref);
    assert.equal(h.attachments.reads[0].signal, undefined);

    const fallbackResult = await h.service.readArtifactImage(artNoThumb.id, { thumb: true });
    assert.deepEqual(fallbackResult, { bytes: artNoThumb.png, contentType: 'image/png', source: 'full' });
    assert.equal(h.attachments.reads.length, 2);

    await expectRejectCode(
      () => h.service.readArtifactImage(MISSING_ARTIFACT_ID),
      ERROR_CODES.ARTIFACT_NOT_FOUND,
      (error) => assert.equal(error.message, `作品不存在：${MISSING_ARTIFACT_ID}`),
    );
    await expectRejectCode(
      () => h.service.readArtifactImage('bad-id'),
      ERROR_CODES.INVALID_INPUT,
      (error) => assert.match(error.message, /作品 ID 非法/),
    );
    assert.equal(h.attachments.reads.length, 2);

    await expectRejectCode(
      () => h.service.readArtifactImage(artBroken.id),
      ERROR_CODES.ATTACHMENT_UNAVAILABLE,
      (error) => {
        assert.match(error.message, /读取作品原图失败：附件不存在或已损坏/);
        assert.ok(error.cause instanceof Error);
      },
    );
    assert.equal(h.attachments.reads.length, 3);
    assert.deepEqual(h.attachments.reads[2].ref, artBroken.ref);

    const originalReadImage = h.attachments.readImage;
    h.attachments.readImage = async () => ({});
    await expectRejectCode(
      () => h.service.readArtifactImage(artNoThumb.id),
      ERROR_CODES.ATTACHMENT_UNAVAILABLE,
      (error) => assert.equal(error.message, '读取作品原图失败：附件服务未返回图片数据'),
    );
    h.attachments.readImage = originalReadImage;
    assert.equal(h.attachments.reads.length, 3);

    h.setAttachmentProvider(() => {
      throw new Error('附件服务尚未就绪');
    });
    await expectRejectCode(
      () => h.service.readArtifactImage(artNoThumb.id),
      ERROR_CODES.ATTACHMENT_UNAVAILABLE,
      (error) => assert.equal(error.message, 'DSH 附件服务不可用，无法保存或读取全分辨率图片'),
    );
    h.setAttachmentProvider(() => h.attachments);
    const afterRestore = await h.service.readArtifactImage(artNoThumb.id);
    assert.deepEqual(afterRestore, { bytes: artNoThumb.png, contentType: 'image/png', source: 'full' });
    assert.equal(h.attachments.reads.length, 4);
  } finally {
    await h.cleanup();
  }
});

test('getArtifactDetail 与 listSessionArtifacts：返回同谱系摘要、按时间倒序并支持 limit', async () => {
  const h = await createHarness();
  try {
    const a1 = await seedRootArtifact(h, {
      idNumber: 0x2201, sessionId: 'sess-A', prompt: 'A1 根', fill: 41,
      createdAt: '2026-12-20T01:00:00.000Z',
    });
    const a2 = await seedRootArtifact(h, {
      idNumber: 0x2202, sessionId: 'sess-A', prompt: 'A2 根', fill: 42,
      createdAt: '2026-12-20T02:00:00.000Z',
    });
    const a3 = await seedRootArtifact(h, {
      idNumber: 0x2203, sessionId: 'sess-A', prompt: 'A3 根', fill: 43,
      createdAt: '2026-12-20T03:00:00.000Z',
    });
    const b1 = await seedRootArtifact(h, {
      idNumber: 0x2204, sessionId: 'sess-B', prompt: 'B1 根', fill: 44,
      createdAt: '2026-12-20T04:00:00.000Z',
    });
    const v2Id = createArtifactId(uuidFromInt(0x2205));
    const v2CreatedAt = '2026-12-20T05:00:00.000Z';
    const v2 = createDerivedArtifact(a1.manifest, {
      id: v2Id,
      sessionId: 'sess-A',
      model: 'klein',
      prompt: a1.manifest.prompt,
      instruction: '把天空改成晚霞',
      width: a1.manifest.width,
      height: a1.manifest.height,
      seed: 555,
      sourceArtifactId: a1.id,
      annotationId: null,
      editMode: 'full',
      cropRect: null,
      featherRadius: null,
      attachmentRef: { attachmentId: 'seed-att-v2', mediaType: 'image/png', name: `${v2Id}.png` },
      taskId: 'seed-task-v2',
      createdAt: v2CreatedAt,
      durationMs: 12,
    }, [a1.manifest], { now: Date.parse(v2CreatedAt) });
    await h.store.saveArtifact(v2);

    const detailV2 = await h.service.getArtifactDetail(v2Id);
    assert.equal(detailV2.artifact.id, v2Id);
    assert.equal(detailV2.artifact.version, 2);
    assert.equal(detailV2.artifact.rootId, a1.id);
    assert.equal(detailV2.artifact.parentId, a1.id);
    assert.equal(detailV2.artifact.action, 'edit');
    assert.equal(detailV2.artifact.instruction, '把天空改成晚霞');
    assert.equal(detailV2.artifact.prompt, 'A1 根');
    assert.equal(detailV2.artifact.model, 'klein');
    assert.equal(detailV2.artifact.seed, 555);
    assert.equal(detailV2.artifact.sourceArtifactId, a1.id);
    assert.equal(detailV2.artifact.imageUrl, `/api/image-studio/artifacts/${v2Id}/image`);
    assert.equal(detailV2.artifact.thumbUrl, `/api/image-studio/artifacts/${v2Id}/image?thumb=1`);
    assert.equal(detailV2.artifact.metaUrl, `/api/image-studio/artifacts/${v2Id}`);
    assert.equal('attachmentRef' in detailV2.artifact, false);
    assert.deepEqual(detailV2.lineage.map((item) => item.id), [a1.id, v2Id]);
    assert.deepEqual(detailV2.lineage.map((item) => item.version), [1, 2]);
    for (const item of detailV2.lineage) {
      assert.equal('attachmentRef' in item, false);
      assert.equal(item.imageUrl, `/api/image-studio/artifacts/${item.id}/image`);
      assert.equal(item.thumbUrl, `/api/image-studio/artifacts/${item.id}/image?thumb=1`);
      assert.equal(item.metaUrl, `/api/image-studio/artifacts/${item.id}`);
    }
    const detailV1 = await h.service.getArtifactDetail(a1.id);
    assert.equal(detailV1.artifact.version, 1);
    assert.deepEqual(detailV1.lineage.map((item) => item.id), [a1.id, v2Id]);
    await expectRejectCode(
      () => h.service.getArtifactDetail(MISSING_ARTIFACT_ID),
      ERROR_CODES.ARTIFACT_NOT_FOUND,
      (error) => assert.equal(error.message, `作品不存在：${MISSING_ARTIFACT_ID}`),
    );
    await expectRejectCode(
      () => h.service.getArtifactDetail('bad-id'),
      ERROR_CODES.INVALID_INPUT,
      (error) => assert.match(error.message, /作品 ID 非法/),
    );

    const sessionA = await h.service.listSessionArtifacts('sess-A');
    assert.deepEqual(sessionA.map((item) => item.id), [v2Id, a3.id, a2.id, a1.id]);
    assert.deepEqual(sessionA.map((item) => item.version), [2, 1, 1, 1]);
    assert.deepEqual(sessionA.map((item) => item.createdAt), [
      v2CreatedAt,
      a3.manifest.createdAt,
      a2.manifest.createdAt,
      a1.manifest.createdAt,
    ]);
    for (const item of sessionA) {
      assert.equal(item.sessionId, 'sess-A');
      assert.equal(item.imageUrl, `/api/image-studio/artifacts/${item.id}/image`);
      assert.equal(item.thumbUrl, `/api/image-studio/artifacts/${item.id}/image?thumb=1`);
      assert.equal(item.metaUrl, `/api/image-studio/artifacts/${item.id}`);
      assert.equal('attachmentRef' in item, false);
    }
    const limited = await h.service.listSessionArtifacts('sess-A', { limit: 2 });
    assert.deepEqual(limited.map((item) => item.id), [v2Id, a3.id]);
    assert.equal(limited.length, 2);
    const limitedOne = await h.service.listSessionArtifacts('sess-A', { limit: 1 });
    assert.deepEqual(limitedOne.map((item) => item.id), [v2Id]);
    assert.deepEqual(await h.service.listSessionArtifacts('sess-empty'), []);
    await expectRejectCode(
      () => h.service.listSessionArtifacts('   '),
      ERROR_CODES.INVALID_INPUT,
      (error) => assert.equal(error.message, 'sessionId 必须是非空字符串'),
    );
    const all = await h.service.listArtifacts();
    assert.equal(all.length, 5);
    assert.deepEqual(all.map((item) => item.id), [v2Id, b1.id, a3.id, a2.id, a1.id]);
    assert.equal(h.service.isBusy(), false);
  } finally {
    await h.cleanup();
  }
});

test('附件保存失败或附件服务缺失：generateImage 报 ATTACHMENT_FAILED / ATTACHMENT_UNAVAILABLE 且不写入作品', async () => {
  const h = await createHarness();
  const originalSaveImage = h.attachments.saveImage;
  try {
    h.attachments.saveImage = async () => {
      throw new Error('磁盘已满');
    };
    await expectRejectCode(
      () => h.service.generateImage({ sessionId: 'sess-att', prompt: '第一张', seed: 1 }),
      ERROR_CODES.ATTACHMENT_FAILED,
      (error) => {
        assert.equal(error.name, 'ImageStudioError');
        assert.equal(error.message, '保存图片到 DSH 附件库失败');
        assert.equal(error.cause?.message, '磁盘已满');
      },
    );
    assert.equal(h.attachments.saves.length, 0);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.opsFactoryCalls, 0);
    assert.equal(h.ops.calls.makeThumb.length, 0);
    assert.equal(h.service.isBusy(), false);
    assert.equal(h.client.calls.viewImage.length, 1);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);

    h.attachments.saveImage = async () => ({});
    await expectRejectCode(
      () => h.service.generateImage({ sessionId: 'sess-att', prompt: '第二张', seed: 2 }),
      ERROR_CODES.ATTACHMENT_FAILED,
      (error) => assert.equal(error.message, 'DSH 附件服务返回了非法引用'),
    );
    assert.equal(h.attachments.saves.length, 0);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.opsFactoryCalls, 0);
    assert.equal(h.service.isBusy(), false);
    assert.equal(h.client.calls.viewImage.length, 2);

    h.setAttachmentProvider(() => {
      throw new Error('ctx 尚未提供附件服务');
    });
    await expectRejectCode(
      () => h.service.generateImage({ sessionId: 'sess-att', prompt: '第三张', seed: 3 }),
      ERROR_CODES.ATTACHMENT_UNAVAILABLE,
      (error) => {
        assert.equal(error.message, 'DSH 附件服务不可用，无法保存或读取全分辨率图片');
        assert.equal(error.details, undefined);
      },
    );
    assert.equal(h.attachments.saves.length, 0);
    assert.deepEqual(await h.store.listArtifacts(), []);
    assert.equal(h.opsFactoryCalls, 0);
    assert.equal(h.service.isBusy(), false);
    assert.equal(h.client.calls.submitPrompt.length, 3);
    assert.equal(h.client.calls.getHistory.length, 3);
    assert.equal(h.client.calls.viewImage.length, 3);
    assert.equal(h.client.calls.getQueue.length, 0);
    assert.equal(h.client.calls.free.length, 0);
    assert.equal(h.backend.ensureCalls.length, 3);
    assert.deepEqual(await fsp.readdir(h.store.tmpDir), []);
  } finally {
    h.setAttachmentProvider(() => h.attachments);
    h.attachments.saveImage = originalSaveImage;
    await h.cleanup();
  }
});
