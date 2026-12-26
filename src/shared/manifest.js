// 作品元数据与版本谱系纯函数（无 React、无 DOM、无 Node I/O）。
// 作品/标注 ID 由服务端生成并严格校验（art_<uuid> / ann_<uuid>），不接受用户输入作为文件路径。
// 版本规则：根作品为 v1（action=generate）；每次修改生成子作品（action=edit），
// 版本号取同谱系（同 rootId）当前最大版本 + 1，因此从旧版本分支也会得到谱系内唯一且递增的新版本号。

export const ARTIFACT_ACTIONS = Object.freeze({
  GENERATE: 'generate',
  EDIT: 'edit',
});

export const ARTIFACT_EDIT_MODES = Object.freeze({
  LOCAL: 'local',
  FULL: 'full',
});

export const ARTIFACT_ROUTE_PREFIX = '/api/image-studio/artifacts';

export const SEED_MIN = 1;
export const SEED_MAX = 2147483647;

export const ARTIFACT_ERROR_CODES = Object.freeze({
  INVALID_ARTIFACT_ID: 'INVALID_ARTIFACT_ID',
  INVALID_ANNOTATION_ID: 'INVALID_ANNOTATION_ID',
  INVALID_MANIFEST: 'INVALID_MANIFEST',
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_SEED: 'INVALID_SEED',
  ARTIFACT_NOT_FOUND: 'ARTIFACT_NOT_FOUND',
  SOURCE_MISMATCH: 'SOURCE_MISMATCH',
  SESSION_MISMATCH: 'SESSION_MISMATCH',
  LINEAGE_INCONSISTENT: 'LINEAGE_INCONSISTENT',
});

export class ArtifactError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ArtifactError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, message, details) {
  throw new ArtifactError(code, message, details);
}

function invalidField(field, message, value) {
  fail(ARTIFACT_ERROR_CODES.INVALID_MANIFEST, `${field} ${message}`, { field, value });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ARTIFACT_ID_RE = /^art_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ANNOTATION_ID_RE = /^ann_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ARTIFACT_IMAGE_PATH_RE = /(?:^|\/)api\/image-studio\/artifacts\/([^/]+)\/image$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function defaultUuid() {
  const source = globalThis.crypto;
  if (!source || typeof source.randomUUID !== 'function') {
    fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, '当前环境缺少 crypto.randomUUID，请显式注入 uuid');
  }
  return source.randomUUID();
}

export function isValidArtifactId(id) {
  return typeof id === 'string' && ARTIFACT_ID_RE.test(id);
}

export function assertArtifactId(id) {
  if (!isValidArtifactId(id)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_ARTIFACT_ID, `作品 ID 非法：${String(id)}`, { id });
  }
  return id;
}

export function createArtifactId(uuid) {
  const raw = uuid ?? defaultUuid();
  if (typeof raw !== 'string' || !UUID_RE.test(raw.toLowerCase())) {
    fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, `uuid 非法：${String(raw)}`, { uuid: raw });
  }
  return `art_${raw.toLowerCase()}`;
}

export function isValidAnnotationId(id) {
  return typeof id === 'string' && ANNOTATION_ID_RE.test(id);
}

export function assertAnnotationId(id) {
  if (!isValidAnnotationId(id)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_ANNOTATION_ID, `标注 ID 非法：${String(id)}`, { id });
  }
  return id;
}

export function createAnnotationId(uuid) {
  const raw = uuid ?? defaultUuid();
  if (typeof raw !== 'string' || !UUID_RE.test(raw.toLowerCase())) {
    fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, `uuid 非法：${String(raw)}`, { uuid: raw });
  }
  return `ann_${raw.toLowerCase()}`;
}

export function isValidSeed(seed) {
  return Number.isInteger(seed) && seed >= SEED_MIN && seed <= SEED_MAX;
}

