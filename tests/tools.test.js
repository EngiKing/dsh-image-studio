// Host 工具定义、结果归一化与渲染的单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARTIFACT_OUTPUT_SCHEMA,
  LOCAL_INSTRUCTION_CONSTRAINT,
  buildArtifactToolValue,
  renderArtifactText,
  renderArtifactBlocks,
  artifactPresentationMeta,
  buildGenerateImageTool,
  buildEditImageTool,
  createImageStudioToolDefinitions,
} from '../src/host/tools.js';
import { ImageStudioError, ERROR_CODES } from '../src/host/errors.js';

const BASE_MANIFEST = Object.freeze({
  id: 'art_1',
  rootId: 'art_1',
  parentId: null,
  version: 1,
  action: 'generate',
  model: 'zimage',
  prompt: '一只坐在窗台上的橘猫',
  instruction: null,
  width: 1024,
  height: 1024,
  seed: 123456,
  sourceArtifactId: null,
  annotationId: null,
  editMode: null,
  cropRect: null,
  featherRadius: null,
  createdAt: '2026-01-02T03:04:05.000Z',
  durationMs: 1234.5,
  taskId: 'task_1',
});

const BASE_SUMMARY = Object.freeze({
  imageUrl: '/api/image-studio/artifacts/art_1/image',
  thumbUrl: '/api/image-studio/artifacts/art_1/image?thumb=1',
  metaUrl: '/api/image-studio/artifacts/art_1/meta',
});

const BASE_ATTACHMENT = Object.freeze({
  attachmentId: 'att_abc',
  mediaType: 'image/png',
  bytes: 2048,
  width: 1024,
  height: 1024,
  name: 'art_1.png',
});

const EDIT_SUMMARY = Object.freeze({
  imageUrl: '/api/image-studio/artifacts/art_2/image',
  thumbUrl: '/api/image-studio/artifacts/art_2/image?thumb=1',
  metaUrl: '/api/image-studio/artifacts/art_2/meta',
});

function makeResult({
  manifest = {},
  summary = {},
  attachmentRef = { ...BASE_ATTACHMENT },
  autoFullEdit = undefined,
  reason = undefined,
} = {}) {
  return {
    manifest: { ...BASE_MANIFEST, ...manifest },
    summary: { ...BASE_SUMMARY, ...summary },
    attachmentRef,
    autoFullEdit,
    reason,
  };
}

function makeLocalEditResult() {
  return makeResult({
    manifest: {
      id: 'art_2',
      rootId: 'art_1',
      parentId: 'art_1',
      version: 2,
      action: 'edit',
      model: 'flux-klein',
      prompt: null,
      instruction: '把[局部]的杯子\n改成蓝色',
      sourceArtifactId: 'art_1',
      annotationId: 'ann_9',
      editMode: 'local',
      cropRect: { x0: 10, y0: 20, x1: 310, y1: 220, extra: 'ignored' },
      featherRadius: 8,
    },
    summary: EDIT_SUMMARY,
  });
}

function isTypeError(expectedMessage) {
  return (error) => {
    assert.ok(error instanceof TypeError, '应抛出 TypeError');
    assert.equal(error.message, expectedMessage);
    return true;
  };
}

async function assertInvalidSession(promiseFactory) {
  await assert.rejects(promiseFactory, (error) => {
    assert.ok(error instanceof ImageStudioError);
    assert.equal(error.name, 'ImageStudioError');
    assert.equal(error.code, ERROR_CODES.INVALID_INPUT);
    assert.equal(error.message, '无法确定当前会话（缺少会话 ID），无法调用图片工坊');
    return true;
  });
}

test('ARTIFACT_OUTPUT_SCHEMA 顶层为封闭对象，required 与 properties 键一致且对象冻结', () => {
  assert.equal(ARTIFACT_OUTPUT_SCHEMA.type, 'object');
  assert.equal(ARTIFACT_OUTPUT_SCHEMA.additionalProperties, false);
  const propertyKeys = Object.keys(ARTIFACT_OUTPUT_SCHEMA.properties);
  assert.deepStrictEqual([...ARTIFACT_OUTPUT_SCHEMA.required], propertyKeys);
  assert.deepStrictEqual(propertyKeys, [
    'artifactId',
    'rootId',
    'parentId',
    'version',
    'action',
    'model',
    'prompt',
    'instruction',
    'width',
    'height',
    'seed',
    'sourceArtifactId',
    'annotationId',
    'editMode',
    'cropRect',
    'featherRadius',
    'autoFullEdit',
    'reason',
    'imageUrl',
    'thumbUrl',
    'metaUrl',
    'createdAt',
    'durationMs',
    'taskId',
    'attachment',
    'markdown',
  ]);
  assert.equal(Object.isFrozen(ARTIFACT_OUTPUT_SCHEMA), true);
  assert.equal(Object.isFrozen(ARTIFACT_OUTPUT_SCHEMA.properties), true);
  assert.equal(Object.isFrozen(ARTIFACT_OUTPUT_SCHEMA.required), true);
});

