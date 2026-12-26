#!/usr/bin/env node
// 零依赖客户端 bundle 生成器：只使用 node:fs / node:path / node:url，由 DSH 自带 Electron Node 运行。
// 把 src/shared 与 src/client 的 ESM 源文件按固定顺序内联为一个经典模块，交给 window.__ModuleLoader__.load。
// 用法：node tools/emit-client.mjs           生成 lib/client.js
//       node tools/emit-client.mjs --check   仅校验 lib/client.js 与源码同步（不同步时退出码 1）
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { posix } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = resolve(HERE, '..');
export const SRC_ROOT = join(PROJECT_ROOT, 'src');
export const OUT_FILE = join(PROJECT_ROOT, 'lib', 'client.js');
export const BUNDLE_ID = 'dsh-image-studio';

// 固定顺序：共享纯模块在前，其后为客户端模块，入口 client/index.js 最后执行。
export const MODULE_ORDER = Object.freeze([
  'shared/normalize.js',
  'shared/geometry.js',
  'shared/wait-machine.js',
  'shared/manifest.js',
  'client/labels.js',
  'client/pure.js',
  'client/fence.js',
  'client/api.js',
  'client/overlay.js',
  'client/export.js',
  'client/toolview.js',
  'client/panel.js',
  'client/styles.js',
  'client/index.js',
]);

export const EXTERNAL_MODULES = Object.freeze(['react']);

function fail(moduleId, message) {
  throw new Error(`emit-client: ${moduleId}: ${message}`);
}

// 解析相对导入或允许的裸导入（仅 react）。
export function resolveImportSpecifier(importerId, spec) {
  if (typeof spec !== 'string' || spec.length === 0) fail(importerId, '导入路径为空');
  if (EXTERNAL_MODULES.includes(spec)) return { external: true, id: spec };
  if (!spec.startsWith('.')) {
    fail(importerId, `不支持的裸导入 "${spec}"（bundle 内只允许 ${EXTERNAL_MODULES.join('、')}）`);
  }
  const resolved = posix.normalize(posix.join(posix.dirname(importerId), spec));
  if (!MODULE_ORDER.includes(resolved)) {
    fail(importerId, `相对导入 "${spec}" 解析为 "${resolved}"，不在 MODULE_ORDER 中`);
  }
  return { external: false, id: resolved };
}

function isImportComplete(text) {
  return /from\s*['"][^'"]+['"]\s*;?\s*$/.test(text) || /^import\s*['"][^'"]+['"]\s*;?\s*$/.test(text);
}

