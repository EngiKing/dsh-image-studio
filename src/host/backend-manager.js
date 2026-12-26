// ComfyUI 后端生命周期管理：探测、自启动、孤儿进程接管、精确回收与上传目录 GC。
import { spawn as nodeSpawn, execFile as nodeExecFile } from 'node:child_process';
import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createComfyClient } from './comfy-client.js';
import { ImageStudioError, ERROR_CODES, abortError, isAbortError } from './errors.js';
import { DEFAULT_BACKEND_CONFIG } from './config.js';

export const UPLOAD_SUBDIR_PREFIX = 'image-studio-tmp';
export const UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const PID_RECORD_FILE = 'backend.pid';

export { DEFAULT_BACKEND_CONFIG } from './config.js';

function defaultSleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function pathExists(fs, target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

// 上传子目录：input/image-studio-tmp/<runNonce>/
export function uploadSubfolderFor(nonce) {
  const safe = String(nonce).replace(/[^A-Za-z0-9_-]/g, '');
  return `${UPLOAD_SUBDIR_PREFIX}/${safe}`;
}

export function parseProcessCreationDate(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const wired = /\/Date\((-?\d+)\)\//.exec(value);
    if (wired) return Number(wired[1]);
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (value && typeof value === 'object' && 'value' in value) return parseProcessCreationDate(value.value);
  return null;
}

function normalizeForMatch(text) {
  return String(text).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

// 判断 pid 记录是否指向“自家遗留的 ComfyUI 进程”：命令行含 mainPy 与 --port，且创建时间一致。
export function isOwnedProcessRecord(record, processInfo) {
  if (!record || !processInfo) return false;
  if (typeof record.pid !== 'number') return false;
  if (processInfo.pid !== undefined && Number(processInfo.pid) !== record.pid) return false;
  const commandLine = typeof processInfo.commandLine === 'string' ? processInfo.commandLine : '';
  if (commandLine.length === 0) return false;
  if (typeof record.mainPy !== 'string' || record.mainPy.length === 0) return false;
  if (!normalizeForMatch(commandLine).includes(normalizeForMatch(record.mainPy))) return false;
  const port = Number(record.port);
  if (!Number.isInteger(port) || port <= 0) return false;
  const portPattern = new RegExp(`--port(?:=|\\s+)${port}(?:\\s|$)`);
  if (!portPattern.test(commandLine)) return false;
  // 创建时间缺失、非法或不一致时一律不接管：宁可放弃回收，也不能承担 PID 复用误杀的风险。
  if (record.processCreationTime === null || record.processCreationTime === undefined) return false;
  const recorded = parseProcessCreationDate(record.processCreationTime);
  const actual = processInfo.creationDateMs ?? parseProcessCreationDate(processInfo.creationDate);
  if (recorded === null || actual === null) return false;
  if (Math.abs(recorded - actual) > 2000) return false;
  return true;
}

export async function findComfyInstall(installsDir, fs = nodeFs, platform = process.platform) {
  let entries;
  try {
    entries = await fs.readdir(installsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const instanceDir = join(installsDir, name);
    const comfyRoot = join(instanceDir, 'ComfyUI');
    const mainPy = join(comfyRoot, 'main.py');
    const pythonPath = platform === 'win32'
      ? join(comfyRoot, '.venv', 'Scripts', 'python.exe')
      : join(comfyRoot, '.venv', 'bin', 'python');
    if ((await pathExists(fs, mainPy)) && (await pathExists(fs, pythonPath))) {
      return Object.freeze({ instanceDir, comfyRoot, mainPy, pythonPath });
    }
  }
  return null;
}

export function buildStartArgs({ mainPy, port, host, inputDirectory, outputDirectory }) {
  return [
    mainPy,
    '--port', String(port),
    '--listen', host,
    '--disable-auto-launch',
    '--input-directory', inputDirectory,
    '--output-directory', outputDirectory,
  ];
}

// 从 /system_stats 的 system.argv 解析外部实例的输入/输出目录（无法确定时返回 null）。
export function resolveDirsFromSystemStats(stats) {
  const argv = stats?.system?.argv;
  if (!Array.isArray(argv) || argv.length === 0) return null;
  const strings = argv.map((item) => String(item));
  const mainPy = strings.find((item) => /(^|[\\/])main\.py$/i.test(item)) ?? null;
  let comfyRoot = null;
  if (mainPy) {
    const normalized = mainPy.replace(/\\/g, '/');
    comfyRoot = normalized.slice(0, normalized.lastIndexOf('/'));
    if (comfyRoot === '') comfyRoot = null;
  }
  function valueOf(flag) {
    for (let i = 0; i < strings.length; i += 1) {
      const item = strings[i];
      if (item === flag) return i + 1 < strings.length ? strings[i + 1] : null;
      if (item.startsWith(`${flag}=`)) return item.slice(flag.length + 1);
    }
    return null;
  }
  function resolveDir(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const text = String(raw);
    if (/^[A-Za-z]:[\\/]/.test(text) || text.startsWith('/') || text.startsWith('\\\\')) return text;
    if (!comfyRoot) return null;
    return `${comfyRoot}/${text.replace(/\\/g, '/')}`;
  }
  const inputRaw = valueOf('--input-directory');
  const outputRaw = valueOf('--output-directory');
  return Object.freeze({
    mainPy,
    comfyRoot,
    inputDir: resolveDir(inputRaw),
    outputDir: resolveDir(outputRaw),
  });
}

function defaultInspectProcess(execFileImpl, platform = process.platform) {
  if (platform !== 'win32') {
    // 非 Windows 没有 Win32_Process，孤儿进程校验直接跳过，不调用 powershell。
    return async function inspectProcess() {
      return null;
    };
  }
  return function inspectProcess(pid) {
    return new Promise((resolvePromise) => {
      const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { [pscustomobject]@{ ProcessId = $p.ProcessId; CommandLine = $p.CommandLine; CreationDate = $p.CreationDate } | ConvertTo-Json -Compress }`;
      try {
        execFileImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000, windowsHide: true }, (error, stdout) => {
          if (error) {
            resolvePromise(null);
            return;
          }
          const text = String(stdout ?? '').trim();
          if (text.length === 0) {
            resolvePromise(null);
            return;
          }
          try {
            const parsed = JSON.parse(text);
            resolvePromise({
              pid: Number(parsed.ProcessId),
              commandLine: typeof parsed.CommandLine === 'string' ? parsed.CommandLine : '',
              creationDateMs: parseProcessCreationDate(parsed.CreationDate),
            });
          } catch {
            resolvePromise(null);
          }
        });
      } catch {
        resolvePromise(null);
      }
    });
  };
}

// Windows 下 .venv\Scripts\python.exe 是启动器：真正监听端口的服务进程是它的子进程。
// 只用 process.kill(pid) 会留下孤儿服务，因此回收自家后端必须按进程树终止（taskkill /T /F）。
export function createProcessTreeKiller(execFileImpl = nodeExecFile, fallbackKill = () => false, platform = process.platform) {
  return function killProcessTree(pid) {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(false);
    if (platform !== 'win32') {
      try {
        return Promise.resolve(Boolean(fallbackKill(pid)));
      } catch {
        return Promise.resolve(false);
      }
    }
    return new Promise((resolvePromise) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolvePromise(value);
      };
      const fallback = () => {
        let result = false;
        try {
          result = Boolean(fallbackKill(pid));
        } catch {
          result = false;
        }
        finish(result);
      };
      try {
        execFileImpl('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 15000, windowsHide: true }, (error) => {
          if (!error) {
            finish(true);
            return;
          }
          fallback();
        });
      } catch {
        fallback();
      }
    });
  };
}

export function createBackendManager({
  config = {},
  dataDir,
  fs = nodeFs,
  spawnImpl = nodeSpawn,
  execFileImpl = nodeExecFile,
  platform = process.platform,
  clientFactory = createComfyClient,
  fetchImpl,
  now = Date.now,
  sleep = defaultSleep,
  generateNonce = randomUUID,
  inspectProcess = defaultInspectProcess(execFileImpl, platform),
  killTreeImpl,
  log = () => {},
} = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) throw new TypeError('dataDir 必填');
  const cfg = Object.freeze({ ...DEFAULT_BACKEND_CONFIG, ...config });
  const pidFile = join(dataDir, PID_RECORD_FILE);
  const state = { current: null };
  let starting = null;
  let platformNoticeLogged = false;

  function publicInfo(info) {
    if (!info) return null;
    return Object.freeze({
      baseUrl: info.baseUrl,
      port: info.port,
      client: info.client,
      owned: info.owned,
      inputDir: info.inputDir ?? null,
      outputDir: info.outputDir ?? null,
      pid: info.pid ?? null,
      stats: info.stats ?? null,
    });
  }

  async function readPidRecord() {
    let text;
    try {
      text = await fs.readFile(pidFile, 'utf8');
    } catch {
      return null;
    }
    try {
      const record = JSON.parse(text);
      return record && typeof record === 'object' ? record : null;
    } catch {
      return null;
    }
  }

  async function writePidRecord(record) {
    await fs.mkdir(dataDir, { recursive: true });
    const tmp = `${pidFile}.${generateNonce()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(record, null, 2), 'utf8');
    await fs.rename(tmp, pidFile);
  }

  async function deletePidRecord() {
    try {
      await fs.unlink(pidFile);
    } catch (error) {
      if (error?.code !== 'ENOENT') log(`删除 backend.pid 失败：${error?.message || String(error)}`);
    }
  }

  async function probePort(port, signal) {
    if (signal?.aborted) throw abortError();
    const baseUrl = `http://${cfg.host}:${port}`;
    const client = clientFactory({ baseUrl, ...(fetchImpl ? { fetchImpl } : {}) });
    try {
      const stats = await client.systemStats(signal);
      return { port, baseUrl, client, stats };
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw abortError();
      return null;
    }
  }

  async function probe(signal) {
    for (const port of cfg.ports) {
      const found = await probePort(port, signal);
      if (found) return found;
    }
    return null;
  }

  function killExactPid(pid) {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid);
      return true;
    } catch (error) {
      if (error?.code === 'ESRCH') return false;
      log(`停止进程 ${pid} 失败：${error?.message || String(error)}`);
      return false;
    }
  }

  const killTree = typeof killTreeImpl === 'function'
    ? killTreeImpl
    : createProcessTreeKiller(execFileImpl, (pid) => killExactPid(pid), platform);

  async function startBackend({ signal } = {}) {
    if (signal?.aborted) throw abortError();
    const install = await findComfyInstall(cfg.comfyInstallsDir, fs, platform);
    if (!install) {
      throw new ImageStudioError(
        ERROR_CODES.BACKEND_START_FAILED,
        `未找到可用的 ComfyUI 安装（${cfg.comfyInstallsDir || '未配置 comfyInstallsDir'} 下缺少 ComfyUI/main.py 或虚拟环境 Python）。请先启动 ComfyUI Desktop，或设置插件配置 comfyInstallsDir（环境变量 DSH_IMAGE_STUDIO_COMFY_INSTALLS_DIR）。`,
      );
    }
    const port = cfg.startPort;
    const args = buildStartArgs({
      mainPy: install.mainPy,
      port,
      host: cfg.host,
      inputDirectory: cfg.inputDirectory,
      outputDirectory: cfg.outputDirectory,
    });
    let child;
    try {
      child = spawnImpl(install.pythonPath, args, { cwd: install.comfyRoot, windowsHide: true, stdio: 'ignore' });
    } catch (error) {
      throw new ImageStudioError(ERROR_CODES.BACKEND_START_FAILED, `启动 ComfyUI 进程失败：${error?.message || String(error)}`);
    }
    if (!child || typeof child.pid !== 'number') {
      throw new ImageStudioError(ERROR_CODES.BACKEND_START_FAILED, '启动 ComfyUI 进程失败：未获得进程号');
    }
    let exited = false;
    let exitCode = null;
    if (typeof child.on === 'function') {
      child.on('exit', (code) => {
        exited = true;
        exitCode = code;
      });
    } else if (typeof child.once === 'function') {
      child.once('exit', (code) => {
        exited = true;
        exitCode = code;
      });
    }
    let terminating = null;
    const terminateChild = () => {
      if (terminating) return terminating;
      terminating = Promise.resolve(killTree(child.pid)).catch(() => false).then(() => {
        try {
          if (typeof child.kill === 'function') child.kill();
        } catch {
          // 忽略结束失败。
        }
      });
      return terminating;
    };
    const deadline = now() + cfg.startupTimeoutMs;
    let probed = null;
    for (;;) {
      if (signal?.aborted) {
        await terminateChild();
        throw abortError();
      }
      if (exited) {
        throw new ImageStudioError(ERROR_CODES.BACKEND_START_FAILED, `ComfyUI 启动进程提前退出（退出码 ${String(exitCode)}），请检查端口占用与模型配置。`);
      }
      probed = await probePort(port, signal);
      if (probed) break;
      if (now() >= deadline) {
        await terminateChild();
        throw new ImageStudioError(ERROR_CODES.BACKEND_START_FAILED, `等待 ComfyUI 启动超时（${Math.round(cfg.startupTimeoutMs / 1000)} 秒）。`);
      }
      await sleep(cfg.startupPollMs);
    }
    let procInfo = null;
    try {
      procInfo = await inspectProcess(child.pid);
    } catch {
      procInfo = null;
    }
    const createdAtMs = procInfo?.creationDateMs ?? null;
    const record = {
      pid: child.pid,
      port,
      instanceDir: install.instanceDir,
      pythonPath: install.pythonPath,
      mainPy: install.mainPy,
      startedAt: new Date(now()).toISOString(),
      processCreationTime: createdAtMs === null ? null : new Date(createdAtMs).toISOString(),
      nonce: generateNonce(),
    };
    try {
      await writePidRecord(record);
    } catch (error) {
      log(`写入 backend.pid 失败：${error?.message || String(error)}`);
    }
    const info = {
      baseUrl: probed.baseUrl,
      port,
      client: probed.client,
      owned: true,
      stats: probed.stats,
      inputDir: cfg.inputDirectory,
      outputDir: cfg.outputDirectory,
      pid: child.pid,
    };
    state.current = info;
    return publicInfo(info);
  }

  async function doEnsure({ signal } = {}) {
    if (signal?.aborted) throw abortError();
    if (platform !== 'win32' && cfg.autoStart && !platformNoticeLogged) {
      platformNoticeLogged = true;
      log('非 Windows 环境：不支持自动拉起 ComfyUI，已自动降级为连接外部已启动的 ComfyUI 实例。');
    }
    // 1. 检查自家孤儿进程记录。
    const record = platform === 'win32' ? await readPidRecord() : null;
    if (record) {
      let info = null;
      try {
        info = await inspectProcess(record.pid);
      } catch {
        info = null;
      }
      if (!info) {
        // 进程已不存在：删除陈旧记录。
        await deletePidRecord();
      } else if (isOwnedProcessRecord(record, info)) {
        const port = Number(record.port) || cfg.startPort;
        const adopted = await probePort(port, signal);
        if (adopted) {
          const ownedInfo = {
            baseUrl: adopted.baseUrl,
            port,
            client: adopted.client,
            owned: true,
            stats: adopted.stats,
            inputDir: cfg.inputDirectory,
            outputDir: cfg.outputDirectory,
            pid: record.pid,
          };
          state.current = ownedInfo;
          return publicInfo(ownedInfo);
        }
        // 确认是自家遗留进程但已无响应：按其精确 PID 回收后重新启动。
        await killTree(record.pid);
        await deletePidRecord();
      } else {
        // PID 被复用或属于外部进程：只清掉陈旧记录，不触碰进程。
        await deletePidRecord();
      }
    }
    // 2. 探测已有实例（外部实例永不接管、不写 pid）。
    const probed = await probe(signal);
    if (probed) {
      const dirs = resolveDirsFromSystemStats(probed.stats);
      const info = {
        baseUrl: probed.baseUrl,
        port: probed.port,
        client: probed.client,
        owned: false,
        stats: probed.stats,
        inputDir: dirs?.inputDir ?? null,
        outputDir: dirs?.outputDir ?? null,
        pid: null,
      };
      state.current = info;
      return publicInfo(info);
    }
    // 3. 自启动。
    if (!cfg.autoStart) {
      throw new ImageStudioError(
        ERROR_CODES.BACKEND_UNAVAILABLE,
        `未检测到可用的 ComfyUI 后端（${cfg.ports.map((p) => `${cfg.host}:${p}`).join('、')} 均不可达），且未开启自动启动。请先打开 ComfyUI Desktop 或检查插件配置。`,
      );
    }
    if (platform !== 'win32') {
      throw new ImageStudioError(
        ERROR_CODES.BACKEND_UNAVAILABLE,
        `未检测到可用的 ComfyUI 后端（${cfg.ports.map((p) => `${cfg.host}:${p}`).join('、')} 均不可达）。当前平台（${platform}）不支持自动拉起，已降级为连接外部已启动的 ComfyUI 实例：请先手动启动 ComfyUI。`,
      );
    }
    return startBackend({ signal });
  }

  function ensureBackend(options = {}) {
    if (starting) return starting;
    starting = doEnsure(options).finally(() => {
      starting = null;
    });
    return starting;
  }

  async function stopOwned() {
    const current = state.current;
    if (!current || !current.owned) return false;
    if (typeof current.pid === 'number') await killTree(current.pid);
    await deletePidRecord();
    state.current = null;
    return true;
  }

  async function gcUploads({ nowMs = now(), maxAgeMs = cfg.uploadMaxAgeMs, inputDir } = {}) {
    const result = { skipped: false, scannedFiles: 0, removedFiles: 0, removedDirs: 0 };
    const dir = inputDir ?? state.current?.inputDir ?? null;
    if (typeof dir !== 'string' || dir.length === 0) {
      result.skipped = true;
      return result;
    }
    const root = join(dir, UPLOAD_SUBDIR_PREFIX);
    let entries;
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return result;
      log(`扫描上传目录失败：${error?.message || String(error)}`);
      result.skipped = true;
      return result;
    }
    const cutoff = nowMs - maxAgeMs;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sub = join(root, entry.name);
      let files;
      try {
        files = await fs.readdir(sub, { withFileTypes: true });
      } catch {
        continue;
      }
      let remaining = 0;
      for (const file of files) {
        if (!file.isFile()) {
          remaining += 1;
          continue;
        }
        const filePath = join(sub, file.name);
        result.scannedFiles += 1;
        try {
          const st = await fs.stat(filePath);
          if (st.mtimeMs < cutoff) {
            await fs.unlink(filePath);
            result.removedFiles += 1;
          } else {
            remaining += 1;
          }
        } catch (error) {
          if (error?.code === 'ENOENT') {
            result.removedFiles += 1;
          } else {
            remaining += 1;
          }
        }
      }
      if (remaining === 0) {
        try {
          await fs.rmdir(sub);
          result.removedDirs += 1;
        } catch {
          // 目录非空或已被删除，忽略。
        }
      }
    }
    return result;
  }

  return {
    config: cfg,
    pidFile,
    ensureBackend,
    probe,
    probePort,
    stopOwned,
    gcUploads,
    readPidRecord,
    deletePidRecord,
    getCurrent() {
      return publicInfo(state.current);
    },
    invalidate() {
      state.current = null;
    },
  };
}
