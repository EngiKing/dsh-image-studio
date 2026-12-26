// 作品与标注持久化：只存 meta.json 与约 256px 的 thumb.webp；全分辨率 PNG 由 DSH 附件服务持有。
import { promises as nodeFs } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ImageStudioError, ERROR_CODES } from './errors.js';
import {
  validateManifest,
  isValidArtifactId,
  assertArtifactId,
  isValidAnnotationId,
  toArtifactSummary,
  sortArtifactsNewestFirst,
  listSessionArtifacts as filterSessionArtifacts,
} from '../shared/manifest.js';

async function atomicWrite(fs, filePath, data) {
  await fs.mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, filePath);
}

function wrapStoreError(error, message) {
  if (error instanceof ImageStudioError) return error;
  return new ImageStudioError(ERROR_CODES.STORE_FAILED, message, undefined, { cause: error });
}

export function createArtifactStore({ dataDir, fs = nodeFs } = {}) {
  if (typeof dataDir !== 'string' || dataDir.trim().length === 0) throw new TypeError('dataDir 必填');
  const artifactsDir = join(dataDir, 'artifacts');
  const annotationsDir = join(dataDir, 'annotations');
  const tmpDir = join(dataDir, 'tmp');

  async function init() {
    await fs.mkdir(artifactsDir, { recursive: true });
    await fs.mkdir(annotationsDir, { recursive: true });
    await fs.mkdir(tmpDir, { recursive: true });
  }

  function artifactDir(id) {
    return join(artifactsDir, id);
  }

  function metaPath(id) {
    return join(artifactDir(id), 'meta.json');
  }

  function thumbPath(id) {
    return join(artifactDir(id), 'thumb.webp');
  }

  function annotationMetaPath(id) {
    return join(annotationsDir, id, 'meta.json');
  }

  async function saveArtifact(manifest) {
    let validated;
    try {
      validated = validateManifest(manifest);
    } catch (error) {
      throw wrapStoreError(error, '作品元数据非法');
    }
    try {
      await atomicWrite(fs, metaPath(validated.id), JSON.stringify(validated, null, 2));
    } catch (error) {
      throw wrapStoreError(error, '保存作品元数据失败');
    }
    return toArtifactSummary(validated);
  }

  async function writeThumb(id, bytes) {
    assertArtifactId(id);
    try {
      await atomicWrite(fs, thumbPath(id), bytes);
      return true;
    } catch (error) {
      throw wrapStoreError(error, '保存缩略图失败');
    }
  }

  async function readThumb(id) {
    if (!isValidArtifactId(id)) return null;
    try {
      return await fs.readFile(thumbPath(id));
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw wrapStoreError(error, '读取缩略图失败');
    }
  }

  async function getArtifact(id) {
    if (!isValidArtifactId(id)) {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `作品 ID 非法：${String(id)}`, { id });
    }
    let text;
    try {
      text = await fs.readFile(metaPath(id), 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new ImageStudioError(ERROR_CODES.ARTIFACT_NOT_FOUND, `作品不存在：${id}`, { id });
      }
      throw wrapStoreError(error, '读取作品元数据失败');
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
      validateManifest(parsed);
    } catch (error) {
      throw new ImageStudioError(ERROR_CODES.STORE_FAILED, `作品元数据损坏：${id}`, { id }, { cause: error });
    }
    return parsed;
  }

  // 扫描作品目录并按创建时间倒序返回；损坏的目录条目被跳过，不影响其他作品。
  async function listArtifacts() {
    let entries;
    try {
      entries = await fs.readdir(artifactsDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw wrapStoreError(error, '扫描作品目录失败');
    }
    const manifests = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidArtifactId(entry.name)) continue;
      try {
        const text = await fs.readFile(metaPath(entry.name), 'utf8');
        const parsed = JSON.parse(text);
        validateManifest(parsed);
        manifests.push(parsed);
      } catch {
        // 跳过损坏或正在写入的条目。
      }
    }
    try {
      return sortArtifactsNewestFirst(manifests);
    } catch {
      return manifests;
    }
  }

  async function getArtifactDetail(id) {
    const artifact = await getArtifact(id);
    const all = await listArtifacts();
    const lineage = all
      .filter((item) => item.rootId === artifact.rootId)
      .sort((a, b) => a.version - b.version)
      .map((item) => toArtifactSummary(item));
    if (!lineage.some((item) => item.id === artifact.id)) {
      lineage.push(toArtifactSummary(artifact));
      lineage.sort((a, b) => a.version - b.version);
    }
    return { artifact: toArtifactSummary(artifact), lineage };
  }

  async function listSessionArtifacts(sessionId, options = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'sessionId 必须是非空字符串');
    }
    let list;
    try {
      list = filterSessionArtifacts(await listArtifacts(), sessionId, options);
    } catch (error) {
      if (error instanceof ImageStudioError) throw error;
      throw wrapStoreError(error, '查询会话作品失败');
    }
    return list.map((item) => toArtifactSummary(item));
  }

  async function saveAnnotation(record) {
    if (!record || typeof record !== 'object' || !isValidAnnotationId(record.id)) {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `标注 ID 非法：${String(record?.id)}`);
    }
    const stored = { ...record };
    try {
      await atomicWrite(fs, annotationMetaPath(stored.id), JSON.stringify(stored, null, 2));
    } catch (error) {
      throw wrapStoreError(error, '保存标注失败');
    }
    return stored;
  }

  async function getAnnotation(id) {
    if (!isValidAnnotationId(id)) {
      throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `标注 ID 非法：${String(id)}`, { id });
    }
    let text;
    try {
      text = await fs.readFile(annotationMetaPath(id), 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new ImageStudioError(ERROR_CODES.ANNOTATION_NOT_FOUND, `标注不存在：${id}`, { id });
      }
      throw wrapStoreError(error, '读取标注失败');
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new ImageStudioError(ERROR_CODES.STORE_FAILED, `标注记录损坏：${id}`, { id }, { cause: error });
    }
  }

  async function createTempPath(name) {
    await fs.mkdir(tmpDir, { recursive: true });
    const safe = String(name).replace(/[^A-Za-z0-9._-]/g, '_');
    return join(tmpDir, `${randomUUID()}-${safe}`);
  }

  async function removeFile(filePath) {
    try {
      await fs.unlink(filePath);
    } catch {
      // 尽力清理。
    }
  }

  return {
    dataDir,
    artifactsDir,
    annotationsDir,
    tmpDir,
    init,
    artifactDir,
    metaPath,
    thumbPath,
    annotationMetaPath,
    saveArtifact,
    writeThumb,
    readThumb,
    getArtifact,
    listArtifacts,
    getArtifactDetail,
    listSessionArtifacts,
    saveAnnotation,
    getAnnotation,
    createTempPath,
    removeFile,
  };
}