test('ARTIFACT_OUTPUT_SCHEMA 仅使用受控 JSON Schema 子集且 required 均指向已声明属性', () => {
  const ALLOWED_SCHEMA_KEYS = new Set(['type', 'oneOf', 'enum', 'properties', 'required', 'additionalProperties']);
  const ALLOWED_TYPES = new Set(['object', 'string', 'integer', 'number', 'boolean', 'null']);
  let visited = 0;

  function visit(node, path) {
    visited += 1;
    assert.ok(node && typeof node === 'object' && !Array.isArray(node), `${path} 必须是对象 schema`);
    for (const key of Object.keys(node)) {
      assert.ok(ALLOWED_SCHEMA_KEYS.has(key), `${path} 使用了受控子集外的关键字：${key}`);
    }
    if ('type' in node) {
      assert.ok(ALLOWED_TYPES.has(node.type), `${path}.type 非法：${node.type}`);
    }
    if ('enum' in node) {
      assert.ok(Array.isArray(node.enum) && node.enum.length > 0, `${path}.enum 必须是非空数组`);
      for (const value of node.enum) {
        assert.ok(
          value === null || ['string', 'number', 'boolean'].includes(typeof value),
          `${path}.enum 仅允许标量值`,
        );
      }
    }
    if ('required' in node) {
      assert.ok(Array.isArray(node.required), `${path}.required 必须是数组`);
      const props = node.properties || {};
      for (const key of node.required) {
        assert.ok(Object.hasOwn(props, key), `${path}.required 引用了未声明的属性 ${key}`);
      }
    }
    if ('additionalProperties' in node) {
      assert.equal(typeof node.additionalProperties, 'boolean', `${path}.additionalProperties 必须是布尔值`);
    }
    if (node.properties !== undefined) {
      assert.ok(node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties));
      for (const [key, child] of Object.entries(node.properties)) {
        visit(child, `${path}.properties.${key}`);
      }
    }
    if (node.oneOf !== undefined) {
      assert.ok(Array.isArray(node.oneOf) && node.oneOf.length > 0, `${path}.oneOf 必须是非空数组`);
      node.oneOf.forEach((child, index) => visit(child, `${path}.oneOf[${index}]`));
    }
  }

  visit(ARTIFACT_OUTPUT_SCHEMA, 'schema');
  assert.ok(visited > 40, '应完整遍历全部嵌套 schema 节点');
  assert.equal(ARTIFACT_OUTPUT_SCHEMA.additionalProperties, false);
  const cropObjectSchema = ARTIFACT_OUTPUT_SCHEMA.properties.cropRect.oneOf[0];
  assert.equal(cropObjectSchema.additionalProperties, false);
});

test('ARTIFACT_OUTPUT_SCHEMA 各标量字段、可空字段、枚举与 cropRect 结构符合输出约定', () => {
  const props = ARTIFACT_OUTPUT_SCHEMA.properties;
  for (const key of ['artifactId', 'rootId', 'model', 'imageUrl', 'thumbUrl', 'metaUrl', 'createdAt', 'taskId', 'markdown']) {
    assert.deepStrictEqual(props[key], { type: 'string' }, key);
  }
  for (const key of ['version', 'width', 'height', 'seed']) {
    assert.deepStrictEqual(props[key], { type: 'integer' }, key);
  }
  assert.deepStrictEqual(props.durationMs, { type: 'number' });
  assert.deepStrictEqual(props.autoFullEdit, { type: 'boolean' });
  assert.deepStrictEqual(props.action, { type: 'string', enum: ['generate', 'edit'] });
  for (const key of ['parentId', 'prompt', 'instruction', 'sourceArtifactId', 'annotationId', 'reason']) {
    assert.deepStrictEqual(props[key], { oneOf: [{ type: 'string' }, { type: 'null' }] }, key);
  }
  assert.deepStrictEqual(props.featherRadius, { oneOf: [{ type: 'integer' }, { type: 'null' }] });
  assert.deepStrictEqual(props.editMode, {
    oneOf: [{ type: 'string', enum: ['local', 'full'] }, { type: 'null' }],
  });
  assert.deepStrictEqual(props.cropRect, {
    oneOf: [
      {
        type: 'object',
        properties: {
          x0: { type: 'integer' },
          y0: { type: 'integer' },
          x1: { type: 'integer' },
          y1: { type: 'integer' },
        },
        required: ['x0', 'y0', 'x1', 'y1'],
        additionalProperties: false,
      },
      { type: 'null' },
    ],
  });
});

