// Host 工作流构造函数与连接校验单元测试：纯函数、零网络、零随机数、零真实时钟。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildZImageWorkflow,
  buildChromaWorkflow,
  buildKleinEditWorkflow,
  validateWorkflowConnections,
  workflowOutputNodeId,
} from '../src/host/workflows.js';
import { MODEL_SPECS, DEFAULT_NEGATIVE_PROMPT } from '../src/host/models.js';
import { ERROR_CODES } from '../src/host/errors.js';

const ZIMAGE_MODEL = Object.freeze({
  family: 'zimage',
  unet: 'z-image-turbo-fp8.safetensors',
  clip: 'qwen_3_4b.safetensors',
  clipType: 'qwen_image',
  vae: 'ae.safetensors',
});

const CHROMA_MODEL = Object.freeze({
  family: 'chroma',
  unet: 'chroma1-hd-Q4_K_M.gguf',
  clip: 't5xxl_fp8_e4m3fn_scaled.safetensors',
  clipType: 'chroma',
  vae: 'ae.safetensors',
});

const KLEIN_MODEL = Object.freeze({
  family: 'klein',
  unet: 'flux2-klein-4b-Q8_0.gguf',
  clip: 'qwen_3_4b.safetensors',
  clipType: 'flux2',
  vae: 'flux2-vae.safetensors',
});

const CATALOG = Object.freeze({
  zimage: ZIMAGE_MODEL,
  chroma: CHROMA_MODEL,
  klein: KLEIN_MODEL,
});

function zParams(extra = {}) {
  return { catalog: CATALOG, prompt: 'a red fox', width: 1024, height: 1024, seed: 42, ...extra };
}

function chromaParams(extra = {}) {
  return { catalog: CATALOG, prompt: 'a misty harbor', width: 1280, height: 720, seed: 7, ...extra };
}

function kleinParams(extra = {}) {
  return {
    catalog: CATALOG,
    inputName: 'input_001.png',
    prompt: 'make the sky purple',
    seed: 123456,
    ...extra,
  };
}

test('buildZImageWorkflow 生成完整的十节点 Z-Image 工作流（默认 PreviewImage 输出）', () => {
  const result = buildZImageWorkflow(zParams());
  // 源码 appendOutput 直接回传传入的节点 ID 字面量（数字 10），而 workflow 对象的键会被 JS 转成字符串 '10'。
  assert.equal(result.outputNodeId, 10);
  assert.deepEqual(result.workflow, {
    1: { class_type: 'UNETLoader', inputs: { unet_name: 'z-image-turbo-fp8.safetensors', weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'qwen_image', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
    4: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3.0, sampling: 'flow' } },
    5: { class_type: 'CLIPTextEncode', inputs: { text: 'a red fox', clip: ['2', 0] } },
    6: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
    7: { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
    8: {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        seed: 42,
        steps: 8,
        cfg: 2.0,
        sampler_name: 'euler',
        scheduler: 'simple',
        positive: ['5', 0],
        negative: ['6', 0],
        latent_image: ['7', 0],
        denoise: 1.0,
      },
    },
    9: { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
    10: { class_type: 'PreviewImage', inputs: { images: ['9', 0] } },
  });
  assert.equal(result.workflow[8].inputs.steps, MODEL_SPECS.zimage.steps);
  assert.equal(result.workflow[8].inputs.cfg, MODEL_SPECS.zimage.cfg);
  assert.equal(result.workflow[8].inputs.sampler_name, MODEL_SPECS.zimage.sampler);
  assert.equal(result.workflow[8].inputs.scheduler, MODEL_SPECS.zimage.scheduler);
  assert.equal(result.workflow[4].inputs.shift, MODEL_SPECS.zimage.shift);
});

test('buildZImageWorkflow 负向提示为空/空白/null 时节点 6 为 ConditioningZeroOut，非空时改为 CLIPTextEncode', () => {
  for (const negativePrompt of [undefined, null, '', '   ', '\n\t']) {
    const { workflow } = buildZImageWorkflow(zParams({ negativePrompt }));
    assert.deepEqual(workflow[6], { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } });
  }
  const { workflow } = buildZImageWorkflow(zParams({ negativePrompt: 'blurry, watermark' }));
  assert.deepEqual(workflow[6], {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'blurry, watermark', clip: ['2', 0] },
  });
});