// 显式种子必须落在 1..2^31-1；未给（undefined/null）时用随机源生成同范围整数。
export function normalizeSeed(seed, random = Math.random) {
  if (seed === undefined || seed === null) {
    const roll = random();
    if (typeof roll !== 'number' || !Number.isFinite(roll)) {
      fail(ARTIFACT_ERROR_CODES.INVALID_SEED, '随机源返回值必须是有限数值', { roll });
    }
    const scaled = Math.floor(roll * SEED_MAX) + 1;
    return Math.min(SEED_MAX, Math.max(SEED_MIN, scaled));
  }
  if (!isValidSeed(seed)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_SEED, `seed 必须是 1..${SEED_MAX} 的整数，实际 ${String(seed)}`, { seed });
  }
  return seed;
}

function resolveCreatedAt(createdAt, now) {
  if (createdAt !== undefined && createdAt !== null) return createdAt;
  const nowMs = now ?? Date.now();
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new RangeError('now 必须是有限数值');
  return new Date(nowMs).toISOString();
}

function validateCropRect(rect, width, height) {
  const { x0, y0, x1, y1 } = rect;
  for (const [key, value] of Object.entries({ x0, y0, x1, y1 })) {
    if (!Number.isInteger(value) || value < 0) {
      invalidField(`cropRect.${key}`, '必须是非负整数', value);
    }
  }
  if (x1 <= x0 || y1 <= y0) invalidField('cropRect', '宽高必须为正', rect);
  if (x1 > width || y1 > height) invalidField('cropRect', '不能超出源图尺寸', rect);
  return Object.freeze({ x0, y0, x1, y1 });
}

function freezeManifest(manifest) {
  if (manifest.cropRect) manifest.cropRect = Object.freeze({ ...manifest.cropRect });
  return Object.freeze(manifest);
}

// 校验单个作品元数据的字段与内部不变量；不通过抛 ArtifactError。
export function validateManifest(manifest) {
  if (!isPlainObject(manifest)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_MANIFEST, '作品元数据必须是对象');
  }
  const {
    id, rootId, parentId, version, sessionId, action, model, prompt, instruction,
    width, height, seed, sourceArtifactId, annotationId, editMode, cropRect, featherRadius,
    attachmentRef, taskId, createdAt, durationMs,
  } = manifest;

  assertArtifactId(id);
  assertArtifactId(rootId);
  if (parentId !== null) assertArtifactId(parentId);

  if (!Number.isInteger(version) || version < 1) invalidField('version', '必须是正整数', version);
  if (!isNonEmptyString(sessionId)) invalidField('sessionId', '必须是非空字符串', sessionId);
  if (action !== ARTIFACT_ACTIONS.GENERATE && action !== ARTIFACT_ACTIONS.EDIT) {
    invalidField('action', '必须是 generate 或 edit', action);
  }
  if (!isNonEmptyString(model)) invalidField('model', '必须是非空字符串', model);
  if (!Number.isInteger(width) || width <= 0) invalidField('width', '必须是正整数', width);
  if (!Number.isInteger(height) || height <= 0) invalidField('height', '必须是正整数', height);
  if (!isValidSeed(seed)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_SEED, `seed 必须是 1..${SEED_MAX} 的整数`, { field: 'seed', value: seed });
  }
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) {
    invalidField('createdAt', '必须是可解析的 ISO 时间字符串', createdAt);
  }
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    invalidField('durationMs', '必须是非负有限数值', durationMs);
  }
  if (!isNonEmptyString(taskId)) invalidField('taskId', '必须是非空字符串', taskId);
  if (
    attachmentRef === null
    || attachmentRef === undefined
    || (typeof attachmentRef !== 'object' && typeof attachmentRef !== 'string')
  ) {
    invalidField('attachmentRef', '必须是非空的附件引用（对象或字符串）', attachmentRef);
  }

  if (action === ARTIFACT_ACTIONS.GENERATE) {
    if (id !== rootId) invalidField('rootId', '根作品的 rootId 必须等于 id', rootId);
    if (parentId !== null) invalidField('parentId', '根作品的 parentId 必须为 null', parentId);
    if (version !== 1) invalidField('version', '根作品的 version 必须为 1', version);
    if (!isNonEmptyString(prompt)) invalidField('prompt', '文生图作品必须带非空 prompt', prompt);
    if (instruction !== null) invalidField('instruction', '文生图作品的 instruction 必须为 null', instruction);
    if (sourceArtifactId !== null) {
      invalidField('sourceArtifactId', '文生图作品的 sourceArtifactId 必须为 null', sourceArtifactId);
    }
    if (annotationId !== null) invalidField('annotationId', '文生图作品的 annotationId 必须为 null', annotationId);
    if (editMode !== null) invalidField('editMode', '文生图作品的 editMode 必须为 null', editMode);
    if (cropRect !== null) invalidField('cropRect', '文生图作品的 cropRect 必须为 null', cropRect);
    if (featherRadius !== null) invalidField('featherRadius', '文生图作品的 featherRadius 必须为 null', featherRadius);
    return manifest;
  }

  // action === 'edit'：派生作品
  if (rootId === id) invalidField('rootId', '派生作品的 rootId 不能等于自身 id', rootId);
  if (parentId === null) invalidField('parentId', '派生作品必须带 parentId', parentId);
  else if (parentId === id) invalidField('parentId', '派生作品的 parentId 不能等于自身 id', parentId);
  if (version < 2) invalidField('version', '派生作品的 version 必须 ≥ 2', version);
  if (prompt !== null && typeof prompt !== 'string') invalidField('prompt', '必须是字符串或 null', prompt);
  if (!isNonEmptyString(instruction)) invalidField('instruction', '修改作品必须带非空 instruction', instruction);
  if (sourceArtifactId !== parentId) invalidField('sourceArtifactId', '必须等于 parentId', sourceArtifactId);
  if (annotationId !== null) assertAnnotationId(annotationId);
  if (editMode !== ARTIFACT_EDIT_MODES.LOCAL && editMode !== ARTIFACT_EDIT_MODES.FULL) {
    invalidField('editMode', '必须是 local 或 full', editMode);
  }
  if (editMode === ARTIFACT_EDIT_MODES.LOCAL) {
    if (!isPlainObject(cropRect)) invalidField('cropRect', '局部编辑必须带裁切框', cropRect);
    validateCropRect(cropRect, width, height);
    if (typeof featherRadius !== 'number' || !Number.isFinite(featherRadius) || featherRadius < 0) {
      invalidField('featherRadius', '局部编辑必须带非负有限羽化半径', featherRadius);
    }
  } else {
    if (cropRect !== null) invalidField('cropRect', '整图编辑的 cropRect 必须为 null', cropRect);
    if (featherRadius !== null) invalidField('featherRadius', '整图编辑的 featherRadius 必须为 null', featherRadius);
  }
  return manifest;
}

