// Host 工具定义：generate_image（文生图）与 edit_image（整图/局部修改）。
import { ImageStudioError, ERROR_CODES } from './errors.js';
import { artifactFenceBlock } from '../shared/manifest.js';

// 实施方案 §6.2 强制写入 edit_image 的工具说明：局部修改时指令必须局部自洽。
export const LOCAL_INSTRUCTION_CONSTRAINT = '当传入 annotationId 时，模型实际只看到裁切后的局部块及周围少量上下文，instruction 必须写成局部自洽的视觉描述：明确指出局部画面中的主体、目标材质/颜色/形状与局部光影方向；禁止使用依赖全图语境的代词或指代（如“她/它/左边的那个/背景里的……”）。如需引用全局位置，先根据返回的裁切框信息换算并改写为局部可见描述。';

const NULLABLE_STRING = Object.freeze({ oneOf: Object.freeze([{ type: 'string' }, { type: 'null' }]) });
const NULLABLE_INTEGER = Object.freeze({ oneOf: Object.freeze([{ type: 'integer' }, { type: 'null' }]) });
const NULLABLE_EDIT_MODE = Object.freeze({
  oneOf: Object.freeze([
    Object.freeze({ type: 'string', enum: Object.freeze(['local', 'full']) }),
    Object.freeze({ type: 'null' }),
  ]),
});
const CROP_RECT_SCHEMA = Object.freeze({
  oneOf: Object.freeze([
    Object.freeze({
      type: 'object',
      properties: Object.freeze({
        x0: Object.freeze({ type: 'integer' }),
        y0: Object.freeze({ type: 'integer' }),
        x1: Object.freeze({ type: 'integer' }),
        y1: Object.freeze({ type: 'integer' }),
      }),
      required: Object.freeze(['x0', 'y0', 'x1', 'y1']),
      additionalProperties: false,
    }),
    Object.freeze({ type: 'null' }),
  ]),
});
const ATTACHMENT_SCHEMA = Object.freeze({
  type: 'object',
  properties: Object.freeze({
    attachmentId: Object.freeze({ type: 'string' }),
    mediaType: Object.freeze({ type: 'string' }),
    bytes: Object.freeze({ type: 'integer' }),
    width: Object.freeze({ type: 'integer' }),
    height: Object.freeze({ type: 'integer' }),
    name: Object.freeze({ type: 'string' }),
  }),
  required: Object.freeze(['attachmentId', 'mediaType', 'bytes', 'width', 'height']),
  additionalProperties: true,
});

const OUTPUT_PROPERTIES = Object.freeze({
  artifactId: Object.freeze({ type: 'string' }),
  rootId: Object.freeze({ type: 'string' }),
  parentId: NULLABLE_STRING,
  version: Object.freeze({ type: 'integer' }),
  action: Object.freeze({ type: 'string', enum: Object.freeze(['generate', 'edit']) }),
  model: Object.freeze({ type: 'string' }),
  prompt: NULLABLE_STRING,
  instruction: NULLABLE_STRING,
  width: Object.freeze({ type: 'integer' }),
  height: Object.freeze({ type: 'integer' }),
  seed: Object.freeze({ type: 'integer' }),
  sourceArtifactId: NULLABLE_STRING,
  annotationId: NULLABLE_STRING,
  editMode: NULLABLE_EDIT_MODE,
  cropRect: CROP_RECT_SCHEMA,
  featherRadius: NULLABLE_INTEGER,
  autoFullEdit: Object.freeze({ type: 'boolean' }),
  reason: NULLABLE_STRING,
  imageUrl: Object.freeze({ type: 'string' }),
  thumbUrl: Object.freeze({ type: 'string' }),
  metaUrl: Object.freeze({ type: 'string' }),
  createdAt: Object.freeze({ type: 'string' }),
  durationMs: Object.freeze({ type: 'number' }),
  taskId: Object.freeze({ type: 'string' }),
  attachment: ATTACHMENT_SCHEMA,
  markdown: Object.freeze({ type: 'string' }),
});

export const ARTIFACT_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: OUTPUT_PROPERTIES,
  required: Object.freeze(Object.keys(OUTPUT_PROPERTIES)),
});