test('buildZImageWorkflow keepOutput=true 输出 SaveImage，filename_prefix 默认 DSH_Studio 并支持自定义', () => {
  const withDefaultPrefix = buildZImageWorkflow(zParams({ keepOutput: true }));
  assert.equal(withDefaultPrefix.outputNodeId, 10);
  assert.deepEqual(withDefaultPrefix.workflow[10], {
    class_type: 'SaveImage',
    inputs: { images: ['9', 0], filename_prefix: 'DSH_Studio' },
  });
  assert.equal(workflowOutputNodeId(withDefaultPrefix.workflow), '10');

  const withEmptyPrefix = buildZImageWorkflow(zParams({ keepOutput: true, outputPrefix: '' }));
  assert.equal(withEmptyPrefix.workflow[10].inputs.filename_prefix, 'DSH_Studio');

  const withCustomPrefix = buildZImageWorkflow(zParams({ keepOutput: true, outputPrefix: 'My_Project' }));
  assert.deepEqual(withCustomPrefix.workflow[10], {
    class_type: 'SaveImage',
    inputs: { images: ['9', 0], filename_prefix: 'My_Project' },
  });
});

test('buildZImageWorkflow 在模型缺少 clipType 时回退 qwen_image，并接受 1 与 2147483647 边界种子', () => {
  const { clipType, ...modelWithoutClipType } = ZIMAGE_MODEL;
  assert.equal(clipType, 'qwen_image');
  const fallback = buildZImageWorkflow(zParams({ catalog: { zimage: modelWithoutClipType } }));
  assert.equal(fallback.workflow[2].inputs.type, 'qwen_image');
  assert.equal(buildZImageWorkflow(zParams({ seed: 1 })).workflow[8].inputs.seed, 1);
  assert.equal(buildZImageWorkflow(zParams({ seed: 2147483647 })).workflow[8].inputs.seed, 2147483647);
});

test('buildZImageWorkflow 缺少模型字段时抛出 MODEL_MISSING 并指出模型族与字段', () => {
  const base = zParams();
  for (const field of ['unet', 'clip', 'vae']) {
    for (const bad of [undefined, null, '', '   ', 123]) {
      assert.throws(
        () => buildZImageWorkflow({ ...base, catalog: { zimage: { ...ZIMAGE_MODEL, [field]: bad } } }),
        (err) => {
          assert.equal(err.code, 'MODEL_MISSING');
          assert.equal(err.code, ERROR_CODES.MODEL_MISSING);
          assert.deepEqual(err.details, { family: 'zimage', field });
          assert.equal(err.message, `zimage 缺少模型文件配置：${field}`);
          return true;
        },
      );
    }
  }
  assert.throws(
    () => buildZImageWorkflow({ ...base, catalog: undefined }),
    (err) => err.code === 'MODEL_MISSING' && err.details.field === 'unet' && err.details.family === 'zimage',
  );
  assert.throws(
    () => buildZImageWorkflow({ ...base, catalog: {} }),
    (err) => err.code === 'MODEL_MISSING' && err.details.field === 'unet',
  );
});

test('buildZImageWorkflow 对空或空白 prompt 抛出 INVALID_INPUT', () => {
  for (const prompt of [undefined, null, '', '   ', '\n\t', 42, {}, []]) {
    assert.throws(
      () => buildZImageWorkflow(zParams({ prompt })),
      (err) => {
        assert.equal(err.code, 'INVALID_INPUT');
        assert.equal(err.code, ERROR_CODES.INVALID_INPUT);
        assert.equal(err.message, 'prompt 必须是非空字符串');
        return true;
      },
    );
  }
});

test('buildZImageWorkflow 对非字符串 negativePrompt 抛出 INVALID_INPUT', () => {
  for (const negativePrompt of [123, true, {}, []]) {
    assert.throws(
      () => buildZImageWorkflow(zParams({ negativePrompt })),
      (err) => err.code === 'INVALID_INPUT' && err.message === 'negativePrompt 必须是字符串',
    );
  }
});