// 新建文生图根作品（v1）。
export function createRootArtifact(input, options = {}) {
  if (!isPlainObject(input)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, '作品输入必须是对象');
  if (input.action !== undefined && input.action !== ARTIFACT_ACTIONS.GENERATE) {
    fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'createRootArtifact 只接受 action=generate');
  }
  const id = input.id === undefined || input.id === null ? createArtifactId(options.uuid) : input.id;
  const manifest = {
    id,
    rootId: id,
    parentId: null,
    version: 1,
    sessionId: input.sessionId,
    action: ARTIFACT_ACTIONS.GENERATE,
    model: input.model,
    prompt: input.prompt,
    instruction: null,
    width: input.width,
    height: input.height,
    seed: normalizeSeed(input.seed, options.random),
    sourceArtifactId: null,
    annotationId: null,
    editMode: null,
    cropRect: null,
    featherRadius: null,
    attachmentRef: input.attachmentRef,
    taskId: input.taskId,
    createdAt: resolveCreatedAt(input.createdAt, options.now),
    durationMs: input.durationMs ?? 0,
  };
  validateManifest(manifest);
  return freezeManifest(manifest);
}

// 收集同一谱系内已有作品的版本号（Map<id, version>），发现冲突即抛 LINEAGE_INCONSISTENT。
function collectLineageVersions(rootId, manifests) {
  assertArtifactId(rootId);
  if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
  const versions = new Map();
  for (const item of manifests) {
    if (!isPlainObject(item) || item.rootId !== rootId) continue;
    if (!isValidArtifactId(item.id)) {
      fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, '谱系内存在非法作品 ID', { id: item.id });
    }
    if (!Number.isInteger(item.version) || item.version < 1) {
      fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ${item.id} 的版本号非法`, { id: item.id, version: item.version });
    }
    if (versions.has(item.id) && versions.get(item.id) !== item.version) {
      fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ${item.id} 出现冲突版本号`, { id: item.id });
    }
    versions.set(item.id, item.version);
  }
  return versions;
}