// 把 service 的生成/修改结果整理成工具的规范返回值（纯 JSON，可被 output.schema 校验）。
export function buildArtifactToolValue(result) {
  const manifest = result?.manifest;
  const summary = result?.summary;
  if (!manifest || !summary) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, '作品结果缺少 manifest 或 summary');
  }
  const attachment = result.attachmentRef;
  if (!attachment || typeof attachment.attachmentId !== 'string') {
    throw new ImageStudioError(ERROR_CODES.ATTACHMENT_FAILED, '作品结果缺少图片附件引用');
  }
  const cropRect = manifest.cropRect
    ? { x0: manifest.cropRect.x0, y0: manifest.cropRect.y0, x1: manifest.cropRect.x1, y1: manifest.cropRect.y1 }
    : null;
  return {
    artifactId: manifest.id,
    rootId: manifest.rootId,
    parentId: manifest.parentId ?? null,
    version: manifest.version,
    action: manifest.action,
    model: manifest.model,
    prompt: manifest.prompt ?? null,
    instruction: manifest.instruction ?? null,
    width: manifest.width,
    height: manifest.height,
    seed: manifest.seed,
    sourceArtifactId: manifest.sourceArtifactId ?? null,
    annotationId: manifest.annotationId ?? null,
    editMode: manifest.editMode ?? null,
    cropRect,
    featherRadius: manifest.featherRadius ?? null,
    autoFullEdit: Boolean(result.autoFullEdit),
    reason: result.reason ?? null,
    imageUrl: summary.imageUrl,
    thumbUrl: summary.thumbUrl,
    metaUrl: summary.metaUrl,
    createdAt: manifest.createdAt,
    durationMs: manifest.durationMs,
    taskId: manifest.taskId,
    attachment: { ...attachment },
    markdown: artifactFenceBlock(manifest.id),
  };
}

export function renderArtifactText(value) {
  const lines = [];
  const head = value.action === 'generate' ? '已生成新图片' : '已完成图片修改并生成新版本';
  lines.push(`${head}：作品 ${value.artifactId}（v${value.version}，模型 ${value.model}，${value.width}×${value.height}，种子 ${value.seed}）。`);
  if (value.editMode === 'local' && value.cropRect) {
    const r = value.cropRect;
    lines.push(`局部编辑：裁切框 (${r.x0}, ${r.y0})–(${r.x1}, ${r.y1})，羽化半径 ${value.featherRadius}px；选区外像素保持原图不变。`);
  } else if (value.autoFullEdit) {
    lines.push('标注区域包围盒超过整图面积的 60%，已自动降级为整图编辑。');
  }
  lines.push(`预览图片 URL：${value.imageUrl}`);
  lines.push(`请在最终答复中原样包含返回 markdown 字段里的 ${'image-studio-artifact'} 围栏块（不要改写成普通 Markdown 图片语法），让图片直接显示在对话里：\n${value.markdown}`);
  lines.push('并告知用户：点击对话中的图片可在右侧面板预览、圈选或框选修改。');
  return lines.join('\n');
}

// render 返回 DSH ContentBlock[]：图片块（持久附件引用）+ 简短文本。
export function renderArtifactBlocks(_args, value) {
  const blocks = [];
  if (value && value.attachment && typeof value.attachment.attachmentId === 'string') {
    blocks.push({ type: 'image', attachment: value.attachment });
  }
  blocks.push({ type: 'text', text: renderArtifactText(value) });
  return blocks;
}

// 供工具卡片使用的展示元数据（写入 block.meta，纯 JSON）。
export function artifactPresentationMeta(_args, value) {
  const summarySource = value?.instruction || value?.prompt || '';
  return {
    kind: 'image-studio-artifact',
    artifactId: value?.artifactId ?? null,
    rootId: value?.rootId ?? null,
    version: value?.version ?? null,
    action: value?.action ?? null,
    model: value?.model ?? null,
    prompt: value?.prompt ?? null,
    summary: String(summarySource).slice(0, 160),
    imageUrl: value?.imageUrl ?? null,
    thumbUrl: value?.thumbUrl ?? null,
    width: value?.width ?? null,
    height: value?.height ?? null,
    seed: value?.seed ?? null,
    editMode: value?.editMode ?? null,
    autoFullEdit: Boolean(value?.autoFullEdit),
    cropRect: value?.cropRect ?? null,
    featherRadius: value?.featherRadius ?? null,
    attachmentId: value?.attachment?.attachmentId ?? null,
  };
}

function resolveSessionId(exec) {
  const id = exec?.agent?.session?.id;
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new ImageStudioError(ERROR_CODES.INVALID_INPUT, '无法确定当前会话（缺少会话 ID），无法调用图片工坊');
  }
  return id;
}

