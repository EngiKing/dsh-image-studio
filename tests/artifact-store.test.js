import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { createArtifactStore } from '../src/host/artifact-store.js';
import { ImageStudioError, ERROR_CODES } from '../src/host/errors.js';
import {
  ARTIFACT_ERROR_CODES,
  ArtifactError,
  createRootArtifact,
  createDerivedArtifact,
  toArtifactSummary,
} from '../src/shared/manifest.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const UUID4 = '44444444-4444-4444-8444-444444444444';
const UUID5 = '55555555-5555-4555-8555-555555555555';
const UUID6 = '66666666-6666-4666-8666-666666666666';
const UUID7 = '77777777-7777-4777-8777-777777777777';
const UUID8 = '88888888-8888-4888-8888-888888888888';
const UUID9 = '99999999-9999-4999-8999-999999999999';
const UUID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UUID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ANN_UUID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ANN_UUID2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ID1 = `art_${UUID1}`;
const ID2 = `art_${UUID2}`;
const ID3 = `art_${UUID3}`;
const ID4 = `art_${UUID4}`;
const ID5 = `art_${UUID5}`;
const ID6 = `art_${UUID6}`;
const ID7 = `art_${UUID7}`;
const ID8 = `art_${UUID8}`;
const ID9 = `art_${UUID9}`;
const ANN_ID = `ann_${ANN_UUID}`;
const ANN_ID2 = `ann_${ANN_UUID2}`;
const T0 = Date.parse('2026-12-25T08:00:00.000Z');

const tempRoots = [];