// 同谱系下一个可用版本号：无作品时为 1，否则为谱系最大版本 + 1。
export function nextVersionForLineage(rootId, manifests = []) {
  const versions = collectLineageVersions(rootId, manifests);
  if (versions.size === 0) return 1;
  let max = 0;
  for (const value of versions.values()) {
    if (value > max) max = value;
  }
  return max + 1;
}

// 从任意已有版本派生修改作品（不可变新版本，允许从旧版本分支）。
// existingManifests 为同谱系已持久化的作品（可含 parent，也可含其他谱系，其他谱系被忽略）。
export function createDerivedArtifact(parent, input, existingManifests = [], options = {}) {
  if (!isPlainObject(parent)) fail(ARTIFACT_ERROR_CODES.ARTIFACT_NOT_FOUND, '源作品不存在', { parent });
  validateManifest(parent);
  if (!isPlainObject(input)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, '修改作品输入必须是对象');
  if (input.action !== undefined && input.action !== ARTIFACT_ACTIONS.EDIT) {
    fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'createDerivedArtifact 只接受 action=edit');
  }
  if (!Array.isArray(existingManifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'existingManifests 必须是数组');
  if (!isNonEmptyString(input.sessionId)) invalidField('sessionId', '必须是非空字符串', input.sessionId);
  if (input.sessionId !== parent.sessionId) {
    fail(ARTIFACT_ERROR_CODES.SESSION_MISMATCH, '派生作品必须与源作品属于同一会话', {
      parentSessionId: parent.sessionId,
      sessionId: input.sessionId,
    });
  }
  if (
    input.sourceArtifactId !== undefined
    && input.sourceArtifactId !== null
    && input.sourceArtifactId !== parent.id
  ) {
    fail(ARTIFACT_ERROR_CODES.SOURCE_MISMATCH, 'sourceArtifactId 与父作品不一致', {
      parentId: parent.id,
      sourceArtifactId: input.sourceArtifactId,
    });
  }

  const versionsByArtifact = collectLineageVersions(parent.rootId, [...existingManifests, parent]);
  if (versionsByArtifact.get(parent.id) !== parent.version) {
    fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, 'existingManifests 中的父作品版本号与 parent 不一致', {
      parentId: parent.id,
    });
  }
  const id = input.id === undefined || input.id === null ? createArtifactId(options.uuid) : input.id;
  if (!isValidArtifactId(id)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_ARTIFACT_ID, `作品 ID 非法：${String(id)}`, { id });
  }
  if (versionsByArtifact.has(id)) {
    fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ID 冲突：${id}`, { id });
  }
  let maxVersion = 0;
  for (const value of versionsByArtifact.values()) {
    if (value > maxVersion) maxVersion = value;
  }
  // 局部编辑只改选区内容，输出必须保持源作品尺寸（裁切框坐标系与源图一致）。
  if (
    input.editMode === ARTIFACT_EDIT_MODES.LOCAL
    && (input.width !== parent.width || input.height !== parent.height)
  ) {
    invalidField('width', '局部编辑的输出尺寸必须与源作品一致', {
      width: input.width,
      height: input.height,
      parentWidth: parent.width,
      parentHeight: parent.height,
    });
  }

  const manifest = {
    id,
    rootId: parent.rootId,
    parentId: parent.id,
    version: maxVersion + 1,
    sessionId: input.sessionId,
    action: ARTIFACT_ACTIONS.EDIT,
    model: input.model ?? parent.model,
    prompt: input.prompt !== undefined ? input.prompt : parent.prompt,
    instruction: input.instruction,
    width: input.width,
    height: input.height,
    seed: normalizeSeed(input.seed, options.random),
    sourceArtifactId: parent.id,
    annotationId: input.annotationId ?? null,
    editMode: input.editMode,
    cropRect: isPlainObject(input.cropRect) ? { ...input.cropRect } : null,
    featherRadius: input.featherRadius ?? null,
    attachmentRef: input.attachmentRef,
    taskId: input.taskId,
    createdAt: resolveCreatedAt(input.createdAt, options.now),
    durationMs: input.durationMs ?? 0,
  };
  validateManifest(manifest);
  return freezeManifest(manifest);
}

// 校验一批作品构成的谱系完整性（唯一根、ID 唯一、父作品存在、版本号唯一且连续、子版本大于父版本）。
export function validateLineage(manifests) {
  if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
  const seenIds = new Set();
  const groups = new Map();
  for (const manifest of manifests) {
    validateManifest(manifest);
    if (seenIds.has(manifest.id)) {
      fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ID 重复：${manifest.id}`, { id: manifest.id });
    }
    seenIds.add(manifest.id);
    if (!groups.has(manifest.rootId)) groups.set(manifest.rootId, new Map());
    groups.get(manifest.rootId).set(manifest.id, manifest);
  }
  const summaries = [];
  for (const [rootId, byId] of groups) {
    const root = byId.get(rootId);
    if (!root) {
      fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `谱系缺少根作品 ${rootId}`, { rootId });
    }
    if (root.parentId !== null || root.version !== 1 || root.action !== ARTIFACT_ACTIONS.GENERATE) {
      fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `根作品 ${rootId} 不合法`, { rootId });
    }
    const versions = new Set();
    for (const manifest of byId.values()) {
      if (versions.has(manifest.version)) {
        fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `谱系 ${rootId} 版本号重复：v${manifest.version}`, {
          rootId,
          version: manifest.version,
        });
      }
      versions.add(manifest.version);
    }
    for (const manifest of byId.values()) {
      if (manifest.id === rootId) continue;
      const parent = byId.get(manifest.parentId);
      if (!parent) {
        fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ${manifest.id} 的父作品 ${manifest.parentId} 不在同一谱系`, {
          id: manifest.id,
          parentId: manifest.parentId,
        });
      }
      if (parent.version >= manifest.version) {
        fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `作品 ${manifest.id} 的版本号必须大于父作品`, {
          id: manifest.id,
          version: manifest.version,
          parentVersion: parent.version,
        });
      }
    }
    const maxVersion = Math.max(...versions);
    if (versions.size !== maxVersion) {
      fail(ARTIFACT_ERROR_CODES.LINEAGE_INCONSISTENT, `谱系 ${rootId} 版本号不连续`, { rootId, maxVersion });
    }
    summaries.push(Object.freeze({ rootId, count: byId.size, latestVersion: maxVersion }));
  }
  summaries.sort((a, b) => (a.rootId < b.rootId ? -1 : a.rootId > b.rootId ? 1 : 0));
  return Object.freeze(summaries);
}

export function artifactMetaUrl(id) {
  assertArtifactId(id);
  return `${ARTIFACT_ROUTE_PREFIX}/${id}`;
}

export function artifactImageUrl(id, { thumb = false } = {}) {
  assertArtifactId(id);
  return `${ARTIFACT_ROUTE_PREFIX}/${id}/image${thumb ? '?thumb=1' : ''}`;
}

export function artifactThumbUrl(id) {
  return artifactImageUrl(id, { thumb: true });
}

// 聊天围栏语言：工具返回的 markdown 字段用该围栏包裹作品 ID，客户端注册的 fence HOC 会把它渲染成可点击图片。
// 不能使用普通 Markdown 图片语法指向 /api/...：DSH 客户端会把以 / 开头的地址当作工作区文件路径经 /api/file 读取。
export const ARTIFACT_FENCE_LANGUAGE = 'image-studio-artifact';

export function artifactFenceBlock(artifactId) {
  // 这里只保证围栏块本身不被破坏（非空且不含空白/反引号）；严格的作品 ID 校验在作品创建与客户端围栏渲染处完成。
  if (typeof artifactId !== 'string' || artifactId.length === 0 || /[\s`]/.test(artifactId)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, `围栏块作品 ID 非法：${String(artifactId)}`, { id: artifactId });
  }
  return `\`\`\`${ARTIFACT_FENCE_LANGUAGE}\n${artifactId}\n\`\`\``;
}

