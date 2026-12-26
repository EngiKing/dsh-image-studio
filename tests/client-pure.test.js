// 客户端纯逻辑单测：资源地址、工具结果解析、选区文案与请求、新作品挑选。全部不依赖 React/DOM。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARTIFACT_RESOURCE_PREFIX, ARTIFACT_RESOURCE_PATTERN, TAB_ID, TAB_KIND, CLOCK_SKEW_MS,
  artifactResourceAddress, parseArtifactResourceAddress, openArtifactPanel, truncateText, errorMessage,
  readToolArgs, readArtifactMeta, firstImageAttachment, errorSummaryFromBlock, modelLabelKey,
  selectionToPixelShape, selectionErrorText, describeSelection, buildEditRequest, buildRegenerateRequest,
  sortSummariesNewestFirst, pickNewArtifact,
} from '../src/client/pure.js';
import { NS, zh, en } from '../src/client/labels.js';
import { createArtifactId } from '../src/shared/manifest.js';
import { buildLocalGeometryFromNormalized } from '../src/shared/geometry.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function makeT(dict) {
  return (key, params) => {
    const raw = dict[key];
    if (typeof raw !== 'string') throw new Error(`missing label: ${key}`);
    if (!params) return raw;
    return raw.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
  };
}
const tZh = makeT(zh);
const tEn = makeT(en);

const ID_A = createArtifactId('11111111-2222-4333-8444-555555555555');
const ID_B = createArtifactId('22222222-3333-4444-8555-666666666666');
const ids = [0, 1, 2, 3, 4].map((n) => createArtifactId(`0000000${n}-0000-4000-8000-000000000000`));

test('labels: zh / en 键集完全一致，键名为字母数字下划线且文案非空', () => {
  assert.equal(NS, 'imageStudio');
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  assert.deepEqual(zhKeys, enKeys);
  assert.ok(zhKeys.length >= 60);
  for (const key of zhKeys) {
    assert.match(key, /^[A-Za-z][A-Za-z0-9_]*$/);
    assert.ok(typeof zh[key] === 'string' && zh[key].trim().length > 0, `zh.${key}`);
    assert.ok(typeof en[key] === 'string' && en[key].trim().length > 0, `en.${key}`);
  }
});

test('labels: 客户端源码里所有 t(\'key\') 字面量都能在字典中找到', () => {
  const dir = join(ROOT, 'src', 'client');
  const missing = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const source = readFileSync(join(dir, file), 'utf8');
    for (const match of source.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)) {
      if (!(match[1] in zh)) missing.push(`${file}: ${match[1]}`);
      if (!(match[1] in en)) missing.push(`${file}: ${match[1]} (en)`);
    }
  }
  assert.deepEqual(missing, []);
});

test('资源地址：生成与解析往返，拒绝非法 ID、其他前缀与畸形编码', () => {
  assert.equal(ARTIFACT_RESOURCE_PREFIX, 'dsh-resource://image-studio/artifact/');
  assert.equal(ARTIFACT_RESOURCE_PATTERN, 'dsh-resource://image-studio/artifact/**');
  assert.equal(TAB_ID, 'image-studio-artifact');
  assert.equal(TAB_KIND, 'image-studio-artifact');
  const address = artifactResourceAddress(ID_A);
  assert.equal(address, `${ARTIFACT_RESOURCE_PREFIX}${ID_A}`);
  assert.equal(parseArtifactResourceAddress(address), ID_A);
  assert.equal(parseArtifactResourceAddress(`${address}?rev=2`), ID_A);
  assert.equal(parseArtifactResourceAddress(`${address}#frag`), ID_A);
  assert.equal(parseArtifactResourceAddress(`${ARTIFACT_RESOURCE_PREFIX}${encodeURIComponent(ID_A)}`), ID_A);
  assert.equal(parseArtifactResourceAddress('dsh-resource://other/artifact/' + ID_A), null);
  assert.equal(parseArtifactResourceAddress('https://example.com/' + ID_A), null);
  assert.equal(parseArtifactResourceAddress(ARTIFACT_RESOURCE_PREFIX + 'art_not-a-uuid'), null);
  assert.equal(parseArtifactResourceAddress(ARTIFACT_RESOURCE_PREFIX + '%E0%A4%A'), null);
  assert.equal(parseArtifactResourceAddress(''), null);
  assert.equal(parseArtifactResourceAddress(null), null);
  assert.equal(parseArtifactResourceAddress(123), null);
  assert.throws(() => artifactResourceAddress('bad'), /非法的作品 ID/);
});

