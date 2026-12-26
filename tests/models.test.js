// Host 模型目录与参数定型单元测试：零网络、零子进程、零随机数、零真实时钟。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODEL_FAMILIES,
  MODEL_SPECS,
  ASPECT_SIZES,
  DEFAULT_ASPECT,
  DEFAULT_TEXT_MODEL,
  EDIT_MODEL,
  DEFAULT_NEGATIVE_PROMPT,
  REQUIRED_NODES,
  resolveTextModel,
  resolveAspectSize,
  resolveModelCatalog,
  assertFamilyReady,
  listAvailableFamilies,
} from '../src/host/models.js';
import { ImageStudioError, ERROR_CODES } from '../src/host/errors.js';

const ALL_REQUIRED_NODES = [
  'UNETLoader',
  'UnetLoaderGGUF',
  'CLIPLoader',
  'VAELoader',
  'ModelSamplingAuraFlow',
  'CLIPTextEncode',
  'ConditioningZeroOut',
  'EmptySD3LatentImage',
  'KSampler',
  'VAEDecode',
  'T5TokenizerOptions',
  'RandomNoise',
  'KSamplerSelect',
  'CFGGuider',
  'BasicScheduler',
  'SamplerCustomAdvanced',
  'LoadImage',
  'ImageScaleToTotalPixels',
  'GetImageSize',
  'VAEEncode',
  'ReferenceLatent',
  'Flux2Scheduler',
  'EmptyFlux2LatentImage',
];

// 伪造 ComfyUI /object_info：所有节点齐全，模型候选列表带干扰项。
function createObjectInfo() {
  const objectInfo = {};
  for (const node of ALL_REQUIRED_NODES) objectInfo[node] = { input: {} };
  objectInfo.UNETLoader = {
    input: {
      required: {
        unet_name: [[
          'z-image-turbo-fp8-e4m3fn.safetensors',
          'z-image-turbo-fp8.safetensors',
          'Controlnet-Union-z-image-fp8.safetensors',
          'z-image-turbo-bf16.safetensors',
        ]],
      },
    },
  };
  objectInfo.UnetLoaderGGUF = {
    input: {
      required: {
        unet_name: [[
          'chroma1-hd-Q4_K_M.gguf',
          'flux2-klein-4b-Q8_0.gguf',
          'flux2-klein-9b-Q4_K_M.gguf',
        ]],
      },
    },
  };
  objectInfo.CLIPLoader = {
    input: {
      required: {
        clip_name: [[
          't5xxl_fp8_e4m3fn_scaled.safetensors',
          't5xxl_fp16.safetensors',
          'qwen_2.5_vl_7b.safetensors',
          'qwen_3_4b.safetensors',
        ]],
      },
    },
  };
  objectInfo.VAELoader = {
    input: {
      required: {
        vae_name: [['flux2-vae.safetensors', 'ae.safetensors', 'sdxl-vae.safetensors']],
      },
    },
  };
  return objectInfo;
}

function withoutNodes(objectInfo, nodes) {
  const copy = { ...objectInfo };
  for (const node of nodes) delete copy[node];
  return copy;
}

test('MODEL_FAMILIES 与 MODEL_SPECS 暴露三个模型族的冻结规格与关键采样参数', () => {
  assert.deepEqual(MODEL_FAMILIES, { ZIMAGE: 'zimage', CHROMA: 'chroma', KLEIN: 'klein' });
  assert.ok(Object.isFrozen(MODEL_FAMILIES));
  assert.deepEqual(MODEL_SPECS.zimage, {
    family: 'zimage',
    label: 'Z-Image-Turbo',
    steps: 8,
    cfg: 2.0,
    sampler: 'euler',
    scheduler: 'simple',
    shift: 3.0,
  });
  assert.deepEqual(MODEL_SPECS.chroma, {
    family: 'chroma',
    label: 'Chroma1-HD',
    steps: 26,
    cfg: 3.5,
    sampler: 'euler',
    scheduler: 'beta',
    shift: 1.0,
  });
  assert.deepEqual(MODEL_SPECS.klein, {
    family: 'klein',
    label: 'FLUX.2 Klein 4B',
    steps: 4,
    cfg: 1.0,
    sampler: 'euler',
    megapixels: 1.0,
    resolutionSteps: 64,
    upscaleMethod: 'nearest-exact',
  });
  assert.ok(Object.isFrozen(MODEL_SPECS));
  for (const family of ['zimage', 'chroma', 'klein']) {
    assert.ok(Object.isFrozen(MODEL_SPECS[family]));
  }
});