test('ARTIFACT_OUTPUT_SCHEMA 的 attachment 字段声明必需属性并允许附加字段', () => {
  assert.deepStrictEqual(ARTIFACT_OUTPUT_SCHEMA.properties.attachment, {
    type: 'object',
    properties: {
      attachmentId: { type: 'string' },
      mediaType: { type: 'string' },
      bytes: { type: 'integer' },
      width: { type: 'integer' },
      height: { type: 'integer' },
      name: { type: 'string' },
    },
    required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
    additionalProperties: true,
  });
});

test('LOCAL_INSTRUCTION_CONSTRAINT 包含局部自洽、主体材质颜色形状、光影与禁用代词等关键要求', () => {
  assert.equal(typeof LOCAL_INSTRUCTION_CONSTRAINT, 'string');
  const phrases = [
    'annotationId',
    '局部自洽',
    '局部画面中的主体',
    '目标材质/颜色/形状',
    '局部光影方向',
    '禁止使用依赖全图语境的代词或指代',
    '裁切框',
    '局部可见描述',
  ];
  for (const phrase of phrases) {
    assert.ok(LOCAL_INSTRUCTION_CONSTRAINT.includes(phrase), `缺少关键要求：${phrase}`);
  }
});

test('buildArtifactToolValue 用完整 fixture 归一化生成结果的全部输出字段', () => {
  const result = makeResult();
  const value = buildArtifactToolValue(result);
  assert.deepStrictEqual(value, {
    artifactId: 'art_1',
    rootId: 'art_1',
    parentId: null,
    version: 1,
    action: 'generate',
    model: 'zimage',
    prompt: '一只坐在窗台上的橘猫',
    instruction: null,
    width: 1024,
    height: 1024,
    seed: 123456,
    sourceArtifactId: null,
    annotationId: null,
    editMode: null,
    cropRect: null,
    featherRadius: null,
    autoFullEdit: false,
    reason: null,
    imageUrl: '/api/image-studio/artifacts/art_1/image',
    thumbUrl: '/api/image-studio/artifacts/art_1/image?thumb=1',
    metaUrl: '/api/image-studio/artifacts/art_1/meta',
    createdAt: '2026-01-02T03:04:05.000Z',
    durationMs: 1234.5,
    taskId: 'task_1',
    attachment: {
      attachmentId: 'att_abc',
      mediaType: 'image/png',
      bytes: 2048,
      width: 1024,
      height: 1024,
      name: 'art_1.png',
    },
    markdown: '```image-studio-artifact\nart_1\n```',
  });
  assert.notStrictEqual(value.attachment, result.attachmentRef);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(value)), value);
});

test('buildArtifactToolValue 对局部编辑结果只保留 cropRect 四坐标、羽化半径与附加附件字段', () => {
  const result = makeLocalEditResult();
  result.attachmentRef = {
    attachmentId: 'att_def',
    mediaType: 'image/png',
    bytes: 99,
    width: 1024,
    height: 1024,
    name: 'art_2.png',
    custom: 'keep',
  };
  const value = buildArtifactToolValue(result);
  assert.equal(value.artifactId, 'art_2');
  assert.equal(value.rootId, 'art_1');
  assert.equal(value.parentId, 'art_1');
  assert.equal(value.version, 2);
  assert.equal(value.action, 'edit');
  assert.equal(value.model, 'flux-klein');
  assert.equal(value.prompt, null);
  assert.equal(value.instruction, '把[局部]的杯子\n改成蓝色');
  assert.equal(value.sourceArtifactId, 'art_1');
  assert.equal(value.annotationId, 'ann_9');
  assert.equal(value.editMode, 'local');
  assert.deepStrictEqual(value.cropRect, { x0: 10, y0: 20, x1: 310, y1: 220 });
  assert.deepStrictEqual(Object.keys(value.cropRect), ['x0', 'y0', 'x1', 'y1']);
  assert.equal(value.featherRadius, 8);
  assert.equal(value.autoFullEdit, false);
  assert.equal(value.reason, null);
  assert.equal(value.imageUrl, EDIT_SUMMARY.imageUrl);
  assert.equal(value.thumbUrl, EDIT_SUMMARY.thumbUrl);
  assert.equal(value.metaUrl, EDIT_SUMMARY.metaUrl);
  assert.equal(value.createdAt, BASE_MANIFEST.createdAt);
  assert.equal(value.durationMs, 1234.5);
  assert.equal(value.taskId, 'task_1');
  assert.deepStrictEqual(value.attachment, {
    attachmentId: 'att_def',
    mediaType: 'image/png',
    bytes: 99,
    width: 1024,
    height: 1024,
    name: 'art_2.png',
    custom: 'keep',
  });
  assert.notStrictEqual(value.attachment, result.attachmentRef);
  assert.equal(value.markdown, '```image-studio-artifact\nart_2\n```');
});

