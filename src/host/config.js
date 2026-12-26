// 图片工坊配置中心：默认值、插件配置与环境变量覆盖的唯一入口。
// 插件配置（apply 的 config）优先级最低的覆盖层在上面，环境变量 DSH_IMAGE_STUDIO_* 最高。
import { ImageStudioError, ERROR_CODES } from './errors.js';

export const CONFIG_ENV_PREFIX = 'DSH_IMAGE_STUDIO_';

export const DEFAULT_BACKEND_CONFIG = Object.freeze({
  host: '127.0.0.1',
  ports: Object.freeze([8189, 8188]),
  autoStart: true,
  startPort: 8188,
  startupTimeoutMs: 180000,
  startupPollMs: 1000,
  comfyInstallsDir: '',
  inputDirectory: '',
  outputDirectory: '',
  uploadMaxAgeMs: 24 * 60 * 60 * 1000,
  pythonPath: '',
});

export const DEFAULT_SERVICE_CONFIG = Object.freeze({
  keepComfyOutput: false,
  runTimeoutMs: 600000,
  pollIntervalMs: 800,
  clientId: 'dsh-image-studio',
  thumbWidth: 256,
  maskMinPixels: 16,
  maskMinSide: 8,
});

export const CONFIG_ENV_NAMES = Object.freeze({
  host: 'DSH_IMAGE_STUDIO_HOST',
  ports: 'DSH_IMAGE_STUDIO_PORTS',
  autoStart: 'DSH_IMAGE_STUDIO_AUTOSTART',
  startPort: 'DSH_IMAGE_STUDIO_START_PORT',
  startupTimeoutMs: 'DSH_IMAGE_STUDIO_STARTUP_TIMEOUT_MS',
  startupPollMs: 'DSH_IMAGE_STUDIO_STARTUP_POLL_MS',
  comfyInstallsDir: 'DSH_IMAGE_STUDIO_COMFY_INSTALLS_DIR',
  inputDirectory: 'DSH_IMAGE_STUDIO_INPUT_DIRECTORY',
  outputDirectory: 'DSH_IMAGE_STUDIO_OUTPUT_DIRECTORY',
  uploadMaxAgeMs: 'DSH_IMAGE_STUDIO_UPLOAD_MAX_AGE_MS',
  pythonPath: 'DSH_IMAGE_STUDIO_PYTHON_PATH',
  keepComfyOutput: 'DSH_IMAGE_STUDIO_KEEP_COMFY_OUTPUT',
  runTimeoutMs: 'DSH_IMAGE_STUDIO_RUN_TIMEOUT_MS',
  pollIntervalMs: 'DSH_IMAGE_STUDIO_POLL_INTERVAL_MS',
  clientId: 'DSH_IMAGE_STUDIO_CLIENT_ID',
  thumbWidth: 'DSH_IMAGE_STUDIO_THUMB_WIDTH',
  maskMinPixels: 'DSH_IMAGE_STUDIO_MASK_MIN_PIXELS',
  maskMinSide: 'DSH_IMAGE_STUDIO_MASK_MIN_SIDE',
  maxAnnotationBytes: 'DSH_IMAGE_STUDIO_MAX_ANNOTATION_BYTES',
  modelMap: 'DSH_IMAGE_STUDIO_MODEL_MAP',
});

export const MODEL_MAP_FAMILIES = Object.freeze(['zimage', 'chroma', 'klein']);
export const MODEL_MAP_ROLES = Object.freeze(['unet', 'clip', 'vae']);

const BOOLEAN_KEYS = new Set(['autoStart', 'keepComfyOutput']);
const NUMBER_KEYS = new Set([
  'startPort', 'startupTimeoutMs', 'startupPollMs', 'uploadMaxAgeMs', 'runTimeoutMs',
  'pollIntervalMs', 'thumbWidth', 'maskMinPixels', 'maskMinSide', 'maxAnnotationBytes',
]);
const STRING_KEYS = new Set([
  'host', 'comfyInstallsDir', 'inputDirectory', 'outputDirectory', 'pythonPath', 'clientId',
]);

function configError(key, message) {
  return new ImageStudioError(ERROR_CODES.CONFIG_INVALID, `配置项 ${key} 非法：${message}`);
}

export function parseBooleanConfig(value, key) {
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  throw configError(key, '必须是布尔值（true/false、1/0）');
}

function parseNumberConfig(value, key) {
  const number = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(number) || number < 0) throw configError(key, '必须是非负数值');
  return number;
}

