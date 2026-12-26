// 调用 ComfyUI venv Python 执行 Pillow 像素操作（image-ops.py 封装，零第三方依赖）。
import { execFile } from 'node:child_process';
import { ImageStudioError, ERROR_CODES, abortError, isAbortError } from './errors.js';

export function createImageOps({ pythonPath, scriptPath, timeoutMs = 180000, maxBuffer = 8 * 1024 * 1024, execFileImpl = execFile } = {}) {
  if (typeof pythonPath !== 'string' || pythonPath.length === 0) {
    throw new ImageStudioError(ERROR_CODES.PYTHON_UNAVAILABLE, '未找到可用的 ComfyUI Python 环境（venv），无法执行图像像素处理');
  }
  if (typeof scriptPath !== 'string' || scriptPath.length === 0) throw new TypeError('scriptPath 必填');

  async function run(request, signal, timeout = timeoutMs) {
    if (signal?.aborted) throw abortError();
    const stdout = await new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      execFileImpl(pythonPath, [scriptPath, JSON.stringify(request)], { timeout, maxBuffer, windowsHide: true, signal }, (error, out) => {
        if (error) {
          if (signal?.aborted || error.name === 'AbortError' || error.code === 'ABORT_ERR' || isAbortError(error)) {
            done(rejectPromise, abortError());
            return;
          }
          if (error.code === 'ENOENT') {
            done(rejectPromise, new ImageStudioError(ERROR_CODES.PYTHON_UNAVAILABLE, 'ComfyUI 的 Python 环境不可用，无法执行图像像素处理'));
            return;
          }
          if (error.killed || error.signal === 'SIGTERM') {
            done(rejectPromise, new ImageStudioError(ERROR_CODES.TIMEOUT, '图像像素处理超时'));
            return;
          }
          // 脚本内部错误细节可能含宿主机路径，不直接暴露给用户。
          done(rejectPromise, new ImageStudioError(ERROR_CODES.IMAGE_OPS_FAILED, '图像像素处理失败', { op: request?.op ?? 'unknown' }));
          return;
        }
        done(resolvePromise, String(out || ''));
      });
    });
    let parsed;
    try {
      parsed = JSON.parse(stdout.trim());
    } catch {
      throw new ImageStudioError(ERROR_CODES.IMAGE_OPS_FAILED, '图像像素处理输出非法', { op: request?.op ?? 'unknown' });
    }
    if (!parsed || parsed.ok !== true || typeof parsed.result !== 'object' || parsed.result === null) {
      throw new ImageStudioError(ERROR_CODES.IMAGE_OPS_FAILED, '图像像素处理失败', { op: request?.op ?? 'unknown' });
    }
    return parsed.result;
  }

  return {
    inspect(path, { signal } = {}) {
      return run({ op: 'inspect', path }, signal);
    },
    makeThumb({ input, output, width = 256 }, { signal } = {}) {
      return run({ op: 'thumb', input, output, width }, signal, 60000);
    },
    cropToPng({ input, output, cropRect }, { signal } = {}) {
      return run({ op: 'crop', input, output, cropRect }, signal, 60000);
    },
    stitchLocal({ source, generated, output, cropRect, selection, featherRadius }, { signal } = {}) {
      return run({ op: 'stitch', source, generated, output, cropRect, selection, featherRadius }, signal);
    },
    validateMask({ path, minPixels = 16, minSide = 8 }, { signal } = {}) {
      return run({ op: 'validate_mask', path, minPixels, minSide }, signal, 60000);
    },
  };
}