// 将单文件 ESM 源码转换为模块工厂函数体（module, exports, __require 作用域内）。
// 仅支持本项目实际使用的语法子集：跨行 import {a, b as c} from '...'、import * as ns from '...'、
// import '...' 副作用导入，以及行首 export const|let|var|function|async function|class|export { ... }。
export function transformModule(source, moduleId = '<anonymous>') {
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const body = [];
  const imports = [];
  const exports = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^import\b/.test(line)) {
      let stmt = line;
      while (!isImportComplete(stmt)) {
        i += 1;
        if (i >= lines.length) fail(moduleId, '未闭合的 import 语句');
        stmt += '\n' + lines[i];
      }
      const normalized = stmt.replace(/\s+/g, ' ').trim();
      let m;
      if ((m = /^import\s*['"]([^'"]+)['"]\s*;?$/.exec(normalized))) {
        const target = resolveImportSpecifier(moduleId, m[1]);
        imports.push(m[1]);
        body.push(`__require(${JSON.stringify(target.id)});`);
      } else if ((m = /^import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]\s*;?$/.exec(normalized))) {
        const target = resolveImportSpecifier(moduleId, m[2]);
        imports.push(m[2]);
        body.push(`const ${m[1]} = __require(${JSON.stringify(target.id)});`);
      } else if ((m = /^import\s*\{([\s\S]*)\}\s*from\s*['"]([^'"]+)['"]\s*;?$/.exec(normalized))) {
        const target = resolveImportSpecifier(moduleId, m[2]);
        const bindings = m[1].split(',').map((part) => part.trim()).filter(Boolean).map((item) => {
          const mm = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(item);
          if (!mm) fail(moduleId, `不支持的 import 绑定 "${item}"`);
          return mm[2] ? `${mm[1]}: ${mm[2]}` : mm[1];
        });
        imports.push(m[2]);
        body.push(`const { ${bindings.join(', ')} } = __require(${JSON.stringify(target.id)});`);
      } else {
        fail(moduleId, `不支持的 import 形态：${normalized.slice(0, 140)}`);
      }
    } else if (/^export\b/.test(line)) {
      let m;
      if ((m = /^export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line))) {
        body.push(line.replace(/^export\s+/, ''));
        exports.push({ exported: m[2], local: m[2] });
      } else if ((m = /^export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line))) {
        body.push(line.replace(/^export\s+/, ''));
        exports.push({ exported: m[1], local: m[1] });
      } else if ((m = /^export\s+class\s+([A-Za-z_$][\w$]*)/.exec(line))) {
        body.push(line.replace(/^export\s+/, ''));
        exports.push({ exported: m[1], local: m[1] });
      } else if (/^export\s*\{/.test(line)) {
        let stmt = line;
        while (!stmt.slice(stmt.indexOf('{') + 1).includes('}')) {
          i += 1;
          if (i >= lines.length) fail(moduleId, '未闭合的 export 列表');
          stmt += '\n' + lines[i];
        }
        if (/from\s*['"]/.test(stmt)) fail(moduleId, '不支持 re-export（export { ... } from "..."）');
        const inner = stmt.slice(stmt.indexOf('{') + 1, stmt.lastIndexOf('}'));
        for (const item of inner.split(',').map((s) => s.trim()).filter(Boolean)) {
          const mm = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(item);
          if (!mm) fail(moduleId, `不支持的导出项 "${item}"`);
          exports.push({ exported: mm[2] || mm[1], local: mm[1] });
        }
      } else {
        fail(moduleId, `不支持的 export 形态：${line.slice(0, 140)}`);
      }
    } else {
      body.push(line);
    }
    i += 1;
  }

  const seen = new Set();
  for (const item of exports) {
    if (seen.has(item.exported)) fail(moduleId, `重复导出 "${item.exported}"`);
    seen.add(item.exported);
  }
  const out = [...body];
  if (exports.length > 0) {
    out.push('');
    out.push('/* ---- exports ---- */');
    for (const item of exports) out.push(`exports[${JSON.stringify(item.exported)}] = ${item.local};`);
  }
  const code = out.join('\n');
  for (const rawLine of code.split('\n')) {
    if (/^(import|export)\b/.test(rawLine)) {
      fail(moduleId, `转换后仍残留模块语句：${rawLine.slice(0, 100)}`);
    }
  }
  return { code, imports, exports };
}

function indentBlock(text, spaces) {
  const pad = ' '.repeat(spaces);
  return text.split('\n').map((line) => (line.length > 0 ? pad + line : line)).join('\n');
}