async function makeTempDir(prefix = 'dsh-artifact-') {
  const dir = await fsp.mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function freshStore(prefix) {
  const dataDir = await makeTempDir(prefix);
  return createArtifactStore({ dataDir });
}

async function exists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

after(async () => {
  for (const dir of tempRoots) {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

function rootInput(overrides = {}) {
  return {
    sessionId: 'session-abc',
    model: 'zimage',
    prompt: '一只皮卡丘在草地上',
    width: 1024,
    height: 1024,
    seed: 12345,
    attachmentRef: { id: 'att_1', kind: 'image/png' },
    taskId: 'task-1',
    durationMs: 9500,
    ...overrides,
  };
}

function editInput(overrides = {}) {
  return {
    sessionId: 'session-abc',
    instruction: '把左侧的红气球改成深蓝色，保持局部光影方向',
    width: 1024,
    height: 1024,
    seed: 777,
    editMode: 'local',
    cropRect: { x0: 128, y0: 96, x1: 512, y1: 448 },
    featherRadius: 24,
    annotationId: ANN_ID,
    attachmentRef: { id: 'att_2', kind: 'image/png' },
    taskId: 'task-2',
    durationMs: 12000,
    ...overrides,
  };
}

function makeRoot(uuid = UUID1, now = T0, overrides = {}) {
  return createRootArtifact(rootInput(overrides), { uuid, now });
}

function makeDerived(parent, existing, uuid, now, overrides = {}) {
  return createDerivedArtifact(parent, editInput(overrides), existing, { uuid, now });
}

function faultyFs(method, { code = 'EACCES', message = 'permission denied' } = {}) {
  return new Proxy(fsp, {
    get(target, prop) {
      if (prop === method) {
        return async () => {
          const error = new Error(message);
          error.code = code;
          throw error;
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

test('createArtifactStore：dataDir 必填，并暴露 artifacts、annotations、tmp 目录与路径工具', async () => {
  for (const bad of [undefined, '', '   ', 123, null, {}]) {
    assert.throws(() => createArtifactStore({ dataDir: bad }), (error) => error instanceof TypeError && error.message === 'dataDir 必填');
  }
  assert.throws(() => createArtifactStore(), (error) => error instanceof TypeError && error.message === 'dataDir 必填');

  const dataDir = await makeTempDir('dsh-store-paths-');
  const store = createArtifactStore({ dataDir });
  assert.equal(store.dataDir, dataDir);
  assert.equal(store.artifactsDir, join(dataDir, 'artifacts'));
  assert.equal(store.annotationsDir, join(dataDir, 'annotations'));
  assert.equal(store.tmpDir, join(dataDir, 'tmp'));
  assert.equal(store.artifactDir(ID1), join(dataDir, 'artifacts', ID1));
  assert.equal(store.metaPath(ID1), join(dataDir, 'artifacts', ID1, 'meta.json'));
  assert.equal(store.thumbPath(ID1), join(dataDir, 'artifacts', ID1, 'thumb.webp'));
  assert.equal(store.annotationMetaPath(ANN_ID), join(dataDir, 'annotations', ANN_ID, 'meta.json'));
});

test('init：递归创建 artifacts、annotations、tmp 三个持久化目录', async () => {
  const base = await makeTempDir('dsh-store-init-');
  const dataDir = join(base, 'nested', 'data');
  const store = createArtifactStore({ dataDir });
  await store.init();
  for (const dir of [store.artifactsDir, store.annotationsDir, store.tmpDir]) {
    const st = await fsp.stat(dir);
    assert.equal(st.isDirectory(), true);
  }
  assert.deepEqual((await fsp.readdir(dataDir)).sort(), ['annotations', 'artifacts', 'tmp']);
});

test('saveArtifact 与 getArtifact：写入后读回完整元数据，保存返回不含 attachmentRef 的摘要', async () => {
  const store = await freshStore();
  const root = makeRoot();
  const summary = await store.saveArtifact(root);
  assert.deepEqual(summary, toArtifactSummary(root));
  assert.equal('attachmentRef' in summary, false);
  assert.ok(Object.isFrozen(summary));

  const loaded = await store.getArtifact(ID1);
  assert.deepEqual(loaded, root);
  assert.equal(loaded.attachmentRef.id, 'att_1');

  const raw = await fsp.readFile(store.metaPath(ID1), 'utf8');
  assert.deepEqual(JSON.parse(raw), root);
  assert.match(raw, /\n  "id": "art_11111111-1111-4111-8111-111111111111",/);

  const updated = makeRoot(UUID1, T0 + 1000, { prompt: '改成一只妙蛙种子' });
  await store.saveArtifact(updated);
  assert.equal((await store.getArtifact(ID1)).prompt, '改成一只妙蛙种子');
  assert.deepEqual(await fsp.readdir(store.artifactDir(ID1)), ['meta.json']);
});

test('saveArtifact：元数据校验失败时包装为 STORE_FAILED，并保留原始 ArtifactError 作为 cause', async () => {
  const store = await freshStore();
  const root = makeRoot();
  const cases = [
    [null, ARTIFACT_ERROR_CODES.INVALID_MANIFEST],
    ['bad', ARTIFACT_ERROR_CODES.INVALID_MANIFEST],
    [{ ...root, width: 0 }, ARTIFACT_ERROR_CODES.INVALID_MANIFEST],
    [{ ...root, seed: 0 }, ARTIFACT_ERROR_CODES.INVALID_SEED],
    [{ ...root, id: 'bad-id', rootId: 'bad-id' }, ARTIFACT_ERROR_CODES.INVALID_ARTIFACT_ID],
    [{ ...root, taskId: '' }, ARTIFACT_ERROR_CODES.INVALID_MANIFEST],
  ];
  for (const [manifest, causeCode] of cases) {
    await assert.rejects(store.saveArtifact(manifest), (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.STORE_FAILED);
      assert.equal(error.message, '作品元数据非法');
      assert.equal(error.details, undefined);
      assert.ok(error.cause instanceof ArtifactError);
      assert.equal(error.cause.code, causeCode);
      return true;
    });
  }
  assert.equal(await exists(store.artifactDir(ID1)), false);
});

test('getArtifact：非法 ID 抛 INVALID_INPUT，作品不存在抛 ARTIFACT_NOT_FOUND', async () => {
  const store = await freshStore();
  const badIds = ['bad', 'art_123', ID1.toUpperCase(), `${ID1}/../x`, `../${ID1}`, `ann_${UUID1}`, '', null, undefined, 123, {}];
  for (const id of badIds) {
    await assert.rejects(store.getArtifact(id), (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.INVALID_INPUT);
      assert.equal(error.message, `作品 ID 非法：${String(id)}`);
      assert.deepEqual(error.details, { id });
      return true;
    });
  }
  await assert.rejects(store.getArtifact(ID2), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.ARTIFACT_NOT_FOUND);
    assert.equal(error.message, `作品不存在：${ID2}`);
    assert.deepEqual(error.details, { id: ID2 });
    return true;
  });
});

test('getArtifact：meta.json 损坏或校验失败抛 STORE_FAILED', async () => {
  const store = await freshStore();
  const root = makeRoot();

  await fsp.mkdir(store.artifactDir(ID1), { recursive: true });
  await fsp.writeFile(store.metaPath(ID1), '{ broken json', 'utf8');
  await assert.rejects(store.getArtifact(ID1), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, `作品元数据损坏：${ID1}`);
    assert.deepEqual(error.details, { id: ID1 });
    assert.ok(error.cause instanceof SyntaxError);
    return true;
  });

  await fsp.mkdir(store.artifactDir(ID2), { recursive: true });
  await fsp.writeFile(store.metaPath(ID2), JSON.stringify({ ...root, id: ID2, rootId: ID2, width: 0 }), 'utf8');
  await assert.rejects(store.getArtifact(ID2), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, `作品元数据损坏：${ID2}`);
    assert.deepEqual(error.details, { id: ID2 });
    assert.ok(error.cause instanceof ArtifactError);
    assert.equal(error.cause.code, ARTIFACT_ERROR_CODES.INVALID_MANIFEST);
    return true;
  });
});

test('writeThumb 与 readThumb：写入后可读回字节，缺失或非法 ID 返回 null，写非法 ID 抛 INVALID_ARTIFACT_ID', async () => {
  const store = await freshStore();
  const first = Uint8Array.from([1, 2, 3, 4]);
  assert.equal(await store.writeThumb(ID1, first), true);
  assert.deepEqual(await store.readThumb(ID1), Buffer.from(first));
  const second = Uint8Array.from([9, 8]);
  assert.equal(await store.writeThumb(ID1, second), true);
  assert.deepEqual(await store.readThumb(ID1), Buffer.from(second));

  assert.equal(await store.readThumb(ID2), null);
  for (const bad of ['bad', null, undefined, 123, `${ID1}/..`]) {
    assert.equal(await store.readThumb(bad), null);
  }
  for (const bad of ['bad', null, `${ID1}/../x`]) {
    await assert.rejects(store.writeThumb(bad, second), (error) => error instanceof ArtifactError && error.code === ARTIFACT_ERROR_CODES.INVALID_ARTIFACT_ID);
  }
  assert.equal(await exists(store.thumbPath(ID1)), true);
});

test('listArtifacts：按创建时间倒序返回作品，跳过损坏、缺失 meta 或非法命名条目', async () => {
  const store = await freshStore();
  const rootA = makeRoot(UUID1, T0);
  const v2A = makeDerived(rootA, [rootA], UUID2, T0 + 1000);
  const rootB = createRootArtifact(rootInput({ sessionId: 'session-b', prompt: '另一张图' }), { uuid: UUID5, now: T0 + 1500 });
  await store.saveArtifact(rootA);
  await store.saveArtifact(v2A);
  await store.saveArtifact(rootB);

  await fsp.mkdir(join(store.artifactsDir, 'not-an-artifact'), { recursive: true });
  await fsp.writeFile(join(store.artifactsDir, 'not-an-artifact', 'meta.json'), JSON.stringify(rootA), 'utf8');
  await fsp.mkdir(store.artifactDir(ID6), { recursive: true });
  await fsp.writeFile(store.metaPath(ID6), '{broken', 'utf8');
  await fsp.mkdir(store.artifactDir(ID7), { recursive: true });
  await fsp.writeFile(store.metaPath(ID7), JSON.stringify({ ...rootA, id: ID7, rootId: ID7, width: 0 }), 'utf8');
  await fsp.mkdir(store.artifactDir(ID8), { recursive: true });
  await fsp.writeFile(join(store.artifactsDir, 'readme.txt'), 'x', 'utf8');
  await fsp.writeFile(join(store.artifactsDir, ID9), 'x', 'utf8');

  const list = await store.listArtifacts();
  assert.deepEqual(list.map((m) => m.id), [ID5, ID2, ID1]);
  assert.deepEqual(list, [rootB, v2A, rootA]);
  assert.equal(list.length, 3);

  const fresh = createArtifactStore({ dataDir: await makeTempDir('dsh-store-empty-') });
  assert.deepEqual(await fresh.listArtifacts(), []);
});

test('getArtifactDetail：返回作品摘要与按版本升序的同谱系 lineage，忽略其他谱系', async () => {
  const store = await freshStore();
  const root = makeRoot(UUID1, T0);
  const v2 = makeDerived(root, [root], UUID2, T0 + 50000);
  const v3 = makeDerived(v2, [root, v2], UUID3, T0 + 1000, { instruction: '从 v2 继续' });
  const otherRoot = createRootArtifact(rootInput({ sessionId: 'session-other', prompt: '其他谱系' }), { uuid: UUID5, now: T0 + 2000 });
  for (const m of [v3, root, otherRoot, v2]) await store.saveArtifact(m);

  const all = await store.listArtifacts();
  assert.deepEqual(all.map((m) => m.id), [ID2, ID5, ID3, ID1], '列表按 createdAt 倒序');

  const detail = await store.getArtifactDetail(ID2);
  assert.deepEqual(detail.artifact, toArtifactSummary(v2));
  assert.deepEqual(detail.lineage.map((s) => s.version), [1, 2, 3]);
  assert.deepEqual(detail.lineage.map((s) => s.id), [ID1, ID2, ID3]);
  assert.deepEqual(detail.lineage, [toArtifactSummary(root), toArtifactSummary(v2), toArtifactSummary(v3)]);
  for (const item of detail.lineage) {
    assert.equal('attachmentRef' in item, false);
    assert.ok(Object.isFrozen(item));
  }
  const rootDetail = await store.getArtifactDetail(ID1);
  assert.deepEqual(rootDetail.lineage.map((s) => s.id), [ID1, ID2, ID3]);
  const v3Detail = await store.getArtifactDetail(ID3);
  assert.equal(v3Detail.artifact.instruction, '从 v2 继续');
  assert.deepEqual(v3Detail.lineage.map((s) => s.version), [1, 2, 3]);

  await assert.rejects(store.getArtifactDetail(ID4), (error) => error instanceof ImageStudioError && error.code === ERROR_CODES.ARTIFACT_NOT_FOUND);
  await assert.rejects(store.getArtifactDetail('bad'), (error) => error instanceof ImageStudioError && error.code === ERROR_CODES.INVALID_INPUT);
});

test('getArtifactDetail：listArtifacts 未返回当前作品时仍把当前作品补进 lineage', async () => {
  const store = await freshStore();
  const root = makeRoot(UUID1, T0);
  await store.saveArtifact(root);
  const blindFs = new Proxy(fsp, {
    get(target, prop) {
      if (prop === 'readdir') return async () => [];
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const blindStore = createArtifactStore({ dataDir: store.dataDir, fs: blindFs });
  const detail = await blindStore.getArtifactDetail(ID1);
  const summary = toArtifactSummary(root);
  assert.deepEqual(detail, { artifact: summary, lineage: [summary] });
});

test('listSessionArtifacts：按会话过滤并返回按时间倒序的摘要，支持 limit，非法参数按源码报错', async () => {
  const store = await freshStore();
  const rootA = makeRoot(UUID1, T0);
  const v2A = makeDerived(rootA, [rootA], UUID2, T0 + 1000);
  const rootB = createRootArtifact(rootInput({ sessionId: 'session-b', prompt: 'B' }), { uuid: UUID5, now: T0 + 1500 });
  for (const m of [rootA, v2A, rootB]) await store.saveArtifact(m);

  const listA = await store.listSessionArtifacts('session-abc');
  assert.deepEqual(listA, [toArtifactSummary(v2A), toArtifactSummary(rootA)]);
  assert.deepEqual(await store.listSessionArtifacts('session-abc', { limit: 1 }), [toArtifactSummary(v2A)]);
  assert.deepEqual(await store.listSessionArtifacts('session-b'), [toArtifactSummary(rootB)]);
  assert.deepEqual(await store.listSessionArtifacts('session-none'), []);

  for (const bad of ['', '   ', null, undefined, 123]) {
    await assert.rejects(store.listSessionArtifacts(bad), (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.INVALID_INPUT);
      assert.equal(error.message, 'sessionId 必须是非空字符串');
      return true;
    });
  }
  // 源码行为：manifest 层对非法 limit 抛 RangeError，被仓储层包装成 STORE_FAILED
  await assert.rejects(store.listSessionArtifacts('session-abc', { limit: 0 }), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, '查询会话作品失败');
    assert.ok(error.cause instanceof RangeError);
    return true;
  });
});

test('saveAnnotation 与 getAnnotation：仅接受 ann_ 前缀 ID，保存后可读回，缺失与损坏按源码报错', async () => {
  const store = await freshStore();
  const record = { id: ANN_ID, artifactId: ID1, kind: 'rect', note: '红气球', payload: { x: 1, y: 2, w: 30, h: 40 } };
  const stored = await store.saveAnnotation(record);
  assert.deepEqual(stored, record);
  assert.notEqual(stored, record);
  assert.deepEqual(await store.getAnnotation(ANN_ID), record);
  assert.deepEqual(JSON.parse(await fsp.readFile(store.annotationMetaPath(ANN_ID), 'utf8')), record);

  const invalidRecords = [null, undefined, 'not-object', 123, [], {}, { id: 'ann_1' }, { id: ID1 }, { id: null }];
  for (const bad of invalidRecords) {
    await assert.rejects(store.saveAnnotation(bad), (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.INVALID_INPUT);
      assert.equal(error.message, `标注 ID 非法：${String(bad?.id)}`);
      return true;
    });
  }
  for (const bad of ['bad', 'ann_1', `ann_${ANN_UUID.toUpperCase()}`, `ann_${ANN_UUID}/..`, ID1, null, undefined, 123, '']) {
    await assert.rejects(store.getAnnotation(bad), (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.code, ERROR_CODES.INVALID_INPUT);
      assert.equal(error.message, `标注 ID 非法：${String(bad)}`);
      assert.deepEqual(error.details, { id: bad });
      return true;
    });
  }

  await assert.rejects(store.getAnnotation(ANN_ID2), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.ANNOTATION_NOT_FOUND);
    assert.equal(error.message, `标注不存在：${ANN_ID2}`);
    assert.deepEqual(error.details, { id: ANN_ID2 });
    return true;
  });

  await fsp.mkdir(dirname(store.annotationMetaPath(ANN_ID2)), { recursive: true });
  await fsp.writeFile(store.annotationMetaPath(ANN_ID2), '{broken annotation', 'utf8');
  await assert.rejects(store.getAnnotation(ANN_ID2), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, `标注记录损坏：${ANN_ID2}`);
    assert.deepEqual(error.details, { id: ANN_ID2 });
    assert.ok(error.cause instanceof SyntaxError);
    return true;
  });
});

