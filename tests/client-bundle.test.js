// 客户端 bundle 与打包元数据校验：产物与源码同步、零外部依赖加载、apply 注册、点击拦截与 package.json/locale/docs 一致性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import {
  MODULE_ORDER, BUNDLE_ID, transformModule, buildBundle, generateClientBundle, resolveImportSpecifier,
} from '../tools/emit-client.mjs';
import { createArtifactId } from '../src/shared/manifest.js';
import { zh } from '../src/client/labels.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BUNDLE_PATH = join(ROOT, 'lib', 'client.js');
const ART = createArtifactId('abcdef01-2345-4678-89ab-cdef01234567');

function listJs(dir) {
  return readdirSync(join(ROOT, 'src', dir)).filter((file) => file.endsWith('.js')).map((file) => `${dir}/${file}`);
}

test('MODULE_ORDER 恰好覆盖 src/shared 与 src/client 的全部 .js 文件，入口为 client/index.js', () => {
  const actual = [...listJs('shared'), ...listJs('client')].sort();
  assert.deepEqual([...MODULE_ORDER].sort(), actual);
  assert.equal(MODULE_ORDER.at(-1), 'client/index.js');
  assert.equal(new Set(MODULE_ORDER).size, MODULE_ORDER.length);
  assert.equal(MODULE_ORDER[0], 'shared/normalize.js');
});

test('lib/client.js 与 generateClientBundle() 输出逐字节一致，且 --check CLI 退出码为 0', () => {
  const output = generateClientBundle();
  const onDisk = readFileSync(BUNDLE_PATH, 'utf8');
  assert.equal(onDisk, output);
  assert.ok(onDisk.includes(`id: ${JSON.stringify(BUNDLE_ID)}`));
  assert.ok(onDisk.includes('window.__ModuleLoader__'));

  const result = spawnSync(process.execPath, ['tools/emit-client.mjs', '--check'], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /已与源码同步/);
});

test('transformModule：支持跨行命名导入、命名空间导入与各类命名导出；拒绝不支持的形态', () => {
  const source = [
    '// 注释行与代码行首的 export 不应误判（这里没有）。',
    'import {',
    '  clamp as clampValue,',
    '  roundHalfUp,',
    "} from '../shared/geometry.js';",
    "import * as React from 'react';",
    "import { isValidArtifactId } from '../shared/manifest.js';",
    'export const CONST_A = clampValue(10, 0, 5);',
    'export let mutable = 1;',
    'export function fn(a, b = roundHalfUp(1.5)) { return a + b + mutable + String(React) + isValidArtifactId; }',
    'export async function asyncFn() { return CONST_A; }',
    'export class Klass { method() { return fn(1); } }',
    'const hidden = 2;',
    'export { hidden as exposed, CONST_A as aliasA };',
    'export default 1;',
  ].join('\n');
  // 带 export default 的版本应被明确拒绝。
  assert.throws(() => transformModule(source, 'client/panel.js'), /不支持/);
  const ok = transformModule(source.split('\n').slice(0, -1).join('\n'), 'client/panel.js');
  assert.equal(ok.code.includes('import '), false);
  assert.equal(/^export\b/m.test(ok.code), false);
  assert.ok(ok.code.includes('const { clamp: clampValue, roundHalfUp } = __require("shared/geometry.js");'));
  assert.ok(ok.code.includes('const React = __require("react");'));
  assert.ok(ok.code.includes('const { isValidArtifactId } = __require("shared/manifest.js");'));
  assert.ok(ok.code.includes('const CONST_A = clampValue(10, 0, 5);'));
  assert.ok(ok.code.includes('function fn(a, b = roundHalfUp(1.5)) {'));
  assert.ok(ok.code.includes('async function asyncFn() {'));
  assert.ok(ok.code.includes('class Klass {'));
  assert.ok(ok.code.includes('exports["exposed"] = hidden;'));
  assert.ok(ok.code.includes('exports["aliasA"] = CONST_A;'));
  for (const name of ['CONST_A', 'mutable', 'fn', 'asyncFn', 'Klass', 'exposed', 'aliasA']) {
    assert.ok(ok.exports.some((item) => item.exported === name), name);
  }

  assert.throws(() => transformModule("export default 1;\n", 'client/x.js'), /不支持/);
  assert.throws(() => transformModule("import x from 'react';\n", 'client/x.js'), /不支持/);
  assert.throws(() => transformModule("import x from './y.js';\n", 'client/x.js'), /不支持/);
  assert.throws(() => transformModule("const a = 1;\nexport { a as b } from './x.js';\n", 'client/x.js'), /re-export/);
  assert.throws(() => transformModule("export const a = 1;\nexport const a = 2;\n", 'client/x.js'), /重复导出/);
  assert.throws(() => transformModule("import { a } from './missing.js';\n", 'client/x.js'), /不在 MODULE_ORDER/);
  assert.throws(() => transformModule("import { a } from 'lodash';\n", 'client/x.js'), /不支持的裸导入/);
  assert.throws(() => transformModule("import {\n  a\n", 'client/x.js'), /未闭合/);
});