test('buildArtifactToolValue 把 autoFullEdit 归一化为布尔值并保留 reason 字符串', () => {
  const result = makeResult({
    manifest: {
      action: 'edit',
      editMode: 'full',
      instruction: '整体重绘',
      prompt: null,
      cropRect: null,
      featherRadius: null,
    },
    autoFullEdit: true,
    reason: 'annotation_bbox_exceeds_60_percent',
  });
  const value = buildArtifactToolValue(result);
  assert.equal(value.autoFullEdit, true);
  assert.equal(value.reason, 'annotation_bbox_exceeds_60_percent');
  assert.equal(value.cropRect, null);
  assert.equal(value.editMode, 'full');
  assert.equal(value.featherRadius, null);

  const falsyValue = buildArtifactToolValue(makeResult({ autoFullEdit: 0, reason: '' }));
  assert.equal(falsyValue.autoFullEdit, false);
  assert.equal(falsyValue.reason, '');
});

test('buildArtifactToolValue 的 markdown 是 image-studio-artifact 围栏块，正文只有作品 ID，不受提示词内容影响', () => {
  const prompts = ['[标题]\r\n第一行\n第二行 [尾]', '甲'.repeat(65), '[' + '乙'.repeat(65) + ']', '   ', ''];
  for (const prompt of prompts) {
    const value = buildArtifactToolValue(makeResult({ manifest: { prompt } }));
    assert.equal(value.markdown, '```image-studio-artifact\nart_1\n```', JSON.stringify(prompt));
  }
});

test('buildArtifactToolValue 的编辑结果 markdown 同样是围栏块，不受 instruction 文本影响', () => {
  const manifests = [
    { action: 'edit', prompt: '原始提示词', instruction: '把[杯子]\n改成蓝色' },
    { action: 'edit', prompt: '保留原提示词', instruction: '' },
    { action: 'edit', prompt: '', instruction: '' },
  ];
  for (const manifest of manifests) {
    const value = buildArtifactToolValue(makeResult({ manifest }));
    assert.equal(value.markdown, '```image-studio-artifact\nart_1\n```');
  }
});

test('buildArtifactToolValue 缺少 manifest 或 summary 时抛 INVALID_INPUT', () => {
  const full = makeResult();
  const cases = [
    null,
    undefined,
    {},
    { ...full, manifest: undefined },
    { ...full, manifest: null },
    { ...full, summary: undefined },
    { ...full, summary: null },
  ];
  for (const result of cases) {
    assert.throws(() => buildArtifactToolValue(result), (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.name, 'ImageStudioError');
      assert.equal(error.code, ERROR_CODES.INVALID_INPUT);
      assert.equal(error.message, '作品结果缺少 manifest 或 summary');
      return true;
    });
  }
});

test('buildArtifactToolValue 缺少 attachmentRef 或 attachmentId 非字符串时抛 ATTACHMENT_FAILED', () => {
  const missingUndefined = makeResult();
  missingUndefined.attachmentRef = undefined;
  const cases = [
    missingUndefined,
    makeResult({ attachmentRef: null }),
    makeResult({ attachmentRef: {} }),
    makeResult({ attachmentRef: { attachmentId: 123 } }),
    makeResult({ attachmentRef: { attachmentId: null } }),
    makeResult({ attachmentRef: 'att_1' }),
  ];
  for (const result of cases) {
    assert.throws(() => buildArtifactToolValue(result), (error) => {
      assert.ok(error instanceof ImageStudioError);
      assert.equal(error.name, 'ImageStudioError');
      assert.equal(error.code, ERROR_CODES.ATTACHMENT_FAILED);
      assert.equal(error.message, '作品结果缺少图片附件引用');
      return true;
    });
  }
});