test('createTempPath 与 removeFile：tmp 目录下生成安全化名称的唯一路径，删除文件并忽略缺失', async () => {
  const store = await freshStore();
  const first = await store.createTempPath('my file/../x?.png');
  assert.equal(dirname(first), store.tmpDir);
  assert.equal(basename(first).endsWith('-my_file_.._x_.png'), true);
  assert.match(basename(first), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-my_file_\.\._x_\.png$/);
  assert.equal((await fsp.stat(store.tmpDir)).isDirectory(), true);

  const second = await store.createTempPath('my file/../x?.png');
  assert.notEqual(second, first);
  assert.equal(dirname(second), store.tmpDir);

  const allowed = await store.createTempPath('batch_1-edited.png');
  assert.equal(basename(allowed).endsWith('-batch_1-edited.png'), true);
  const chinese = await store.createTempPath('蒙版.png');
  assert.equal(basename(chinese).endsWith('-__.png'), true);
  const numeric = await store.createTempPath(123);
  assert.equal(basename(numeric).endsWith('-123'), true);

  await fsp.writeFile(first, 'payload', 'utf8');
  assert.equal(await exists(first), true);
  await store.removeFile(first);
  assert.equal(await exists(first), false);
  await store.removeFile(first);
  await store.removeFile(join(store.tmpDir, 'not-exists-anyway.tmp'));
  assert.equal(await exists(store.tmpDir), true);
});

