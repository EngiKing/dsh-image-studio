// 图片工坊核心服务：文生图（Z-Image / Chroma）、Klein 整图/局部编辑、标注校验与作品落盘。
// 任务串行执行；全分辨率 PNG 只存 DSH 附件库，插件目录只留 meta.json 与 thumb.webp。
import { randomUUID } from 'node:crypto';
import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { ImageStudioError, ERROR_CODES, abortError, isAbortError, isImageStudioError } from './errors.js';
import { DEFAULT_SERVICE_CONFIG } from './config.js';
import {
  MODEL_FAMILIES,
  EDIT_MODEL,
  resolveTextModel,
  resolveAspectSize,
  resolveModelCatalog,
  assertFamilyReady,
} from './models.js';
import { buildZImageWorkflow, buildChromaWorkflow, buildKleinEditWorkflow } from './workflows.js';
import { runComfyWorkflow } from './runner.js';
import {
  parsePngHeader,
  isPngBytes,
  decodeBase64Strict,
  stripPngMetadata,
  detectImageMediaType,
} from './png.js';
import {
  DEFAULT_PIPELINE,
  buildLocalGeometryFromNormalized,
  resolveEditMode,
  EDIT_MODES,
  EDIT_MODE_REASONS,
} from '../shared/geometry.js';
import { SelectionError, normalizeNormalizedSelection, normalizedGeometryToPixelSelection } from '../shared/normalize.js';
import {
  ArtifactError,
  ARTIFACT_ERROR_CODES,
  isValidArtifactId,
  createArtifactId,
  createAnnotationId,
  createRootArtifact,
  createDerivedArtifact,
  normalizeSeed,
  latestArtifactForSession,
  toArtifactSummary,
} from '../shared/manifest.js';

function nowMsOf(now) {
  const value = typeof now === 'function' ? now() : Date.now();
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError('now() 必须返回有限数值');
  return value;
}

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `${field} 必须是非空字符串`);
  }
  return value;
}

function requireSessionId(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, '无法确定当前会话（sessionId 缺失）');
  }
  return sessionId;
}

function safeSeed(seed, random) {
  try {
    return normalizeSeed(seed, random);
  } catch (error) {
    if (error instanceof ArtifactError) {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, error.message, { field: 'seed' });
    }
    throw error;
  }
}

function mapSelectionError(error) {
  if (error instanceof SelectionError) {
    return new ImageStudioError(ERROR_CODES.SELECTION_INVALID, error.message, { selectionCode: error.code });
  }
  return error;
}

function sanitizeNonce(nonce) {
  return String(nonce).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'run';
}

function shortId(uuid) {
  return String(uuid).replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'img';
}

// 局部贴回交给 Python 的最小选区描述（像素坐标）。
function selectionForPython(selection) {
  if (selection.kind === 'point') return { kind: 'point' };
  if (selection.kind === 'rect') {
    const { x0, y0, x1, y1 } = selection.rect;
    return { kind: 'rect', rect: { x0, y0, x1, y1 } };
  }
  return {
    kind: 'polygon',
    points: selection.points.map((p) => ({ x: p.x, y: p.y })),
  };
}

