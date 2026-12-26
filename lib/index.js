// 包入口（package.json main / exports["."]）：转出 Host 插件模块，实现位于 src/host/index.js。
// 浏览器端入口在 lib/client.js（由 tools/emit-client.mjs 生成，路径 ./client）。
export { name, inject, apply } from '../src/host/index.js';