test('renderArtifactText 为生成结果输出标题、版本模型尺寸种子、预览 URL 与要求原样包含的围栏块', () => {
  const value = buildArtifactToolValue(makeResult());
  const text = renderArtifactText(value);
  assert.equal(text.split('\n')[0], '已生成新图片：作品 art_1（v1，模型 zimage，1024×1024，种子 123456）。');
  assert.ok(text.includes('预览图片 URL：/api/image-studio/artifacts/art_1/image'));
  assert.ok(
    text.includes(
      `请在最终答复中原样包含返回 markdown 字段里的 image-studio-artifact 围栏块（不要改写成普通 Markdown 图片语法），让图片直接显示在对话里：\n${value.markdown}`,
    ),
  );
  assert.ok(text.includes('```image-studio-artifact\nart_1\n```'));
  assert.ok(text.includes('并告知用户：点击对话中的图片可在右侧面板预览、圈选或框选修改。'));
  assert.equal(text.includes('局部编辑：'), false);
  assert.equal(text.includes('60%'), false);
});

test('renderArtifactText 为局部编辑输出裁切框、羽化半径与选区外像素不变说明', () => {
  const value = buildArtifactToolValue(makeLocalEditResult());
  const text = renderArtifactText(value);
  assert.ok(
    text.startsWith('已完成图片修改并生成新版本：作品 art_2（v2，模型 flux-klein，1024×1024，种子 123456）。'),
  );
  assert.ok(text.includes('局部编辑：裁切框 (10, 20)–(310, 220)，羽化半径 8px；选区外像素保持原图不变。'));
  assert.equal(text.includes('60%'), false);
  assert.ok(text.includes('预览图片 URL：/api/image-studio/artifacts/art_2/image'));
  assert.ok(
    text.includes(
      `请在最终答复中原样包含返回 markdown 字段里的 image-studio-artifact 围栏块（不要改写成普通 Markdown 图片语法），让图片直接显示在对话里：\n${value.markdown}`,
    ),
  );
  assert.ok(text.includes(value.markdown));
});

test('renderArtifactText 在自动降级为整图编辑时包含 60% 提示且不输出局部裁切行', () => {
  const value = buildArtifactToolValue(
    makeResult({
      manifest: {
        id: 'art_3',
        rootId: 'art_1',
        parentId: 'art_1',
        version: 3,
        action: 'edit',
        model: 'flux-klein',
        prompt: null,
        instruction: '把整张图改成水彩风格',
        sourceArtifactId: 'art_1',
        annotationId: 'ann_10',
        editMode: 'full',
        cropRect: null,
        featherRadius: null,
      },
      summary: {
        imageUrl: '/api/image-studio/artifacts/art_3/image',
        thumbUrl: '/api/image-studio/artifacts/art_3/image?thumb=1',
        metaUrl: '/api/image-studio/artifacts/art_3/meta',
      },
      autoFullEdit: true,
      reason: 'annotation_bbox_exceeds_60_percent',
    }),
  );
  const text = renderArtifactText(value);
  assert.ok(
    text.startsWith('已完成图片修改并生成新版本：作品 art_3（v3，模型 flux-klein，1024×1024，种子 123456）。'),
  );
  assert.ok(text.includes('标注区域包围盒超过整图面积的 60%，已自动降级为整图编辑。'));
  assert.equal(text.includes('局部编辑：'), false);
  assert.ok(text.includes('预览图片 URL：/api/image-studio/artifacts/art_3/image'));
  assert.ok(text.includes(value.markdown));
});

test('renderArtifactBlocks 返回图片块与文本块，文本内容与 renderArtifactText 一致', () => {
  const value = buildArtifactToolValue(makeResult());
  const blocks = renderArtifactBlocks({}, value);
  assert.ok(Array.isArray(blocks));
  assert.equal(blocks.length, 2);
  assert.deepStrictEqual(Object.keys(blocks[0]), ['type', 'attachment']);
  assert.equal(blocks[0].type, 'image');
  assert.strictEqual(blocks[0].attachment, value.attachment);
  assert.deepStrictEqual(blocks[0], { type: 'image', attachment: value.attachment });
  assert.deepStrictEqual(Object.keys(blocks[1]), ['type', 'text']);
  assert.deepStrictEqual(blocks[1], { type: 'text', text: renderArtifactText(value) });
});

test('renderArtifactBlocks 在附件引用缺失或 attachmentId 非字符串时只返回文本块', () => {
  const value = buildArtifactToolValue(makeResult());
  const expectedText = renderArtifactText(value);
  for (const attachment of [null, {}, { attachmentId: 123 }]) {
    const blocks = renderArtifactBlocks({}, { ...value, attachment });
    assert.equal(blocks.length, 1);
    assert.deepStrictEqual(blocks, [{ type: 'text', text: expectedText }]);
  }
});