test('buildZImageWorkflow 对非法尺寸抛出 INVALID_INPUT', () => {
  const invalidSizes = [
    [0, 1024],
    [1024, 0],
    [-1, 1024],
    [1024, -1],
    [1024.5, 1024],
    [1024, 1024.5],
    [8193, 1024],
    [1024, 8193],
    [undefined, 1024],
    [1024, null],
    ['1024', 1024],
    [NaN, 1024],
    [Infinity, 1024],
  ];
  for (const [width, height] of invalidSizes) {
    assert.throws(
      () => buildZImageWorkflow(zParams({ width, height })),
      (err) => {
        assert.equal(err.code, 'INVALID_INPUT');
        assert.equal(err.message, `生成尺寸非法：${String(width)}x${String(height)}`);
        return true;
      },
    );
  }
});

test('buildZImageWorkflow 对非法 seed 抛出 INVALID_SEED（来自 normalizeSeed）', () => {
  for (const seed of [0, -1, 2147483648, 1.5, '42', NaN, Infinity]) {
    assert.throws(
      () => buildZImageWorkflow(zParams({ seed })),
      (err) => {
        assert.equal(err.code, 'INVALID_SEED');
        assert.equal(err.name, 'ArtifactError');
        assert.ok(err.message.includes('seed 必须是 1..2147483647 的整数'));
        return true;
      },
    );
  }
});

test('buildChromaWorkflow 生成完整的十五节点 Chroma 工作流并默认使用 DEFAULT_NEGATIVE_PROMPT', () => {
  const result = buildChromaWorkflow(chromaParams());
  assert.equal(result.outputNodeId, 15);
  assert.deepEqual(result.workflow, {
    1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'chroma1-hd-Q4_K_M.gguf' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: 't5xxl_fp8_e4m3fn_scaled.safetensors', type: 'chroma', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
    4: { class_type: 'T5TokenizerOptions', inputs: { clip: ['2', 0], min_padding: 0, min_length: 0 } },
    5: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 1.0 } },
    6: { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 0], text: 'a misty harbor' } },
    7: { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 0], text: DEFAULT_NEGATIVE_PROMPT } },
    8: { class_type: 'EmptySD3LatentImage', inputs: { width: 1280, height: 720, batch_size: 1 } },
    9: { class_type: 'RandomNoise', inputs: { noise_seed: 7 } },
    10: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    11: { class_type: 'CFGGuider', inputs: { model: ['5', 0], positive: ['6', 0], negative: ['7', 0], cfg: 3.5 } },
    12: { class_type: 'BasicScheduler', inputs: { model: ['5', 0], scheduler: 'beta', steps: 26, denoise: 1.0 } },
    13: {
      class_type: 'SamplerCustomAdvanced',
      inputs: { noise: ['9', 0], guider: ['11', 0], sampler: ['10', 0], sigmas: ['12', 0], latent_image: ['8', 0] },
    },
    14: { class_type: 'VAEDecode', inputs: { samples: ['13', 0], vae: ['3', 0] } },
    15: { class_type: 'PreviewImage', inputs: { images: ['14', 0] } },
  });
  assert.equal(result.workflow[11].inputs.cfg, MODEL_SPECS.chroma.cfg);
  assert.equal(result.workflow[12].inputs.steps, MODEL_SPECS.chroma.steps);
  assert.equal(result.workflow[12].inputs.scheduler, MODEL_SPECS.chroma.scheduler);
  assert.equal(result.workflow[10].inputs.sampler_name, MODEL_SPECS.chroma.sampler);
  assert.equal(result.workflow[5].inputs.shift, MODEL_SPECS.chroma.shift);
});

test('buildChromaWorkflow 非空 negativePrompt 写入节点 7，空白或 null 回退 DEFAULT_NEGATIVE_PROMPT', () => {
  const explicit = buildChromaWorkflow(chromaParams({ negativePrompt: 'ugly, extra limbs' }));
  assert.equal(explicit.workflow[7].inputs.text, 'ugly, extra limbs');
  assert.deepEqual(explicit.workflow[7].inputs.clip, ['4', 0]);
  for (const negativePrompt of [null, '', '   ', '\n']) {
    const { workflow } = buildChromaWorkflow(chromaParams({ negativePrompt }));
    assert.equal(workflow[7].inputs.text, DEFAULT_NEGATIVE_PROMPT);
  }
});

