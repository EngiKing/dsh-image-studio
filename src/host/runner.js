// 工作流执行器：提交 → 轮询 /history → 取回 PNG；仅取消属于本次调用的 prompt_id。
import { ImageStudioError, ERROR_CODES, abortError, isAbortError } from './errors.js';
import { validateWorkflowConnections, workflowOutputNodeId } from './workflows.js';

function defaultSleep(ms, signal) {
  return new Promise((resolve) => {
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', done);
      resolve();
    };
    timer = setTimeout(done, ms);
    if (signal) {
      if (signal.aborted) {
        done();
        return;
      }
      signal.addEventListener('abort', done, { once: true });
    }
  });
}

export function analyzeHistoryEntry(entry) {
  const status = entry?.status ?? {};
  const messages = Array.isArray(status.messages) ? status.messages : [];
  for (const message of messages) {
    if (!Array.isArray(message) || message.length < 2) continue;
    const kind = message[0];
    const data = message[1] && typeof message[1] === 'object' ? message[1] : {};
    if (kind === 'execution_error') {
      const nodeType = data.node_type ?? '未知节点';
      const nodeId = data.node_id ?? '?';
      const reason = data.exception_message ? String(data.exception_message).trim() : '执行异常';
      return {
        state: 'error',
        code: ERROR_CODES.COMFY_EXECUTION_ERROR,
        message: `ComfyUI 执行失败（节点 ${nodeId} ${nodeType}）：${reason}`,
        details: { nodeId, nodeType },
      };
    }
    if (kind === 'execution_interrupted') {
      return { state: 'error', code: ERROR_CODES.COMFY_INTERRUPTED, message: 'ComfyUI 任务已被中断', details: {} };
    }
  }
  const statusStr = typeof status.status_str === 'string' ? status.status_str : '';
  if (statusStr === 'error' || statusStr === 'failed') {
    return { state: 'error', code: ERROR_CODES.COMFY_EXECUTION_ERROR, message: 'ComfyUI 执行失败', details: {} };
  }
  const completed = status.completed === true || statusStr === 'success';
  if (completed) return { state: 'completed' };
  return { state: 'pending' };
}

export function pickOutputImage(entry, outputNodeId) {
  const outputs = entry?.outputs && typeof entry.outputs === 'object' ? entry.outputs : {};
  const orderedNodes = [];
  if (outputNodeId && outputs[outputNodeId]) orderedNodes.push(outputs[outputNodeId]);
  for (const [nodeId, nodeOutput] of Object.entries(outputs)) {
    if (nodeId !== outputNodeId) orderedNodes.push(nodeOutput);
  }
  for (const nodeOutput of orderedNodes) {
    const images = Array.isArray(nodeOutput?.images) ? nodeOutput.images : [];
    for (const image of images) {
      if (image && typeof image.filename === 'string' && image.filename.length > 0) {
        return Object.freeze({
          filename: image.filename,
          subfolder: typeof image.subfolder === 'string' ? image.subfolder : '',
          type: typeof image.type === 'string' && image.type.length > 0 ? image.type : 'output',
        });
      }
    }
  }
  return null;
}

export async function cancelOwnPrompt(client, promptId) {
  try {
    const queue = await client.getQueue();
    const isPending = queue.pending.some((item) => item.promptId === promptId);
    const isRunning = queue.running.some((item) => item.promptId === promptId);
    if (isPending) {
      await client.deleteQueued([promptId]);
      return 'deleted';
    }
    if (isRunning) {
      await client.interrupt(promptId);
      return 'interrupted';
    }
  } catch {
    // 取消属尽力而为；失败不覆盖原始错误。
  }
  return 'none';
}

export async function runComfyWorkflow({
  client,
  workflow,
  clientId,
  signal,
  timeoutMs = 600000,
  pollIntervalMs = 800,
  sleep = defaultSleep,
  now = Date.now,
  onSubmitted,
} = {}) {
  if (!client) throw new TypeError('client 必填');
  if (signal?.aborted) throw abortError();
  validateWorkflowConnections(workflow);
  const outputNodeId = workflowOutputNodeId(workflow);
  const submitted = await client.submitPrompt(workflow, { clientId, signal });
  const promptId = submitted.promptId;
  if (typeof onSubmitted === 'function') {
    try {
      onSubmitted(promptId);
    } catch {
      // 回调异常不影响任务。
    }
  }
  const startedAt = now();
  const cancelAndThrow = async (error) => {
    await cancelOwnPrompt(client, promptId);
    throw error;
  };
  for (;;) {
    if (signal?.aborted) {
      await cancelAndThrow(abortError());
    }
    let history;
    try {
      history = await client.getHistory(promptId, signal);
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) await cancelAndThrow(abortError());
      throw error;
    }
    const entry = history && typeof history === 'object' ? history[promptId] : undefined;
    if (entry) {
      const analysis = analyzeHistoryEntry(entry);
      if (analysis.state === 'error') {
        throw new ImageStudioError(analysis.code, analysis.message, analysis.details);
      }
      if (analysis.state === 'completed') {
        const image = pickOutputImage(entry, outputNodeId);
        if (!image) {
          throw new ImageStudioError(ERROR_CODES.OUTPUT_MISSING, 'ComfyUI 执行完成但没有返回输出图片');
        }
        let viewed;
        try {
          viewed = await client.viewImage(image, signal);
        } catch (error) {
          if (signal?.aborted || isAbortError(error)) throw abortError();
          throw error;
        }
        return Object.freeze({
          promptId,
          output: image,
          bytes: viewed.bytes,
          contentType: viewed.contentType,
          durationMs: Math.max(0, now() - startedAt),
        });
      }
    }
    if (now() - startedAt >= timeoutMs) {
      await cancelAndThrow(new ImageStudioError(ERROR_CODES.TIMEOUT, `等待 ComfyUI 生成超时（${Math.round(timeoutMs / 1000)} 秒）`));
    }
    await sleep(pollIntervalMs, signal);
  }
}
