// 模型目录与参数定型：模型族规格、画幅尺寸、从 /object_info 解析真实模型文件名与节点可用性。
import { ImageStudioError, ERROR_CODES } from './errors.js';

export const MODEL_FAMILIES = Object.freeze({
  ZIMAGE: 'zimage',
  CHROMA: 'chroma',
  KLEIN: 'klein',
});

export const MODEL_SPECS = Object.freeze({
  zimage: Object.freeze({
    family: MODEL_FAMILIES.ZIMAGE,
    label: 'Z-Image-Turbo',
    steps: 8,
    cfg: 2.0,
    sampler: 'euler',
    scheduler: 'simple',
    shift: 3.0,
  }),
  chroma: Object.freeze({
    family: MODEL_FAMILIES.CHROMA,
    label: 'Chroma1-HD',
    steps: 26,
    cfg: 3.5,
    sampler: 'euler',
    scheduler: 'beta',
    shift: 1.0,
  }),
  klein: Object.freeze({
    family: MODEL_FAMILIES.KLEIN,
    label: 'FLUX.2 Klein 4B',
    steps: 4,
    cfg: 1.0,
    sampler: 'euler',
    megapixels: 1.0,
    resolutionSteps: 64,
    upscaleMethod: 'nearest-exact',
  }),
});

export const ASPECT_SIZES = Object.freeze({
  square: Object.freeze({ width: 1024, height: 1024 }),
  landscape: Object.freeze({ width: 1280, height: 720 }),
  portrait: Object.freeze({ width: 720, height: 1280 }),
});

export const DEFAULT_ASPECT = 'square';
export const DEFAULT_TEXT_MODEL = MODEL_FAMILIES.ZIMAGE;
export const EDIT_MODEL = MODEL_FAMILIES.KLEIN;
export const DEFAULT_NEGATIVE_PROMPT = 'low quality, blurry, out of focus, deformed, disfigured, bad anatomy, extra limbs, extra fingers, watermark, text, logo, jpeg artifacts, greyscale, flat colors, cartoon, illustration';

// 把生成工具的 model 参数（auto|zimage|chroma）解析为实际文生图模型族。
export function resolveTextModel(model) {
  if (model === undefined || model === null || model === 'auto') return DEFAULT_TEXT_MODEL;
  if (model === MODEL_FAMILIES.ZIMAGE || model === MODEL_FAMILIES.CHROMA) return model;
  throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `不支持的模型：${String(model)}（可选 auto、zimage、chroma）`, { model });
}

export function resolveAspectSize(aspect) {
  const key = aspect === undefined || aspect === null || aspect === '' ? DEFAULT_ASPECT : aspect;
  const size = ASPECT_SIZES[key];
  if (!size) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `不支持的画幅：${String(aspect)}（可选 square、landscape、portrait）`, { aspect });
  }
  return Object.freeze({ aspect: key, width: size.width, height: size.height });
}

export const REQUIRED_NODES = Object.freeze({
  zimage: Object.freeze(['UNETLoader', 'CLIPLoader', 'VAELoader', 'ModelSamplingAuraFlow', 'CLIPTextEncode', 'ConditioningZeroOut', 'EmptySD3LatentImage', 'KSampler', 'VAEDecode']),
  chroma: Object.freeze(['UnetLoaderGGUF', 'CLIPLoader', 'VAELoader', 'T5TokenizerOptions', 'ModelSamplingAuraFlow', 'CLIPTextEncode', 'EmptySD3LatentImage', 'RandomNoise', 'KSamplerSelect', 'CFGGuider', 'BasicScheduler', 'SamplerCustomAdvanced', 'VAEDecode']),
  klein: Object.freeze(['UnetLoaderGGUF', 'CLIPLoader', 'VAELoader', 'LoadImage', 'ImageScaleToTotalPixels', 'GetImageSize', 'CLIPTextEncode', 'VAEEncode', 'VAEDecode', 'ReferenceLatent', 'ConditioningZeroOut', 'CFGGuider', 'RandomNoise', 'KSamplerSelect', 'Flux2Scheduler', 'EmptyFlux2LatentImage', 'SamplerCustomAdvanced']),
});

function requiredList(objectInfo, node, field) {
  const nodeInfo = objectInfo?.[node];
  const input = nodeInfo?.input ?? {};
  const spec = input.required?.[field] ?? input.optional?.[field];
  if (!spec) return [];
  const first = Array.isArray(spec) ? spec[0] : spec;
  return Array.isArray(first) ? first.filter((v) => typeof v === 'string') : [];
}

function pickByRegex(candidates, regex, prefer) {
  const matched = candidates.filter((name) => regex.test(name));
  if (matched.length === 0) return null;
  const preferred = prefer ? matched.filter(prefer) : [];
  const pool = preferred.length > 0 ? preferred : matched;
  return [...pool].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))[0];
}

// 显式配置的模型名称映射优先于任何按文件名猜的正则：只接受 /object_info 里真实存在的候选。
function pickConfiguredModel(candidates, modelMap, family, role) {
  const configured = modelMap?.[family]?.[role];
  if (configured === undefined || configured === null || configured === '') return null;
  if (typeof configured !== 'string') {
    throw new ImageStudioError(ERROR_CODES.CONFIG_INVALID, `modelMap.${family}.${role} 必须是字符串文件名`);
  }
  const wanted = configured.trim();
  if (wanted === '') return null;
  if (!candidates.includes(wanted)) {
    throw new ImageStudioError(
      ERROR_CODES.MODEL_MISSING,
      `已配置的模型未在 /object_info 候选列表中：modelMap.${family}.${role} = "${wanted}"。可选候选：${candidates.join('、') || '（空）'}。请修正模型名称映射。`,
      { family, role, configured: wanted, candidates: [...candidates] },
    );
  }
  return wanted;
}