test('openArtifactPanel：优先使用 uiSession 当前会话 + openResourceIn(kind)，拿不到会话时退回 openResource，永不抛出', () => {
  const calls = [];
  let snapshot = { key: 'sess-main' };
  const ctx = {
    uiSession: { adapter: { current: { getSnapshot: () => snapshot } } },
    sidebarRight: {
      openResourceIn(...args) { calls.push(['in', ...args]); return { catch() {} }; },
      openResource(...args) { calls.push(['open', ...args]); return undefined; },
    },
  };
  assert.equal(openArtifactPanel(ctx, ID_A), true);
  assert.deepEqual(calls.at(-1), ['in', 'sess-main', artifactResourceAddress(ID_A), { kind: TAB_KIND }]);

  assert.equal(openArtifactPanel(ctx, ID_A, 'sess-explicit'), true);
  assert.deepEqual(calls.at(-1), ['in', 'sess-explicit', artifactResourceAddress(ID_A), { kind: TAB_KIND }]);

  snapshot = {};
  assert.equal(openArtifactPanel(ctx, ID_B), true);
  assert.deepEqual(calls.at(-1), ['open', artifactResourceAddress(ID_B), { kind: TAB_KIND }]);

  snapshot = { key: 'sess-main' };
  assert.equal(openArtifactPanel(ctx, 'bad-id'), false);
  const before = calls.length;
  assert.equal(openArtifactPanel(ctx, ID_A), true);
  assert.equal(calls.length, before + 1);

  // 出错时吞掉并返回 false，不向点击处理器冒泡。
  const originalError = console.error;
  console.error = () => {};
  try {
    const failing = {
      uiSession: { adapter: { current: { getSnapshot: () => ({ key: 's' }) } } },
      sidebarRight: { openResourceIn() { throw new Error('boom'); } },
    };
    assert.equal(openArtifactPanel(failing, ID_A), false);
    const rejecting = {
      sidebarRight: { openResourceIn: undefined, openResource: () => Promise.reject(new Error('nope')) },
    };
    assert.equal(openArtifactPanel(rejecting, ID_A), true);
  } finally {
    console.error = originalError;
  }
  assert.equal(openArtifactPanel(null, ID_A), false);
  assert.equal(openArtifactPanel({}, ID_A), false);
});

test('truncateText / errorMessage', () => {
  assert.equal(truncateText(42), '');
  assert.equal(truncateText('  hello \n\t world  '), 'hello world');
  const long = 'x'.repeat(200);
  const cut = truncateText(long, 20);
  assert.equal(cut.length, 20);
  assert.ok(cut.endsWith('…'));
  assert.equal(truncateText('abc', 10), 'abc');
  assert.equal(truncateText('abcdef', 5), 'abcd…');

  assert.equal(errorMessage(null), 'Unknown error');
  assert.equal(errorMessage(undefined), 'Unknown error');
  assert.equal(errorMessage('plain'), 'plain');
  assert.equal(errorMessage(new Error('boom')), 'boom');
  assert.equal(errorMessage({ code: 'X' }), '{"code":"X"}');
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(typeof errorMessage(cyclic), 'string');
});

