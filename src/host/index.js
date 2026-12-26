// 图片工坊 Host 插件入口：组装存储、ComfyUI 后端管理、核心服务、私有路由与两个工具。
// 命名导出（不要与 default 混用）；apply 不同步抛错，资源经 ctx.effect 在卸载时回收。
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { promises as nodeFs } from 'node:fs';
import { resolveImageStudioDataDir } from './paths.js';
import { createArtifactStore } from './artifact-store.js';
import { createBackendManager, findComfyInstall } from './backend-manager.js';
import { createImageOps } from './image-ops.js';
import { createImageStudioService } from './service.js';
import { registerImageStudioRoutes } from './routes.js';
import { createImageStudioToolDefinitions } from './tools.js';
import { ImageStudioError, ERROR_CODES } from './errors.js';
import { resolveImageStudioConfig } from './config.js';

export const name = 'image-studio';
export const inject = ['tools', 'webServer'];

const GC_INTERVAL_MS = 60 * 60 * 1000;
const STARTUP_GC_DELAY_MS = 5000;
const HERE = dirname(fileURLToPath(import.meta.url));

function makeLogFunction(logger) {
  return (message) => {
    try {
      if (logger && typeof logger.info === 'function') logger.info(message);
      else if (logger && typeof logger.log === 'function') logger.log(message);
    } catch {
      // 忽略日志失败。
    }
  };
}

export function apply(ctx, config = {}) {
  let logger = null;
  try {
    logger = typeof ctx?.logger === 'function' ? ctx.logger('image-studio') : null;
  } catch {
    logger = null;
  }
  try {
    mount(ctx, config ?? {}, logger);
  } catch (error) {
    try {
      if (logger && typeof logger.error === 'function') logger.error(`[image-studio] 插件初始化失败：${error?.stack || error}`);
      else console.error('[image-studio] 插件初始化失败', error);
    } catch {
      // 忽略日志失败。
    }
  }
}

function mount(ctx, config, logger) {
  if (!ctx || typeof ctx.effect !== 'function') throw new TypeError('ctx 非法');
  const log = makeLogFunction(logger);
  const dataDir = resolveImageStudioDataDir({ dataDir: config.dataDir, dshHome: config.dshHome });
  const studioConfig = resolveImageStudioConfig(config);
  const store = createArtifactStore({ dataDir });
  const backend = createBackendManager({
    config: studioConfig.backend,
    dataDir,
    log,
  });
  const scriptPath = join(HERE, 'image-ops.py');
  let opsInstance = null;
  const opsFactory = async () => {
    if (opsInstance) return opsInstance;
    let pythonPath = backend.config.pythonPath;
    if (!pythonPath) {
      const install = await findComfyInstall(backend.config.comfyInstallsDir, nodeFs, process.platform);
      pythonPath = install?.pythonPath ?? '';
    }
    if (!pythonPath) {
      throw new ImageStudioError(
        ERROR_CODES.PYTHON_UNAVAILABLE,
        '未找到 ComfyUI 的 Python 环境（venv），无法执行局部裁切/贴回/缩略图等像素处理。请配置 comfyInstallsDir 或 pythonPath（环境变量 DSH_IMAGE_STUDIO_PYTHON_PATH）。',
      );
    }
    opsInstance = createImageOps({ pythonPath, scriptPath });
    return opsInstance;
  };
  const service = createImageStudioService({
    config: studioConfig.service,
    store,
    backend,
    getAttachments: () => (typeof ctx.get === 'function' ? ctx.get('attachments') : undefined),
    opsFactory,
    log,
  });

  ctx.effect(
    () => registerImageStudioRoutes(ctx.webServer, service, { log }),
    'image-studio: private routes',
  );

  for (const tool of createImageStudioToolDefinitions(service)) {
    ctx.effect(
      () => ctx.tools.register(tool),
      `image-studio: tool ${tool.name}`,
    );
  }

  ctx.effect(() => {
    const runGc = () => {
      if (service.isBusy()) return;
      const inputDir = backend.getCurrent()?.inputDir ?? backend.config.inputDirectory;
      Promise.resolve()
        .then(() => backend.gcUploads({ nowMs: Date.now(), inputDir }))
        .catch((error) => log(`上传目录 GC 失败（忽略）：${error?.message || String(error)}`));
    };
    const startupTimer = setTimeout(runGc, STARTUP_GC_DELAY_MS);
    if (typeof startupTimer.unref === 'function') startupTimer.unref();
    const interval = setInterval(runGc, GC_INTERVAL_MS);
    if (typeof interval.unref === 'function') interval.unref();
    return () => {
      clearTimeout(startupTimer);
      clearInterval(interval);
      Promise.resolve()
        .then(() => backend.stopOwned())
        .catch((error) => log(`停止自有 ComfyUI 进程失败：${error?.message || String(error)}`));
    };
  }, 'image-studio: gc and backend lifecycle');

  log(`图片工坊已加载，数据目录：${dataDir}`);
}
