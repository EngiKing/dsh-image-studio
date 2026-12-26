// ComfyUI API 格式工作流构造（Z-Image / Chroma 文生图、FLUX.2 Klein 参考编辑），纯函数无 I/O。
import { ImageStudioError, ERROR_CODES } from './errors.js';
import { normalizeSeed } from '../shared/manifest.js';
import { MODEL_SPECS, DEFAULT_NEGATIVE_PROMPT } from './models.js';
import { DEFAULT_PIPELINE } from '../shared/geometry.js';

function assertPromptText(prompt, field = 'prompt', { allowEmpty = false } = {}) {
  if (typeof prompt !== 'string' || (!allowEmpty && prompt.trim().length === 0)) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `${field} 必须是非空字符串`);
  }
}

function assertDimension(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width > 8192 || height > 8192) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, `生成尺寸非法：${String(width)}x${String(height)}`);
  }
}

function assertModelField(value, name, family) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ImageStudioError(ERROR_CODES.MODEL_MISSING, `${family} 缺少模型文件配置：${name}`, { family, field: name });
  }
}

function appendOutput(workflow, nodeId, classType, imagesRef, keepOutput, outputPrefix) {
  if (keepOutput) {
    workflow[nodeId] = { class_type: 'SaveImage', inputs: { images: imagesRef, filename_prefix: outputPrefix || 'DSH_Studio' } };
  } else {
    workflow[nodeId] = { class_type: 'PreviewImage', inputs: { images: imagesRef } };
  }
  return { workflow, outputNodeId: nodeId };
}

export function buildZImageWorkflow({ catalog, prompt, negativePrompt, width, height, seed, keepOutput = false, outputPrefix } = {}) {
  const family = 'zimage';
  const model = catalog?.[family];
  assertModelField(model?.unet, 'unet', family);
  assertModelField(model?.clip, 'clip', family);
  assertModelField(model?.vae, 'vae', family);
  assertPromptText(prompt);
  if (negativePrompt !== undefined && negativePrompt !== null && typeof negativePrompt !== 'string') {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'negativePrompt 必须是字符串');
  }
  assertDimension(width, height);
  const safeSeed = normalizeSeed(seed);
  const spec = MODEL_SPECS.zimage;
  const workflow = {
    1: { class_type: 'UNETLoader', inputs: { unet_name: model.unet, weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: model.clip, type: model.clipType || 'qwen_image', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: model.vae } },
    4: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: spec.shift, sampling: 'flow' } },
    5: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    7: { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
    8: { class_type: 'KSampler', inputs: { model: ['4', 0], seed: safeSeed, steps: spec.steps, cfg: spec.cfg, sampler_name: spec.sampler, scheduler: spec.scheduler, positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0], denoise: 1.0 } },
    9: { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
  };
  if (typeof negativePrompt === 'string' && negativePrompt.trim().length > 0) {
    workflow[6] = { class_type: 'CLIPTextEncode', inputs: { text: negativePrompt, clip: ['2', 0] } };
  } else {
    workflow[6] = { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } };
  }
  return appendOutput(workflow, 10, 'PreviewImage', ['9', 0], keepOutput, outputPrefix);
}

export function buildChromaWorkflow({ catalog, prompt, negativePrompt, width, height, seed, keepOutput = false, outputPrefix } = {}) {
  const family = 'chroma';
  const model = catalog?.[family];
  assertModelField(model?.unet, 'unet', family);
  assertModelField(model?.clip, 'clip', family);
  assertModelField(model?.vae, 'vae', family);
  assertPromptText(prompt);
  if (negativePrompt !== undefined && negativePrompt !== null && typeof negativePrompt !== 'string') {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'negativePrompt 必须是字符串');
  }
  assertDimension(width, height);
  const safeSeed = normalizeSeed(seed);
  const spec = MODEL_SPECS.chroma;
  const negativeText = typeof negativePrompt === 'string' && negativePrompt.trim().length > 0 ? negativePrompt : DEFAULT_NEGATIVE_PROMPT;
  const workflow = {
    1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: model.unet } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: model.clip, type: model.clipType || 'chroma', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: model.vae } },
    4: { class_type: 'T5TokenizerOptions', inputs: { clip: ['2', 0], min_padding: 0, min_length: 0 } },
    5: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: spec.shift } },
    6: { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 0], text: prompt } },
    7: { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 0], text: negativeText } },
    8: { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
    9: { class_type: 'RandomNoise', inputs: { noise_seed: safeSeed } },
    10: { class_type: 'KSamplerSelect', inputs: { sampler_name: spec.sampler } },
    11: { class_type: 'CFGGuider', inputs: { model: ['5', 0], positive: ['6', 0], negative: ['7', 0], cfg: spec.cfg } },
    12: { class_type: 'BasicScheduler', inputs: { model: ['5', 0], scheduler: spec.scheduler, steps: spec.steps, denoise: 1.0 } },
    13: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['9', 0], guider: ['11', 0], sampler: ['10', 0], sigmas: ['12', 0], latent_image: ['8', 0] } },
    14: { class_type: 'VAEDecode', inputs: { samples: ['13', 0], vae: ['3', 0] } },
  };
  return appendOutput(workflow, 15, 'PreviewImage', ['14', 0], keepOutput, outputPrefix);
}