// 把全部模块源码拼装成可被浏览器加载器接受的经典脚本。
export function buildBundle(sources, { bundleId = BUNDLE_ID, moduleOrder = MODULE_ORDER } = {}) {
  for (const moduleId of moduleOrder) {
    if (typeof sources?.[moduleId] !== 'string') {
      throw new Error(`emit-client: 缺少模块源码 ${moduleId}`);
    }
  }
  const chunks = [];
  chunks.push('/* 自动生成文件：由 tools/emit-client.mjs 从 src/shared 与 src/client 内联而成，请勿手改。 */');
  chunks.push('(function () {');
  chunks.push('  \'use strict\';');
  chunks.push('  var loader = typeof window !== \'undefined\' ? window.__ModuleLoader__ : undefined;');
  chunks.push('  if (!loader || typeof loader.load !== \'function\') {');
  chunks.push('    throw new Error(\'dsh-image-studio client bundle: window.__ModuleLoader__ is not available\');');
  chunks.push('  }');
  chunks.push('  loader.load({');
  chunks.push(`    id: ${JSON.stringify(bundleId)},`);
  chunks.push('    factory: function (require) {');
  chunks.push('      var module = { exports: {} };');
  chunks.push('      var exports = module.exports;');
  chunks.push('      Object.defineProperty(exports, Symbol.toStringTag, { value: \'Module\' });');
  chunks.push('      var __definitions = Object.create(null);');
  chunks.push('      var __cache = Object.create(null);');
  chunks.push('      var __external = Object.create(null);');
  chunks.push('      function __define(id, factory) { __definitions[id] = factory; }');
  chunks.push('      function __require(id) {');
  chunks.push('        if (id === \'react\') {');
  chunks.push('          if (!__external[id]) __external[id] = require(id);');
  chunks.push('          return __external[id];');
  chunks.push('        }');
  chunks.push('        var cached = __cache[id];');
  chunks.push('        if (cached) return cached.exports;');
  chunks.push('        var factory = __definitions[id];');
  chunks.push('        if (typeof factory !== \'function\') throw new Error(\'dsh-image-studio client module not found: \' + id);');
  chunks.push('        var mod = { exports: {} };');
  chunks.push('        __cache[id] = mod;');
  chunks.push('        factory(mod, mod.exports, __require);');
  chunks.push('        return mod.exports;');
  chunks.push('      }');
  for (const moduleId of moduleOrder) {
    const { code } = transformModule(sources[moduleId], moduleId);
    chunks.push('');
    chunks.push(`      /* ================= ${moduleId} ================= */`);
    chunks.push(`      __define(${JSON.stringify(moduleId)}, function (module, exports, __require) {`);
    chunks.push(indentBlock(code, 8));
    chunks.push('      });');
  }
  chunks.push('');
  chunks.push('      var entry = __require(\'client/index.js\');');
  chunks.push('      exports.inject = entry.inject;');
  chunks.push('      exports.apply = entry.apply;');
  chunks.push('      return module.exports;');
  chunks.push('    }');
  chunks.push('  });');
  chunks.push('})();');
  chunks.push('');
  return chunks.join('\n');
}

export function readSources(srcRoot = SRC_ROOT, moduleOrder = MODULE_ORDER) {
  const sources = {};
  for (const moduleId of moduleOrder) {
    sources[moduleId] = readFileSync(join(srcRoot, moduleId), 'utf8');
  }
  return sources;
}

export function generateClientBundle(srcRoot = SRC_ROOT, moduleOrder = MODULE_ORDER) {
  return buildBundle(readSources(srcRoot, moduleOrder), { moduleOrder });
}

function main(argv) {
  const checkOnly = argv.includes('--check');
  const output = generateClientBundle();
  if (checkOnly) {
    if (!existsSync(OUT_FILE)) {
      console.error('lib/client.js 不存在；请先运行 node tools/emit-client.mjs');
      process.exitCode = 1;
      return;
    }
    const current = readFileSync(OUT_FILE, 'utf8');
    if (current !== output) {
      console.error('lib/client.js 与 src 源码不同步；请重新运行 node tools/emit-client.mjs');
      process.exitCode = 1;
      return;
    }
    console.log(`lib/client.js 已与源码同步（${MODULE_ORDER.length} 个模块，${Buffer.byteLength(output, 'utf8')} 字节）。`);
    return;
  }
  mkdirSync(dirname(OUT_FILE), { recursive: true });
  writeFileSync(OUT_FILE, output, 'utf8');
  console.log(`已生成 lib/client.js（${MODULE_ORDER.length} 个模块，${Buffer.byteLength(output, 'utf8')} 字节）。`);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error?.stack || String(error));
    process.exitCode = 1;
  }
}