test('默认模型/画幅常量、ASPECT_SIZES、DEFAULT_NEGATIVE_PROMPT 与 REQUIRED_NODES 取值正确', () => {
  assert.equal(DEFAULT_ASPECT, 'square');
  assert.equal(DEFAULT_TEXT_MODEL, 'zimage');
  assert.equal(EDIT_MODEL, 'klein');
  assert.deepEqual(ASPECT_SIZES, {
    square: { width: 1024, height: 1024 },
    landscape: { width: 1280, height: 720 },
    portrait: { width: 720, height: 1280 },
  });
  assert.ok(Object.isFrozen(ASPECT_SIZES));
  assert.ok(Object.isFrozen(ASPECT_SIZES.square));
  assert.equal(
    DEFAULT_NEGATIVE_PROMPT,
    'low quality, blurry, out of focus, deformed, disfigured, bad anatomy, extra limbs, extra fingers, watermark, text, logo, jpeg artifacts, greyscale, flat colors, cartoon, illustration',
  );
  assert.deepEqual(REQUIRED_NODES.zimage, [
    'UNETLoader',
    'CLIPLoader',
    'VAELoader',
    'ModelSamplingAuraFlow',
    'CLIPTextEncode',
    'ConditioningZeroOut',
    'EmptySD3LatentImage',
    'KSampler',
    'VAEDecode',
  ]);
  assert.deepEqual(REQUIRED_NODES.chroma, [
    'UnetLoaderGGUF',
    'CLIPLoader',
    'VAELoader',
    'T5TokenizerOptions',
    'ModelSamplingAuraFlow',
    'CLIPTextEncode',
    'EmptySD3LatentImage',
    'RandomNoise',
    'KSamplerSelect',
    'CFGGuider',
    'BasicScheduler',
    'SamplerCustomAdvanced',
    'VAEDecode',
  ]);
  assert.deepEqual(REQUIRED_NODES.klein, [
    'UnetLoaderGGUF',
    'CLIPLoader',
    'VAELoader',
    'LoadImage',
    'ImageScaleToTotalPixels',
    'GetImageSize',
    'CLIPTextEncode',
    'VAEEncode',
    'VAEDecode',
    'ReferenceLatent',
    'ConditioningZeroOut',
    'CFGGuider',
    'RandomNoise',
    'KSamplerSelect',
    'Flux2Scheduler',
    'EmptyFlux2LatentImage',
    'SamplerCustomAdvanced',
  ]);
  assert.ok(Object.isFrozen(REQUIRED_NODES));
  assert.ok(Object.isFrozen(REQUIRED_NODES.klein));
});

test('resolveTextModel 把 undefined/null/auto 解析为默认 zimage 并原样返回 zimage/chroma', () => {
  assert.equal(resolveTextModel(undefined), 'zimage');
  assert.equal(resolveTextModel(null), 'zimage');
  assert.equal(resolveTextModel('auto'), 'zimage');
  assert.equal(resolveTextModel('zimage'), 'zimage');
  assert.equal(resolveTextModel('chroma'), 'chroma');
});

test('resolveTextModel 对非法模型（含 klein、大小写、空白）抛出 INVALID_INPUT 并携带 model 详情', () => {
  for (const bad of ['klein', 'AUTO', 'ZIMAGE', 'chroma ', '', 'flux', 123, {}, []]) {
    assert.throws(
      () => resolveTextModel(bad),
      (err) => {
        assert.ok(err instanceof ImageStudioError);
        assert.equal(err.code, ERROR_CODES.INVALID_INPUT);
        assert.equal(err.code, 'INVALID_INPUT');
        assert.deepEqual(err.details, { model: bad });
        assert.ok(err.message.includes('不支持的模型'));
        return true;
      },
    );
  }
});

test('resolveAspectSize 默认、空串与 null 回退 square，并解析 landscape/portrait 尺寸', () => {
  for (const input of [undefined, null, '', 'square']) {
    const size = resolveAspectSize(input);
    assert.deepEqual(size, { aspect: 'square', width: 1024, height: 1024 });
    assert.ok(Object.isFrozen(size));
  }
  assert.deepEqual(resolveAspectSize('landscape'), { aspect: 'landscape', width: 1280, height: 720 });
  assert.deepEqual(resolveAspectSize('portrait'), { aspect: 'portrait', width: 720, height: 1280 });
});