// FLUX.2 Klein 参考编辑：整图与局部裁切共用同一图结构（局部块在外部裁切，上传后作为整张输入）。
export function buildKleinEditWorkflow({ catalog, inputName, prompt, seed, keepOutput = false, outputPrefix, megapixels = DEFAULT_PIPELINE.megapixels, resolutionSteps = DEFAULT_PIPELINE.resolutionSteps } = {}) {
  const family = 'klein';
  const model = catalog?.[family];
  assertModelField(model?.unet, 'unet', family);
  assertModelField(model?.clip, 'clip', family);
  assertModelField(model?.vae, 'vae', family);
  if (typeof inputName !== 'string' || inputName.trim().length === 0) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'inputName 必须是非空字符串');
  }
  assertPromptText(prompt, 'instruction');
  if (!Number.isFinite(megapixels) || megapixels <= 0 || !Number.isInteger(resolutionSteps) || resolutionSteps < 1) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, 'Klein 工作分辨率参数非法');
  }
  const safeSeed = normalizeSeed(seed);
  const spec = MODEL_SPECS.klein;
  const workflow = {
    1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: model.unet } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: model.clip, type: model.clipType || 'flux2', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: model.vae } },
    4: { class_type: 'LoadImage', inputs: { image: inputName } },
    5: { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['4', 0], upscale_method: spec.upscaleMethod, megapixels, resolution_steps: resolutionSteps } },
    6: { class_type: 'GetImageSize', inputs: { image: ['5', 0] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    8: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } },
    9: { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['3', 0] } },
    10: { class_type: 'ReferenceLatent', inputs: { conditioning: ['11', 0], latent: ['9', 0] } },
    11: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['8', 0] } },
    12: { class_type: 'ReferenceLatent', inputs: { conditioning: ['7', 0], latent: ['9', 0] } },
    13: { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['12', 0], negative: ['10', 0], cfg: spec.cfg } },
    14: { class_type: 'RandomNoise', inputs: { noise_seed: safeSeed } },
    15: { class_type: 'KSamplerSelect', inputs: { sampler_name: spec.sampler } },
    16: { class_type: 'Flux2Scheduler', inputs: { steps: spec.steps, width: ['6', 0], height: ['6', 1] } },
    17: { class_type: 'EmptyFlux2LatentImage', inputs: { width: ['6', 0], height: ['6', 1], batch_size: 1 } },
    18: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['14', 0], guider: ['13', 0], sampler: ['15', 0], sigmas: ['16', 0], latent_image: ['17', 0] } },
    19: { class_type: 'VAEDecode', inputs: { samples: ['18', 0], vae: ['3', 0] } },
  };
  return appendOutput(workflow, 20, 'PreviewImage', ['19', 0], keepOutput, outputPrefix);
}

// 校验工作流内所有 [nodeId, slot] 引用均指向存在的节点，且每个节点具备 class_type 与 inputs。
export function validateWorkflowConnections(workflow) {
  const problems = [];
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
    throw new ImageStudioError(ERROR_CODES.WORKFLOW_INVALID, '工作流必须是对象');
  }
  for (const [nodeId, node] of Object.entries(workflow)) {
    if (!node || typeof node !== 'object' || typeof node.class_type !== 'string' || typeof node.inputs !== 'object' || node.inputs === null) {
      problems.push(`节点 ${nodeId} 缺少 class_type 或 inputs`);
      continue;
    }
    for (const [inputName, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && Number.isInteger(value[1])) {
        if (!(value[0] in workflow)) {
          problems.push(`节点 ${nodeId}.${inputName} 引用了不存在的节点 ${value[0]}`);
        }
      }
    }
  }
  if (problems.length > 0) {
    throw new ImageStudioError(ERROR_CODES.WORKFLOW_INVALID, `工作流连接非法：${problems.join('；')}`, { problems });
  }
  return true;
}

export function workflowOutputNodeId(workflow) {
  const ids = Object.keys(workflow).filter((id) => ['PreviewImage', 'SaveImage'].includes(workflow[id]?.class_type));
  if (ids.length !== 1) {
    throw new ImageStudioError(ERROR_CODES.WORKFLOW_INVALID, `工作流必须恰好包含一个输出节点，实际 ${ids.length} 个`);
  }
  return ids[0];
}
