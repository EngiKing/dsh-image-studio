// ComfyUI HTTP 客户端（仅用 Node 内置 fetch/FormData/Blob，零第三方依赖）。
import { ImageStudioError, ERROR_CODES, abortError, isAbortError } from './errors.js';
import { DEFAULT_BACKEND_CONFIG } from './config.js';

function normalizeQueueEntry(entry) {
  if (Array.isArray(entry)) {
    return { number: entry[0] ?? null, promptId: entry[1] ?? null, prompt: entry[2] ?? null };
  }
  if (entry && typeof entry === 'object') {
    return {
      number: entry.number ?? null,
      promptId: entry.prompt_id ?? entry.promptId ?? null,
      prompt: entry.prompt ?? null,
    };
  }
  return { number: null, promptId: null, prompt: null };
}

export function normalizeQueue(data) {
  return Object.freeze({
    running: Object.freeze((data?.queue_running ?? []).map(normalizeQueueEntry)),
    pending: Object.freeze((data?.queue_pending ?? []).map(normalizeQueueEntry)),
  });
}

const DEFAULT_BASE_URL = `http://${DEFAULT_BACKEND_CONFIG.host}:${DEFAULT_BACKEND_CONFIG.ports[1]}`;

export function createComfyClient({ baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch, requestTimeoutMs = 30000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl 必须是函数');
  const root = String(baseUrl).replace(/\/+$/, '');

  async function requestRaw(pathname, { method = 'GET', body, headers, signal, timeoutMs = requestTimeoutMs, binary = false } = {}) {
    const url = root + pathname;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw abortError();
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      let res;
      try {
        res = await fetchImpl(url, { method, body, headers, signal: controller.signal });
      } catch (error) {
        if (timedOut) throw new ImageStudioError(ERROR_CODES.TIMEOUT, `请求 ComfyUI 超时：${method} ${pathname}`);
        if (signal?.aborted || isAbortError(error)) throw abortError();
        throw new ImageStudioError(ERROR_CODES.BACKEND_UNAVAILABLE, `无法连接 ComfyUI 后端（${root}）：${error?.message || String(error)}`);
      }
      let payload;
      try {
        payload = binary ? new Uint8Array(await res.arrayBuffer()) : await res.text();
      } catch (error) {
        if (timedOut) throw new ImageStudioError(ERROR_CODES.TIMEOUT, `读取 ComfyUI 响应超时：${method} ${pathname}`);
        if (signal?.aborted || isAbortError(error)) throw abortError();
        throw new ImageStudioError(ERROR_CODES.BACKEND_UNAVAILABLE, '读取 ComfyUI 响应失败');
      }
      if (!res.ok) {
        const text = typeof payload === 'string' ? payload : '';
        let detail = text.slice(0, 500);
        try {
          const parsed = JSON.parse(text);
          const message = parsed?.error?.message ?? parsed?.error ?? parsed?.message;
          if (typeof message === 'string') detail = message;
        } catch {
          // 非 JSON 错误体保留截断文本。
        }
        const code = pathname === '/prompt' && res.status >= 400 && res.status < 500
          ? ERROR_CODES.COMFY_REJECTED
          : ERROR_CODES.COMFY_HTTP_ERROR;
        throw new ImageStudioError(code, `ComfyUI 返回 HTTP ${res.status}：${detail || pathname}`, { status: res.status, path: pathname });
      }
      return { status: res.status, contentType: res.headers?.get?.('content-type') ?? '', payload };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  async function requestJson(pathname, options = {}) {
    const { payload } = await requestRaw(pathname, options);
    try {
      return JSON.parse(payload);
    } catch {
      throw new ImageStudioError(ERROR_CODES.COMFY_HTTP_ERROR, `ComfyUI 响应不是合法 JSON：${pathname}`, { path: pathname });
    }
  }

  return {
    baseUrl: root,
    systemStats(signal) {
      return requestJson('/system_stats', { signal, timeoutMs: Math.min(requestTimeoutMs, 5000) });
    },
    objectInfo(signal) {
      return requestJson('/object_info', { signal, timeoutMs: Math.max(requestTimeoutMs, 60000) });
    },
    async getQueue(signal) {
      return normalizeQueue(await requestJson('/queue', { signal, timeoutMs: 10000 }));
    },
    getHistory(promptId, signal) {
      return requestJson(`/history/${encodeURIComponent(promptId)}`, { signal, timeoutMs: 15000 });
    },
    async submitPrompt(workflow, { clientId, signal } = {}) {
      const data = await requestJson('/prompt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: workflow, client_id: clientId ?? 'dsh-image-studio' }),
        signal,
      });
      if (data?.node_errors && Object.keys(data.node_errors).length > 0) {
        throw new ImageStudioError(ERROR_CODES.COMFY_REJECTED, 'ComfyUI 拒绝了工作流：节点校验未通过', { nodeErrors: true });
      }
      if (typeof data?.prompt_id !== 'string' || data.prompt_id.length === 0) {
        if (data?.error) {
          throw new ImageStudioError(ERROR_CODES.COMFY_REJECTED, `ComfyUI 拒绝了工作流：${JSON.stringify(data.error).slice(0, 500)}`);
        }
        throw new ImageStudioError(ERROR_CODES.COMFY_REJECTED, 'ComfyUI /prompt 未返回 prompt_id');
      }
      return Object.freeze({ promptId: data.prompt_id, number: data.number ?? null, nodeErrors: data.node_errors ?? null });
    },
    async uploadImage({ data, filename, subfolder = '', overwrite = true, signal } = {}) {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      const form = new FormData();
      form.set('type', 'input');
      form.set('subfolder', subfolder);
      form.set('overwrite', overwrite ? 'true' : 'false');
      form.set('image', new Blob([bytes], { type: 'image/png' }), filename);
      const json = await requestJson('/upload/image', { method: 'POST', body: form, signal, timeoutMs: Math.max(requestTimeoutMs, 120000) });
      const name = typeof json?.name === 'string' && json.name.length > 0 ? json.name : filename;
      const sub = typeof json?.subfolder === 'string' ? json.subfolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : subfolder;
      return Object.freeze({ name, subfolder: sub, type: json?.type ?? 'input' });
    },
    async viewImage({ filename, subfolder = '', type = 'output' } = {}, signal) {
      if (typeof filename !== 'string' || filename.length === 0) {
        throw new ImageStudioError(ERROR_CODES.OUTPUT_MISSING, 'ComfyUI 输出缺少文件名');
      }
      const qs = new URLSearchParams({ filename, subfolder, type }).toString();
      const { payload, contentType } = await requestRaw(`/view?${qs}`, { signal, timeoutMs: Math.max(requestTimeoutMs, 120000), binary: true });
      return Object.freeze({ bytes: payload, contentType });
    },
    async free(signal) {
      await requestRaw('/free', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ unload_models: true, free_memory: true }),
        signal,
        timeoutMs: 15000,
      });
      return true;
    },
    async interrupt(promptId, signal) {
      await requestRaw('/interrupt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(promptId ? { prompt_id: promptId } : {}),
        signal,
        timeoutMs: 10000,
      });
      return true;
    },
    async deleteQueued(promptIds, signal) {
      const ids = Array.isArray(promptIds) ? promptIds : [promptIds];
      await requestRaw('/queue', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete: ids }),
        signal,
        timeoutMs: 10000,
      });
      return true;
    },
  };
}
