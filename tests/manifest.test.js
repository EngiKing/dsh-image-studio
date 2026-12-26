import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ARTIFACT_ACTIONS,
  ARTIFACT_EDIT_MODES,
  ARTIFACT_ROUTE_PREFIX,
  SEED_MIN,
  SEED_MAX,
  ARTIFACT_ERROR_CODES as C,
  ArtifactError,
  isValidArtifactId,
  assertArtifactId,
  createArtifactId,
  isValidAnnotationId,
  assertAnnotationId,
  createAnnotationId,
  isValidSeed,
  normalizeSeed,
  validateManifest,
  createRootArtifact,
  nextVersionForLineage,
  createDerivedArtifact,
  validateLineage,
  artifactMetaUrl,
  artifactImageUrl,
  artifactThumbUrl,
  parseArtifactImageUrl,
  toArtifactSummary,
  buildLineageSummary,
  artifactCreatedMs,
  sortArtifactsNewestFirst,
  listSessionArtifacts,
  latestArtifactForSession,
} from '../src/shared/manifest.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const UUID4 = '44444444-4444-4444-8444-444444444444';
const UUID5 = '55555555-5555-4555-8555-555555555555';
const UUID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UUID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ANN_UUID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ID1 = `art_${UUID1}`;
const ID2 = `art_${UUID2}`;
const ID3 = `art_${UUID3}`;
const ID4 = `art_${UUID4}`;
const ID5 = `art_${UUID5}`;
const ID_A = `art_${UUID_A}`;
const ID_B = `art_${UUID_B}`;
const ANN_ID = `ann_${ANN_UUID}`;
const T0 = Date.parse('2026-12-25T08:00:00.000Z');

function hasCode(code) {
  return (err) => err instanceof ArtifactError && err.code === code;
}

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

function makeRoot(overrides = {}, options = {}) {
  return createRootArtifact(rootInput(overrides), { uuid: UUID1, now: T0, ...options });
}

test('createArtifactId：固定 uuid、大小写归一、非法输入拒绝、缺省走系统随机源', () => {
  assert.equal(createArtifactId(UUID1), ID1);
  assert.equal(createArtifactId(UUID_A.toUpperCase()), ID_A);
  for (const bad of ['not-a-uuid', '', '  ', `${UUID1}0`, '11111111-1111-4111-8111-11111111111', 123, {}]) {
    assert.throws(() => createArtifactId(bad), hasCode(C.INVALID_INPUT), `应拒绝 ${String(bad)}`);
  }
  const a = createArtifactId();
  const b = createArtifactId();
  assert.ok(isValidArtifactId(a));
  assert.ok(isValidArtifactId(b));
  assert.notEqual(a, b);
});

test('isValidArtifactId / assertArtifactId 严格校验格式并阻断路径字符', () => {
  assert.equal(isValidArtifactId(ID1), true);
  assert.equal(isValidArtifactId('art_'), false);
  assert.equal(isValidArtifactId('art_123'), false);
  assert.equal(isValidArtifactId(`art_${UUID_A.toUpperCase()}`), false);
  assert.equal(isValidArtifactId(`${ID1}x`), false);
  assert.equal(isValidArtifactId(`art_${UUID1}/../secret`), false);
  assert.equal(isValidArtifactId(`..\\${ID1}`), false);
  assert.equal(isValidArtifactId(`ann_${UUID1}`), false);
  assert.equal(isValidArtifactId(null), false);
  assert.equal(isValidArtifactId(undefined), false);
  assert.equal(isValidArtifactId(123), false);
  assert.equal(assertArtifactId(ID1), ID1);
  assert.throws(() => assertArtifactId('art_bad'), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => assertArtifactId(''), hasCode(C.INVALID_ARTIFACT_ID));
});

test('标注 ID：ann_<uuid> 生成与校验', () => {
  assert.equal(createAnnotationId(UUID1), `ann_${UUID1}`);
  assert.equal(createAnnotationId(UUID_A.toUpperCase()), `ann_${UUID_A}`);
  assert.equal(isValidAnnotationId(`ann_${UUID1}`), true);
  assert.equal(isValidAnnotationId(ID1), false);
  assert.equal(isValidAnnotationId('ann_1'), false);
  assert.equal(isValidAnnotationId(`ann_${UUID1}/..`), false);
  assert.equal(assertAnnotationId(`ann_${UUID1}`), `ann_${UUID1}`);
  assert.throws(() => assertAnnotationId('annotation-1'), hasCode(C.INVALID_ANNOTATION_ID));
  assert.throws(() => createAnnotationId('nope'), hasCode(C.INVALID_INPUT));
  const generated = createAnnotationId();
  assert.ok(isValidAnnotationId(generated));
});

test('normalizeSeed：边界保留、未给时由随机源生成、非法显式种子拒绝', () => {
  assert.equal(normalizeSeed(SEED_MIN), 1);
  assert.equal(normalizeSeed(SEED_MAX), 2147483647);
  assert.equal(normalizeSeed(12345), 12345);
  assert.equal(normalizeSeed(undefined, () => 0), 1);
  assert.equal(normalizeSeed(null, () => 0), 1);
  assert.equal(normalizeSeed(undefined, () => 0.5), 1073741824);
  assert.equal(normalizeSeed(undefined, () => 0.9999999), 2147483433);
  assert.equal(normalizeSeed(undefined, () => 1), SEED_MAX);
  assert.equal(normalizeSeed(undefined, () => -1), 1);
  assert.equal(isValidSeed(1), true);
  assert.equal(isValidSeed(2147483647), true);
  assert.equal(isValidSeed(0), false);
  assert.equal(isValidSeed(2147483648), false);
  assert.equal(isValidSeed(1.5), false);
  assert.equal(isValidSeed('123'), false);
  for (const bad of [0, -1, 1.5, 2147483648, NaN, Infinity, -Infinity, '123', true, {}]) {
    assert.throws(() => normalizeSeed(bad), hasCode(C.INVALID_SEED), `应拒绝 ${String(bad)}`);
  }
  assert.throws(() => normalizeSeed(undefined, () => NaN), hasCode(C.INVALID_SEED));
});