test('artifactPresentationMeta 返回 image-studio-artifact 类型的完整展示元数据', () => {
  const value = buildArtifactToolValue(makeResult());
  const meta = artifactPresentationMeta({}, value);
  assert.deepStrictEqual(meta, {
    kind: 'image-studio-artifact',
    artifactId: 'art_1',
    rootId: 'art_1',
    version: 1,
    action: 'generate',
    model: 'zimage',
    prompt: '一只坐在窗台上的橘猫',
    summary: '一只坐在窗台上的橘猫',
    imageUrl: '/api/image-studio/artifacts/art_1/image',
    thumbUrl: '/api/image-studio/artifacts/art_1/image?thumb=1',
    width: 1024,
    height: 1024,
    seed: 123456,
    editMode: null,
    autoFullEdit: false,
    cropRect: null,
    featherRadius: null,
    attachmentId: 'att_abc',
  });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(meta)), meta);
});

test('artifactPresentationMeta 优先使用 instruction 作为摘要并截断到 160 字符，缺省 value 字段用 null', () => {
  const value = buildArtifactToolValue(
    makeResult({
      manifest: {
        action: 'edit',
        prompt: '原始提示词',
        instruction: '指'.repeat(200),
        editMode: 'local',
        cropRect: { x0: 1, y0: 2, x1: 3, y1: 4 },
        featherRadius: 5,
      },
    }),
  );
  const meta = artifactPresentationMeta({}, value);
  assert.equal(meta.kind, 'image-studio-artifact');
  assert.equal(meta.summary, '指'.repeat(160));
  assert.equal(meta.prompt, '原始提示词');
  assert.equal(meta.editMode, 'local');
  assert.deepStrictEqual(meta.cropRect, { x0: 1, y0: 2, x1: 3, y1: 4 });
  assert.equal(meta.featherRadius, 5);
  assert.equal(meta.attachmentId, 'att_abc');

  assert.deepStrictEqual(artifactPresentationMeta({}, undefined), {
    kind: 'image-studio-artifact',
    artifactId: null,
    rootId: null,
    version: null,
    action: null,
    model: null,
    prompt: null,
    summary: '',
    imageUrl: null,
    thumbUrl: null,
    width: null,
    height: null,
    seed: null,
    editMode: null,
    autoFullEdit: false,
    cropRect: null,
    featherRadius: null,
    attachmentId: null,
  });
});

test('buildGenerateImageTool 对缺少 generateImage 函数的 service 抛 TypeError', () => {
  const badServices = [undefined, null, {}, { generateImage: null }, { generateImage: 'fn' }, { editImage() {} }];
  for (const bad of badServices) {
    assert.throws(() => buildGenerateImageTool(bad), isTypeError('service 必填'));
  }
});

test('buildGenerateImageTool 返回符合约定的名称、说明、参数、输出 schema、渲染与展示元数据', () => {
  const tool = buildGenerateImageTool({ async generateImage() { return makeResult(); } });
  assert.equal(tool.name, 'generate_image');
  assert.equal(typeof tool.description, 'string');
  assert.ok(tool.description.includes('用本机 ComfyUI 模型根据文字提示生成一张新图片（文生图）'));
  assert.ok(tool.description.includes('默认使用 Z-Image-Turbo（快速），可选 chroma（Chroma1-HD，更高质量）'));
  assert.ok(tool.description.includes('原样包含返回 markdown 字段里的 image-studio-artifact 围栏块'));
  assert.ok(tool.description.includes('不要改写成普通 Markdown 图片语法'));
  assert.ok(tool.description.includes('点击图片可在右侧预览、圈选或框选修改'));
  assert.ok(tool.description.includes('请改用 edit_image'));

  const { parameters } = tool;
  assert.deepStrictEqual(Object.keys(parameters).sort(), ['additionalProperties', 'properties', 'required', 'type']);
  assert.equal(parameters.type, 'object');
  assert.equal(parameters.additionalProperties, false);
  assert.deepStrictEqual(Object.keys(parameters.properties), [
    'prompt',
    'model',
    'aspect',
    'negativePrompt',
    'seed',
  ]);
  assert.deepStrictEqual(parameters.required, ['prompt']);
  assert.equal(parameters.properties.prompt.type, 'string');
  assert.ok(parameters.properties.prompt.description.includes('必填'));
  assert.equal(parameters.properties.model.type, 'string');
  assert.deepStrictEqual(parameters.properties.model.enum, ['auto', 'zimage', 'chroma']);
  assert.equal(parameters.properties.aspect.type, 'string');
  assert.deepStrictEqual(parameters.properties.aspect.enum, ['square', 'landscape', 'portrait']);
  assert.equal(parameters.properties.negativePrompt.type, 'string');
  assert.equal(parameters.properties.seed.type, 'integer');

  assert.strictEqual(tool.output.schema, ARTIFACT_OUTPUT_SCHEMA);
  assert.equal(typeof tool.output.render, 'function');
  assert.equal(typeof tool.output.presentationMeta, 'function');
  const value = buildArtifactToolValue(makeResult());
  assert.deepStrictEqual(tool.output.render({}, value), renderArtifactBlocks({}, value));
  assert.deepStrictEqual(tool.output.presentationMeta({}, value), artifactPresentationMeta({}, value));
  assert.equal(typeof tool.execute, 'function');
});