// 从 /object_info 解析三个模型族真实可用的模型文件名与缺失节点。
export function resolveModelCatalog(objectInfo, modelMap = {}) {
  if (!objectInfo || typeof objectInfo !== 'object') {
    throw new ImageStudioError(ERROR_CODES.COMFY_HTTP_ERROR, 'ComfyUI /object_info 返回为空，无法校验节点与模型');
  }
  const saverUnets = requiredList(objectInfo, 'UNETLoader', 'unet_name');
  const ggufUnets = requiredList(objectInfo, 'UnetLoaderGGUF', 'unet_name');
  const clips = requiredList(objectInfo, 'CLIPLoader', 'clip_name');
  const vaes = requiredList(objectInfo, 'VAELoader', 'vae_name');

  const qwenClipFallback = pickByRegex(clips, /qwen.*3.*4b|qwen/i);
  const aeVaeFallback = pickByRegex(vaes, /^ae\.safetensors$|^ae$/i);
  const zimageUnet = pickConfiguredModel(saverUnets, modelMap, 'zimage', 'unet')
    ?? pickByRegex(saverUnets, /z[_\- ]?image/i, (n) => /fp8/i.test(n) && !/controlnet|union/i.test(n))
    ?? pickByRegex(saverUnets, /z[_\- ]?image/i, (n) => !/controlnet|union/i.test(n));
  const kleinUnet = pickConfiguredModel(ggufUnets, modelMap, 'klein', 'unet')
    ?? pickByRegex(ggufUnets, /klein/i, (n) => /4b/i.test(n));
  const chromaUnet = pickConfiguredModel(ggufUnets, modelMap, 'chroma', 'unet')
    ?? pickByRegex(ggufUnets, /chroma/i);
  const zimageClip = pickConfiguredModel(clips, modelMap, 'zimage', 'clip') ?? qwenClipFallback;
  const chromaClip = pickConfiguredModel(clips, modelMap, 'chroma', 'clip')
    ?? pickByRegex(clips, /t5xxl/i, (n) => /fp8/i.test(n) && /scaled/i.test(n));
  const kleinClip = pickConfiguredModel(clips, modelMap, 'klein', 'clip') ?? qwenClipFallback;
  const zimageVae = pickConfiguredModel(vaes, modelMap, 'zimage', 'vae') ?? aeVaeFallback;
  const chromaVae = pickConfiguredModel(vaes, modelMap, 'chroma', 'vae') ?? aeVaeFallback;
  const kleinVae = pickConfiguredModel(vaes, modelMap, 'klein', 'vae')
    ?? pickByRegex(vaes, /flux2.*vae|flux.*2.*vae/i);

  const missingNodes = {};
  for (const [family, nodes] of Object.entries(REQUIRED_NODES)) {
    missingNodes[family] = nodes.filter((node) => !(node in objectInfo));
  }
  return Object.freeze({
    zimage: Object.freeze({ family: 'zimage', unet: zimageUnet, clip: zimageClip, clipType: 'qwen_image', vae: zimageVae, missingNodes: Object.freeze(missingNodes.zimage) }),
    chroma: Object.freeze({ family: 'chroma', unet: chromaUnet, clip: chromaClip, clipType: 'chroma', vae: chromaVae, missingNodes: Object.freeze(missingNodes.chroma) }),
    klein: Object.freeze({ family: 'klein', unet: kleinUnet, clip: kleinClip, clipType: 'flux2', vae: kleinVae, missingNodes: Object.freeze(missingNodes.klein) }),
  });
}

// 校验某模型族所需的节点、模型文件与输出节点，缺失时抛出可操作错误。
export function assertFamilyReady(catalog, family, { keepOutput = false } = {}) {
  const spec = MODEL_SPECS[family];
  if (!spec) throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `未知模型族：${String(family)}`, { family });
  const model = catalog?.[family];
  if (!model) throw new ImageStudioError(ERROR_CODES.MODEL_MISSING, `模型目录缺少 ${family} 配置`, { family });
  if (model.missingNodes && model.missingNodes.length > 0) {
    const extra = family === 'klein' && !keepOutput ? [] : [];
    throw new ImageStudioError(ERROR_CODES.NODE_MISSING, `ComfyUI 缺少 ${spec.label} 所需节点：${model.missingNodes.join('、')}。请检查自定义节点是否已加载。`, { family, missingNodes: [...model.missingNodes, ...extra] });
  }
  const missingModels = [];
  if (!model.unet) missingModels.push('unet');
  if (!model.clip) missingModels.push('clip');
  if (!model.vae) missingModels.push('vae');
  if (missingModels.length > 0) {
    throw new ImageStudioError(
      ERROR_CODES.MODEL_MISSING,
      `ComfyUI 未找到 ${spec.label} 所需模型文件（${missingModels.join('、')}）。请确认模型已放入对应目录；也可在插件配置 modelMap.${family}.${missingModels.join('|')} 或环境变量 DSH_IMAGE_STUDIO_MODEL_MAP 中指定 /object_info 显示的模型文件名（未配置/未找到模型）。`,
      { family, missing: missingModels },
    );
  }
  return model;
}

export function listAvailableFamilies(catalog) {
  const out = [];
  for (const family of Object.keys(MODEL_SPECS)) {
    try {
      assertFamilyReady(catalog, family);
      out.push(family);
    } catch {
      // 不可用的模型族不列出。
    }
  }
  return Object.freeze(out);
}