test('持久化 I/O 异常（非 ENOENT）均包装为带上下文的 STORE_FAILED', async () => {
  const store = await freshStore();
  const root = makeRoot();
  await store.saveArtifact(root);
  await store.writeThumb(ID1, Uint8Array.from([1, 2, 3]));
  const annotation = { id: ANN_ID, note: '标注' };
  await store.saveAnnotation(annotation);

  const readFail = createArtifactStore({ dataDir: store.dataDir, fs: faultyFs('readFile') });
  await assert.rejects(readFail.getArtifact(ID1), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, '读取作品元数据失败');
    assert.equal(error.cause.code, 'EACCES');
    return true;
  });
  await assert.rejects(readFail.readThumb(ID1), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, '读取缩略图失败');
    assert.equal(error.cause.code, 'EACCES');
    return true;
  });
  await assert.rejects(readFail.getAnnotation(ANN_ID), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, '读取标注失败');
    assert.equal(error.cause.code, 'EACCES');
    return true;
  });

  const readdirFail = createArtifactStore({ dataDir: store.dataDir, fs: faultyFs('readdir') });
  await assert.rejects(readdirFail.listArtifacts(), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, '扫描作品目录失败');
    assert.equal(error.cause.code, 'EACCES');
    return true;
  });

  const writeFail = createArtifactStore({ dataDir: store.dataDir, fs: faultyFs('writeFile') });
  await assert.rejects(writeFail.saveArtifact(root), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, '保存作品元数据失败');
    assert.equal(error.cause.code, 'EACCES');
    return true;
  });
  await assert.rejects(writeFail.writeThumb(ID1, Uint8Array.from([4])), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, '保存缩略图失败');
    assert.equal(error.cause.code, 'EACCES');
    return true;
  });
  await assert.rejects(writeFail.saveAnnotation(annotation), (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.code, ERROR_CODES.STORE_FAILED);
    assert.equal(error.message, '保存标注失败');
    assert.equal(error.cause.code, 'EACCES');
    return true;
  });
});