test('createRootArtifact：生成 v1 根作品，字段完整且冻结', () => {
  const root = createRootArtifact(rootInput(), { uuid: UUID1, now: T0 });
  assert.equal(root.id, ID1);
  assert.equal(root.rootId, ID1);
  assert.equal(root.parentId, null);
  assert.equal(root.version, 1);
  assert.equal(root.sessionId, 'session-abc');
  assert.equal(root.action, ARTIFACT_ACTIONS.GENERATE);
  assert.equal(root.model, 'zimage');
  assert.equal(root.prompt, '一只皮卡丘在草地上');
  assert.equal(root.instruction, null);
  assert.equal(root.width, 1024);
  assert.equal(root.height, 1024);
  assert.equal(root.seed, 12345);
  assert.equal(root.sourceArtifactId, null);
  assert.equal(root.annotationId, null);
  assert.equal(root.editMode, null);
  assert.equal(root.cropRect, null);
  assert.equal(root.featherRadius, null);
  assert.deepEqual(root.attachmentRef, { id: 'att_1', kind: 'image/png' });
  assert.equal(root.taskId, 'task-1');
  assert.equal(root.createdAt, '2026-12-25T08:00:00.000Z');
  assert.equal(root.durationMs, 9500);
  assert.ok(Object.isFrozen(root));
  assert.equal(validateManifest(root), root);
});

test('createRootArtifact：随机种子、默认时长/时间、显式 id 与非法 id', () => {
  const input = rootInput({ seed: undefined, durationMs: undefined });
  delete input.seed;
  delete input.durationMs;
  const root = createRootArtifact(input, { uuid: UUID2, now: T0, random: () => 0.5 });
  assert.equal(root.id, ID2);
  assert.equal(root.seed, 1073741824);
  assert.equal(root.durationMs, 0);
  assert.equal(root.createdAt, '2026-12-25T08:00:00.000Z');

  const explicit = createRootArtifact(rootInput({ id: ID2 }), { now: T0 });
  assert.equal(explicit.id, ID2);
  assert.equal(explicit.rootId, ID2);

  const explicitCreated = createRootArtifact(rootInput({ createdAt: '2026-01-02T03:04:05.000Z' }), { uuid: UUID1 });
  assert.equal(explicitCreated.createdAt, '2026-01-02T03:04:05.000Z');

  assert.throws(() => createRootArtifact(rootInput({ id: '../../etc/passwd' }), { now: T0 }), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => createRootArtifact(rootInput({ id: 'art_123' }), { now: T0 }), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => createRootArtifact(rootInput({ action: 'edit' }), { uuid: UUID1, now: T0 }), hasCode(C.INVALID_INPUT));
  assert.throws(() => createRootArtifact(null), hasCode(C.INVALID_INPUT));
  assert.throws(() => createRootArtifact([]), hasCode(C.INVALID_INPUT));
});

test('createRootArtifact：字段非法时给出精确错误码', () => {
  const cases = [
    [{ prompt: undefined }, C.INVALID_MANIFEST],
    [{ prompt: '   ' }, C.INVALID_MANIFEST],
    [{ prompt: 123 }, C.INVALID_MANIFEST],
    [{ model: '' }, C.INVALID_MANIFEST],
    [{ model: undefined }, C.INVALID_MANIFEST],
    [{ sessionId: '' }, C.INVALID_MANIFEST],
    [{ sessionId: undefined }, C.INVALID_MANIFEST],
    [{ width: 0 }, C.INVALID_MANIFEST],
    [{ width: 10.5 }, C.INVALID_MANIFEST],
    [{ width: '1024' }, C.INVALID_MANIFEST],
    [{ height: -1 }, C.INVALID_MANIFEST],
    [{ height: undefined }, C.INVALID_MANIFEST],
    [{ seed: 0 }, C.INVALID_SEED],
    [{ seed: 2147483648 }, C.INVALID_SEED],
    [{ seed: 1.5 }, C.INVALID_SEED],
    [{ seed: '42' }, C.INVALID_SEED],
    [{ attachmentRef: null }, C.INVALID_MANIFEST],
    [{ attachmentRef: undefined }, C.INVALID_MANIFEST],
    [{ attachmentRef: 42 }, C.INVALID_MANIFEST],
    [{ taskId: '' }, C.INVALID_MANIFEST],
    [{ taskId: undefined }, C.INVALID_MANIFEST],
    [{ durationMs: -1 }, C.INVALID_MANIFEST],
    [{ durationMs: NaN }, C.INVALID_MANIFEST],
    [{ durationMs: '9500' }, C.INVALID_MANIFEST],
    [{ createdAt: 'not a date' }, C.INVALID_MANIFEST],
    [{ createdAt: 1700000000000 }, C.INVALID_MANIFEST],
  ];
  for (const [patch, code] of cases) {
    const input = rootInput(patch);
    assert.throws(
      () => createRootArtifact(input, { uuid: UUID1, now: T0, random: () => 0.25 }),
      hasCode(code),
      `patch=${JSON.stringify(patch)} 期望 ${code}`,
    );
  }
  assert.throws(() => createRootArtifact(rootInput(), { uuid: UUID1, now: NaN }), RangeError);
});