test('buildGenerateImageTool.execute 从 exec.agent.session.id 取会话并透传 prompt、model、aspect、negativePrompt、seed、signal', async () => {
  const received = [];
  const expectedResult = makeResult();
  const service = {
    async generateImage(args) {
      received.push(args);
      return expectedResult;
    },
  };
  const tool = buildGenerateImageTool(service);
  const controller = new AbortController();
  const args = {
    prompt: '雪山日出',
    model: 'chroma',
    aspect: 'landscape',
    negativePrompt: '模糊、水印',
    seed: 42,
  };
  const exec = { agent: { session: { id: 'sess_abc' } }, signal: controller.signal };
  const value = await tool.execute(args, exec);
  assert.equal(received.length, 1);
  assert.deepStrictEqual(received[0], {
    sessionId: 'sess_abc',
    prompt: '雪山日出',
    model: 'chroma',
    aspect: 'landscape',
    negativePrompt: '模糊、水印',
    seed: 42,
    signal: controller.signal,
  });
  assert.strictEqual(received[0].signal, controller.signal);
  assert.deepStrictEqual(value, buildArtifactToolValue(expectedResult));
});

test('buildGenerateImageTool.execute 缺少有效 sessionId 时抛 INVALID_INPUT 且不调用 service', async () => {
  let called = 0;
  const service = {
    async generateImage() {
      called += 1;
      return makeResult();
    },
  };
  const tool = buildGenerateImageTool(service);
  const badExecs = [
    undefined,
    null,
    {},
    { agent: {} },
    { agent: { session: {} } },
    { agent: { session: { id: '' } } },
    { agent: { session: { id: '   ' } } },
    { agent: { session: { id: 123 } } },
  ];
  for (const exec of badExecs) {
    await assertInvalidSession(() => tool.execute({ prompt: '测试' }, exec));
  }
  assert.equal(called, 0);
});

test('buildEditImageTool 对缺少 editImage 函数的 service 抛 TypeError', () => {
  const badServices = [undefined, null, {}, { editImage: null }, { editImage: 'fn' }, { generateImage() {} }];
  for (const bad of badServices) {
    assert.throws(() => buildEditImageTool(bad), isTypeError('service 必填'));
  }
});

test('buildEditImageTool 返回约定的名称、含局部指令约束的说明、参数、输出 schema 与渲染元数据', () => {
  const tool = buildEditImageTool({ async editImage() { return makeLocalEditResult(); } });
  assert.equal(tool.name, 'edit_image');
  assert.equal(typeof tool.description, 'string');
  assert.ok(tool.description.includes('始终生成新作品，不覆盖源图'));
  assert.ok(tool.description.includes('FLUX.2 Klein'));
  assert.ok(tool.description.includes('只重绘用户标注的局部区域并羽化贴回'));
  assert.ok(tool.description.includes('不要用它从零生成新图（那用 generate_image）'));
  assert.ok(tool.description.includes('【局部指令要求】'));
  assert.ok(tool.description.includes(LOCAL_INSTRUCTION_CONSTRAINT));

  const { parameters } = tool;
  assert.deepStrictEqual(Object.keys(parameters).sort(), ['additionalProperties', 'properties', 'required', 'type']);
  assert.equal(parameters.type, 'object');
  assert.equal(parameters.additionalProperties, false);
  assert.deepStrictEqual(Object.keys(parameters.properties), [
    'instruction',
    'sourceArtifactId',
    'annotationId',
    'seed',
  ]);
  assert.deepStrictEqual(parameters.required, ['instruction']);
  assert.equal(parameters.properties.instruction.type, 'string');
  assert.equal(parameters.properties.sourceArtifactId.type, 'string');
  assert.equal(parameters.properties.annotationId.type, 'string');
  assert.equal(parameters.properties.seed.type, 'integer');

  assert.strictEqual(tool.output.schema, ARTIFACT_OUTPUT_SCHEMA);
  assert.equal(typeof tool.output.render, 'function');
  assert.equal(typeof tool.output.presentationMeta, 'function');
  const value = buildArtifactToolValue(makeLocalEditResult());
  assert.deepStrictEqual(tool.output.render({}, value), renderArtifactBlocks({}, value));
  assert.deepStrictEqual(tool.output.presentationMeta({}, value), artifactPresentationMeta({}, value));
  assert.equal(typeof tool.execute, 'function');
});

