// Host 配置中心单元测试：默认值、插件配置、环境变量与 modelMap 归一化。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIG_ENV_PREFIX,
  CONFIG_ENV_NAMES,
  DEFAULT_BACKEND_CONFIG,
  DEFAULT_SERVICE_CONFIG,
  MODEL_MAP_FAMILIES,
  MODEL_MAP_ROLES,
  normalizeModelMap,
  parseBooleanConfig,
  parsePortsConfig,
  resolveImageStudioConfig,
} from '../src/host/config.js';

test('配置默认值不含任何本机路径，且 pythonPath 默认为空', () => {
  assert.equal(CONFIG_ENV_PREFIX, 'DSH_IMAGE_STUDIO_');
  assert.ok(Object.isFrozen(DEFAULT_BACKEND_CONFIG));
  assert.ok(Object.isFrozen(DEFAULT_SERVICE_CONFIG));
  assert.equal(DEFAULT_BACKEND_CONFIG.comfyInstallsDir, '');
  assert.equal(DEFAULT_BACKEND_CONFIG.inputDirectory, '');
  assert.equal(DEFAULT_BACKEND_CONFIG.outputDirectory, '');
  assert.equal(DEFAULT_BACKEND_CONFIG.pythonPath, '');
  assert.deepEqual(DEFAULT_BACKEND_CONFIG.ports, [8189, 8188]);
  assert.ok(!JSON.stringify(DEFAULT_BACKEND_CONFIG).includes(':\\\\'));
});

test('resolveImageStudioConfig 返回冻结的 backend/service 且 service.modelMap 默认空对象', () => {
  const resolved = resolveImageStudioConfig({}, {});
  assert.ok(Object.isFrozen(resolved));
  assert.ok(Object.isFrozen(resolved.backend));
  assert.ok(Object.isFrozen(resolved.service));
  assert.equal(resolved.backend.host, '127.0.0.1');
  assert.equal(resolved.service.runTimeoutMs, 600000);
  assert.deepEqual(resolved.service.modelMap, {});
  assert.equal('maxAnnotationBytes' in resolved.service, false);
});

test('插件 config 生效，环境变量优先级最高，空环境变量不覆盖', () => {
  const env = {
    DSH_IMAGE_STUDIO_HOST: '0.0.0.0',
    DSH_IMAGE_STUDIO_PORTS: '9000, 9001',
    DSH_IMAGE_STUDIO_AUTOSTART: 'false',
    DSH_IMAGE_STUDIO_RUN_TIMEOUT_MS: '1234',
    DSH_IMAGE_STUDIO_PYTHON_PATH: '/opt/comfy/bin/python',
    DSH_IMAGE_STUDIO_INPUT_DIRECTORY: '',
  };
  const resolved = resolveImageStudioConfig(
    { host: '127.0.0.2', autoStart: true, runTimeoutMs: 999, inputDirectory: '/plugin/input' },
    env,
  );
  assert.equal(resolved.backend.host, '0.0.0.0');
  assert.deepEqual(resolved.backend.ports, [9000, 9001]);
  assert.equal(resolved.backend.autoStart, false);
  assert.equal(resolved.backend.pythonPath, '/opt/comfy/bin/python');
  assert.equal(resolved.backend.inputDirectory, '/plugin/input');
  assert.equal(resolved.service.runTimeoutMs, 1234);
});

test('parsePortsConfig 支持数组与中英文分隔文本，并拒绝非法端口', () => {
  assert.deepEqual(parsePortsConfig('8189,8188'), [8189, 8188]);
  assert.deepEqual(parsePortsConfig('8189， 8188 9000'), [8189, 8188, 9000]);
  assert.deepEqual(parsePortsConfig([8189, '8188']), [8189, 8188]);
  assert.throws(() => parsePortsConfig(''), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => parsePortsConfig('0'), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => parsePortsConfig('65536'), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => parsePortsConfig('abc'), (e) => e.code === 'CONFIG_INVALID');
});

test('parseBooleanConfig 与非法配置错误码', () => {
  assert.equal(parseBooleanConfig(true, 'autoStart'), true);
  assert.equal(parseBooleanConfig('YES', 'autoStart'), true);
  assert.equal(parseBooleanConfig('0', 'autoStart'), false);
  assert.throws(() => parseBooleanConfig('maybe', 'autoStart'), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => resolveImageStudioConfig({ runTimeoutMs: 'abc' }, {}), (e) => e.code === 'CONFIG_INVALID');
});

test('normalizeModelMap 接受对象与 JSON 字符串并校验族/角色', () => {
  assert.deepEqual(MODEL_MAP_FAMILIES, ['zimage', 'chroma', 'klein']);
  assert.deepEqual(MODEL_MAP_ROLES, ['unet', 'clip', 'vae']);
  const map = normalizeModelMap('{"zimage":{"unet":" z-image.safetensors ","clip":"clip.safetensors"},"klein":{"vae":"flux2-vae.safetensors"}}');
  assert.deepEqual(map.zimage, { unet: 'z-image.safetensors', clip: 'clip.safetensors' });
  assert.deepEqual(map.klein, { vae: 'flux2-vae.safetensors' });
  assert.ok(Object.isFrozen(map));
  assert.equal(normalizeModelMap(''), null);
  assert.throws(() => normalizeModelMap('{bad'), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => normalizeModelMap({ foo: {} }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => normalizeModelMap({ zimage: { bogus: 'x' } }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => normalizeModelMap({ zimage: { unet: 3 } }), (e) => e.code === 'CONFIG_INVALID');
});

test('modelMap 合并：插件配置为底，DSH_IMAGE_STUDIO_MODEL_MAP 覆盖同名角色', () => {
  const resolved = resolveImageStudioConfig(
    { modelMap: { zimage: { unet: 'plugin.safetensors', clip: 'plugin-clip.safetensors' }, chroma: { vae: 'ae.safetensors' } } },
    { DSH_IMAGE_STUDIO_MODEL_MAP: '{"zimage":{"unet":"env.safetensors"}}' },
  );
  assert.equal(resolved.service.modelMap.zimage.unet, 'env.safetensors');
  assert.equal(resolved.service.modelMap.zimage.clip, 'plugin-clip.safetensors');
  assert.equal(resolved.service.modelMap.chroma.vae, 'ae.safetensors');
  assert.throws(() => resolveImageStudioConfig({}, { DSH_IMAGE_STUDIO_MODEL_MAP: '[]' }), (e) => e.code === 'CONFIG_INVALID');
});

test('CONFIG_ENV_NAMES 为所有配置项提供唯一的 DSH_IMAGE_STUDIO_ 名称', () => {
  const names = Object.values(CONFIG_ENV_NAMES);
  assert.equal(new Set(names).size, names.length);
  for (const key of [...Object.keys(DEFAULT_BACKEND_CONFIG), ...Object.keys(DEFAULT_SERVICE_CONFIG), 'maxAnnotationBytes', 'modelMap']) {
    assert.ok(key in CONFIG_ENV_NAMES, key);
  }
  for (const name of names) assert.ok(name.startsWith(CONFIG_ENV_PREFIX));
});