test('createDerivedArtifact：从 v1 派生 v2，继承模型与原 prompt，记录局部编辑几何', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [], { uuid: UUID2, now: T0 + 60000 });
  assert.equal(v2.id, ID2);
  assert.equal(v2.rootId, ID1);
  assert.equal(v2.parentId, ID1);
  assert.equal(v2.version, 2);
  assert.equal(v2.sessionId, 'session-abc');
  assert.equal(v2.action, ARTIFACT_ACTIONS.EDIT);
  assert.equal(v2.model, 'zimage');
  assert.equal(v2.prompt, root.prompt);
  assert.equal(v2.instruction, '把左侧的红气球改成深蓝色，保持局部光影方向');
  assert.equal(v2.width, 1024);
  assert.equal(v2.height, 1024);
  assert.equal(v2.seed, 777);
  assert.equal(v2.sourceArtifactId, ID1);
  assert.equal(v2.annotationId, ANN_ID);
  assert.equal(v2.editMode, ARTIFACT_EDIT_MODES.LOCAL);
  assert.deepEqual({ ...v2.cropRect }, { x0: 128, y0: 96, x1: 512, y1: 448 });
  assert.equal(v2.featherRadius, 24);
  assert.deepEqual(v2.attachmentRef, { id: 'att_2', kind: 'image/png' });
  assert.equal(v2.taskId, 'task-2');
  assert.equal(v2.createdAt, '2026-12-25T08:01:00.000Z');
  assert.equal(v2.durationMs, 12000);
  assert.ok(Object.isFrozen(v2));
  assert.ok(Object.isFrozen(v2.cropRect));
  assert.equal(root.version, 1);
  assert.equal(root.parentId, null);
  assert.equal(validateManifest(v2), v2);
  assert.equal(v2.cropRect.x0, 128);
});

test('createDerivedArtifact：链式递增 v2→v3，从旧版本分支得到谱系最大版本 + 1', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 1000 });
  const v3 = createDerivedArtifact(v2, editInput({ seed: 31, instruction: '把气球再放大一点' }), [root, v2], { uuid: UUID3, now: T0 + 2000 });
  assert.equal(v3.id, ID3);
  assert.equal(v3.version, 3);
  assert.equal(v3.parentId, ID2);
  assert.equal(v3.sourceArtifactId, ID2);
  assert.equal(v3.rootId, ID1);
  assert.equal(v3.seed, 31);

  // 从旧版本 v1 分支：已有 v2、v3，所以新分支是 v4 且 parentId 指向 v1
  const branch = createDerivedArtifact(root, editInput({ seed: 55, instruction: '把左侧红气球改成绿色' }), [root, v2, v3], { uuid: UUID4, now: T0 + 3000 });
  assert.equal(branch.id, ID4);
  assert.equal(branch.version, 4);
  assert.equal(branch.parentId, ID1);
  assert.equal(branch.sourceArtifactId, ID1);
  assert.equal(branch.rootId, ID1);

  // 从 v2 再分支：v5
  const branch2 = createDerivedArtifact(v2, editInput({ seed: 56, instruction: '另一条分支' }), [root, v2, v3, branch], { uuid: UUID5, now: T0 + 4000 });
  assert.equal(branch2.version, 5);
  assert.equal(branch2.parentId, ID2);

  const summaries = validateLineage([root, v2, v3, branch, branch2]);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].rootId, ID1);
  assert.equal(summaries[0].count, 5);
  assert.equal(summaries[0].latestVersion, 5);
});

test('createDerivedArtifact：整图编辑可覆盖尺寸，局部编辑必须保持源尺寸', () => {
  const root = makeRoot();
  const full = createDerivedArtifact(root, editInput({
    editMode: 'full', cropRect: null, featherRadius: null, annotationId: null,
    model: 'klein', prompt: '新提示词', width: 1280, height: 720, seed: undefined,
  }), [], { uuid: UUID2, now: T0, random: () => 0 });
  assert.equal(full.editMode, 'full');
  assert.equal(full.cropRect, null);
  assert.equal(full.featherRadius, null);
  assert.equal(full.annotationId, null);
  assert.equal(full.model, 'klein');
  assert.equal(full.prompt, '新提示词');
  assert.equal(full.width, 1280);
  assert.equal(full.height, 720);
  assert.equal(full.seed, 1);
  assert.equal(full.version, 2);
  const local = createDerivedArtifact(root, editInput({
    editMode: 'local', featherRadius: 0,
  }), [root], { uuid: UUID3, now: T0 + 1 });
  assert.equal(local.width, root.width);
  assert.equal(local.height, root.height);
  assert.equal(local.featherRadius, 0);
  assert.throws(
    () => createDerivedArtifact(root, editInput({
      editMode: 'local', width: 1280, height: 720,
      cropRect: { x0: 0, y0: 0, x1: 512, y1: 448 },
    }), [root], { uuid: UUID4, now: T0 + 2 }),
    hasCode(C.INVALID_MANIFEST),
    '局部编辑不得改变输出尺寸（即使裁切框在新尺寸内）',
  );
  const fromV2 = createDerivedArtifact(local, editInput({ editMode: 'full', cropRect: null, featherRadius: null }), [root, local, full], { uuid: UUID4, now: T0 + 3 });
  assert.equal(fromV2.version, 3);
  assert.equal(fromV2.prompt, root.prompt, 'full 未给 prompt 时继承父作品 prompt');
  assert.equal(fromV2.width, 1024);
});