test('resolveAspectSize 对非法画幅抛出 INVALID_INPUT 并携带 aspect 详情', () => {
  for (const bad of ['wide', 'LANDSCAPE', ' square', '16:9', 0, {}, []]) {
    assert.throws(
      () => resolveAspectSize(bad),
      (err) => {
        assert.ok(err instanceof ImageStudioError);
        assert.equal(err.code, ERROR_CODES.INVALID_INPUT);
        assert.deepEqual(err.details, { aspect: bad });
        assert.ok(err.message.includes('不支持的画幅'));
        return true;
      },
    );
  }
});

test('resolveModelCatalog 从伪造 objectInfo 解析三个模型族的 unet/clip/vae/clipType 并排除干扰项', () => {
  const catalog = resolveModelCatalog(createObjectInfo());
  assert.deepEqual(catalog.zimage, {
    family: 'zimage',
    unet: 'z-image-turbo-fp8.safetensors',
    clip: 'qwen_3_4b.safetensors',
    clipType: 'qwen_image',
    vae: 'ae.safetensors',
    missingNodes: [],
  });
  assert.deepEqual(catalog.chroma, {
    family: 'chroma',
    unet: 'chroma1-hd-Q4_K_M.gguf',
    clip: 't5xxl_fp8_e4m3fn_scaled.safetensors',
    clipType: 'chroma',
    vae: 'ae.safetensors',
    missingNodes: [],
  });
  assert.deepEqual(catalog.klein, {
    family: 'klein',
    unet: 'flux2-klein-4b-Q8_0.gguf',
    clip: 'qwen_3_4b.safetensors',
    clipType: 'flux2',
    vae: 'flux2-vae.safetensors',
    missingNodes: [],
  });
  assert.ok(Object.isFrozen(catalog));
  for (const family of ['zimage', 'chroma', 'klein']) {
    assert.ok(Object.isFrozen(catalog[family]));
    assert.ok(Object.isFrozen(catalog[family].missingNodes));
  }
});

test('resolveModelCatalog 按 REQUIRED_NODES 列出每个模型族缺失的节点', () => {
  const objectInfo = withoutNodes(createObjectInfo(), ['T5TokenizerOptions', 'KSamplerSelect', 'Flux2Scheduler']);
  const catalog = resolveModelCatalog(objectInfo);
  assert.deepEqual(catalog.zimage.missingNodes, []);
  assert.deepEqual(catalog.chroma.missingNodes, ['T5TokenizerOptions', 'KSamplerSelect']);
  assert.deepEqual(catalog.klein.missingNodes, ['KSamplerSelect', 'Flux2Scheduler']);
});

test('resolveModelCatalog 在 objectInfo 为空或非对象时抛出 COMFY_HTTP_ERROR', () => {
  for (const bad of [undefined, null, '', 'not-object', 0, 42, false]) {
    assert.throws(
      () => resolveModelCatalog(bad),
      (err) => {
        assert.ok(err instanceof ImageStudioError);
        assert.equal(err.code, ERROR_CODES.COMFY_HTTP_ERROR);
        assert.equal(err.code, 'COMFY_HTTP_ERROR');
        return true;
      },
    );
  }
});

test('resolveModelCatalog 支持 optional 字段并按最短名称回退选择，找不到时返回 null', () => {
  const objectInfo = createObjectInfo();
  objectInfo.UNETLoader = {
    input: { required: { unet_name: [['z-image-turbo-bf16.safetensors', 'Controlnet-Union-z-image.safetensors']] } },
  };
  objectInfo.UnetLoaderGGUF = { input: { required: { unet_name: [['chroma1-hd-Q4_K_M.gguf']] } } };
  objectInfo.CLIPLoader = {
    input: { required: { clip_name: [['qwen_2.5_vl_7b.safetensors', 'qwen_3_8b.safetensors']] } },
  };
  objectInfo.VAELoader = { input: { optional: { vae_name: [['flux2-vae.safetensors', 'sdxl-vae.safetensors']] } } };
  const catalog = resolveModelCatalog(objectInfo);
  assert.equal(catalog.zimage.unet, 'z-image-turbo-bf16.safetensors');
  assert.equal(catalog.chroma.unet, 'chroma1-hd-Q4_K_M.gguf');
  assert.equal(catalog.klein.unet, null);
  assert.equal(catalog.zimage.clip, 'qwen_3_8b.safetensors');
  assert.equal(catalog.chroma.clip, null);
  assert.equal(catalog.klein.clip, 'qwen_3_8b.safetensors');
  assert.equal(catalog.zimage.vae, null);
  assert.equal(catalog.chroma.vae, null);
  assert.equal(catalog.klein.vae, 'flux2-vae.safetensors');
});