export function createImageStudioService({
  config = {},
  store,
  backend,
  getAttachments,
  opsFactory,
  ops = null,
  fs = nodeFs,
  now = Date.now,
  generateUuid = randomUUID,
  random = Math.random,
  sleep,
  log = () => {},
} = {}) {
  if (!store || typeof store.getArtifact !== 'function') throw new TypeError('store 必填');
  if (!backend || typeof backend.ensureBackend !== 'function') throw new TypeError('backend 必填');
  const cfg = Object.freeze({ ...DEFAULT_SERVICE_CONFIG, ...(config ?? {}) });
  let initPromise = null;
  let opsInstance = ops;
  let queueTail = Promise.resolve();
  let activeTasks = 0;
  let lastFamily = null;
  let lastBackendBase = null;

  function ensureInit() {
    if (!initPromise) {
      initPromise = Promise.resolve()
        .then(() => (typeof store.init === 'function' ? store.init() : undefined))
        .catch((error) => {
          initPromise = null;
          throw error;
        });
    }
    return initPromise;
  }

  function enqueue(task, signal) {
    if (signal?.aborted) return Promise.reject(abortError());
    const run = queueTail.then(async () => {
      if (signal?.aborted) throw abortError();
      activeTasks += 1;
      try {
        return await task();
      } finally {
        activeTasks -= 1;
      }
    });
    queueTail = run.then(() => undefined, () => undefined);
    if (!signal) return run;
    return new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        rejectPromise(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      run.then(
        (value) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          resolvePromise(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          rejectPromise(error);
        },
      );
    });
  }

  function getAttachmentService() {
    let attachments;
    try {
      attachments = typeof getAttachments === 'function' ? getAttachments() : undefined;
    } catch {
      attachments = undefined;
    }
    if (!attachments || typeof attachments.saveImage !== 'function' || typeof attachments.readImage !== 'function') {
      throw new ImageStudioError(ERROR_CODES.ATTACHMENT_UNAVAILABLE, 'DSH 附件服务不可用，无法保存或读取全分辨率图片');
    }
    return attachments;
  }

  async function saveImageAttachment(pngBytes, name) {
    const attachments = getAttachmentService();
    let ref;
    try {
      // 剥离 PNG 辅助块，避免附件库把带元数据的 PNG 规范化重编码为 JPEG（会让后续读取与编辑失效）。
      const payload = stripPngMetadata(pngBytes);
      ref = await attachments.saveImage({ data: payload, mediaType: 'image/png', name });
    } catch (error) {
      throw new ImageStudioError(ERROR_CODES.ATTACHMENT_FAILED, '保存图片到 DSH 附件库失败', undefined, { cause: error });
    }
    if (!ref || typeof ref !== 'object' || typeof ref.attachmentId !== 'string') {
      throw new ImageStudioError(ERROR_CODES.ATTACHMENT_FAILED, 'DSH 附件服务返回了非法引用');
    }
    return ref;
  }

  async function readImageAttachment(ref, signal) {
    const attachments = getAttachmentService();
    let stored;
    try {
      stored = await attachments.readImage(ref, signal);
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw abortError();
      throw new ImageStudioError(ERROR_CODES.ATTACHMENT_UNAVAILABLE, '读取作品原图失败：附件不存在或已损坏', undefined, { cause: error });
    }
    const data = stored?.data ?? stored?.bytes;
    if (!data) throw new ImageStudioError(ERROR_CODES.ATTACHMENT_UNAVAILABLE, '读取作品原图失败：附件服务未返回图片数据');
    return data;
  }

  async function ensureOps() {
    if (opsInstance) return opsInstance;
    if (typeof opsFactory !== 'function') {
      throw new ImageStudioError(ERROR_CODES.PYTHON_UNAVAILABLE, '未配置图像像素处理器（ComfyUI venv Python）');
    }
    opsInstance = await opsFactory();
    if (!opsInstance) throw new ImageStudioError(ERROR_CODES.PYTHON_UNAVAILABLE, '图像像素处理器不可用');
    return opsInstance;
  }

  async function ensureBackendInfo(signal) {
    const info = await backend.ensureBackend({ signal });
    if (!info || !info.client) {
      throw new ImageStudioError(ERROR_CODES.BACKEND_UNAVAILABLE, '未检测到可用的 ComfyUI 后端');
    }
    if (lastBackendBase !== info.baseUrl) {
      lastBackendBase = info.baseUrl;
      lastFamily = null;
    }
    return info;
  }

  async function loadCatalog(info, signal) {
    const objectInfo = await info.client.objectInfo(signal);
    return resolveModelCatalog(objectInfo, cfg.modelMap);
  }

  // 切换模型族前，仅当队列为空（没有自己或他人的任务）才请求 ComfyUI 释放显存。
  async function switchFamilyIfNeeded(info, family, signal) {
    if (!lastFamily || lastFamily === family) return;
    try {
      const queue = await info.client.getQueue(signal);
      if (queue.running.length === 0 && queue.pending.length === 0) {
        await info.client.free(signal);
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw abortError();
      log(`切换模型族释放显存失败（忽略）：${error?.message || String(error)}`);
    }
  }

  async function cleanupUpload(info, uploaded) {
    if (!uploaded || !info?.inputDir) return;
    try {
      const subfolder = typeof uploaded.subfolder === 'string' ? uploaded.subfolder : '';
      const target = join(info.inputDir, ...subfolder.split('/').filter(Boolean), uploaded.name);
      await fs.unlink(target);
    } catch {
      // 上传临时文件清理属尽力而为。
    }
    try {
      const subfolder = typeof uploaded.subfolder === 'string' ? uploaded.subfolder : '';
      if (subfolder.length > 0) {
        const dir = join(info.inputDir, ...subfolder.split('/').filter(Boolean));
        await fs.rmdir(dir);
      }
    } catch {
      // 目录非空或不存在时忽略。
    }
  }

  async function runGcBestEffort(info) {
    if (typeof backend.gcUploads !== 'function') return;
    try {
      const inputDir = info?.inputDir ?? undefined;
      await backend.gcUploads({ nowMs: nowMsOf(now), inputDir });
    } catch (error) {
      log(`上传目录 GC 失败（忽略）：${error?.message || String(error)}`);
    }
  }

  async function makeThumbBestEffort(id, pngBytes) {
    let inputPath = null;
    let outputPath = null;
    try {
      const opsClient = await ensureOps();
      inputPath = await store.createTempPath('thumb-src.png');
      outputPath = `${inputPath}.webp`;
      await fs.writeFile(inputPath, pngBytes);
      await opsClient.makeThumb({ input: inputPath, output: outputPath, width: cfg.thumbWidth }, {});
      const thumbBytes = await fs.readFile(outputPath);
      await store.writeThumb(id, thumbBytes);
    } catch (error) {
      log(`生成缩略图失败（忽略）：${error?.message || String(error)}`);
    } finally {
      if (inputPath) await store.removeFile(inputPath);
      if (outputPath) await store.removeFile(outputPath);
    }
  }

  async function persistArtifact({ manifest, pngBytes, attachmentRef, extra }) {
    await makeThumbBestEffort(manifest.id, pngBytes);
    const summary = await store.saveArtifact(manifest);
    return {
      manifest,
      summary,
      attachmentRef,
      autoFullEdit: Boolean(extra?.autoFullEdit),
      reason: extra?.reason ?? null,
    };
  }

  async function generateImage(args = {}) {
    const sessionId = requireSessionId(args.sessionId);
    const family = resolveTextModel(args.model);
    const size = resolveAspectSize(args.aspect);
    const prompt = requireNonEmptyString(args.prompt, 'prompt');
    if (args.negativePrompt !== undefined && args.negativePrompt !== null && typeof args.negativePrompt !== 'string') {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'negativePrompt 必须是字符串');
    }
    const seed = safeSeed(args.seed, random);
    const keepOutput = Boolean(cfg.keepComfyOutput);
    const signal = args.signal;

    return enqueue(async () => {
      await ensureInit();
      const info = await ensureBackendInfo(signal);
      const catalog = await loadCatalog(info, signal);
      assertFamilyReady(catalog, family);
      const uuid = generateUuid();
      const outputPrefix = `DSH_Studio_${shortId(uuid)}`;
      const { workflow } = family === MODEL_FAMILIES.ZIMAGE
        ? buildZImageWorkflow({
          catalog,
          prompt,
          negativePrompt: args.negativePrompt,
          width: size.width,
          height: size.height,
          seed,
          keepOutput,
          outputPrefix,
        })
        : buildChromaWorkflow({
          catalog,
          prompt,
          negativePrompt: args.negativePrompt,
          width: size.width,
          height: size.height,
          seed,
          keepOutput,
          outputPrefix,
        });
      await switchFamilyIfNeeded(info, family, signal);
      let result;
      try {
        result = await runComfyWorkflow({
          client: info.client,
          workflow,
          clientId: cfg.clientId,
          signal,
          timeoutMs: cfg.runTimeoutMs,
          pollIntervalMs: cfg.pollIntervalMs,
          ...(typeof sleep === 'function' ? { sleep } : {}),
          now,
        });
      } finally {
        lastFamily = family;
      }
      const header = parsePngHeader(result.bytes, ERROR_CODES.OUTPUT_INVALID);
      const artifactId = createArtifactId(generateUuid());
      const attachmentRef = await saveImageAttachment(result.bytes, `${artifactId}.png`);
      const createdAtMs = nowMsOf(now);
      const manifest = createRootArtifact({
        id: artifactId,
        sessionId,
        model: family,
        prompt,
        width: header.width,
        height: header.height,
        seed,
        attachmentRef,
        taskId: result.promptId,
        createdAt: new Date(createdAtMs).toISOString(),
        durationMs: result.durationMs ?? 0,
      }, { now: createdAtMs });
      return persistArtifact({
        manifest,
        pngBytes: result.bytes,
        attachmentRef,
        extra: { autoFullEdit: false, reason: null },
      });
    }, signal);
  }

  async function createAnnotation(args = {}) {
    const sessionId = requireSessionId(args.sessionId);
    if (typeof args.artifactId !== 'string' || !isValidArtifactId(args.artifactId)) {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'artifactId 非法');
    }
    if (typeof args.kind !== 'string' || !['point', 'rect', 'polygon'].includes(args.kind)) {
      throw new ImageStudioError(ERROR_CODES.SELECTION_INVALID, `不支持的选区类型：${String(args.kind)}`);
    }
    if (!args.geometry || typeof args.geometry !== 'object' || Array.isArray(args.geometry)) {
      throw new ImageStudioError(ERROR_CODES.SELECTION_INVALID, 'geometry 必须是对象');
    }
    if (args.geometry.kind !== undefined && args.geometry.kind !== args.kind) {
      throw new ImageStudioError(ERROR_CODES.SELECTION_INVALID, 'kind 与 geometry.kind 不一致');
    }
    await ensureInit();
    const artifact = await store.getArtifact(args.artifactId);
    if (artifact.sessionId !== sessionId) {
      throw new ImageStudioError(ERROR_CODES.SESSION_MISMATCH, '标注必须属于作品所在会话');
    }
    let normalized;
    let geo;
    try {
      normalized = normalizeNormalizedSelection({ ...args.geometry, kind: args.kind });
      const pixel = normalizedGeometryToPixelSelection(normalized, { width: artifact.width, height: artifact.height });
      geo = buildLocalGeometryFromNormalized(normalized, artifact.width, artifact.height);
      void pixel;
    } catch (error) {
      throw mapSelectionError(error);
    }

    const annotationId = createAnnotationId(generateUuid());
    let maskAttachmentRef = null;
    let annotatedAttachmentRef = null;

    if (args.maskPngBase64 !== undefined && args.maskPngBase64 !== null && args.maskPngBase64 !== '') {
      const maskBytes = decodeBase64Strict(args.maskPngBase64, {
        maxBytes: cfg.maxAnnotationBytes ?? 24 * 1024 * 1024,
        field: 'maskPngBase64',
        code: ERROR_CODES.MASK_INVALID,
      });
      if (!isPngBytes(maskBytes)) throw new ImageStudioError(ERROR_CODES.MASK_INVALID, '蒙版不是合法的 PNG 数据');
      const maskHeader = parsePngHeader(maskBytes, ERROR_CODES.MASK_INVALID);
      if (maskHeader.width !== artifact.width || maskHeader.height !== artifact.height) {
        throw new ImageStudioError(ERROR_CODES.MASK_INVALID, `蒙版尺寸（${maskHeader.width}×${maskHeader.height}）必须与源图（${artifact.width}×${artifact.height}）一致`, {
          width: maskHeader.width,
          height: maskHeader.height,
        });
      }
      const opsClient = await ensureOps();
      const maskPath = await store.createTempPath('mask.png');
      try {
        await fs.writeFile(maskPath, maskBytes);
        const check = await opsClient.validateMask({ path: maskPath, minPixels: cfg.maskMinPixels, minSide: cfg.maskMinSide }, { signal: args.signal });
        if (check?.empty) throw new ImageStudioError(ERROR_CODES.MASK_INVALID, '蒙版为空（没有白色可修改区域）');
        if (check?.tooSmall) throw new ImageStudioError(ERROR_CODES.MASK_INVALID, '蒙版可修改区域过小');
      } finally {
        await store.removeFile(maskPath);
      }
      maskAttachmentRef = await saveImageAttachment(maskBytes, `${annotationId}-mask.png`);
    }

    if (args.annotatedPngBase64 !== undefined && args.annotatedPngBase64 !== null && args.annotatedPngBase64 !== '') {
      const annotatedBytes = decodeBase64Strict(args.annotatedPngBase64, {
        maxBytes: cfg.maxAnnotationBytes ?? 24 * 1024 * 1024,
        field: 'annotatedPngBase64',
        code: ERROR_CODES.ANNOTATED_IMAGE_INVALID,
      });
      if (!isPngBytes(annotatedBytes)) {
        throw new ImageStudioError(ERROR_CODES.ANNOTATED_IMAGE_INVALID, '标注预览图不是合法的 PNG 数据');
      }
      const annotatedHeader = parsePngHeader(annotatedBytes, ERROR_CODES.ANNOTATED_IMAGE_INVALID);
      if (annotatedHeader.width !== artifact.width || annotatedHeader.height !== artifact.height) {
        throw new ImageStudioError(ERROR_CODES.ANNOTATED_IMAGE_INVALID, '标注预览图尺寸必须与源图一致', {
          width: annotatedHeader.width,
          height: annotatedHeader.height,
        });
      }
      annotatedAttachmentRef = await saveImageAttachment(annotatedBytes, `${annotationId}-annotated.png`);
    }

    const createdAtMs = nowMsOf(now);
    const record = {
      id: annotationId,
      sessionId,
      artifactId: artifact.id,
      kind: normalized.kind,
      geometry: normalized,
      bbox: geo.bbox,
      cropRect: geo.cropRect,
      featherRadius: geo.featherRadius,
      autoFullEdit: geo.autoFullEdit,
      maskAttachmentRef,
      annotatedAttachmentRef,
      createdAt: new Date(createdAtMs).toISOString(),
    };
    await store.saveAnnotation(record);
    return Object.freeze({
      annotationId,
      artifactId: artifact.id,
      sessionId,
      kind: normalized.kind,
      bbox: geo.bbox,
      cropRect: geo.cropRect,
      featherRadius: geo.featherRadius,
      autoFullEdit: geo.autoFullEdit,
    });
  }

  async function editImage(args = {}) {
    const sessionId = requireSessionId(args.sessionId);
    const instruction = requireNonEmptyString(args.instruction, 'instruction');
    if (args.sourceArtifactId !== undefined && args.sourceArtifactId !== null && typeof args.sourceArtifactId !== 'string') {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'sourceArtifactId 必须是字符串');
    }
    if (args.annotationId !== undefined && args.annotationId !== null && typeof args.annotationId !== 'string') {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'annotationId 必须是字符串');
    }
    const seed = safeSeed(args.seed, random);
    const keepOutput = Boolean(cfg.keepComfyOutput);
    const signal = args.signal;

    return enqueue(async () => {
      await ensureInit();
      let source;
      if (typeof args.sourceArtifactId === 'string' && args.sourceArtifactId.length > 0) {
        try {
          source = await store.getArtifact(args.sourceArtifactId);
        } catch (error) {
          if (isImageStudioError(error) && error.code === ERROR_CODES.ARTIFACT_NOT_FOUND) throw error;
          if (isImageStudioError(error) && error.code === ERROR_CODES.INVALID_INPUT) {
            throw new ImageStudioError(ERROR_CODES.ARTIFACT_NOT_FOUND, `作品不存在：${args.sourceArtifactId}`);
          }
          throw error;
        }
      } else {
        const all = await store.listArtifacts();
        source = latestArtifactForSession(all, sessionId);
        if (!source) {
          throw new ImageStudioError(ERROR_CODES.ARTIFACT_NOT_FOUND, '当前会话还没有可修改的图片，请先生成一张');
        }
      }
      if (source.sessionId !== sessionId) {
        throw new ImageStudioError(ERROR_CODES.SESSION_MISMATCH, '只能修改当前会话中的作品');
      }

      let annotation = null;
      let geo = null;
      let mode = EDIT_MODES.FULL;
      let autoFullEdit = false;
      let reason = EDIT_MODE_REASONS.REQUESTED_FULL;
      if (typeof args.annotationId === 'string' && args.annotationId.length > 0) {
        try {
          annotation = await store.getAnnotation(args.annotationId);
        } catch (error) {
          if (isImageStudioError(error) && error.code === ERROR_CODES.ANNOTATION_NOT_FOUND) {
            throw new ImageStudioError(ERROR_CODES.ANNOTATION_NOT_FOUND, `标注不存在：${args.annotationId}`);
          }
          if (isImageStudioError(error) && error.code === ERROR_CODES.INVALID_INPUT) {
            throw new ImageStudioError(ERROR_CODES.ANNOTATION_NOT_FOUND, `标注不存在：${args.annotationId}`);
          }
          throw error;
        }
        if (!annotation || annotation.artifactId !== source.id || annotation.sessionId !== sessionId) {
          throw new ImageStudioError(ERROR_CODES.ANNOTATION_MISMATCH, '标注与源作品或会话不匹配');
        }
        try {
          geo = buildLocalGeometryFromNormalized(annotation.geometry, source.width, source.height);
          const resolved = resolveEditMode(geo, EDIT_MODES.LOCAL);
          if (resolved.editMode === EDIT_MODES.FULL) {
            mode = EDIT_MODES.FULL;
            autoFullEdit = true;
            reason = resolved.reason;
          } else {
            mode = EDIT_MODES.LOCAL;
            autoFullEdit = false;
            reason = resolved.reason;
          }
        } catch (error) {
          throw mapSelectionError(error);
        }
      }

      const info = await ensureBackendInfo(signal);
      const catalog = await loadCatalog(info, signal);
      assertFamilyReady(catalog, EDIT_MODEL);
      const family = EDIT_MODEL;
      const srcBytes = await readImageAttachment(source.attachmentRef, signal);
      const srcHeader = parsePngHeader(srcBytes, ERROR_CODES.OUTPUT_INVALID);
      if (srcHeader.width !== source.width || srcHeader.height !== source.height) {
        throw new ImageStudioError(ERROR_CODES.ATTACHMENT_UNAVAILABLE, '源作品附件尺寸与作品记录不一致');
      }

      const nonce = sanitizeNonce(generateUuid());
      const subfolder = `image-studio-tmp/${nonce}`;
      let uploaded = null;
      const tempFiles = [];
      const trackTemp = (filePath) => {
        if (filePath) tempFiles.push(filePath);
        return filePath;
      };

      try {
        let uploadBytes;
        if (mode === EDIT_MODES.LOCAL) {
          const opsClient = await ensureOps();
          const sourcePath = trackTemp(await store.createTempPath('source.png'));
          await fs.writeFile(sourcePath, srcBytes);
          const cropPath = trackTemp(await store.createTempPath('crop.png'));
          await opsClient.cropToPng({ input: sourcePath, output: cropPath, cropRect: geo.cropRect }, { signal });
          uploadBytes = await fs.readFile(cropPath);
          const cropHeader = parsePngHeader(uploadBytes, ERROR_CODES.OUTPUT_INVALID);
          if (cropHeader.width !== geo.cropSize.width || cropHeader.height !== geo.cropSize.height) {
            throw new ImageStudioError(ERROR_CODES.IMAGE_OPS_FAILED, '裁切块尺寸与几何计算不一致', {
              width: cropHeader.width,
              height: cropHeader.height,
            });
          }
        } else {
          uploadBytes = srcBytes;
        }

        uploaded = await info.client.uploadImage({
          data: uploadBytes,
          filename: `${shortId(generateUuid())}.png`,
          subfolder,
          overwrite: true,
          signal,
        });
        const uploadedSub = typeof uploaded.subfolder === 'string' && uploaded.subfolder.length > 0 ? uploaded.subfolder : subfolder;
        const inputName = `${uploadedSub}/${uploaded.name}`;
        const outputPrefix = `DSH_Studio_${shortId(generateUuid())}`;
        const { workflow } = buildKleinEditWorkflow({
          catalog,
          inputName,
          prompt: instruction,
          seed,
          keepOutput,
          outputPrefix,
          megapixels: DEFAULT_PIPELINE.megapixels,
          resolutionSteps: DEFAULT_PIPELINE.resolutionSteps,
        });
        await switchFamilyIfNeeded(info, family, signal);
        let result;
        try {
          result = await runComfyWorkflow({
            client: info.client,
            workflow,
            clientId: cfg.clientId,
            signal,
            timeoutMs: cfg.runTimeoutMs,
            pollIntervalMs: cfg.pollIntervalMs,
            ...(typeof sleep === 'function' ? { sleep } : {}),
            now,
          });
        } finally {
          lastFamily = family;
        }

        let outputBytes;
        let outputWidth;
        let outputHeight;
        let stitchMetrics = null;
        if (mode === EDIT_MODES.LOCAL) {
          const opsClient = await ensureOps();
          const sourcePath = tempFiles.find((p) => p.endsWith('source.png'));
          const genPath = trackTemp(await store.createTempPath('generated.png'));
          await fs.writeFile(genPath, result.bytes);
          const outPath = trackTemp(await store.createTempPath('stitched.png'));
          stitchMetrics = await opsClient.stitchLocal({
            source: sourcePath,
            generated: genPath,
            output: outPath,
            cropRect: geo.cropRect,
            selection: selectionForPython(geo.selection),
            featherRadius: geo.featherRadius,
          }, { signal });
          if (
            !stitchMetrics
            || stitchMetrics.width !== source.width
            || stitchMetrics.height !== source.height
            || stitchMetrics.alphaZeroDiffPixels !== 0
            || stitchMetrics.outsideCropDiffPixels !== 0
          ) {
            throw new ImageStudioError(ERROR_CODES.OUTPUT_INVALID, '局部贴回结果未通过像素对齐校验（选区外必须与源图逐字节一致）', {
              expectedWidth: source.width,
              expectedHeight: source.height,
              actualWidth: Number(stitchMetrics?.width ?? 0),
              actualHeight: Number(stitchMetrics?.height ?? 0),
              alphaZeroDiffPixels: Number(stitchMetrics?.alphaZeroDiffPixels ?? -1),
              outsideCropDiffPixels: Number(stitchMetrics?.outsideCropDiffPixels ?? -1),
            });
          }
          outputBytes = await fs.readFile(outPath);
          const outHeader = parsePngHeader(outputBytes, ERROR_CODES.OUTPUT_INVALID);
          if (outHeader.width !== source.width || outHeader.height !== source.height) {
            throw new ImageStudioError(ERROR_CODES.OUTPUT_INVALID, '局部贴回输出尺寸与源图不一致');
          }
          outputWidth = source.width;
          outputHeight = source.height;
        } else {
          outputBytes = result.bytes;
          const outHeader = parsePngHeader(outputBytes, ERROR_CODES.OUTPUT_INVALID);
          outputWidth = outHeader.width;
          outputHeight = outHeader.height;
        }

        const existing = await store.listArtifacts();
        const artifactId = createArtifactId(generateUuid());
        const attachmentRef = await saveImageAttachment(outputBytes, `${artifactId}.png`);
        const createdAtMs = nowMsOf(now);
        const manifest = createDerivedArtifact(source, {
          id: artifactId,
          sessionId,
          model: family,
          prompt: source.prompt,
          instruction,
          width: outputWidth,
          height: outputHeight,
          seed,
          sourceArtifactId: source.id,
          annotationId: annotation ? annotation.id : null,
          editMode: mode,
          cropRect: mode === EDIT_MODES.LOCAL ? geo.cropRect : null,
          featherRadius: mode === EDIT_MODES.LOCAL ? geo.featherRadius : null,
          attachmentRef,
          taskId: result.promptId,
          createdAt: new Date(createdAtMs).toISOString(),
          durationMs: result.durationMs ?? 0,
        }, existing, { uuid: generateUuid(), now: createdAtMs });
        return persistArtifact({
          manifest,
          pngBytes: outputBytes,
          attachmentRef,
          extra: { autoFullEdit, reason, stitchMetrics },
        });
      } finally {
        for (const filePath of tempFiles) {
          await store.removeFile(filePath);
        }
        if (uploaded) await cleanupUpload(info, uploaded);
        await runGcBestEffort(info);
      }
    }, signal);
  }

  async function gcUploads() {
    const info = backend.getCurrent ? backend.getCurrent() : null;
    const inputDir = info?.inputDir ?? undefined;
    return backend.gcUploads({ nowMs: nowMsOf(now), inputDir });
  }

  async function readArtifactImage(id, { thumb = false, signal } = {}) {
    await ensureInit();
    const artifact = await store.getArtifact(id);
    if (thumb) {
      const thumbBytes = await store.readThumb(id);
      if (thumbBytes) return { bytes: thumbBytes, contentType: 'image/webp', source: 'thumb' };
    }
    const bytes = await readImageAttachment(artifact.attachmentRef, signal);
    return { bytes, contentType: detectImageMediaType(bytes) || 'image/png', source: 'full' };
  }

  async function getArtifactDetail(id) {
    await ensureInit();
    return store.getArtifactDetail(id);
  }

  async function listSessionArtifacts(sessionId, options = {}) {
    await ensureInit();
    return store.listSessionArtifacts(sessionId, options);
  }

  async function listArtifacts() {
    await ensureInit();
    return store.listArtifacts();
  }

  return {
    config: cfg,
    store,
    backend,
    ensureInit,
    generateImage,
    editImage,
    createAnnotation,
    gcUploads,
    readArtifactImage,
    getArtifactDetail,
    listSessionArtifacts,
    listArtifacts,
    isBusy() {
      return activeTasks > 0;
    },
  };
}