test('createDerivedArtifact：父作品、会话、来源校验失败', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 1000 });
  assert.throws(() => createDerivedArtifact(null, editInput(), [], { uuid: UUID3 }), hasCode(C.ARTIFACT_NOT_FOUND));
  assert.throws(() => createDerivedArtifact({ ...root, width: 0 }, editInput(), [], { uuid: UUID3 }), hasCode(C.INVALID_MANIFEST));
  assert.throws(() => createDerivedArtifact(root, null), hasCode(C.INVALID_INPUT));
  assert.throws(() => createDerivedArtifact(root, editInput(), 'not-array'), hasCode(C.INVALID_INPUT));
  assert.throws(() => createDerivedArtifact(root, editInput({ action: 'generate' })), hasCode(C.INVALID_INPUT));
  assert.throws(() => createDerivedArtifact(root, editInput({ sessionId: 'session-other' })), hasCode(C.SESSION_MISMATCH));
  assert.throws(() => createDerivedArtifact(root, editInput({ sessionId: '' })), hasCode(C.INVALID_MANIFEST));
  assert.throws(() => createDerivedArtifact(root, editInput({ sessionId: undefined })), hasCode(C.INVALID_MANIFEST));
  assert.throws(() => createDerivedArtifact(root, editInput({ sourceArtifactId: ID2 })), hasCode(C.SOURCE_MISMATCH));
  assert.throws(() => createDerivedArtifact(v2, editInput({ sourceArtifactId: ID1 })), hasCode(C.SOURCE_MISMATCH));
  // sourceArtifactId 等于父作品或省略都可以
  const ok = createDerivedArtifact(v2, editInput({ sourceArtifactId: ID2 }), [root, v2], { uuid: UUID3, now: T0 + 2000 });
  assert.equal(ok.version, 3);
  assert.equal(ok.parentId, ID2);
});

test('createDerivedArtifact：已有作品版本冲突、非法版本或 ID 冲突抛 LINEAGE_INCONSISTENT', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 1000 });
  // 新作品 ID 与谱系已有 ID 冲突
  assert.throws(() => createDerivedArtifact(root, editInput(), [root, v2], { uuid: UUID2, now: T0 + 2000 }), hasCode(C.LINEAGE_INCONSISTENT));
  // 已有列表里父作品版本号与 parent 不一致
  assert.throws(() => createDerivedArtifact(v2, editInput(), [root, { ...v2, version: 5 }], { uuid: UUID3, now: T0 + 2000 }), hasCode(C.LINEAGE_INCONSISTENT));
  // 已有作品版本号非法
  assert.throws(() => createDerivedArtifact(root, editInput(), [root, { ...v2, version: 0 }], { uuid: UUID3, now: T0 + 2000 }), hasCode(C.LINEAGE_INCONSISTENT));
  assert.throws(() => createDerivedArtifact(root, editInput(), [root, { ...v2, version: '2' }], { uuid: UUID3, now: T0 + 2000 }), hasCode(C.LINEAGE_INCONSISTENT));
  assert.throws(() => createDerivedArtifact(root, editInput(), [root, { ...v2, id: 'bad-id' }], { uuid: UUID3, now: T0 + 2000 }), hasCode(C.LINEAGE_INCONSISTENT));
  // 其他谱系的作品被忽略，不影响版本号
  const otherRoot = createRootArtifact(rootInput({ sessionId: 'session-other', prompt: '另一张图' }), { uuid: UUID5, now: T0 });
  const otherV2 = createDerivedArtifact(otherRoot, editInput({ sessionId: 'session-other' }), [otherRoot], { uuid: UUID4, now: T0 + 5000 });
  const v3 = createDerivedArtifact(root, editInput(), [root, v2, otherRoot, otherV2], { uuid: UUID3, now: T0 + 6000 });
  assert.equal(v3.version, 3);
  assert.equal(v3.rootId, ID1);
});