test('buildEditImageTool.execute 透传 instruction、sourceArtifactId、annotationId、seed 与 signal 并归一化结果', async () => {
  const received = [];
  const editResult = makeLocalEditResult();
  editResult.manifest.instruction = '把局部杯子改成蓝色';
  const service = {
    async editImage(args) {
      received.push(args);
      return editResult;
    },
  };
  const tool = buildEditImageTool(service);
  const controller = new AbortController();
  const args = {
    instruction: '把局部杯子改成蓝色',
    sourceArtifactId: 'art_1',
    annotationId: 'ann_7',
    seed: 99,
  };
  const value = await tool.execute(args, {
    agent: { session: { id: 'sess_edit' } },
    signal: controller.signal,
  });
  assert.equal(received.length, 1);
  assert.deepStrictEqual(
    Object.keys(received[0]).sort(),
    ['annotationId', 'instruction', 'seed', 'sessionId', 'signal', 'sourceArtifactId'],
  );
  assert.deepStrictEqual(received[0], {
    sessionId: 'sess_edit',
    instruction: '把局部杯子改成蓝色',
    sourceArtifactId: 'art_1',
    annotationId: 'ann_7',
    seed: 99,
    signal: controller.signal,
  });
  assert.strictEqual(received[0].signal, controller.signal);
  assert.deepStrictEqual(value, buildArtifactToolValue(editResult));
  assert.equal(value.action, 'edit');
  assert.equal(value.annotationId, 'ann_9');
  assert.equal(value.instruction, '把局部杯子改成蓝色');
  assert.deepStrictEqual(value.cropRect, { x0: 10, y0: 20, x1: 310, y1: 220 });
});

test('buildEditImageTool.execute 缺少有效 sessionId 时抛 INVALID_INPUT 且不调用 service', async () => {
  let called = 0;
  const service = {
    async editImage() {
      called += 1;
      return makeLocalEditResult();
    },
  };
  const tool = buildEditImageTool(service);
  const badExecs = [
    undefined,
    {},
    { agent: { session: { id: '' } } },
    { agent: { session: { id: '   ' } } },
    { agent: { session: { id: null } } },
  ];
  for (const exec of badExecs) {
    await assertInvalidSession(() => tool.execute({ instruction: '改一下' }, exec));
  }
  assert.equal(called, 0);
});

test('createImageStudioToolDefinitions 返回 generate_image 与 edit_image 两个工具定义', () => {
  const service = {
    async generateImage() {
      return makeResult();
    },
    async editImage() {
      return makeLocalEditResult();
    },
  };
  const definitions = createImageStudioToolDefinitions(service);
  assert.ok(Array.isArray(definitions));
  assert.equal(definitions.length, 2);
  assert.deepStrictEqual(definitions.map((tool) => tool.name), ['generate_image', 'edit_image']);

  const expectedGenerate = buildGenerateImageTool(service);
  const expectedEdit = buildEditImageTool(service);
  for (const [index, expected] of [[0, expectedGenerate], [1, expectedEdit]]) {
    const tool = definitions[index];
    assert.equal(tool.description, expected.description);
    assert.deepStrictEqual(tool.parameters, expected.parameters);
    assert.strictEqual(tool.output.schema, ARTIFACT_OUTPUT_SCHEMA);
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(typeof tool.output.presentationMeta, 'function');
    assert.equal(typeof tool.execute, 'function');
  }
});

test('createImageStudioToolDefinitions 对非法 service 抛 TypeError', () => {
  const badServices = [
    undefined,
    null,
    {},
    { generateImage() {} },
    { editImage() {} },
    { generateImage: null, editImage() {} },
  ];
  for (const bad of badServices) {
    assert.throws(() => createImageStudioToolDefinitions(bad), isTypeError('service 必填'));
  }
});