test('resolveModelCatalog 在仅有 Controlnet-Union z-image 时仍将其选为主 unet（按源码现状记录，疑似选择缺陷）', () => {
  const objectInfo = createObjectInfo();
  objectInfo.UNETLoader = {
    input: { required: { unet_name: [['Controlnet-Union-z-image-fp8.safetensors']] } },
  };
  const catalog = resolveModelCatalog(objectInfo);
  assert.equal(catalog.zimage.unet, 'Controlnet-Union-z-image-fp8.safetensors');
});

test('assertFamilyReady 在节点与模型齐全时返回对应模型族目录项', () => {
  const catalog = resolveModelCatalog(createObjectInfo());
  for (const family of ['zimage', 'chroma', 'klein']) {
    assert.strictEqual(assertFamilyReady(catalog, family), catalog[family]);
  }
  assert.strictEqual(assertFamilyReady(catalog, 'klein', { keepOutput: true }), catalog.klein);
  const plainModel = { unet: 'u.safetensors', clip: 'c.safetensors', vae: 'v.safetensors' };
  assert.strictEqual(assertFamilyReady({ zimage: plainModel }, 'zimage'), plainModel);
});

test('assertFamilyReady 在缺失节点时抛出 NODE_MISSING 并列出缺失节点', () => {
  const catalog = resolveModelCatalog(withoutNodes(createObjectInfo(), ['T5TokenizerOptions', 'Flux2Scheduler']));
  assert.throws(
    () => assertFamilyReady(catalog, 'chroma'),
    (err) => {
      assert.ok(err instanceof ImageStudioError);
      assert.equal(err.code, ERROR_CODES.NODE_MISSING);
      assert.equal(err.code, 'NODE_MISSING');
      assert.deepEqual(err.details, { family: 'chroma', missingNodes: ['T5TokenizerOptions'] });
      assert.ok(err.message.includes('Chroma1-HD'));
      assert.ok(err.message.includes('T5TokenizerOptions'));
      return true;
    },
  );
  assert.throws(
    () => assertFamilyReady(catalog, 'klein', { keepOutput: true }),
    (err) => {
      assert.equal(err.code, 'NODE_MISSING');
      assert.deepEqual(err.details, { family: 'klein', missingNodes: ['Flux2Scheduler'] });
      return true;
    },
  );
  const bothMissing = { ...catalog.chroma, unet: null, vae: null, missingNodes: ['T5TokenizerOptions'] };
  assert.throws(
    () => assertFamilyReady({ chroma: bothMissing }, 'chroma'),
    (err) => err.code === 'NODE_MISSING' && err.details.missingNodes.length === 1,
  );
});

test('assertFamilyReady 在缺少模型文件或模型族配置时抛出 MODEL_MISSING', () => {
  const catalog = resolveModelCatalog(createObjectInfo());
  const noUnet = { ...catalog, zimage: { ...catalog.zimage, unet: null } };
  assert.throws(
    () => assertFamilyReady(noUnet, 'zimage'),
    (err) => {
      assert.ok(err instanceof ImageStudioError);
      assert.equal(err.code, ERROR_CODES.MODEL_MISSING);
      assert.equal(err.code, 'MODEL_MISSING');
      assert.deepEqual(err.details, { family: 'zimage', missing: ['unet'] });
      assert.ok(err.message.includes('Z-Image-Turbo'));
      return true;
    },
  );
  const missingMultiple = { ...catalog, klein: { ...catalog.klein, unet: null, vae: '' } };
  assert.throws(
    () => assertFamilyReady(missingMultiple, 'klein'),
    (err) => {
      assert.equal(err.code, 'MODEL_MISSING');
      assert.deepEqual(err.details, { family: 'klein', missing: ['unet', 'vae'] });
      assert.ok(err.message.includes('unet') && err.message.includes('vae'));
      return true;
    },
  );
  assert.throws(
    () => assertFamilyReady(undefined, 'chroma'),
    (err) => {
      assert.ok(err instanceof ImageStudioError);
      assert.equal(err.code, 'MODEL_MISSING');
      assert.equal(err.message, '模型目录缺少 chroma 配置');
      assert.deepEqual(err.details, { family: 'chroma' });
      return true;
    },
  );
  assert.throws(() => assertFamilyReady({}, 'klein'), (err) => err.code === 'MODEL_MISSING');
});