test('createDerivedArtifact：编辑字段不合法时拒绝', () => {
  const root = makeRoot();
  const cases = [
    [{ instruction: '' }, C.INVALID_MANIFEST],
    [{ instruction: '   ' }, C.INVALID_MANIFEST],
    [{ instruction: undefined }, C.INVALID_MANIFEST],
    [{ editMode: undefined }, C.INVALID_MANIFEST],
    [{ editMode: 'weird' }, C.INVALID_MANIFEST],
    [{ cropRect: null }, C.INVALID_MANIFEST],
    [{ cropRect: undefined }, C.INVALID_MANIFEST],
    [{ cropRect: { x0: 0, y0: 0, x1: 1025, y1: 100 } }, C.INVALID_MANIFEST],
    [{ cropRect: { x0: -8, y0: 0, x1: 100, y1: 100 } }, C.INVALID_MANIFEST],
    [{ cropRect: { x0: 10.5, y0: 0, x1: 100, y1: 100 } }, C.INVALID_MANIFEST],
    [{ cropRect: { x0: 100, y0: 0, x1: 100, y1: 100 } }, C.INVALID_MANIFEST],
    [{ cropRect: { x0: 0, y0: 200, x1: 100, y1: 100 } }, C.INVALID_MANIFEST],
    [{ cropRect: { x0: 0, y0: 0, x1: 100 } }, C.INVALID_MANIFEST],
    [{ featherRadius: null }, C.INVALID_MANIFEST],
    [{ featherRadius: -1 }, C.INVALID_MANIFEST],
    [{ featherRadius: '24' }, C.INVALID_MANIFEST],
    [{ annotationId: 'annotation-1' }, C.INVALID_ANNOTATION_ID],
    [{ seed: 0 }, C.INVALID_SEED],
    [{ seed: 2147483648 }, C.INVALID_SEED],
    [{ attachmentRef: null }, C.INVALID_MANIFEST],
    [{ taskId: '' }, C.INVALID_MANIFEST],
    [{ width: 0 }, C.INVALID_MANIFEST],
    [{ createdAt: 'yesterday' }, C.INVALID_MANIFEST],
    [{ model: '' }, C.INVALID_MANIFEST],
  ];
  for (const [patch, code] of cases) {
    // 对于 width/height 变更导致裁切框越界的用例，改回默认尺寸以保证测到的是目标字段
    const input = editInput(patch);
    assert.throws(
      () => createDerivedArtifact(root, input, [], { uuid: UUID2, now: T0 + 1000 }),
      hasCode(code),
      `patch=${JSON.stringify(patch)} 期望 ${code}`,
    );
  }
  assert.throws(
    () => createDerivedArtifact(root, editInput({ editMode: 'full', cropRect: null, featherRadius: 12 }), [], { uuid: UUID2, now: T0 + 1000 }),
    hasCode(C.INVALID_MANIFEST),
  );
  assert.throws(
    () => createDerivedArtifact(root, editInput({ editMode: 'full', cropRect: { x0: 0, y0: 0, x1: 64, y1: 64 }, featherRadius: null }), [], { uuid: UUID2, now: T0 + 1000 }),
    hasCode(C.INVALID_MANIFEST),
  );
  assert.throws(
    () => createDerivedArtifact(root, editInput({ editMode: 'local', cropRect: { x0: 100, y0: 100, x1: 164, y1: 164 }, featherRadius: null }), [], { uuid: UUID2, now: T0 + 1000 }),
    hasCode(C.INVALID_MANIFEST),
  );
  assert.throws(
    () => createDerivedArtifact(root, editInput({ width: 1280, height: 720, cropRect: { x0: 0, y0: 0, x1: 512, y1: 448 } }), [], { uuid: UUID2, now: T0 + 1000 }),
    (err) => err instanceof ArtifactError && err.code === C.INVALID_MANIFEST,
    '局部编辑的输出尺寸必须与源作品一致',
  );
});

test('validateManifest：根作品的内部不变量逐项校验', () => {
  const root = makeRoot();
  const tampered = [
    { parentId: ID2 },
    { version: 2 },
    { rootId: ID2 },
    { id: ID2 },
    { action: 'edit' },
    { instruction: '不该有' },
    { sourceArtifactId: ID2 },
    { annotationId: ANN_ID },
    { editMode: 'local' },
    { cropRect: { x0: 0, y0: 0, x1: 64, y1: 64 } },
    { featherRadius: 12 },
    { createdAt: 'bad-date' },
    { durationMs: Infinity },
    { attachmentRef: null },
    { taskId: '' },
    { prompt: '' },
    { sessionId: '' },
    { model: '   ' },
    { width: 1.5 },
    { height: 0 },
  ];
  for (const patch of tampered) {
    assert.throws(() => validateManifest({ ...root, ...patch }), hasCode(C.INVALID_MANIFEST), `patch=${JSON.stringify(patch)}`);
  }
  assert.throws(() => validateManifest({ ...root, seed: 0 }), hasCode(C.INVALID_SEED));
  assert.throws(() => validateManifest({ ...root, id: 'bad', rootId: 'bad' }), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => validateManifest({ ...root, rootId: 'bad' }), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => validateManifest({ ...root, parentId: 'bad' }), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => validateManifest(null), hasCode(C.INVALID_MANIFEST));
  assert.throws(() => validateManifest([]), hasCode(C.INVALID_MANIFEST));
  assert.throws(() => validateManifest('x'), hasCode(C.INVALID_MANIFEST));
});

test('validateManifest：派生作品的内部不变量逐项校验', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 1000 });
  const tampered = [
    { rootId: ID2 },
    { parentId: null },
    { parentId: ID2 },
    { parentId: ID3 },
    { version: 1 },
    { version: 2.5 },
    { action: 'generate' },
    { action: 'remove' },
    { prompt: 123 },
    { instruction: '' },
    { sourceArtifactId: ID3 },
    { sourceArtifactId: null },
    { editMode: 'weird' },
    { editMode: null },
    { cropRect: null },
    { featherRadius: null },
    { featherRadius: -1 },
    { featherRadius: '24' },
    { createdAt: 1700000000000 },
    { durationMs: -5 },
    { taskId: '' },
    { attachmentRef: undefined },
    { width: 500 },
    { height: 400 },
    { model: '' },
    { sessionId: '' },
  ];
  for (const patch of tampered) {
    assert.throws(() => validateManifest({ ...v2, ...patch }), hasCode(C.INVALID_MANIFEST), `patch=${JSON.stringify(patch)}`);
  }
  assert.throws(() => validateManifest({ ...v2, seed: 0 }), hasCode(C.INVALID_SEED));
  assert.throws(() => validateManifest({ ...v2, annotationId: 'ann_1' }), hasCode(C.INVALID_ANNOTATION_ID));
  assert.throws(() => validateManifest({ ...v2, id: 'bad-id' }), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => validateManifest({ ...v2, id: ID3, parentId: ID1, version: 5, sourceArtifactId: ID1, editMode: 'full' }), hasCode(C.INVALID_MANIFEST), '整图编辑带裁切框');
  // 合法变体：整图编辑、无标注
  const full = { ...v2, editMode: 'full', cropRect: null, featherRadius: null, annotationId: null, instruction: '整体重绘', prompt: null };
  assert.equal(validateManifest(full), full);
});