test('resolveImportSpecifier / buildBundle：只允许 react 与固定顺序内的相对模块；缺源码时明确报错', () => {
  assert.deepEqual(resolveImportSpecifier('client/panel.js', '../shared/geometry.js'), { external: false, id: 'shared/geometry.js' });
  assert.deepEqual(resolveImportSpecifier('client/index.js', 'react'), { external: true, id: 'react' });
  assert.deepEqual(resolveImportSpecifier('client/panel.js', './pure.js'), { external: false, id: 'client/pure.js' });
  assert.throws(() => resolveImportSpecifier('client/panel.js', 'node:fs'), /不支持的裸导入/);
  assert.throws(() => resolveImportSpecifier('client/panel.js', './unknown.js'), /不在 MODULE_ORDER/);
  assert.throws(() => resolveImportSpecifier('shared/geometry.js', '../host/png.js'), /不在 MODULE_ORDER/);

  const sources = Object.fromEntries(MODULE_ORDER.map((id) => [id, 'export const ok = true;']));
  const bundle = buildBundle(sources);
  assert.ok(bundle.includes(`id: ${JSON.stringify(BUNDLE_ID)}`));
  const broken = { ...sources };
  delete broken['client/api.js'];
  assert.throws(() => buildBundle(broken), /缺少模块源码 client\/api\.js/);
});

// 内存里的最小 React 桩：bundle 只做模块加载与 apply 注册，不渲染组件。
function createReactStub() {
  return {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}]; },
    useRef(initial) { return { current: initial }; },
    useMemo(factory) { return factory(); },
    useCallback(fn) { return fn; },
    useEffect() {},
    useLayoutEffect() {},
    useReducer(reducer, initial) { return [initial, () => {}]; },
    useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot(); },
    useId() { return 'react-id'; },
  };
}

function createFakeDocument() {
  const doc = {
    nodes: [],
    listeners: [],
    removedNodes: [],
    removedListeners: 0,
    head: {
      appendChild(node) { doc.nodes.push(node); node.parentNode = doc.head; return node; },
    },
    querySelector() { return null; },
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        attributes: {},
        textContent: '',
        setAttribute(name, value) { this.attributes[name] = String(value); },
        remove() { doc.removedNodes.push(this); },
      };
    },
    addEventListener(type, fn, capture) { doc.listeners.push({ type, fn, capture }); },
    removeEventListener(type, fn, capture) {
      const index = doc.listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
      if (index >= 0) doc.listeners.splice(index, 1);
      doc.removedListeners += 1;
    },
  };
  return doc;
}

function loadBundle(doc) {
  let captured = null;
  const sandbox = {
    window: {
      __ModuleLoader__: { load(definition) { captured = definition; } },
      location: { origin: 'http://127.0.0.1:3000' },
    },
    document: doc,
    URL,
    URLSearchParams,
    console,
  };
  vm.runInNewContext(readFileSync(BUNDLE_PATH, 'utf8'), sandbox, { filename: 'lib/client.js' });
  assert.ok(captured, 'bundle 必须调用 window.__ModuleLoader__.load');
  const react = createReactStub();
  const externalRequires = [];
  const exports = captured.factory((id) => {
    externalRequires.push(id);
    if (id === 'react') return react;
    throw new Error('unexpected external require: ' + id);
  });
  return { captured, exports, externalRequires, react };
}