test('assertFamilyReady 对未知模型族抛出 INVALID_INPUT', () => {
  const catalog = resolveModelCatalog(createObjectInfo());
  for (const bad of ['sdxl', 'ZIMAGE', '', undefined, null]) {
    assert.throws(
      () => assertFamilyReady(catalog, bad),
      (err) => {
        assert.ok(err instanceof ImageStudioError);
        assert.equal(err.code, ERROR_CODES.INVALID_INPUT);
        assert.deepEqual(err.details, { family: bad });
        assert.equal(err.message, `未知模型族：${String(bad)}`);
        return true;
      },
    );
  }
  assert.throws(() => assertFamilyReady(undefined, 'sdxl'), (err) => err.code === 'INVALID_INPUT');
});

test('listAvailableFamilies 只列出节点与模型都齐全的模型族并保持声明顺序', () => {
  const full = resolveModelCatalog(createObjectInfo());
  const all = listAvailableFamilies(full);
  assert.deepEqual(all, ['zimage', 'chroma', 'klein']);
  assert.ok(Object.isFrozen(all));

  const missingNode = resolveModelCatalog(withoutNodes(createObjectInfo(), ['T5TokenizerOptions']));
  assert.deepEqual(listAvailableFamilies(missingNode), ['zimage', 'klein']);

  const missingModel = {
    ...full,
    zimage: { ...full.zimage, unet: null },
    klein: { ...full.klein, vae: null },
  };
  assert.deepEqual(listAvailableFamilies(missingModel), ['chroma']);

  const missingKleinNode = resolveModelCatalog(withoutNodes(createObjectInfo(), ['LoadImage']));
  assert.deepEqual(listAvailableFamilies(missingKleinNode), ['zimage', 'chroma']);

  assert.deepEqual(listAvailableFamilies(undefined), []);
  assert.deepEqual(listAvailableFamilies({}), []);
  assert.ok(Object.isFrozen(listAvailableFamilies(null)));
});

test('resolveModelCatalog 的 modelMap 可以覆盖三个模型族的 unet/clip/vae 选择', () => {
  const catalog = resolveModelCatalog(createObjectInfo(), {
    zimage: { unet: 'z-image-turbo-bf16.safetensors', clip: 't5xxl_fp16.safetensors' },
    chroma: { unet: 'chroma1-hd-Q4_K_M.gguf', vae: 'sdxl-vae.safetensors' },
    klein: { unet: 'flux2-klein-9b-Q4_K_M.gguf', clip: 'qwen_2.5_vl_7b.safetensors' },
  });
  assert.equal(catalog.zimage.unet, 'z-image-turbo-bf16.safetensors');
  assert.equal(catalog.zimage.clip, 't5xxl_fp16.safetensors');
  assert.equal(catalog.chroma.unet, 'chroma1-hd-Q4_K_M.gguf');
  assert.equal(catalog.chroma.vae, 'sdxl-vae.safetensors');
  assert.equal(catalog.klein.unet, 'flux2-klein-9b-Q4_K_M.gguf');
  assert.equal(catalog.klein.clip, 'qwen_2.5_vl_7b.safetensors');
});

test('resolveModelCatalog 的 modelMap 指向不存在的文件名时报 MODEL_MISSING，类型错报 CONFIG_INVALID', () => {
  assert.throws(
    () => resolveModelCatalog(createObjectInfo(), { zimage: { unet: 'missing.safetensors' } }),
    (err) => err.code === ERROR_CODES.MODEL_MISSING && err.details.family === 'zimage' && err.details.role === 'unet'
      && err.details.configured === 'missing.safetensors' && Array.isArray(err.details.candidates),
  );
  assert.throws(
    () => resolveModelCatalog(createObjectInfo(), { klein: { vae: 42 } }),
    (err) => err.code === ERROR_CODES.CONFIG_INVALID,
  );
  assert.equal(resolveModelCatalog(createObjectInfo()).zimage.unet, 'z-image-turbo-fp8.safetensors');
});