test('nextVersionForLineage：无作品为 1，其余为同谱系最大版本 + 1，忽略其他谱系', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 1000 });
  const other = createRootArtifact(rootInput({ sessionId: 's2' }), { uuid: UUID5, now: T0 });
  assert.equal(nextVersionForLineage(ID1, []), 1);
  assert.equal(nextVersionForLineage(ID1), 1);
  assert.equal(nextVersionForLineage(ID1, [root]), 2);
  assert.equal(nextVersionForLineage(ID1, [root, v2]), 3);
  assert.equal(nextVersionForLineage(ID1, [v2]), 3, '不需要包含根也能按版本号推进');
  assert.equal(nextVersionForLineage(ID1, [other]), 1);
  assert.equal(nextVersionForLineage(ID5, [root, v2, other]), 2);
  assert.throws(() => nextVersionForLineage('bad', []), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => nextVersionForLineage(ID1, 'nope'), hasCode(C.INVALID_INPUT));
  assert.throws(() => nextVersionForLineage(ID1, [root, { ...v2, version: 0 }]), hasCode(C.LINEAGE_INCONSISTENT));
  assert.throws(() => nextVersionForLineage(ID1, [root, { ...v2, id: 'bad' }]), hasCode(C.LINEAGE_INCONSISTENT));
});

test('validateLineage：多谱系、分支均可通过并返回稳定摘要', () => {
  assert.deepEqual([...validateLineage([])], []);
  assert.ok(Object.isFrozen(validateLineage([])));
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 1000 });
  const v3 = createDerivedArtifact(root, editInput({ instruction: '从 v1 分支' }), [root, v2], { uuid: UUID3, now: T0 + 2000 });
  const otherRoot = createRootArtifact(rootInput({ sessionId: 'session-b', prompt: '另一张' }), { uuid: UUID5, now: T0 });
  const otherV2 = createDerivedArtifact(otherRoot, editInput({ sessionId: 'session-b' }), [otherRoot], { uuid: UUID4, now: T0 + 3000 });
  const summaries = validateLineage([v3, otherV2, v2, otherRoot, root]);
  assert.equal(summaries.length, 2);
  assert.deepEqual({ ...summaries[0] }, { rootId: ID1, count: 3, latestVersion: 3 });
  assert.deepEqual({ ...summaries[1] }, { rootId: ID5, count: 2, latestVersion: 2 });
  assert.ok(Object.isFrozen(summaries[0]));
  assert.throws(() => validateLineage(null), hasCode(C.INVALID_INPUT));
  assert.throws(() => validateLineage([{ ...root, width: 0 }]), hasCode(C.INVALID_MANIFEST));
});

test('validateLineage：拒绝缺根、重复 ID、重复/不连续版本、父作品缺失或版本倒挂', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 1000 });

  // 缺根
  assert.throws(() => validateLineage([v2]), hasCode(C.LINEAGE_INCONSISTENT));
  // 重复 ID
  assert.throws(() => validateLineage([root, v2, v2]), hasCode(C.LINEAGE_INCONSISTENT));
  // 同谱系重复版本号（两个 v2 都挂在 v1 下）
  const v2b = createDerivedArtifact(root, editInput(), [root], { uuid: UUID3, now: T0 + 1500 });
  assert.throws(() => validateLineage([root, v2, { ...v2b, version: 2 }]), hasCode(C.LINEAGE_INCONSISTENT));
  // 版本号不连续：根 v1 + 直接挂根的 v3
  const gap = { ...v2, id: ID3, version: 3, parentId: ID1, sourceArtifactId: ID1 };
  assert.throws(() => validateLineage([root, gap]), hasCode(C.LINEAGE_INCONSISTENT));
  // 父作品不在同一谱系
  const orphanParent = { ...v2, id: ID3, version: 3, parentId: ID2, sourceArtifactId: ID2 };
  assert.throws(() => validateLineage([root, orphanParent]), hasCode(C.LINEAGE_INCONSISTENT));
  // 子版本号必须大于父版本号：v3 作为父，挂了 v2（版本集合 {1,2,3} 连续但倒挂）
  const v3 = createDerivedArtifact(root, editInput({ instruction: 'v3' }), [root, v2], { uuid: UUID3, now: T0 + 2000 });
  const v3OnRoot = { ...v3, parentId: ID1, sourceArtifactId: ID1 };
  const inverted = { ...v2, id: ID4, version: 2, parentId: ID3, sourceArtifactId: ID3 };
  assert.throws(() => validateLineage([root, v3OnRoot, inverted]), hasCode(C.LINEAGE_INCONSISTENT));
  // 根作品不合法（篡改根字段会先被 validateManifest 拦截）
  assert.throws(() => validateLineage([{ ...root, version: 2 }]), hasCode(C.INVALID_MANIFEST));
});

test('URL 工具：作品元数据/全图/缩略图路径与严格 ID 校验', () => {
  assert.equal(ARTIFACT_ROUTE_PREFIX, '/api/image-studio/artifacts');
  assert.equal(artifactMetaUrl(ID1), `/api/image-studio/artifacts/${ID1}`);
  assert.equal(artifactImageUrl(ID1), `/api/image-studio/artifacts/${ID1}/image`);
  assert.equal(artifactImageUrl(ID1, { thumb: false }), `/api/image-studio/artifacts/${ID1}/image`);
  assert.equal(artifactImageUrl(ID1, { thumb: true }), `/api/image-studio/artifacts/${ID1}/image?thumb=1`);
  assert.equal(artifactThumbUrl(ID1), `/api/image-studio/artifacts/${ID1}/image?thumb=1`);
  assert.throws(() => artifactMetaUrl('../x'), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => artifactImageUrl('bad'), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => artifactThumbUrl(null), hasCode(C.INVALID_ARTIFACT_ID));
});