export function parsePortsConfig(value) {
  const raw = Array.isArray(value) ? value : String(value).split(/[\s,，]+/).filter(Boolean);
  if (raw.length === 0) throw configError('ports', '至少需要 1 个端口');
  const ports = raw.map((item) => Number(item));
  for (const port of ports) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw configError('ports', '端口必须是 1–65535 的整数（逗号分隔）');
    }
  }
  return Object.freeze(ports);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// modelMap 形状：{ zimage: { unet, clip, vae }, chroma: {...}, klein: {...} }
export function normalizeModelMap(value, key = 'modelMap') {
  if (value === undefined || value === null || value === '') return null;
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw configError(key, '必须是 JSON 对象，例如 {"zimage":{"unet":"filename.safetensors"}}');
    }
  }
  if (!isPlainObject(parsed)) throw configError(key, '必须是对象');
  const out = {};
  for (const family of Object.keys(parsed)) {
    if (!MODEL_MAP_FAMILIES.includes(family)) {
      throw configError(key, `未知模型族 ${family}（可选 ${MODEL_MAP_FAMILIES.join('/')}）`);
    }
    const familyMap = parsed[family];
    if (!isPlainObject(familyMap)) throw configError(key, `${family} 必须是对象`);
    const normalized = {};
    for (const role of Object.keys(familyMap)) {
      if (!MODEL_MAP_ROLES.includes(role)) {
        throw configError(key, `${family} 的未知字段 ${role}（可选 ${MODEL_MAP_ROLES.join('/')}）`);
      }
      const name = familyMap[role];
      if (name === undefined || name === null || name === '') continue;
      if (typeof name !== 'string') throw configError(key, `${family}.${role} 必须是字符串`);
      normalized[role] = name.trim();
    }
    out[family] = Object.freeze(normalized);
  }
  return Object.freeze(out);
}

function mergeModelMaps(base, extra) {
  if (!base) return extra ?? null;
  if (!extra) return base;
  const out = {};
  for (const family of MODEL_MAP_FAMILIES) {
    out[family] = Object.freeze({ ...(base[family] ?? {}), ...(extra[family] ?? {}) });
  }
  return Object.freeze(out);
}

function readEnv(env, key) {
  if (!env || typeof env !== 'object') return undefined;
  const value = env[CONFIG_ENV_NAMES[key]];
  return value === undefined || value === null || String(value).trim() === '' ? undefined : value;
}

function coerceField(value, key) {
  if (BOOLEAN_KEYS.has(key)) return parseBooleanConfig(value, key);
  if (key === 'ports') return parsePortsConfig(value);
  if (NUMBER_KEYS.has(key)) return parseNumberConfig(value, key);
  if (STRING_KEYS.has(key)) return String(value).trim();
  return value;
}

// 返回 { backend, service } 两组已归一化、已冻结的配置。
export function resolveImageStudioConfig(pluginConfig = {}, env = process.env) {
  const source = isPlainObject(pluginConfig) ? pluginConfig : {};
  const backend = {};
  for (const key of Object.keys(DEFAULT_BACKEND_CONFIG)) {
    const picked = source[key] !== undefined ? source[key] : DEFAULT_BACKEND_CONFIG[key];
    const envValue = readEnv(env, key);
    backend[key] = coerceField(envValue !== undefined ? envValue : picked, key);
  }
  const service = {};
  for (const key of Object.keys(DEFAULT_SERVICE_CONFIG)) {
    const picked = source[key] !== undefined ? source[key] : DEFAULT_SERVICE_CONFIG[key];
    const envValue = readEnv(env, key);
    service[key] = coerceField(envValue !== undefined ? envValue : picked, key);
  }
  const annotationBytes = readEnv(env, 'maxAnnotationBytes') ?? source.maxAnnotationBytes;
  if (annotationBytes !== undefined) service.maxAnnotationBytes = parseNumberConfig(annotationBytes, 'maxAnnotationBytes');
  const pluginModelMap = normalizeModelMap(source.modelMap, 'modelMap');
  const envModelMap = readEnv(env, 'modelMap');
  const envParsed = envModelMap === undefined ? null : normalizeModelMap(envModelMap, CONFIG_ENV_NAMES.modelMap);
  service.modelMap = mergeModelMaps(pluginModelMap, envParsed) ?? Object.freeze({});
  return Object.freeze({ backend: Object.freeze(backend), service: Object.freeze(service) });
}