export function buildGenerateImageTool(service) {
  if (!service || typeof service.generateImage !== 'function') throw new TypeError('service 必填');
  return {
    name: 'generate_image',
    description: [
      '用本机 ComfyUI 模型根据文字提示生成一张新图片（文生图）。默认使用 Z-Image-Turbo（快速），可选 chroma（Chroma1-HD，更高质量）。',
      '工具会返回作品 ID、版本、尺寸、种子、预览 URL 和一个图片块；请在最终答复中原样包含返回 markdown 字段里的 image-studio-artifact 围栏块（不要改写成普通 Markdown 图片语法），让图片直接显示在对话里，并告知用户：点击图片可在右侧预览、圈选或框选修改。',
      '用户要求修改已有图片时不要用本工具，请改用 edit_image。',
    ].join(''),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        prompt: { type: 'string', description: '图片的文字描述（必填，尽量具体：主体、构图、风格、光线、色彩等）。' },
        model: { type: 'string', enum: ['auto', 'zimage', 'chroma'], description: '文生图模型：auto（默认，等同 zimage）、zimage（快速）、chroma（更高质量）。' },
        aspect: { type: 'string', enum: ['square', 'landscape', 'portrait'], description: '画幅：square（1024×1024，默认）、landscape（1280×720）、portrait（720×1280）。' },
        negativePrompt: { type: 'string', description: '可选的负向提示词（chroma 支持独立负向；zimage 提供时作为负向条件）。' },
        seed: { type: 'integer', description: '可选的随机种子（1..2147483647）；省略时自动随机并可复现记录。' },
      },
      required: ['prompt'],
    },
    output: {
      schema: ARTIFACT_OUTPUT_SCHEMA,
      render(_args, value) {
        return renderArtifactBlocks(_args, value);
      },
      presentationMeta(_args, value) {
        return artifactPresentationMeta(_args, value);
      },
    },
    async execute(args, exec) {
      const sessionId = resolveSessionId(exec);
      const result = await service.generateImage({
        sessionId,
        prompt: args?.prompt,
        model: args?.model,
        aspect: args?.aspect,
        negativePrompt: args?.negativePrompt,
        seed: args?.seed,
        signal: exec?.signal,
      });
      return buildArtifactToolValue(result);
    },
  };
}

export function buildEditImageTool(service) {
  if (!service || typeof service.editImage !== 'function') throw new TypeError('service 必填');
  return {
    name: 'edit_image',
    description: [
      '修改当前会话中已有的作品并生成一个不可变的新版本（始终生成新作品，不覆盖源图）。',
      '不带 annotationId 时对整张图做参考编辑（FLUX.2 Klein）；带 annotationId 时只重绘用户标注的局部区域并羽化贴回，选区外像素保持不变，返回实际 cropRect 与 featherRadius。',
      '不要用它从零生成新图（那用 generate_image）。',
      '工具会返回 markdown 字段中的 image-studio-artifact 围栏块；请在最终答复中原样包含它，让修改后的图片直接显示在对话里，并告知用户：点击图片可在右侧预览、圈选或框选修改。',
      '【局部指令要求】',
      LOCAL_INSTRUCTION_CONSTRAINT,
    ].join(''),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        instruction: { type: 'string', description: '对图片的修改要求。带 annotationId 时必须是局部自洽的视觉描述（明确局部主体、目标颜色/材质/形状与光影方向，不使用依赖全图的代词）。' },
        sourceArtifactId: { type: 'string', description: '要修改的作品 ID（art_...）。省略时使用当前会话最近的作品；面板发起的修改会明确带上。' },
        annotationId: { type: 'string', description: '作品上的标注 ID（ann_...）。提供时走局部裁切重绘 + 羽化贴回；省略时整图编辑。' },
        seed: { type: 'integer', description: '可选的随机种子（1..2147483647）；省略时自动随机。' },
      },
      required: ['instruction'],
    },
    output: {
      schema: ARTIFACT_OUTPUT_SCHEMA,
      render(_args, value) {
        return renderArtifactBlocks(_args, value);
      },
      presentationMeta(_args, value) {
        return artifactPresentationMeta(_args, value);
      },
    },
    async execute(args, exec) {
      const sessionId = resolveSessionId(exec);
      const result = await service.editImage({
        sessionId,
        instruction: args?.instruction,
        sourceArtifactId: args?.sourceArtifactId,
        annotationId: args?.annotationId,
        seed: args?.seed,
        signal: exec?.signal,
      });
      return buildArtifactToolValue(result);
    },
  };
}

export function createImageStudioToolDefinitions(service) {
  return [buildGenerateImageTool(service), buildEditImageTool(service)];
}