test('parseArtifactImageUrl：识别本插件作品图路由，其他图片一律返回 null', () => {
  const base = `/api/image-studio/artifacts/${ID1}/image`;
  assert.deepEqual({ ...parseArtifactImageUrl(`http://127.0.0.1:38600${base}`) }, { artifactId: ID1, thumb: false });
  assert.deepEqual({ ...parseArtifactImageUrl(base) }, { artifactId: ID1, thumb: false });
  assert.deepEqual({ ...parseArtifactImageUrl(`https://host.example/dsh${base}`) }, { artifactId: ID1, thumb: false });
  assert.deepEqual({ ...parseArtifactImageUrl(`${base}?thumb=1`) }, { artifactId: ID1, thumb: true });
  assert.deepEqual({ ...parseArtifactImageUrl(`${base}?thumb=true`) }, { artifactId: ID1, thumb: true });
  assert.deepEqual({ ...parseArtifactImageUrl(`${base}?thumb=0`) }, { artifactId: ID1, thumb: false });
  assert.deepEqual({ ...parseArtifactImageUrl(`${base}?v=2&thumb=1#frag`) }, { artifactId: ID1, thumb: true });
  assert.ok(Object.isFrozen(parseArtifactImageUrl(base)));

  const rejected = [
    null, undefined, '', 123,
    'http://127.0.0.1:38600/other.png',
    'http://127.0.0.1:38600/api/image-studio/artifacts/bad/image',
    `http://127.0.0.1:38600/api/image-studio/artifacts/${ID1}/image/extra`,
    `http://127.0.0.1:38600/api/image-studio/artifacts/${ID1}/image/`,
    `http://127.0.0.1:38600/api/image-studio/artifacts/${ID1}/thumb`,
    `http://127.0.0.1:38600/api/image-studio/artifacts/${ID1}`,
    `http://127.0.0.1:38600/xapi/image-studio/artifacts/${ID1}/image`,
    `blob:http://127.0.0.1:38600/${ID1}`,
    'data:image/png;base64,AAAA',
    'not a url :::',
  ];
  for (const src of rejected) {
    assert.equal(parseArtifactImageUrl(src), null, `应拒绝 ${String(src)}`);
  }
});

test('toArtifactSummary：公开摘要含版本/几何/URL，不泄露 attachmentRef', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 60000 });
  const summary = toArtifactSummary(v2);
  assert.equal(summary.id, ID2);
  assert.equal(summary.rootId, ID1);
  assert.equal(summary.parentId, ID1);
  assert.equal(summary.version, 2);
  assert.equal(summary.sessionId, 'session-abc');
  assert.equal(summary.action, 'edit');
  assert.equal(summary.model, 'zimage');
  assert.equal(summary.prompt, root.prompt);
  assert.equal(summary.instruction, v2.instruction);
  assert.equal(summary.width, 1024);
  assert.equal(summary.height, 1024);
  assert.equal(summary.seed, 777);
  assert.equal(summary.sourceArtifactId, ID1);
  assert.equal(summary.annotationId, ANN_ID);
  assert.equal(summary.editMode, 'local');
  assert.deepEqual({ ...summary.cropRect }, { x0: 128, y0: 96, x1: 512, y1: 448 });
  assert.equal(summary.featherRadius, 24);
  assert.equal(summary.taskId, 'task-2');
  assert.equal(summary.createdAt, v2.createdAt);
  assert.equal(summary.durationMs, 12000);
  assert.equal(summary.imageUrl, `/api/image-studio/artifacts/${ID2}/image`);
  assert.equal(summary.thumbUrl, `/api/image-studio/artifacts/${ID2}/image?thumb=1`);
  assert.equal(summary.metaUrl, `/api/image-studio/artifacts/${ID2}`);
  assert.equal('attachmentRef' in summary, false);
  assert.ok(Object.isFrozen(summary));
  assert.ok(Object.isFrozen(summary.cropRect));
  assert.notEqual(summary.cropRect, v2.cropRect);

  const rootSummary = toArtifactSummary(root);
  assert.equal(rootSummary.parentId, null);
  assert.equal(rootSummary.version, 1);
  assert.equal(rootSummary.action, 'generate');
  assert.equal(rootSummary.instruction, null);
  assert.equal(rootSummary.editMode, null);
  assert.equal(rootSummary.cropRect, null);
  assert.equal(rootSummary.featherRadius, null);
  assert.equal(rootSummary.annotationId, null);

  assert.throws(() => toArtifactSummary({ ...v2, cropRect: null }), hasCode(C.INVALID_MANIFEST));
  assert.throws(() => toArtifactSummary(null), hasCode(C.INVALID_MANIFEST));
});

test('buildLineageSummary：按版本升序返回同谱系摘要，忽略其他谱系', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 1000 });
  const v3 = createDerivedArtifact(root, editInput({ instruction: 'v3' }), [root, v2], { uuid: UUID3, now: T0 + 2000 });
  const other = createRootArtifact(rootInput({ sessionId: 'session-x' }), { uuid: UUID5, now: T0 });
  const list = buildLineageSummary([v3, other, root, v2], ID1);
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((s) => s.version), [1, 2, 3]);
  assert.deepEqual(list.map((s) => s.id), [ID1, ID2, ID3]);
  assert.equal(list[2].instruction, 'v3');
  assert.equal(list[1].thumbUrl, `/api/image-studio/artifacts/${ID2}/image?thumb=1`);
  assert.ok(Object.isFrozen(list));
  assert.ok(list.every((s) => Object.isFrozen(s)));
  assert.deepEqual([...buildLineageSummary([root, v2], ID5)], []);
  assert.throws(() => buildLineageSummary([root], 'bad'), hasCode(C.INVALID_ARTIFACT_ID));
  assert.throws(() => buildLineageSummary('nope', ID1), hasCode(C.INVALID_INPUT));
});