test('buildChromaWorkflow keepOutput=true 输出 SaveImage 且 clipType 缺省回退 chroma', () => {
  const { clipType, ...modelWithoutClipType } = CHROMA_MODEL;
  assert.equal(clipType, 'chroma');
  const custom = buildChromaWorkflow({
    ...chromaParams({ keepOutput: true, outputPrefix: 'Chroma_Out' }),
    catalog: { chroma: modelWithoutClipType },
  });
  assert.equal(custom.outputNodeId, 15);
  assert.equal(custom.workflow[2].inputs.type, 'chroma');
  assert.deepEqual(custom.workflow[15], {
    class_type: 'SaveImage',
    inputs: { images: ['14', 0], filename_prefix: 'Chroma_Out' },
  });
  const defaultPrefix = buildChromaWorkflow(chromaParams({ keepOutput: true }));
  assert.equal(defaultPrefix.workflow[15].inputs.filename_prefix, 'DSH_Studio');
  assert.equal(workflowOutputNodeId(custom.workflow), '15');
});

test('buildChromaWorkflow 对缺失模型、非法 prompt/negativePrompt/尺寸抛出对应错误码', () => {
  const base = chromaParams();
  for (const field of ['unet', 'clip', 'vae']) {
    assert.throws(
      () => buildChromaWorkflow({ ...base, catalog: { chroma: { ...CHROMA_MODEL, [field]: '' } } }),
      (err) => {
        assert.equal(err.code, 'MODEL_MISSING');
        assert.deepEqual(err.details, { family: 'chroma', field });
        return true;
      },
    );
  }
  assert.throws(() => buildChromaWorkflow({ ...base, prompt: '   ' }), (err) => err.code === 'INVALID_INPUT');
  assert.throws(
    () => buildChromaWorkflow({ ...base, negativePrompt: 99 }),
    (err) => err.code === 'INVALID_INPUT' && err.message === 'negativePrompt 必须是字符串',
  );
  assert.throws(
    () => buildChromaWorkflow({ ...base, width: 0 }),
    (err) => err.code === 'INVALID_INPUT' && err.message === '生成尺寸非法：0x720',
  );
  assert.throws(
    () => buildChromaWorkflow({ ...base, height: 8193 }),
    (err) => err.code === 'INVALID_INPUT' && err.message === '生成尺寸非法：1280x8193',
  );
  assert.throws(() => buildChromaWorkflow({ ...base, seed: 0 }), (err) => err.code === 'INVALID_SEED');
});

test('buildKleinEditWorkflow 生成完整的二十节点 Klein 参考编辑工作流（默认 PreviewImage 输出）', () => {
  const result = buildKleinEditWorkflow(kleinParams());
  assert.equal(result.outputNodeId, 20);
  assert.deepEqual(result.workflow, {
    1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'flux2-klein-4b-Q8_0.gguf' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'flux2', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
    4: { class_type: 'LoadImage', inputs: { image: 'input_001.png' } },
    5: {
      class_type: 'ImageScaleToTotalPixels',
      inputs: { image: ['4', 0], upscale_method: 'nearest-exact', megapixels: 1.0, resolution_steps: 64 },
    },
    6: { class_type: 'GetImageSize', inputs: { image: ['5', 0] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: 'make the sky purple', clip: ['2', 0] } },
    8: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } },
    9: { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['3', 0] } },
    10: { class_type: 'ReferenceLatent', inputs: { conditioning: ['11', 0], latent: ['9', 0] } },
    11: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['8', 0] } },
    12: { class_type: 'ReferenceLatent', inputs: { conditioning: ['7', 0], latent: ['9', 0] } },
    13: { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['12', 0], negative: ['10', 0], cfg: 1.0 } },
    14: { class_type: 'RandomNoise', inputs: { noise_seed: 123456 } },
    15: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    16: { class_type: 'Flux2Scheduler', inputs: { steps: 4, width: ['6', 0], height: ['6', 1] } },
    17: { class_type: 'EmptyFlux2LatentImage', inputs: { width: ['6', 0], height: ['6', 1], batch_size: 1 } },
    18: {
      class_type: 'SamplerCustomAdvanced',
      inputs: { noise: ['14', 0], guider: ['13', 0], sampler: ['15', 0], sigmas: ['16', 0], latent_image: ['17', 0] },
    },
    19: { class_type: 'VAEDecode', inputs: { samples: ['18', 0], vae: ['3', 0] } },
    20: { class_type: 'PreviewImage', inputs: { images: ['19', 0] } },
  });
  assert.equal(result.workflow[13].inputs.cfg, MODEL_SPECS.klein.cfg);
  assert.equal(result.workflow[16].inputs.steps, MODEL_SPECS.klein.steps);
  assert.equal(result.workflow[15].inputs.sampler_name, MODEL_SPECS.klein.sampler);
  assert.equal(result.workflow[5].inputs.upscale_method, MODEL_SPECS.klein.upscaleMethod);
});