function fakeImage(src, inPanel = false) {
  return {
    src,
    currentSrc: src,
    closest(selector) {
      if (selector === 'img') return this;
      if (selector === '[data-image-studio-panel]') return inPanel ? {} : null;
      return null;
    },
  };
}

function clickEvent(target, overrides = {}) {
  return {
    target,
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    prevented: 0,
    stopped: 0,
    preventDefault() { this.prevented += 1; },
    stopImmediatePropagation() { this.stopped += 1; },
    ...overrides,
  };
}

test('lib/client.js 在模拟加载器中注册：id 为包名，仅外部依赖 react，导出 inject/apply', () => {
  const doc = createFakeDocument();
  const { captured, exports, externalRequires } = loadBundle(doc);
  assert.equal(captured.id, BUNDLE_ID);
  assert.equal(BUNDLE_ID, 'dsh-image-studio');
  assert.equal(typeof exports.apply, 'function');
  assert.deepEqual([...exports.inject], ['slots', 'locale', 'sessions', 'uiSession', 'sidebarRight', 'sidebarRightTabs']);
  assert.deepEqual(externalRequires, ['react']);
  // 未调用 apply 前不应注册任何 DOM 监听或样式。
  assert.equal(doc.listeners.length, 0);
  assert.equal(doc.nodes.length, 0);
});