test('readToolArgs：优先 argsRaw，其次懒读取器 args.get，最后普通对象', () => {
  assert.deepEqual(readToolArgs(null), {});
  assert.deepEqual(readToolArgs({}), {});
  assert.deepEqual(readToolArgs({ argsRaw: '{"prompt":"一只皮卡丘","aspect":"portrait","seed":7}' }), { prompt: '一只皮卡丘', aspect: 'portrait', seed: 7 });
  assert.deepEqual(readToolArgs({ call: { argsRaw: '{"instruction":"笑起来"}' } }), { instruction: '笑起来' });
  assert.deepEqual(readToolArgs({ argsRaw: '{broken json', args: { get: (k) => (k === 'prompt' ? 'p' : k === 'model' ? 'chroma' : undefined) } }), { prompt: 'p', model: 'chroma' });
  assert.deepEqual(readToolArgs({ args: { get: () => undefined } }), {});
  assert.deepEqual(readToolArgs({ args: { instruction: 'fix', aspect: 'landscape' } }), { instruction: 'fix', aspect: 'landscape' });
  assert.deepEqual(readToolArgs({ argsRaw: '[1,2,3]' }), {});
  assert.deepEqual(readToolArgs({ argsRaw: 'null', args: [] }), {});
  assert.deepEqual(readToolArgs({ args: { get: () => { throw new Error('lazy read failed'); } } }), {});
});

test('readArtifactMeta：识别直接与 presentationMeta 两种形态，非法 ID 返回 null', () => {
  const meta = { kind: 'image-studio-artifact', artifactId: ID_A, imageUrl: '/api/image-studio/artifacts/' + ID_A + '/image', version: 2 };
  assert.equal(readArtifactMeta(meta), meta);
  assert.equal(readArtifactMeta({ presentationMeta: meta }), meta);
  assert.equal(readArtifactMeta({ kind: 'other' }), null);
  assert.equal(readArtifactMeta({ kind: 'image-studio-artifact', artifactId: 'nope' }), null);
  assert.equal(readArtifactMeta(null), null);
  assert.equal(readArtifactMeta('x'), null);
});

test('firstImageAttachment / errorSummaryFromBlock / modelLabelKey', () => {
  const attachment = { attachmentId: 'att_1', mediaType: 'image/png' };
  assert.equal(firstImageAttachment([{ type: 'text', text: 't' }, { type: 'image', attachment }]), attachment);
  assert.equal(firstImageAttachment([{ type: 'image' }]), null);
  assert.equal(firstImageAttachment(null), null);
  assert.equal(firstImageAttachment('x'), null);

  assert.equal(errorSummaryFromBlock({ content: [{ type: 'text', text: ' 失败原因 A ' }, { type: 'text', text: '第二行' }] }), '失败原因 A\n第二行');
  assert.equal(errorSummaryFromBlock({ error: { message: 'm' } }), 'm');
  assert.equal(errorSummaryFromBlock({ error: { code: 'C' } }), 'C');
  assert.equal(errorSummaryFromBlock(null), '');
  assert.equal(errorSummaryFromBlock({ content: [] }), '');

  assert.equal(modelLabelKey('zimage'), 'modelZimage');
  assert.equal(modelLabelKey('chroma'), 'modelChroma');
  assert.equal(modelLabelKey('klein'), 'modelKlein');
  assert.equal(modelLabelKey(undefined), 'modelZimage');
});

test('selectionToPixelShape：归一化选区→像素形状（点/框/多边形）', () => {
  assert.deepEqual(selectionToPixelShape({ kind: 'point', point: { u: 0.5, v: 0.25 } }, 1000, 800), { kind: 'point', point: { x: 500, y: 200 } });
  assert.deepEqual(selectionToPixelShape({ kind: 'rect', rect: { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 } }, 1024, 1024), { kind: 'rect', rect: { x0: 256, y0: 256, x1: 768, y1: 768 } });
  const poly = selectionToPixelShape({ kind: 'polygon', points: [{ u: 0.1, v: 0.1 }, { u: 0.9, v: 0.1 }, { u: 0.5, v: 0.9 }] }, 100, 100);
  assert.equal(poly.kind, 'polygon');
  assert.deepEqual(poly.points, [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 50, y: 90 }]);
});

