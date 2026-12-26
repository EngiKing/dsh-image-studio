// Host 侧统一错误类型与错误码（无第三方依赖）。

export const ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  CONFIG_INVALID: 'CONFIG_INVALID',
  BACKEND_UNAVAILABLE: 'BACKEND_UNAVAILABLE',
  BACKEND_START_FAILED: 'BACKEND_START_FAILED',
  MODEL_MISSING: 'MODEL_MISSING',
  NODE_MISSING: 'NODE_MISSING',
  WORKFLOW_INVALID: 'WORKFLOW_INVALID',
  COMFY_HTTP_ERROR: 'COMFY_HTTP_ERROR',
  COMFY_REJECTED: 'COMFY_REJECTED',
  COMFY_EXECUTION_ERROR: 'COMFY_EXECUTION_ERROR',
  COMFY_INTERRUPTED: 'COMFY_INTERRUPTED',
  TIMEOUT: 'TIMEOUT',
  ABORTED: 'ABORTED',
  OUTPUT_MISSING: 'OUTPUT_MISSING',
  OUTPUT_INVALID: 'OUTPUT_INVALID',
  ARTIFACT_NOT_FOUND: 'ARTIFACT_NOT_FOUND',
  ANNOTATION_NOT_FOUND: 'ANNOTATION_NOT_FOUND',
  ANNOTATION_MISMATCH: 'ANNOTATION_MISMATCH',
  SESSION_MISMATCH: 'SESSION_MISMATCH',
  MASK_INVALID: 'MASK_INVALID',
  ANNOTATED_IMAGE_INVALID: 'ANNOTATED_IMAGE_INVALID',
  ATTACHMENT_UNAVAILABLE: 'ATTACHMENT_UNAVAILABLE',
  ATTACHMENT_FAILED: 'ATTACHMENT_FAILED',
  IMAGE_OPS_FAILED: 'IMAGE_OPS_FAILED',
  PYTHON_UNAVAILABLE: 'PYTHON_UNAVAILABLE',
  STORE_FAILED: 'STORE_FAILED',
  SELECTION_INVALID: 'SELECTION_INVALID',
  ROUTE_NOT_FOUND: 'ROUTE_NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
});

export class ImageStudioError extends Error {
  constructor(code, message, details, options) {
    super(message, options);
    this.name = 'ImageStudioError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function isImageStudioError(error) {
  return error instanceof ImageStudioError || (error !== null && typeof error === 'object' && error.name === 'ImageStudioError' && typeof error.code === 'string');
}

export function abortError(message = '已取消') {
  const error = new Error(message);
  error.name = 'AbortError';
  error.code = ERROR_CODES.ABORTED;
  return error;
}

export function isAbortError(error) {
  if (!error || typeof error !== 'object') return false;
  return error.name === 'AbortError' || error.code === 'ABORT_ERR' || error.code === ERROR_CODES.ABORTED;
}

export function unavailableError(code, message, details) {
  return new ImageStudioError(code, message, details);
}

// 把任意异常标准化为可序列化的公开信息；不包含宿主机路径。
export function toPublicError(error) {
  if (isImageStudioError(error)) {
    const out = { code: error.code, message: error.message };
    if (error.details && typeof error.details === 'object') {
      const safe = {};
      for (const [key, value] of Object.entries(error.details)) {
        if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) safe[key] = value;
      }
      if (Object.keys(safe).length > 0) out.details = safe;
    }
    return out;
  }
  if (isAbortError(error)) return { code: ERROR_CODES.ABORTED, message: '操作已取消' };
  return { code: 'INTERNAL_ERROR', message: '插件内部错误，请查看对话或重试' };
}

export function httpStatusForCode(code) {
  switch (code) {
    case ERROR_CODES.INVALID_INPUT:
    case ERROR_CODES.WORKFLOW_INVALID:
    case ERROR_CODES.MASK_INVALID:
    case ERROR_CODES.ANNOTATED_IMAGE_INVALID:
    case ERROR_CODES.SELECTION_INVALID:
    case ERROR_CODES.ANNOTATION_MISMATCH:
    case ERROR_CODES.SESSION_MISMATCH:
      return 400;
    case ERROR_CODES.ARTIFACT_NOT_FOUND:
    case ERROR_CODES.ANNOTATION_NOT_FOUND:
    case ERROR_CODES.ROUTE_NOT_FOUND:
      return 404;
    case ERROR_CODES.METHOD_NOT_ALLOWED:
      return 405;
    case ERROR_CODES.PAYLOAD_TOO_LARGE:
      return 413;
    case ERROR_CODES.UNSUPPORTED_MEDIA_TYPE:
      return 415;
    case ERROR_CODES.ABORTED:
      return 499;
    case ERROR_CODES.TIMEOUT:
      return 504;
    case ERROR_CODES.BACKEND_UNAVAILABLE:
    case ERROR_CODES.BACKEND_START_FAILED:
    case ERROR_CODES.MODEL_MISSING:
    case ERROR_CODES.NODE_MISSING:
    case ERROR_CODES.ATTACHMENT_UNAVAILABLE:
    case ERROR_CODES.PYTHON_UNAVAILABLE:
    case ERROR_CODES.IMAGE_OPS_FAILED:
    case ERROR_CODES.COMFY_EXECUTION_ERROR:
    case ERROR_CODES.COMFY_HTTP_ERROR:
    case ERROR_CODES.COMFY_REJECTED:
    case ERROR_CODES.COMFY_INTERRUPTED:
    case ERROR_CODES.OUTPUT_MISSING:
    case ERROR_CODES.OUTPUT_INVALID:
    case ERROR_CODES.ATTACHMENT_FAILED:
    case ERROR_CODES.STORE_FAILED:
      return 502;
    default:
      return 500;
  }
}