test('buildKleinEditWorkflow 支持自定义 megapixels/resolutionSteps、keepOutput 与 clipType 回退 flux2', () => {
  const { clipType, ...modelWithoutClipType } = KLEIN_MODEL;
  assert.equal(clipType, 'flux2');
  const custom = buildKleinEditWorkflow({
    ...kleinParams({ megapixels: 0.5, resolutionSteps: 32, keepOutput: true, outputPrefix: 'Klein_Edit' }),
    catalog: { klein: modelWithoutClipType },
  });
  assert.equal(custom.outputNodeId, 20);
  assert.equal(custom.workflow[2].inputs.type, 'flux2');
  assert.deepEqual(custom.workflow[5], {
    class_type: 'ImageScaleToTotalPixels',
    inputs: { image: ['4', 0], upscale_method: 'nearest-exact', megapixels: 0.5, resolution_steps: 32 },
  });
  assert.deepEqual(custom.workflow[20], {
    class_type: 'SaveImage',
    inputs: { images: ['19', 0], filename_prefix: 'Klein_Edit' },
  });
  const defaultPrefix = buildKleinEditWorkflow(kleinParams({ keepOutput: true }));
  assert.equal(defaultPrefix.workflow[20].inputs.filename_prefix, 'DSH_Studio');
  assert.equal(workflowOutputNodeId(custom.workflow), '20');
});

test('buildKleinEditWorkflow 对空 inputName、空 prompt、非法分辨率参数抛出 INVALID_INPUT', () => {
  for (const inputName of [undefined, null, '', '   ', 123]) {
    assert.throws(
      () => buildKleinEditWorkflow(kleinParams({ inputName })),
      (err) => err.code === 'INVALID_INPUT' && err.message === 'inputName 必须是非空字符串',
    );
  }
  for (const prompt of [undefined, null, '', '  \n ', 7]) {
    assert.throws(
      () => buildKleinEditWorkflow(kleinParams({ prompt })),
      (err) => err.code === 'INVALID_INPUT' && err.message === 'instruction 必须是非空字符串',
    );
  }
  for (const megapixels of [0, -0.5, NaN, Infinity, -Infinity, '1', null]) {
    assert.throws(
      () => buildKleinEditWorkflow(kleinParams({ megapixels })),
      (err) => err.code === 'INVALID_INPUT' && err.message === 'Klein 工作分辨率参数非法',
    );
  }
  for (const resolutionSteps of [0, -1, 1.5, NaN, Infinity, '64', null]) {
    assert.throws(
      () => buildKleinEditWorkflow(kleinParams({ resolutionSteps })),
      (err) => err.code === 'INVALID_INPUT' && err.message === 'Klein 工作分辨率参数非法',
    );
  }
});

test('buildKleinEditWorkflow 对缺失模型字段抛出 MODEL_MISSING，对非法 seed 抛出 INVALID_SEED', () => {
  const base = kleinParams();
  for (const field of ['unet', 'clip', 'vae']) {
    for (const bad of [undefined, '', '   ', null]) {
      assert.throws(
        () => buildKleinEditWorkflow({ ...base, catalog: { klein: { ...KLEIN_MODEL, [field]: bad } } }),
        (err) => {
          assert.equal(err.code, 'MODEL_MISSING');
          assert.deepEqual(err.details, { family: 'klein', field });
          assert.equal(err.message, `klein 缺少模型文件配置：${field}`);
          return true;
        },
      );
    }
  }
  assert.throws(() => buildKleinEditWorkflow({ ...base, seed: 0 }), (err) => err.code === 'INVALID_SEED');
  assert.throws(() => buildKleinEditWorkflow({ ...base, seed: 2147483648 }), (err) => err.code === 'INVALID_SEED');
});

test('三种默认生成的工作流均通过 validateWorkflowConnections', () => {
  const z = buildZImageWorkflow(zParams());
  const zSaved = buildZImageWorkflow(zParams({ keepOutput: true }));
  const c = buildChromaWorkflow(chromaParams());
  const k = buildKleinEditWorkflow(kleinParams());
  assert.equal(validateWorkflowConnections(z.workflow), true);
  assert.equal(validateWorkflowConnections(zSaved.workflow), true);
  assert.equal(validateWorkflowConnections(c.workflow), true);
  assert.equal(validateWorkflowConnections(k.workflow), true);
});

