// 客户端纯逻辑：资源地址、工具结果解析、选区描述、发给助手的请求文案与新作品挑选。
// 不依赖 React/DOM，可直接在 Node 单测。
import { isValidArtifactId } from '../shared/manifest.js';
import { normalizedGeometryToPixelSelection } from '../shared/normalize.js';

export const ARTIFACT_RESOURCE_PREFIX = 'dsh-resource://image-studio/artifact/';
export const ARTIFACT_RESOURCE_PATTERN = 'dsh-resource://image-studio/artifact/**';
export const TAB_ID = 'image-studio-artifact';
export const TAB_KIND = 'image-studio-artifact';
export const CLOCK_SKEW_MS = 2000;

export function artifactResourceAddress(artifactId) {
  if (!isValidArtifactId(artifactId)) {
    throw new Error(`非法的作品 ID：${String(artifactId)}`);
  }
  return ARTIFACT_RESOURCE_PREFIX + artifactId;
}

export function parseArtifactResourceAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(ARTIFACT_RESOURCE_PREFIX)) return null;
  let rest = address.slice(ARTIFACT_RESOURCE_PREFIX.length);
  const cut = rest.search(/[?#]/);
  if (cut >= 0) rest = rest.slice(0, cut);
  try {
    rest = decodeURIComponent(rest);
  } catch {
    return null;
  }
  return isValidArtifactId(rest) ? rest : null;
}

// 点击拦截前的同源过滤：相对路径随当前页面源加载；绝对地址（含 //host）必须与页面同源。
export function isSameOriginImageSrc(src, pageOrigin) {
  if (typeof src !== 'string' || src.length === 0) return false;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith('//')) return true;
  try {
    if (typeof pageOrigin !== 'string' || pageOrigin.length === 0) return false;
    const url = new URL(src, pageOrigin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === pageOrigin;
  } catch {
    return false;
  }
}

// 在右侧栏打开（或在已存在时聚焦）本插件作品面板；优先用会话绑定入口，根作用域拿当前主会话兜底。
export function openArtifactPanel(ctx, artifactId, sessionId) {
  if (!isValidArtifactId(artifactId) || !ctx || !ctx.sidebarRight) return false;
  const address = artifactResourceAddress(artifactId);
  const options = { kind: TAB_KIND };
  try {
    let sid = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null;
    if (!sid) {
      try {
        const snap = ctx.uiSession && ctx.uiSession.adapter && ctx.uiSession.adapter.current
          ? ctx.uiSession.adapter.current.getSnapshot()
          : null;
        sid = snap && typeof snap.key === 'string' && snap.key.length > 0 ? snap.key : null;
      } catch {
        sid = null;
      }
    }
    let result;
    if (sid && typeof ctx.sidebarRight.openResourceIn === 'function') {
      result = ctx.sidebarRight.openResourceIn(sid, address, options);
    } else if (typeof ctx.sidebarRight.openResource === 'function') {
      result = ctx.sidebarRight.openResource(address, options);
    } else {
      return false;
    }
    if (result && typeof result.catch === 'function') {
      result.catch((error) => {
        try {
          console.error('[image-studio] 打开图片工坊面板失败', error);
        } catch {
          // 忽略日志失败。
        }
      });
    }
    return true;
  } catch (error) {
    try {
      console.error('[image-studio] 打开图片工坊面板失败', error);
    } catch {
      // 忽略日志失败。
    }
    return false;
  }
}

export function truncateText(text, max = 140) {
  if (typeof text !== 'string') return '';
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1))}…`;
}

export function errorMessage(error) {
  if (error === null || error === undefined) return 'Unknown error';
  if (typeof error === 'string') return error;
  if (typeof error.message === 'string' && error.message.length > 0) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

// tool.call.toolview 的 block（preparing / start / result）参数懒读取：优先 argsRaw，其次 args.get。
export function readToolArgs(block) {
  if (!block || typeof block !== 'object') return {};
  const raw = typeof block.argsRaw === 'string'
    ? block.argsRaw
    : (block.call && typeof block.call.argsRaw === 'string' ? block.call.argsRaw : null);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // 回退到懒读取器。
    }
  }
  const args = block.args;
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    if (typeof args.get === 'function') {
      const out = {};
      for (const key of ['prompt', 'instruction', 'aspect', 'model', 'negativePrompt', 'seed', 'sourceArtifactId', 'annotationId']) {
        try {
          const value = args.get(key);
          if (value !== undefined && value !== null) out[key] = value;
        } catch {
          // 忽略单字段读取失败。
        }
      }
      if (Object.keys(out).length > 0) return out;
    }
    if ('prompt' in args || 'instruction' in args || 'aspect' in args) return args;
  }
  return {};
}

export function readArtifactMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  let candidate = null;
  if (meta.kind === 'image-studio-artifact') candidate = meta;
  else if (meta.presentationMeta && meta.presentationMeta.kind === 'image-studio-artifact') candidate = meta.presentationMeta;
  if (!candidate || typeof candidate.artifactId !== 'string' || !isValidArtifactId(candidate.artifactId)) return null;
  return candidate;
}

export function firstImageAttachment(content) {
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (part && part.type === 'image' && part.attachment && typeof part.attachment === 'object') return part.attachment;
  }
  return null;
}

export function errorSummaryFromBlock(block) {
  if (!block || typeof block !== 'object') return '';
  if (Array.isArray(block.content)) {
    const text = block.content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text.trim())
      .filter((part) => part.length > 0)
      .join('\n');
    if (text) return text;
  }
  if (block.error) return block.error.message || block.error.code || String(block.error);
  return '';
}

export function modelLabelKey(model) {
  if (model === 'chroma') return 'modelChroma';
  if (model === 'klein') return 'modelKlein';
  return 'modelZimage';
}

// 归一化选区 -> 像素空间形状（饼图/框选/多边形），用于导出同尺寸蒙版与标注预览。
export function selectionToPixelShape(selection, width, height) {
  const pixel = normalizedGeometryToPixelSelection(selection, { width, height });
  if (pixel.kind === 'point') {
    return { kind: 'point', point: { x: pixel.point.x, y: pixel.point.y } };
  }
  if (pixel.kind === 'rect') {
    return { kind: 'rect', rect: { x0: pixel.rect.x0, y0: pixel.rect.y0, x1: pixel.rect.x1, y1: pixel.rect.y1 } };
  }
  return { kind: 'polygon', points: pixel.points.map((p) => ({ x: p.x, y: p.y })) };
}

export function selectionErrorText(t, error) {
  const code = error && typeof error === 'object' ? error.code : '';
  if (code === 'SELECTION_TOO_SMALL' || code === 'EMPTY_SELECTION') return t('panelSelectionTooSmall');
  if (code === 'POLYGON_TOO_FEW_POINTS' || code === 'POLYGON_DEGENERATE') return t('panelSelectionTooFew');
  return t('panelSelectionInvalid');
}

// 选区的一句话说明（面板摘要与发给助手的请求共用），含“过大自动整图”提示。
export function describeSelection(t, geometry) {
  if (!geometry || typeof geometry !== 'object') return '';
  let text;
  if (geometry.kind === 'point') {
    text = t('panelSelectionPoint', {
      x: geometry.selection.point.x,
      y: geometry.selection.point.y,
      width: geometry.cropSize.width,
      height: geometry.cropSize.height,
    });
  } else if (geometry.kind === 'rect') {
    const r = geometry.selection.rect;
    text = t('panelSelectionRect', {
      x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1,
      width: r.x1 - r.x0, height: r.y1 - r.y0, feather: geometry.featherRadius,
    });
  } else {
    const b = geometry.bbox;
    text = t('panelSelectionPolygon', {
      count: geometry.selection.points.length,
      x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1,
      width: b.x1 - b.x0, height: b.y1 - b.y0, feather: geometry.featherRadius,
    });
  }
  if (geometry.autoFullEdit) {
    text = `${text}；${t('panelSelectionAutoFull', { percent: Math.round(geometry.bboxAreaRatio * 100) })}`;
  }
  return text;
}

export function buildEditRequest(t, { artifactId, version, annotationId, selectionText, instruction }) {
  if (annotationId) {
    return t('requestEditWithAnnotation', { artifactId, version, annotationId, selection: selectionText, instruction });
  }
  return t('requestEditNoSelection', { artifactId, version, instruction });
}

export function buildRegenerateRequest(t, prompt) {
  const trimmed = typeof prompt === 'string' ? prompt.trim() : '';
  if (trimmed.length === 0) return t('requestRegenerateNoPrompt');
  return t('requestRegenerate', { prompt: trimmed });
}

export function sortSummariesNewestFirst(list) {
  return [...list].sort((a, b) => {
    const ta = typeof a.createdAt === 'string' ? Date.parse(a.createdAt) : NaN;
    const tb = typeof b.createdAt === 'string' ? Date.parse(b.createdAt) : NaN;
    const fa = Number.isFinite(ta);
    const fb = Number.isFinite(tb);
    if (fa && fb) {
      if (tb !== ta) return tb - ta;
    } else if (fa !== fb) {
      // 时间非法/缺失的条目排在有效时间之后，再按版本号与 id 稳定排序。
      return fa ? -1 : 1;
    }
    const va = Number.isFinite(a.version) ? a.version : 0;
    const vb = Number.isFinite(b.version) ? b.version : 0;
    if (vb !== va) return vb - va;
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  });
}

// 从会话新作品列表中挑选“本轮提交后新增”的作品：优先当前作品的子/同谱系新版本，否则取最新新增作品。
export function pickNewArtifact(candidates, { baselineIds, submittedAtMs, currentArtifact } = {}) {
  if (!Array.isArray(candidates)) return null;
  const baseline = baselineIds instanceof Set ? baselineIds : new Set(Array.isArray(baselineIds) ? baselineIds : []);
  const eligible = candidates.filter((item) => {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !isValidArtifactId(item.id)) return false;
    if (baseline.has(item.id)) return false;
    if (Number.isFinite(submittedAtMs) && submittedAtMs > 0) {
      const created = typeof item.createdAt === 'string' ? Date.parse(item.createdAt) : NaN;
      if (Number.isFinite(created) && created < submittedAtMs - CLOCK_SKEW_MS) return false;
    }
    return true;
  });
  if (eligible.length === 0) return null;
  const sorted = sortSummariesNewestFirst(eligible);
  if (currentArtifact && typeof currentArtifact.id === 'string') {
    const related = sorted.find((item) => item.id !== currentArtifact.id && (
      item.parentId === currentArtifact.id
      || item.sourceArtifactId === currentArtifact.id
      || (typeof currentArtifact.rootId === 'string' && item.rootId === currentArtifact.rootId)
    ));
    if (related) return related;
  }
  return sorted[0];
}
