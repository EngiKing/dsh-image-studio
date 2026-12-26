// Phase 2 真实后端复测：真实 ComfyUI 自启动 + 真实 DSH 附件规范化库 + 真实 image-ops.py。
// 运行（PowerShell）：$env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE experiments\phase2_real_backend_retest.mjs
// 环境变量：PHASE2_CHROMA=1 追加 Chroma 模型切换真实出图；PHASE2_PORTRAIT=1 追加 9:16 肖像。
import { promises as fs, existsSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createArtifactStore } from '../src/host/artifact-store.js';
import { createBackendManager, findComfyInstall } from '../src/host/backend-manager.js';
import { createImageOps } from '../src/host/image-ops.js';
import { createImageStudioService } from '../src/host/service.js';
import { parsePngHeader } from '../src/host/png.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = resolve(HERE, '..');
const OUT = join(HERE, 'out', 'phase2_live');
const DATA_DIR = join(OUT, 'data');
const ATT_ROOT = join(OUT, 'attachments');
const SESSION_ID = 'sess_phase2_retest_001';
const ATTACHMENT_MODULE = process.env.PHASE2_ATTACHMENT_MODULE
  || (process.env.DSH_INSTALL_DIR
    ? resolve(process.env.DSH_INSTALL_DIR, '..', 'dsh-attachment-local', 'lib', 'index.js')
    : '');

const result = {
  startedAt: new Date().toISOString(),
  project: PROJECT,
  node: process.version,
  electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE === '1',
  steps: [],
  checks: {},
  errors: [],
};
let backend = null;
let service = null;
let store = null;
const logs = [];

function logLine(message) {
  const text = `[${new Date().toISOString().slice(11, 19)}] ${message}`;
  console.log(text);
  logs.push(text);
}