test('selectionErrorText：按选区错误码给出对应提示', () => {
  assert.equal(selectionErrorText(tZh, { code: 'SELECTION_TOO_SMALL' }), zh.panelSelectionTooSmall);
  assert.equal(selectionErrorText(tZh, { code: 'EMPTY_SELECTION' }), zh.panelSelectionTooSmall);
  assert.equal(selectionErrorText(tZh, { code: 'POLYGON_TOO_FEW_POINTS' }), zh.panelSelectionTooFew);
  assert.equal(selectionErrorText(tZh, { code: 'POLYGON_DEGENERATE' }), zh.panelSelectionTooFew);
  assert.equal(selectionErrorText(tZh, { code: 'SOMETHING_ELSE' }), zh.panelSelectionInvalid);
  assert.equal(selectionErrorText(tZh, null), zh.panelSelectionInvalid);
});

test('describeSelection：点选/框选/圈选摘要，以及选区过大自动整图提示', () => {
  const W = 1024;
  const H = 1024;
  const point = buildLocalGeometryFromNormalized({ kind: 'point', point: { u: 0.5, v: 0.5 } }, W, H);
  const pointText = describeSelection(tZh, point);
  assert.ok(pointText.includes('点选 (512, 512)'));
  assert.ok(pointText.includes(`${point.cropSize.width}×${point.cropSize.height}`));
  assert.equal(point.autoFullEdit, false);

  const rect = buildLocalGeometryFromNormalized({ kind: 'rect', rect: { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 } }, W, H);
  const rectText = describeSelection(tZh, rect);
  assert.ok(rectText.includes('框选 x 256–768、y 256–768'));
  assert.ok(rectText.includes('羽化 ' + rect.featherRadius + 'px'));
  assert.ok(!rectText.includes('自动按整图编辑'));

  const polygon = buildLocalGeometryFromNormalized({ kind: 'polygon', points: [{ u: 0.2, v: 0.2 }, { u: 0.8, v: 0.2 }, { u: 0.5, v: 0.8 }] }, W, H);
  const polygonText = describeSelection(tZh, polygon);
  assert.ok(polygonText.includes('圈选 3 个顶点'));
  assert.ok(polygonText.includes('羽化 ' + polygon.featherRadius + 'px'));

  const big = buildLocalGeometryFromNormalized({ kind: 'rect', rect: { x0: 0.05, y0: 0.05, x1: 0.98, y1: 0.98 } }, W, H);
  assert.equal(big.autoFullEdit, true);
  const bigText = describeSelection(tZh, big);
  assert.ok(bigText.includes('将自动按整图编辑'));
  assert.ok(bigText.includes(`${Math.round(big.bboxAreaRatio * 100)}%`));

  assert.equal(describeSelection(tZh, null), '');
  assert.ok(describeSelection(tEn, rect).includes('Rectangle x 256–768'));
});

test('buildEditRequest / buildRegenerateRequest：带标注、无选区与重新生成文案', () => {
  const withAnn = buildEditRequest(tZh, { artifactId: ID_A, version: 3, annotationId: 'ann_11111111-2222-4333-8444-555555555555', selectionText: '框选 x 1–2', instruction: '把帽子改成红色' });
  assert.ok(withAnn.includes(ID_A));
  assert.ok(withAnn.includes('ann_11111111-2222-4333-8444-555555555555'));
  assert.ok(withAnn.includes('框选 x 1–2'));
  assert.ok(withAnn.includes('把帽子改成红色'));
  assert.ok(withAnn.includes('请调用 edit_image 工具'));

  const noAnn = buildEditRequest(tZh, { artifactId: ID_A, version: 1, annotationId: null, selectionText: '', instruction: '整体更明亮' });
  assert.ok(noAnn.includes('未使用选区标注'));
  assert.ok(noAnn.includes('不要传 annotationId'));
  assert.ok(noAnn.includes('整体更明亮'));

  const regen = buildRegenerateRequest(tZh, '  一只戴红围巾的猫  ');
  assert.ok(regen.includes('generate_image'));
  assert.ok(regen.includes('一只戴红围巾的猫'));
  assert.equal(buildRegenerateRequest(tZh, '   '), zh.requestRegenerateNoPrompt);
  assert.equal(buildRegenerateRequest(tZh, null), zh.requestRegenerateNoPrompt);
  assert.ok(buildEditRequest(tEn, { artifactId: ID_A, version: 1, annotationId: 'ann_x', selectionText: 's', instruction: 'i' }).includes('Call the edit_image tool'));
});