// 从 <img> 的 src/currentSrc 识别本插件作品图路由；其他图片、blob:/data: 一律返回 null。
export function parseArtifactImageUrl(src) {
  if (typeof src !== 'string' || src.length === 0) return null;
  let url;
  try {
    url = new URL(src, 'http://dsh.local');
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const match = ARTIFACT_IMAGE_PATH_RE.exec(url.pathname);
  if (!match) return null;
  const artifactId = match[1];
  if (!isValidArtifactId(artifactId)) return null;
  const thumbParam = url.searchParams.get('thumb');
  return Object.freeze({ artifactId, thumb: thumbParam === '1' || thumbParam === 'true' });
}

// 公开摘要：用于 HTTP 路由与工具返回值；不暴露内部 attachmentRef。
export function toArtifactSummary(manifest) {
  validateManifest(manifest);
  return Object.freeze({
    id: manifest.id,
    rootId: manifest.rootId,
    parentId: manifest.parentId,
    version: manifest.version,
    sessionId: manifest.sessionId,
    action: manifest.action,
    model: manifest.model,
    prompt: manifest.prompt,
    instruction: manifest.instruction,
    width: manifest.width,
    height: manifest.height,
    seed: manifest.seed,
    sourceArtifactId: manifest.sourceArtifactId,
    annotationId: manifest.annotationId,
    editMode: manifest.editMode,
    cropRect: manifest.cropRect ? Object.freeze({ ...manifest.cropRect }) : null,
    featherRadius: manifest.featherRadius,
    taskId: manifest.taskId,
    createdAt: manifest.createdAt,
    durationMs: manifest.durationMs,
    imageUrl: artifactImageUrl(manifest.id),
    thumbUrl: artifactThumbUrl(manifest.id),
    metaUrl: artifactMetaUrl(manifest.id),
  });
}

// 同谱系版本摘要，按版本号升序；用于作品详情与缩略图版本条。
export function buildLineageSummary(manifests, rootId) {
  assertArtifactId(rootId);
  if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
  const items = manifests.filter((m) => isPlainObject(m) && m.rootId === rootId);
  items.sort((a, b) => a.version - b.version);
  return Object.freeze(items.map((m) => toArtifactSummary(m)));
}

export function artifactCreatedMs(manifest) {
  const ms = typeof manifest?.createdAt === 'string' ? Date.parse(manifest.createdAt) : NaN;
  if (!Number.isFinite(ms)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_MANIFEST, 'createdAt 非法', { createdAt: manifest?.createdAt });
  }
  return ms;
}