async function persist() {
  await fs.mkdir(OUT, { recursive: true });
  await fs.writeFile(join(OUT, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  await fs.writeFile(join(OUT, 'logs.txt'), logs.join('\n') + '\n', 'utf8');
}

function assertCheck(condition, message) {
  if (!condition) throw new Error(`CHECK FAILED: ${message}`);
}

function pickSummary(s) {
  return {
    id: s.id, rootId: s.rootId, parentId: s.parentId, version: s.version, sessionId: s.sessionId,
    action: s.action, model: s.model, width: s.width, height: s.height, seed: s.seed,
    sourceArtifactId: s.sourceArtifactId, annotationId: s.annotationId, editMode: s.editMode,
    cropRect: s.cropRect, featherRadius: s.featherRadius, taskId: s.taskId,
    createdAt: s.createdAt, durationMs: s.durationMs,
  };
}

function listPngChunkTypes(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const types = [];
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return types;
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    types.push(type);
    off += 12 + len;
    if (type === 'IEND') break;
  }
  return types;
}

async function saveSample(artifactId, fileName) {
  const img = await service.readArtifactImage(artifactId);
  await fs.writeFile(join(OUT, fileName), img.bytes);
  return img;
}

async function probeHttp(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/system_stats`, { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function runStep(name, fn) {
  const started = Date.now();
  logLine(`STEP START ${name}`);
  try {
    const value = await fn();
    const entry = { name, ok: true, durationMs: Date.now() - started, value };
    result.steps.push(entry);
    logLine(`STEP OK ${name} ${entry.durationMs}ms`);
    await persist();
    return value;
  } catch (error) {
    const entry = {
      name, ok: false, durationMs: Date.now() - started,
      error: { message: error?.message || String(error), code: error?.code ?? null, details: error?.details ?? null, stack: error?.stack ?? null },
    };
    result.steps.push(entry);
    result.errors.push({ step: name, message: entry.error.message, code: entry.error.code });
    logLine(`STEP FAIL ${name} ${entry.durationMs}ms :: ${entry.error.message}`);
    await persist();
    throw error;
  }
}

async function main() {
  logLine(`preparing ${OUT}`);
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(ATT_ROOT, { recursive: true });

  result.portsBefore = { 8188: await probeHttp(8188), 8189: await probeHttp(8189) };
  result.backendBefore = { portsUp: result.portsBefore };

  // 真实 DSH 附件规范化/存储模块（attachments 服务同款实现）。
  if (!ATTACHMENT_MODULE) throw new Error('缺少 PHASE2_ATTACHMENT_MODULE（或 DSH_INSTALL_DIR）');
  const att = await import(pathToFileURL(ATTACHMENT_MODULE).href);
  const limits = {
    maxImageBytes: att.DEFAULT_MAX_IMAGE_BYTES,
    maxImagesPerMessage: att.DEFAULT_MAX_IMAGES_PER_MESSAGE,
    maxMessageImageBytes: att.DEFAULT_MAX_MESSAGE_IMAGE_BYTES,
    maxImagePixels: att.DEFAULT_MAX_IMAGE_PIXELS,
    maxImageDimension: att.DEFAULT_MAX_IMAGE_DIMENSION,
    mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
  };
  const policy = {
    maxPixels: att.DEFAULT_NORMALIZED_IMAGE_MAX_PIXELS,
    maxDimension: att.DEFAULT_NORMALIZED_IMAGE_MAX_DIMENSION,
    maxBytes: att.DEFAULT_NORMALIZED_IMAGE_MAX_BYTES,
  };
  const attachments = {
    async saveImage({ data, mediaType, name }) {
      const prepared = await att.prepareImageFile({ data, mediaType, name }, limits, policy);
      const ref = await att.commitPreparedImageFile(ATT_ROOT, prepared);
      logLine(`attachments.saveImage ${name}: in=${data.byteLength} out=${prepared.data?.byteLength ?? '?'} mediaType=${ref?.mediaType ?? '?'} id=${ref?.attachmentId ?? '?'}`);
      return ref;
    },
    async readImage(ref) {
      return att.readImageFile(ATT_ROOT, ref);
    },
  };

  store = createArtifactStore({ dataDir: DATA_DIR });
  const log = (message) => logLine(`[host] ${message}`);
  backend = createBackendManager({
    config: {
      autoStart: true,
      startupTimeoutMs: 240000,
      startupPollMs: 1000,
    },
    dataDir: DATA_DIR,
    log,
  });
  let opsInstance = null;
  const opsFactory = async () => {
    if (!opsInstance) {
      const install = await findComfyInstall(backend.config.comfyInstallsDir, fs);
      if (!install) throw new Error('未找到 ComfyUI 安装（需要 main.py 与 .venv/Scripts/python.exe）');
      opsInstance = createImageOps({ pythonPath: install.pythonPath, scriptPath: join(PROJECT, 'src', 'host', 'image-ops.py') });
    }
    return opsInstance;
  };
  service = createImageStudioService({
    config: { pollIntervalMs: 500 },
    store,
    backend,
    getAttachments: () => attachments,
    opsFactory,
    log,
  });

  // ---------- 1. 文生图 Z-Image（首次 ensureBackend 会自启动 ComfyUI，并写 backend.pid）----------
  const genSquare = await runStep('generate-square-zimage', async () => {
    const r = await service.generateImage({
      sessionId: SESSION_ID,
      prompt: '一只可爱的皮卡丘坐在开满小花的草地上，阳光明媚，柔和自然光，高细节，清新治愈',
      model: 'zimage',
      aspect: 'square',
      seed: 20261226,
    });
    return {
      summary: pickSummary(r.summary),
      autoFullEdit: r.autoFullEdit,
      reason: r.reason,
      attachmentRefKeys: Object.keys(r.attachmentRef || {}),
      attachmentRef: {
        attachmentId: r.attachmentRef?.attachmentId, mediaType: r.attachmentRef?.mediaType,
        width: r.attachmentRef?.width, height: r.attachmentRef?.height,
        byteLength: r.attachmentRef?.byteLength, size: r.attachmentRef?.size,
      },
    };
  });
  const srcId = genSquare.summary.id;
  let currentInfo = backend.getCurrent();
  result.backendStarted = currentInfo ? {
    owned: currentInfo.owned, port: currentInfo.port, pid: currentInfo.pid ?? null,
    baseUrl: currentInfo.baseUrl, inputDir: currentInfo.inputDir, outputDir: currentInfo.outputDir,
    instanceDir: opsInstance ? null : undefined,
  } : null;
  const pidRecordAfterStart = JSON.parse(await fs.readFile(join(DATA_DIR, 'backend.pid'), 'utf8').catch(() => 'null'));
  result.backendStarted = { ...(result.backendStarted || {}), pidRecord: pidRecordAfterStart };
  logLine(`backend started: ${JSON.stringify(result.backendStarted)}`);
  await persist();

  const genCheck = await runStep('verify-square-zimage', async () => {
    const detail = await service.getArtifactDetail(srcId);
    const img = await service.readArtifactImage(srcId);
    const header = parsePngHeader(img.bytes, 'OUTPUT_INVALID');
    const chunks = listPngChunkTypes(img.bytes);
    const saved = await saveSample(srcId, '01-zimage-square.png');
    const thumb = await service.readArtifactImage(srcId, { thumb: true });
    assertCheck(detail.artifact.id === srcId && detail.artifact.version === 1, 'root artifact v1');
    assertCheck(detail.artifact.action === 'generate' && detail.artifact.model === 'zimage', 'root action/model');
    assertCheck(header.width === 1024 && header.height === 1024, '1024x1024 root png');
    assertCheck(detail.artifact.width === 1024 && detail.artifact.height === 1024, 'manifest dims match');
    assertCheck(img.contentType === 'image/png', `contentType image/png (got ${img.contentType})`);
    assertCheck(chunks.length > 0 && !chunks.includes('tEXt') && !chunks.includes('iTXt') && !chunks.includes('zTXt') && !chunks.includes('eXIf'), `no metadata chunks (got ${chunks.join(',')})`);
    assertCheck(saved.bytes.length === img.bytes.length, 'sample saved');
    assertCheck(thumb.source === 'thumb' && thumb.contentType === 'image/webp' && Buffer.from(thumb.bytes.subarray(0, 4)).toString('ascii') === 'RIFF', 'thumb webp exists');
    return { chunks, bytes: img.bytes.length, thumbBytes: thumb.bytes.length, lineage: detail.lineage.map((s) => `v${s.version}`) };
  });

  // ---------- 2. Klein 整图编辑 ----------
  const fullEdit = await runStep('edit-full-klein', async () => {
    const r = await service.editImage({
      sessionId: SESSION_ID,
      sourceArtifactId: srcId,
      instruction: '让皮卡丘戴上一顶红色的针织小帽子，其他内容尽量保持不变',
      seed: 20261227,
    });
    return { summary: pickSummary(r.summary), autoFullEdit: r.autoFullEdit, reason: r.reason };
  });
  await runStep('verify-full-klein', async () => {
    const s = fullEdit.summary;
    assertCheck(s.action === 'edit' && s.editMode === 'full' && s.parentId === srcId && s.version === 2, 'full edit v2 from root');
    assertCheck(s.annotationId === null && s.cropRect === null && s.featherRadius === null, 'full edit has no local geometry');
    const img = await saveSample(s.id, '02-klein-full-edit.png');
    const header = parsePngHeader(img.bytes, 'OUTPUT_INVALID');
    assertCheck(s.width === header.width && s.height === header.height, 'manifest dims match actual output');
    assertCheck(img.contentType === 'image/png', 'full edit contentType image/png');
    return { width: header.width, height: header.height, bytes: img.bytes.length };
  });

  // ---------- 3. 局部编辑：点选 / 框选 / 圈选（都以根作品 v1 为源，验证版本分支）----------
  const localCases = [
    {
      key: 'point', kind: 'point', geometry: { kind: 'point', point: { u: 0.5, v: 0.52 } },
      instruction: '把画面正中央的小动物换成戴着蓝色毛线围巾的样子，保持原有站姿和周围的草地不变',
      sample: '03-klein-local-point.png',
    },
    {
      key: 'rect', kind: 'rect', geometry: { kind: 'rect', rect: { x0: 0.34, y0: 0.30, x1: 0.66, y1: 0.70 } },
      instruction: '在画面中间这只小动物的右侧草地上添加一个红色的野餐篮，周围花草保持原样',
      sample: '04-klein-local-rect.png',
    },
    {
      key: 'polygon', kind: 'polygon', geometry: { kind: 'polygon', points: [{ u: 0.40, v: 0.34 }, { u: 0.62, v: 0.36 }, { u: 0.66, v: 0.62 }, { u: 0.44, v: 0.68 }] },
      instruction: '让选区里的小动物戴着一顶黄色的小草帽，保持它原本的位置、姿态和周围草地不变',
      sample: '05-klein-local-polygon.png',
    },
  ];
  const localResults = [];
  for (const c of localCases) {
    const ann = await runStep(`create-annotation-${c.key}`, async () => {
      const a = await service.createAnnotation({ sessionId: SESSION_ID, artifactId: srcId, kind: c.kind, geometry: c.geometry });
      return { ...a };
    });
    const edit = await runStep(`edit-local-${c.key}`, async () => {
      const r = await service.editImage({
        sessionId: SESSION_ID,
        sourceArtifactId: srcId,
        annotationId: ann.annotationId,
        instruction: c.instruction,
        seed: 20261228 + localCases.findIndex((x) => x.key === c.key),
      });
      return { summary: pickSummary(r.summary), autoFullEdit: r.autoFullEdit, reason: r.reason };
    });
    const verify = await runStep(`verify-local-${c.key}`, async () => {
      const s = edit.summary;
      assertCheck(s.action === 'edit' && s.parentId === srcId && s.parentId === s.sourceArtifactId, 'local edit branches from v1');
      assertCheck(s.annotationId === ann.annotationId, 'annotation id linked');
      assertCheck(s.editMode === 'local' && edit.autoFullEdit === false, `local edit stays local (mode=${s.editMode}, auto=${edit.autoFullEdit})`);
      assertCheck(s.width === 1024 && s.height === 1024, 'local output keeps source dims');
      assertCheck(s.version > 2, 'new version allocated in lineage');
      assertCheck(s.cropRect && Number.isFinite(s.cropRect.x0) && Number.isFinite(s.cropRect.y0), 'cropRect recorded');
      assertCheck(Number.isInteger(s.featherRadius) && s.featherRadius >= 12 && s.featherRadius <= 48, 'feather radius in range');
      const img = await saveSample(s.id, c.sample);
      const header = parsePngHeader(img.bytes, 'OUTPUT_INVALID');
      assertCheck(header.width === 1024 && header.height === 1024, 'output PNG dims 1024x1024');
      const chunks = listPngChunkTypes(img.bytes);
      assertCheck(!chunks.includes('tEXt'), 'local output attachment has no metadata chunks');
      return { bytes: img.bytes.length, chunks };
    });
    localResults.push({ key: c.key, annotationId: ann.annotationId, kind: ann.kind, bbox: ann.bbox, cropRect: ann.cropRect, featherRadius: ann.featherRadius, autoFullEdit: ann.autoFullEdit, summary: edit.summary, editAutoFullEdit: edit.autoFullEdit, reason: edit.reason, autoReason: edit.reason, verify });
  }

  // ---------- 4. 16:9 景观：生成 + 边缘局部编辑（右边缘框选）----------
  const genLandscape = await runStep('generate-landscape-zimage', async () => {
    const r = await service.generateImage({
      sessionId: SESSION_ID,
      prompt: '黄昏时分的海边灯塔，暖色晚霞，海浪拍打堤岸，宽幅风景，细节丰富',
      model: 'zimage',
      aspect: 'landscape',
      seed: 20261230,
    });
    return { summary: pickSummary(r.summary), attachmentRef: { mediaType: r.attachmentRef?.mediaType, width: r.attachmentRef?.width, height: r.attachmentRef?.height } };
  });
  const landId = genLandscape.summary.id;
  await runStep('verify-landscape-zimage', async () => {
    assertCheck(genLandscape.summary.width === 1280 && genLandscape.summary.height === 720, 'manifest 1280x720');
    assertCheck(genLandscape.summary.action === 'generate' && genLandscape.summary.version === 1, 'independent root v1');
    const img = await saveSample(landId, '06-zimage-landscape.png');
    const header = parsePngHeader(img.bytes, 'OUTPUT_INVALID');
    assertCheck(header.width === 1280 && header.height === 720, 'png 1280x720');
    assertCheck(genLandscape.attachmentRef.mediaType === 'image/png', 'landscape attachment stays PNG');
    return { bytes: img.bytes.length };
  });
  const landAnn = await runStep('create-annotation-landscape-right-edge', async () => {
    const a = await service.createAnnotation({
      sessionId: SESSION_ID,
      artifactId: landId,
      kind: 'rect',
      geometry: { kind: 'rect', rect: { x0: 0.72, y0: 0.22, x1: 0.94, y1: 0.74 } },
    });
    return { ...a };
  });
  const landEdit = await runStep('edit-local-landscape-right-edge', async () => {
    const r = await service.editImage({
      sessionId: SESSION_ID,
      sourceArtifactId: landId,
      annotationId: landAnn.annotationId,
      instruction: '把灯塔漆成红白相间的条纹，其他海面和天空保持原样',
      seed: 20261231,
    });
    return { summary: pickSummary(r.summary), autoFullEdit: r.autoFullEdit, reason: r.reason };
  });
  await runStep('verify-landscape-local', async () => {
    const s = landEdit.summary;
    assertCheck(s.parentId === landId && s.editMode === 'local' && s.width === 1280 && s.height === 720, 'landscape local keeps 1280x720');
    assertCheck(s.cropRect && s.cropRect.x1 <= 1280 && s.cropRect.x1 > 1100, 'crop touches right area within bounds');
    const img = await saveSample(s.id, '07-klein-local-landscape-right.png');
    const header = parsePngHeader(img.bytes, 'OUTPUT_INVALID');
    assertCheck(header.width === 1280 && header.height === 720, 'landscape local png dims');
    return { bytes: img.bytes.length };
  });

  // ---------- 4b. 可选 9:16 肖像 ----------
  if (process.env.PHASE2_PORTRAIT === '1') {
    const genPortrait = await runStep('generate-portrait-zimage', async () => {
      const r = await service.generateImage({ sessionId: SESSION_ID, prompt: '清晨窗台上的透明玻璃花瓶，里面插着几支向日葵，柔和侧逆光，竖幅静物', model: 'zimage', aspect: 'portrait', seed: 20261232 });
      return { summary: pickSummary(r.summary) };
    });
    const portId = genPortrait.summary.id;
    const portAnn = await runStep('create-annotation-portrait-point', async () => {
      const a = await service.createAnnotation({ sessionId: SESSION_ID, artifactId: portId, kind: 'point', geometry: { kind: 'point', point: { u: 0.5, v: 0.42 } } });
      return { ...a };
    });
    const portEdit = await runStep('edit-local-portrait-point', async () => {
      const r = await service.editImage({ sessionId: SESSION_ID, sourceArtifactId: portId, annotationId: portAnn.annotationId, instruction: '把花瓶里的向日葵换成粉色郁金香，背景和光线保持不变', seed: 20261233 });
      return { summary: pickSummary(r.summary), autoFullEdit: r.autoFullEdit };
    });
    await runStep('verify-portrait-local', async () => {
      assertCheck(portEdit.summary.width === 720 && portEdit.summary.height === 1280 && portEdit.summary.editMode === 'local', 'portrait local keeps 720x1280');
      const img = await saveSample(portEdit.summary.id, '08-klein-local-portrait-point.png');
      const header = parsePngHeader(img.bytes, 'OUTPUT_INVALID');
      assertCheck(header.width === 720 && header.height === 1280, 'portrait png dims');
      return { bytes: img.bytes.length };
    });
  } else {
    result.checks.portrait = 'skipped (PHASE2_PORTRAIT!=1)';
  }

  // ---------- 4c. 可选 Chroma + 模型族切换（free 卸载）----------
  if (process.env.PHASE2_CHROMA === '1') {
    const chroma = await runStep('generate-chroma-switch', async () => {
      const r = await service.generateImage({ sessionId: SESSION_ID, prompt: '一只橘猫坐在洒满阳光的窗台上，水彩插画风格，柔和光影，细节丰富', model: 'chroma', aspect: 'square', seed: 20261234 });
      return { summary: pickSummary(r.summary), attachmentRefMediaType: r.attachmentRef?.mediaType };
    });
    await runStep('verify-chroma', async () => {
      assertCheck(chroma.summary.model === 'chroma' && chroma.summary.action === 'generate', 'chroma root');
      assertCheck(chroma.summary.width === 1024 && chroma.summary.height === 1024, 'chroma 1024x1024');
      assertCheck(chroma.attachmentRefMediaType === 'image/png', 'chroma attachment stays PNG');
      const img = await saveSample(chroma.summary.id, '09-chroma-square.png');
      return { bytes: img.bytes.length };
    });
  } else {
    result.checks.chroma = 'skipped (PHASE2_CHROMA!=1)';
  }

  // ---------- 5. 会话列表 / 版本谱系 ----------
  await runStep('list-session-artifacts', async () => {
    const list = await service.listSessionArtifacts(SESSION_ID, { limit: 100 });
    assertCheck(Array.isArray(list) && list.length >= 6, `session artifacts count (${list.length})`);
    assertCheck(list.every((x) => x.sessionId === SESSION_ID), 'all belong to session');
    result.checks.sessionArtifacts = list.map((x) => ({ id: x.id, v: x.version, rootId: x.rootId, parentId: x.parentId, editMode: x.editMode, action: x.action, model: x.model }));
    const rootDetail = await service.getArtifactDetail(srcId);
    result.checks.rootLineage = rootDetail.lineage.map((x) => ({ v: x.version, id: x.id, parentId: x.parentId, editMode: x.editMode, annotationId: x.annotationId }));
    assertCheck(rootDetail.lineage.length === 5, `root lineage count 5 (got ${rootDetail.lineage.length})`);
    assertCheck(rootDetail.lineage.map((x) => x.version).join(',') === '1,2,3,4,5', 'root lineage versions 1..5 ordered');
    return { count: list.length };
  });

  // ---------- 6. 上传目录清理 + GC ----------
  await runStep('uploads-gc', async () => {
    const info = backend.getCurrent();
    const inputDir = info?.inputDir;
    assertCheck(typeof inputDir === 'string' && inputDir.length > 0, 'inputDir known');
    const gcRoot = join(inputDir, 'image-studio-tmp');
    const before = existsSync(gcRoot) ? await fs.readdir(gcRoot) : [];
    result.checks.uploadResidueBeforeGc = before;
    const probeDir = join(gcRoot, 'phase2-gc-probe');
    await fs.mkdir(probeDir, { recursive: true });
    const oldFile = join(probeDir, 'old.png');
    const freshFile = join(probeDir, 'fresh.png');
    await fs.writeFile(oldFile, Buffer.from('old'));
    await fs.writeFile(freshFile, Buffer.from('fresh'));
    const oldTime = new Date(Date.now() - 25 * 3600 * 1000);
    await fs.utimes(oldFile, oldTime, oldTime);
    const gc1 = await service.gcUploads();
    assertCheck(!existsSync(oldFile), 'old (>24h) upload removed');
    assertCheck(existsSync(freshFile), 'fresh upload kept by current-time GC');
    const gc2 = await backend.gcUploads({ nowMs: Date.now() + 25 * 3600 * 1000, inputDir });
    assertCheck(!existsSync(freshFile), 'fresh upload removed when time advances past 24h');
    const after = existsSync(gcRoot) ? await fs.readdir(gcRoot) : [];
    result.checks.uploadResidueAfterGc = after;
    return { gc1, gc2, before, after };
  });

  return { genSquare, genCheck, fullEdit, localResults, genLandscape, landEdit };
}

let failure = null;
try {
  const summary = await main();
  result.outcomes = {
    rootArtifactId: summary.genSquare.summary.id,
    fullEditId: summary.fullEdit.summary.id,
    localEdits: summary.localResults.map((x) => ({ key: x.key, id: x.summary.id, version: x.summary.version, editMode: x.summary.editMode, cropRect: x.summary.cropRect, featherRadius: x.summary.featherRadius })),
    landscapeArtifactId: summary.genLandscape.summary.id,
    landscapeEditId: summary.landEdit.summary.id,
  };
  result.ok = true;
} catch (error) {
  failure = error;
} finally {
  // 无论成功失败都回收测试后端并核查。
  try {
    if (backend) {
      const current = backend.getCurrent ? backend.getCurrent() : null;
      const ownedPid = current?.owned ? current.pid : null;
      const stopped = await backend.stopOwned();
      result.cleanup = { wasOwned: Boolean(current?.owned), ownedPid, stopped, portAfterMs: 2500 };
      await new Promise((r) => setTimeout(r, 2500));
      result.cleanup.portsAfter = { 8188: await probeHttp(8188), 8189: await probeHttp(8189) };
      if (Number.isInteger(ownedPid)) {
        let alive = true;
        try { process.kill(ownedPid, 0); } catch { alive = false; }
        result.cleanup.pidAliveAfter = alive;
      }
      const pidRecordPath = join(DATA_DIR, 'backend.pid');
      result.cleanup.pidRecordStillExists = existsSync(pidRecordPath);
      logLine(`cleanup: ${JSON.stringify(result.cleanup)}`);
    }
  } catch (cleanupError) {
    result.cleanup = { ...(result.cleanup || {}), error: cleanupError?.message || String(cleanupError) };
    logLine(`cleanup error: ${result.cleanup.error}`);
  }
  result.finishedAt = new Date().toISOString();
  if (failure) {
    result.ok = false;
    result.failure = { message: failure?.message || String(failure), code: failure?.code ?? null, stack: failure?.stack ?? null };
  }
  await persist().catch(() => {});
}

if (failure) {
  console.error(`PHASE2 RETEST FAILED: ${failure?.message || failure}`);
  if (failure?.stack) console.error(failure.stack);
  process.exitCode = 1;
} else {
  console.log('PHASE2 RETEST OK');
  console.log('ARTIFACTS:', JSON.stringify(result.outcomes));
  console.log('CLEANUP:', JSON.stringify(result.cleanup));
  if (result.cleanup && (result.cleanup.portsAfter?.[8188] || result.cleanup.portsAfter?.[8189] || result.cleanup.pidAliveAfter)) {
    console.log('WARNING: owned backend appears still running after stopOwned');
    process.exitCode = 2;
  }
}