test('sortSummariesNewestFirst：按 createdAt 倒序，其次 version 倒序，再按 id 升序', () => {
  const list = [
    { id: 'c', createdAt: '2026-12-26T04:00:00.000Z', version: 1 },
    { id: 'a', createdAt: '2026-12-26T05:00:00.000Z', version: 1 },
    { id: 'b', createdAt: '2026-12-26T05:00:00.000Z', version: 2 },
    { id: 'd', createdAt: 'not-a-date', version: 9 },
    { id: 'e', createdAt: 'not-a-date', version: 9 },
  ];
  const sorted = sortSummariesNewestFirst(list);
  assert.deepEqual(sorted.map((x) => x.id), ['b', 'a', 'c', 'd', 'e']);
  assert.equal(list[0].id, 'c'); // 不改原数组
});

test('pickNewArtifact：只认提交后的新作品，优先当前作品的子/同谱系版本', () => {
  const T = Date.parse('2026-12-26T05:00:00.000Z');
  const iso = (offsetMs) => new Date(T + offsetMs).toISOString();
  const current = { id: ids[0], rootId: ids[0], version: 1, createdAt: iso(-60000) };
  const oldItem = { id: ids[1], rootId: ids[0], parentId: ids[0], version: 2, createdAt: iso(-1) };
  const child = { id: ids[2], rootId: ids[0], parentId: ids[0], sourceArtifactId: ids[0], version: 2, createdAt: iso(1000) };
  const unrelatedNewer = { id: ids[3], rootId: ids[3], parentId: null, version: 1, createdAt: iso(9000) };
  const stale = { id: ids[4], rootId: ids[4], parentId: null, version: 1, createdAt: iso(-CLOCK_SKEW_MS - 1000) };

  const picked = pickNewArtifact([oldItem, unrelatedNewer, child, stale], { baselineIds: new Set([ids[1]]), submittedAtMs: T, currentArtifact: current });
  assert.equal(picked, child);

  // 没有相关作品时取最新的新增作品。
  assert.equal(pickNewArtifact([unrelatedNewer, child], { baselineIds: [], submittedAtMs: T, currentArtifact: null }), unrelatedNewer);

  // 基线内、过旧（超出时钟偏移容忍）与非法条目都被过滤。
  assert.equal(pickNewArtifact([oldItem], { baselineIds: [ids[1]], submittedAtMs: T }), null);
  assert.equal(pickNewArtifact([stale], { baselineIds: [], submittedAtMs: T }), null);
  assert.equal(pickNewArtifact([{ id: 'bad', createdAt: iso(1000) }, null, 42], { baselineIds: [], submittedAtMs: T }), null);

  // createdAt 在提交时间前 CLOCK_SKEW_MS 内仍算新作品；没有 createdAt 也接受（交给基线过滤）。
  const skewOk = { id: ids[4], rootId: ids[4], parentId: null, version: 1, createdAt: iso(-CLOCK_SKEW_MS + 500) };
  assert.equal(pickNewArtifact([skewOk], { baselineIds: [], submittedAtMs: T }), skewOk);
  const noDate = { id: ids[4], rootId: ids[4], parentId: null, version: 1 };
  assert.equal(pickNewArtifact([noDate], { baselineIds: [], submittedAtMs: T }), noDate);

  assert.equal(pickNewArtifact(null, { baselineIds: [] }), null);
  assert.equal(pickNewArtifact([], { baselineIds: [] }), null);
});
