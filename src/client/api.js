// 客户端私有 HTTP API（同源 fetch，走 DSH Web 认证；不手工附加任何密钥）。
export class StudioApiError extends Error {
  constructor(message, { status = 0, code = '', details = null } = {}) {
    super(message);
    this.name = 'StudioApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function createStudioApi({ fetchImpl } = {}) {
  const doFetch = fetchImpl || ((input, init) => {
    if (typeof fetch !== 'function') throw new StudioApiError('当前环境不支持 fetch');
    return fetch(input, init);
  });

  async function requestJson(path, { method = 'GET', body, signal } = {}) {
    let response;
    try {
      response = await doFetch(path, {
        method,
        credentials: 'same-origin',
        headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (error) {
      if (error && error.name === 'AbortError') throw error;
      throw new StudioApiError(error && error.message ? error.message : '网络请求失败', { code: 'NETWORK_ERROR' });
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const err = data && data.error && typeof data.error === 'object' ? data.error : {};
      const message = typeof err.message === 'string' && err.message.length > 0
        ? err.message
        : `请求失败（HTTP ${response.status}）`;
      throw new StudioApiError(message, { status: response.status, code: err.code || '', details: err.details ?? null });
    }
    return data;
  }

  return {
    getArtifactDetail(id, opts = {}) {
      return requestJson(`/api/image-studio/artifacts/${encodeURIComponent(id)}`, { signal: opts.signal });
    },
    async listSessionArtifacts(sessionId, limit = 50, opts = {}) {
      const data = await requestJson(
        `/api/image-studio/sessions/${encodeURIComponent(sessionId)}/artifacts?limit=${encodeURIComponent(String(limit))}`,
        { signal: opts.signal },
      );
      return Array.isArray(data && data.artifacts) ? data.artifacts : [];
    },
    createAnnotation(payload, opts = {}) {
      return requestJson('/api/image-studio/annotations', { method: 'POST', body: payload, signal: opts.signal });
    },
  };
}