// 按创建时间倒序；时间相同按版本号倒序、再按 id 升序，保证顺序稳定。
export function sortArtifactsNewestFirst(manifests) {
  if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
  return [...manifests].sort((a, b) => {
    const diff = artifactCreatedMs(b) - artifactCreatedMs(a);
    if (diff !== 0) return diff;
    const va = Number.isInteger(a.version) ? a.version : 0;
    const vb = Number.isInteger(b.version) ? b.version : 0;
    if (vb !== va) return vb - va;
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  });
}

export function listSessionArtifacts(manifests, sessionId, options = {}) {
  if (!isNonEmptyString(sessionId)) {
    fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'sessionId 必须是非空字符串', { sessionId });
  }
  if (!Array.isArray(manifests)) fail(ARTIFACT_ERROR_CODES.INVALID_INPUT, 'manifests 必须是数组');
  const limit = options?.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new RangeError('limit 必须是正整数');
  }
  const filtered = manifests.filter((m) => isPlainObject(m) && m.sessionId === sessionId);
  const sorted = sortArtifactsNewestFirst(filtered);
  return limit === undefined ? sorted : sorted.slice(0, limit);
}

export function latestArtifactForSession(manifests, sessionId) {
  const list = listSessionArtifacts(manifests, sessionId, { limit: 1 });
  return list.length > 0 ? list[0] : null;
}