test('listSessionArtifacts / latestArtifactForSession / sortArtifactsNewestFirst', () => {
  const rootA = makeRoot();
  const v2A = createDerivedArtifact(rootA, editInput(), [rootA], { uuid: UUID2, now: T0 + 1000 });
  const v3A = createDerivedArtifact(v2A, editInput({ instruction: 'v3' }), [rootA, v2A], { uuid: UUID3, now: T0 + 2000 });
  const rootB = createRootArtifact(rootInput({ sessionId: 'session-b', prompt: 'B' }), { uuid: UUID5, now: T0 + 1500 });
  const all = [v3A, rootB, rootA, v2A];

  assert.equal(artifactCreatedMs(rootA), T0);
  assert.equal(artifactCreatedMs(v3A), T0 + 2000);

  const sorted = sortArtifactsNewestFirst(all);
  assert.deepEqual(sorted.map((m) => m.id), [ID3, ID5, ID2, ID1]);
  assert.notEqual(sorted, all);
  assert.equal(all[0].id, ID3, '不修改入参数组');
  assert.equal(all[1].id, ID5);

  const sessionA = listSessionArtifacts(all, 'session-abc');
  assert.deepEqual(sessionA.map((m) => m.id), [ID3, ID2, ID1]);
  assert.deepEqual(listSessionArtifacts(all, 'session-abc', { limit: 2 }).map((m) => m.id), [ID3, ID2]);
  assert.deepEqual(listSessionArtifacts(all, 'session-abc', { limit: 10 }).map((m) => m.version), [3, 2, 1]);
  assert.deepEqual(listSessionArtifacts(all, 'session-b').map((m) => m.id), [ID5]);
  assert.deepEqual(listSessionArtifacts(all, 'session-unknown'), []);
  assert.deepEqual(listSessionArtifacts([], 'session-abc'), []);

  assert.equal(latestArtifactForSession(all, 'session-abc').id, ID3);
  assert.equal(latestArtifactForSession(all, 'session-abc').instruction, 'v3');
  assert.equal(latestArtifactForSession(all, 'session-b').id, ID5);
  assert.equal(latestArtifactForSession(all, 'session-unknown'), null);

  assert.throws(() => listSessionArtifacts(all, 'session-abc', { limit: 0 }), RangeError);
  assert.throws(() => listSessionArtifacts(all, 'session-abc', { limit: 1.5 }), RangeError);
  assert.throws(() => listSessionArtifacts(all, 'session-abc', { limit: -1 }), RangeError);
  assert.throws(() => listSessionArtifacts(all, ''), hasCode(C.INVALID_INPUT));
  assert.throws(() => listSessionArtifacts(all, 123), hasCode(C.INVALID_INPUT));
  assert.throws(() => listSessionArtifacts(null, 'session-abc'), hasCode(C.INVALID_INPUT));
  assert.throws(() => sortArtifactsNewestFirst('nope'), hasCode(C.INVALID_INPUT));
  assert.throws(() => artifactCreatedMs({ ...rootA, createdAt: 'bad' }), hasCode(C.INVALID_MANIFEST));
});

test('排序：创建时间相同时按版本号倒序，再按 id 升序，结果稳定', () => {
  const rootA = createRootArtifact(rootInput({ sessionId: 'session-c', createdAt: '2026-12-25T08:00:00.000Z' }), { uuid: UUID_B });
  const rootB = createRootArtifact(rootInput({ sessionId: 'session-c', createdAt: '2026-12-25T08:00:00.000Z' }), { uuid: UUID_A });
  const tie = sortArtifactsNewestFirst([rootA, rootB]);
  assert.deepEqual(tie.map((m) => m.id), [ID_A, ID_B], 'ID_A < ID_B 时升序');

  // 同一 createdAt 的 v1 与 v2：v2 在前
  const v2 = createDerivedArtifact(rootA, editInput({ sessionId: 'session-c', createdAt: '2026-12-25T08:00:00.000Z' }), [rootA], { uuid: UUID3 });
  const list = listSessionArtifacts([rootA, rootB, v2], 'session-c');
  assert.deepEqual(list.map((m) => m.id), [ID3, ID_A, ID_B]);
});

test('作品元数据 JSON 往返后可重新校验且摘要一致（持久化兼容）', () => {
  const root = makeRoot();
  const v2 = createDerivedArtifact(root, editInput(), [root], { uuid: UUID2, now: T0 + 60000 });
  const parsedRoot = JSON.parse(JSON.stringify(root));
  const parsedV2 = JSON.parse(JSON.stringify(v2));
  assert.equal(validateManifest(parsedRoot), parsedRoot);
  assert.equal(validateManifest(parsedV2), parsedV2);
  assert.deepEqual(toArtifactSummary(parsedV2), toArtifactSummary(v2));
  assert.deepEqual(validateLineage([parsedRoot, parsedV2]).map((s) => ({ ...s })), [{ rootId: ID1, count: 2, latestVersion: 2 }]);
  const v3 = createDerivedArtifact(parsedV2, editInput({ instruction: '从持久化对象继续' }), [parsedRoot, parsedV2], { uuid: UUID3, now: T0 + 90000 });
  assert.equal(v3.version, 3);
  assert.equal(v3.rootId, ID1);
});