test('apply(ctx)：注册双语字典、样式、右侧标签类型与槽位、点击拦截；卸载时清理', () => {
  const doc = createFakeDocument();
  const { captured, exports } = loadBundle(doc);
  const calls = { locale: [], injected: [], registered: [], tabs: [], openIn: [], open: [] };
  const disposers = [];
  const tZh = (key, params) => {
    const raw = zh[key];
    if (typeof raw !== 'string') throw new Error('missing label ' + key);
    if (!params) return raw;
    return raw.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  };
  const ctx = {
    locale: {
      register(ns, dicts) { calls.locale.push({ ns, dicts }); assert.equal(typeof dicts.zh, 'object'); return () => {}; },
      bind(ns) { calls.boundNs = ns; return tZh; },
    },
    slots: {
      inject(name, register) { calls.injected.push(name); return register(); },
      register(definition, component) { calls.registered.push({ definition, component }); return () => {}; },
    },
    sidebarRightTabs: { register(definition) { calls.tabs.push(definition); return () => {}; } },
    sidebarRight: {
      openResourceIn(...args) { calls.openIn.push(args); return { catch() {} }; },
      openResource(...args) { calls.open.push(args); return undefined; },
    },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'sess-ui-1' }) } } },
    sessions: {},
    effect(callback) { const dispose = callback(); if (typeof dispose === 'function') disposers.push(dispose); return () => { if (typeof dispose === 'function') dispose(); }; },
  };
  exports.apply(ctx);

  assert.equal(calls.boundNs, 'imageStudio');
  assert.equal(calls.locale.length, 1);
  assert.equal(calls.locale[0].ns, 'imageStudio');
  assert.deepEqual(Object.keys(calls.locale[0].dicts.zh).sort(), Object.keys(calls.locale[0].dicts.en).sort());

  assert.equal(doc.nodes.length, 1);
  const styleNode = doc.nodes[0];
  assert.equal(styleNode.tagName, 'STYLE');
  assert.equal(styleNode.attributes['data-dsh-image-studio-style'], '');
  assert.ok(styleNode.textContent.includes('.dsh-imgstudio-panel'));
  assert.ok(styleNode.textContent.includes('.dsh-imgstudio-fence'));
  assert.ok(styleNode.textContent.includes('--dsw-alias-'));
  assert.ok(!/@import|url\(\s*['"]?https?:/i.test(styleNode.textContent));

  assert.equal(calls.tabs.length, 1);
  const tabDef = calls.tabs[0];
  assert.equal(tabDef.id, 'image-studio-artifact');
  assert.equal(tabDef.kind, 'image-studio-artifact');
  assert.equal(tabDef.keepMounted, true);
  assert.deepEqual([...tabDef.patterns], ['dsh-resource://image-studio/artifact/**']);
  assert.equal(typeof tabDef.title, 'function');
  assert.equal(tabDef.title('dsh-resource://image-studio/artifact/' + ART), '图片工坊');

  assert.deepEqual(calls.injected, ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title', 'tool.call.toolview', 'tool.call.toolview', 'conversation.chat.markdown.fence']);
  assert.deepEqual(calls.registered.map((r) => [r.definition.name, r.definition.key, r.definition.locale]), [
    ['sidebar.right.pane.tab', 'image-studio-artifact', 'imageStudio'],
    ['sidebar.right.pane.tab.title', 'image-studio-artifact', 'imageStudio'],
    ['tool.call.toolview', 'generate_image', 'imageStudio'],
    ['tool.call.toolview', 'edit_image', 'imageStudio'],
    ['conversation.chat.markdown.fence', 'image-studio-artifact', 'imageStudio'],
  ]);
  for (const entry of calls.registered) assert.equal(typeof entry.component, 'function');

  // 标题槽位组件返回带本地化文本的 span。
  const titleTree = calls.registered[1].component({});
  assert.equal(titleTree.type, 'span');
  assert.equal(titleTree.props.className, 'dsh-imgstudio-tab-title');
  assert.deepEqual(titleTree.children, ['图片工坊']);

  // 围栏 HOC：合法的 image-studio-artifact 围栏渲染为可点击图片按钮；流式/非法内容回退为 children。
  const fenceReg = calls.registered[4];
  assert.equal(fenceReg.definition.id, 'dsh-image-studio/fence/image-studio-artifact');
  const fenceTree = fenceReg.component({ code: `  ${ART}  `, streaming: false, children: 'fallback', sessionId: 'sess-fence-1' });
  assert.equal(fenceTree.type, 'button');
  assert.equal(fenceTree.props.className, 'dsh-imgstudio-fence');
  assert.equal(fenceTree.props['data-image-studio-fence'], ART);
  assert.equal(fenceTree.props['data-fence-language'], 'image-studio-artifact');
  assert.equal(typeof fenceTree.props.onClick, 'function');
  const fenceImg = fenceTree.children[0];
  assert.equal(fenceImg.type, 'img');
  assert.equal(fenceImg.props.className, 'dsh-imgstudio-fence-img');
  assert.equal(fenceImg.props.src, `/api/image-studio/artifacts/${ART}/image`);
  assert.equal(fenceImg.props.alt, '图片工坊作品图片');
  assert.equal(fenceImg.props.draggable, false);
  assert.equal(fenceReg.component({ code: ART, streaming: true, children: 'fallback' }), 'fallback');
  assert.equal(fenceReg.component({ code: 'not-valid', streaming: false, children: 'fallback' }), 'fallback');
  assert.equal(fenceReg.component({ code: '', streaming: false, children: null }), null);

  // 点击捕获监听已注册为 document capture 阶段。
  assert.equal(doc.listeners.length, 1);
  const listener = doc.listeners[0];
  assert.equal(listener.type, 'click');
  assert.equal(listener.capture, true);

  // 主图命中：打开当前会话的作品标签，阻止默认行为并截断后续监听。
  const mainSrc = `/api/image-studio/artifacts/${ART}/image`;
  let event = clickEvent(fakeImage(mainSrc));
  listener.fn(event);
  assert.equal(calls.openIn.length, 1);
  // 参数对象来自 VM realm，逐字段比较而不做跨 realm 的 deepStrictEqual。
  const [openSessionId, openAddress, openOptions] = calls.openIn[0];
  assert.equal(openSessionId, 'sess-ui-1');
  assert.equal(openAddress, `dsh-resource://image-studio/artifact/${ART}`);
  assert.equal(openOptions.kind, 'image-studio-artifact');
  assert.equal(event.prevented, 1);
  assert.equal(event.stopped, 1);

  // 绝对地址与缩略图路由同样识别。
  event = clickEvent(fakeImage(`http://127.0.0.1:3000/api/image-studio/artifacts/${ART}/image?thumb=1`));
  listener.fn(event);
  assert.equal(calls.openIn.length, 2);
  assert.equal(event.prevented, 1);

  const negativeCases = [
    clickEvent(fakeImage(mainSrc), { button: 2 }),
    clickEvent(fakeImage(mainSrc), { ctrlKey: true }),
    clickEvent(fakeImage(mainSrc), { metaKey: true }),
    clickEvent(fakeImage(mainSrc), { shiftKey: true }),
    clickEvent(fakeImage(mainSrc), { altKey: true }),
    clickEvent(fakeImage(mainSrc), { defaultPrevented: true }),
    clickEvent(fakeImage(mainSrc, true)),
    clickEvent(fakeImage('/api/image-studio/artifacts/not-valid/image')),
    clickEvent(fakeImage('/static/art_' + ART + '.png')),
    clickEvent(fakeImage('blob:http://localhost/abc')),
    clickEvent(fakeImage('https://example.com/api/image-studio/artifacts/' + ART + '/image')),
    clickEvent({ closest: () => null }),
    clickEvent(null),
  ];
  for (const negative of negativeCases) {
    listener.fn(negative);
    assert.equal(calls.openIn.length, 2);
    assert.equal(negative.prevented, 0);
    assert.equal(negative.stopped, 0);
  }

  // 围栏按钮点击：显式 sessionId 优先，打开对应作品标签。
  fenceTree.props.onClick();
  assert.equal(calls.openIn.length, 3);
  const [fenceSessionId, fenceAddress, fenceOptions] = calls.openIn[2];
  assert.equal(fenceSessionId, 'sess-fence-1');
  assert.equal(fenceAddress, `dsh-resource://image-studio/artifact/${ART}`);
  assert.equal(fenceOptions.kind, 'image-studio-artifact');

  // 卸载：样式节点移除、监听器注销。
  assert.ok(disposers.length >= 3);
  for (const dispose of disposers) dispose();
  assert.equal(doc.listeners.length, 0);
  assert.equal(doc.removedNodes.length, 1);
  assert.equal(doc.removedListeners, 1);
});

test('package.json / cordis.patch.yml / locale / docs / icon 与客户端入口一致', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, BUNDLE_ID);
  assert.equal(pkg.private, undefined);
  assert.equal(pkg.license, 'MIT');
  assert.match(pkg.repository.url, /^https:\/\/github\.com\/.+\/dsh-image-studio$/);
  assert.equal(pkg.main, 'lib/index.js');
  assert.equal(pkg.exports['.'], './lib/index.js');
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.exports['./package.json'], './package.json');
  assert.equal(pkg.icon, 'icon.svg');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  for (const dep of ['@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-sidebar-right', '@deepseek-ai/dsh-client-ui-tool']) {
    assert.ok(pkg.dsh.client.inject.includes(dep), dep);
  }
  assert.equal(pkg.scripts['build:client'], 'node tools/emit-client.mjs');
  assert.equal(pkg.scripts['check:client'], 'node tools/emit-client.mjs --check');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('lib') && pkg.files.includes('src') && pkg.files.includes('locale'));

  for (const rel of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'icon.svg', 'locale/zh.json', 'locale/en.json']) {
    assert.ok(existsSync(join(ROOT, rel)), `缺少 ${rel}`);
  }

  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /^- insert:/m);
  assert.match(patch, /id: image-studio/);
  assert.ok(patch.includes("'dsh-image-studio'"));

  for (const [lang, title] of [['zh', '图片工坊'], ['en', 'Image Studio']]) {
    const locale = JSON.parse(readFileSync(join(ROOT, 'locale', lang + '.json'), 'utf8'));
    assert.equal(locale.meta.title, title);
    assert.ok(typeof locale.meta.description === 'string' && locale.meta.description.length > 20);
    assert.ok(typeof locale.meta.detail === 'string' && locale.meta.detail.length > 0);
    assert.ok(existsSync(join(ROOT, locale.meta.detail)), `locale/${lang}.json meta.detail 指向的文件不存在`);
  }

  const icon = readFileSync(join(ROOT, 'icon.svg'), 'utf8');
  assert.ok(icon.trimStart().startsWith('<svg'));
  assert.ok(icon.includes('viewBox="0 0 256 256"'));
  assert.ok(!/<script\b/i.test(icon));
  assert.ok(!/href\s*=\s*["']https?:/i.test(icon));
  assert.ok(icon.includes('</svg>'));
});

test('包入口 lib/index.js（package.json main）转出 Host 插件的 name / inject / apply', async () => {
  const entry = await import(pathToFileURL(join(ROOT, 'lib', 'index.js')).href);
  assert.equal(entry.name, 'image-studio');
  assert.deepEqual([...entry.inject], ['tools', 'webServer']);
  assert.equal(typeof entry.apply, 'function');
});