test('validateWorkflowConnections 对引用不存在的节点抛出 WORKFLOW_INVALID 并列出问题', () => {
  const workflow = {
    1: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
    2: { class_type: 'PreviewImage', inputs: { images: ['9', 0], extra: ['1', 1] } },
  };
  assert.throws(
    () => validateWorkflowConnections(workflow),
    (err) => {
      assert.equal(err.code, 'WORKFLOW_INVALID');
      assert.equal(err.code, ERROR_CODES.WORKFLOW_INVALID);
      assert.deepEqual(err.details, { problems: ['节点 2.images 引用了不存在的节点 9'] });
      assert.equal(err.message, '工作流连接非法：节点 2.images 引用了不存在的节点 9');
      return true;
    },
  );
});

test('validateWorkflowConnections 对缺 class_type、缺 inputs、inputs 为 null 等节点抛出 WORKFLOW_INVALID', () => {
  const workflow = {
    1: { inputs: { vae_name: 'ae.safetensors' } },
    2: { class_type: 'VAELoader' },
    3: { class_type: 'VAEDecode', inputs: null },
    4: { class_type: 123, inputs: {} },
    5: { class_type: 'PreviewImage', inputs: { images: ['missing', 0] } },
  };
  assert.throws(
    () => validateWorkflowConnections(workflow),
    (err) => {
      assert.equal(err.code, 'WORKFLOW_INVALID');
      assert.deepEqual(err.details.problems, [
        '节点 1 缺少 class_type 或 inputs',
        '节点 2 缺少 class_type 或 inputs',
        '节点 3 缺少 class_type 或 inputs',
        '节点 4 缺少 class_type 或 inputs',
        '节点 5.images 引用了不存在的节点 missing',
      ]);
      assert.equal(
        err.message,
        '工作流连接非法：节点 1 缺少 class_type 或 inputs；节点 2 缺少 class_type 或 inputs；节点 3 缺少 class_type 或 inputs；节点 4 缺少 class_type 或 inputs；节点 5.images 引用了不存在的节点 missing',
      );
      return true;
    },
  );
});

test('validateWorkflowConnections 对非对象工作流抛出 WORKFLOW_INVALID', () => {
  for (const bad of [undefined, null, [], 'workflow', 42, true]) {
    assert.throws(
      () => validateWorkflowConnections(bad),
      (err) => err.code === 'WORKFLOW_INVALID' && err.message === '工作流必须是对象',
    );
  }
});

test('workflowOutputNodeId 恰好一个输出节点时返回其 ID，0 个或 2 个输出均抛 WORKFLOW_INVALID', () => {
  assert.equal(
    workflowOutputNodeId({
      1: { class_type: 'VAELoader', inputs: { vae_name: 'x' } },
      2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
    }),
    '2',
  );
  assert.throws(
    () => workflowOutputNodeId({ 1: { class_type: 'VAELoader', inputs: { vae_name: 'x' } } }),
    (err) => {
      assert.equal(err.code, 'WORKFLOW_INVALID');
      assert.equal(err.message, '工作流必须恰好包含一个输出节点，实际 0 个');
      return true;
    },
  );
  assert.throws(
    () => workflowOutputNodeId({}),
    (err) => err.code === 'WORKFLOW_INVALID' && err.message === '工作流必须恰好包含一个输出节点，实际 0 个',
  );
  assert.throws(
    () =>
      workflowOutputNodeId({
        1: { class_type: 'PreviewImage', inputs: { images: ['2', 0] } },
        2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
      }),
    (err) => {
      assert.equal(err.code, 'WORKFLOW_INVALID');
      assert.equal(err.message, '工作流必须恰好包含一个输出节点，实际 2 个');
      return true;
    },
  );
  assert.throws(
    () =>
      workflowOutputNodeId({
        1: { class_type: 'PreviewImage', inputs: {} },
        2: { class_type: 'PreviewImage', inputs: {} },
        3: { class_type: 'VAEDecode', inputs: {} },
      }),
    (err) => err.code === 'WORKFLOW_INVALID' && err.message.includes('实际 2 个'),
  );
});
