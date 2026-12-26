// 右侧等待态纯状态机（无 React、无 DOM、无 Node I/O）。
//
// 状态：idle → submitting → waiting → (switching | endedNoArtifact | cancelled | timedOut | error)
// 规则（与实施方案 §9.3 一致）：
// - 提交被接受后进入 waiting，同时开始轮询与稳定窗口计时；提交被拒绝用 ERROR(reason='submit_rejected') 直接进入 error。
// - SESSION_RUNNING(true) 记录“已观察到本回合运行”；随后 SESSION_RUNNING(false) 视为本轮结束，无新作品则 endedNoArtifact。
// - 从未观察到 running=true 时，初始 false 不结束等待；由稳定窗口的 SETTLE_ELAPSED 兜底退出。
// - ARTIFACT_FOUND 在 waiting 或 endedNoArtifact（最终查询晚到）时切到 switching；取消/超时/错误后不再自动切换。
// - CANCEL_WAIT 只退出等待、保留当前作品，不调用 session.cancel()，不打断助手回合。
// - 不适用的事件不会改变状态，transition 返回同一个 state 引用（便于订阅方跳过无效通知）。
export const WAIT_STATUSES = Object.freeze({
  IDLE: 'idle',
  SUBMITTING: 'submitting',
  WAITING: 'waiting',
  SWITCHING: 'switching',
  ENDED_NO_ARTIFACT: 'endedNoArtifact',
  CANCELLED: 'cancelled',
  TIMED_OUT: 'timedOut',
  ERROR: 'error',
});

export const WAIT_EVENTS = Object.freeze({
  SUBMIT_STARTED: 'SUBMIT_STARTED',
  SUBMIT_ACCEPTED: 'SUBMIT_ACCEPTED',
  SESSION_RUNNING: 'SESSION_RUNNING',
  ARTIFACT_FOUND: 'ARTIFACT_FOUND',
  SETTLE_ELAPSED: 'SETTLE_ELAPSED',
  CANCEL_WAIT: 'CANCEL_WAIT',
  TIMEOUT: 'TIMEOUT',
  ERROR: 'ERROR',
  RESET: 'RESET',
});

export const WAIT_END_REASONS = Object.freeze({
  ARTIFACT_FOUND: 'artifact_found',
  TURN_ENDED: 'turn_ended',
  SETTLE_ELAPSED: 'settle_elapsed',
  USER_CANCELLED: 'user_cancelled',
  TIMEOUT: 'timeout',
  ERROR: 'error',
});

export const DEFAULT_WAIT_OPTIONS = Object.freeze({
  pollIntervalMs: 1500,
  settlePollCycles: 3,
  timeoutMs: 10 * 60 * 1000,
});

const STATUS_VALUES = new Set(Object.values(WAIT_STATUSES));
const EVENT_VALUES = new Set(Object.values(WAIT_EVENTS));
const ACTIVE_STATUSES = new Set([WAIT_STATUSES.SUBMITTING, WAIT_STATUSES.WAITING]);
const TERMINAL_STATUSES = new Set([
  WAIT_STATUSES.SWITCHING,
  WAIT_STATUSES.ENDED_NO_ARTIFACT,
  WAIT_STATUSES.CANCELLED,
  WAIT_STATUSES.TIMED_OUT,
  WAIT_STATUSES.ERROR,
]);

function positiveFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} 必须是正的有限数值`);
  }
  return value;
}

function resolveWaitOptions(options) {
  if (options === null || typeof options !== 'object') throw new TypeError('options 必须是对象');
  const merged = { ...DEFAULT_WAIT_OPTIONS, ...options };
  positiveFinite(merged.pollIntervalMs, 'pollIntervalMs');
  if (!Number.isInteger(merged.settlePollCycles) || merged.settlePollCycles < 1) {
    throw new RangeError('settlePollCycles 必须是正整数');
  }
  positiveFinite(merged.timeoutMs, 'timeoutMs');
  const settleWindowMs = merged.settleWindowMs ?? merged.pollIntervalMs * merged.settlePollCycles;
  positiveFinite(settleWindowMs, 'settleWindowMs');
  return {
    pollIntervalMs: merged.pollIntervalMs,
    settlePollCycles: merged.settlePollCycles,
    settleWindowMs,
    timeoutMs: merged.timeoutMs,
  };
}

export function createWaitState(options = {}) {
  const config = resolveWaitOptions(options);
  return Object.freeze({
    status: WAIT_STATUSES.IDLE,
    attempt: 0,
    observedRunning: false,
    artifactId: null,
    reason: null,
    error: null,
    submittedAt: null,
    endedAt: null,
    lastEvent: null,
    ...config,
  });
}

// 单一转移函数：state 不可变；event 为 { type, ...payload }；options.now 可注入时钟便于测试。
export function transition(state, event, options = {}) {
  if (!state || typeof state !== 'object' || !STATUS_VALUES.has(state.status)) {
    throw new TypeError('state 必须是 createWaitState/transition 产生的等待态');
  }
  if (!event || typeof event !== 'object' || typeof event.type !== 'string' || !EVENT_VALUES.has(event.type)) {
    throw new RangeError(`未知等待事件：${String(event?.type)}`);
  }
  const now = options.now ?? event.at ?? Date.now();
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new RangeError('now 必须是有限数值');
  const { type } = event;
  const next = (fields) => Object.freeze({ ...state, ...fields, lastEvent: type });
  const isActive = state.status === WAIT_STATUSES.SUBMITTING || state.status === WAIT_STATUSES.WAITING;

  if (type === WAIT_EVENTS.RESET) {
    return Object.freeze({
      ...state,
      status: WAIT_STATUSES.IDLE,
      attempt: state.attempt + 1,
      observedRunning: false,
      artifactId: null,
      reason: null,
      error: null,
      submittedAt: null,
      endedAt: null,
      lastEvent: type,
    });
  }

  if (type === WAIT_EVENTS.SUBMIT_STARTED) {
    if (isActive) return state;
    return next({
      status: WAIT_STATUSES.SUBMITTING,
      attempt: state.attempt + 1,
      observedRunning: false,
      artifactId: null,
      reason: null,
      error: null,
      submittedAt: null,
      endedAt: null,
    });
  }

  if (type === WAIT_EVENTS.SUBMIT_ACCEPTED) {
    if (state.status !== WAIT_STATUSES.SUBMITTING) return state;
    return next({
      status: WAIT_STATUSES.WAITING,
      observedRunning: false,
      artifactId: null,
      reason: null,
      error: null,
      submittedAt: now,
      endedAt: null,
    });
  }

  if (type === WAIT_EVENTS.SESSION_RUNNING) {
    if (typeof event.running !== 'boolean') throw new TypeError('SESSION_RUNNING 事件必须带布尔 running');
    if (state.status !== WAIT_STATUSES.WAITING) return state;
    if (event.running) {
      if (state.observedRunning) return state;
      return next({ observedRunning: true });
    }
    // 未观察到本轮 running=true 时，false 可能只是初始快照，不能据此结束等待。
    if (!state.observedRunning) return state;
    return next({
      status: WAIT_STATUSES.ENDED_NO_ARTIFACT,
      reason: WAIT_END_REASONS.TURN_ENDED,
      endedAt: now,
    });
  }

  if (type === WAIT_EVENTS.ARTIFACT_FOUND) {
    if (typeof event.artifactId !== 'string' || event.artifactId.trim().length === 0) {
      throw new TypeError('ARTIFACT_FOUND 事件必须带非空 artifactId');
    }
    if (state.status !== WAIT_STATUSES.WAITING && state.status !== WAIT_STATUSES.ENDED_NO_ARTIFACT) return state;
    return next({
      status: WAIT_STATUSES.SWITCHING,
      artifactId: event.artifactId,
      reason: WAIT_END_REASONS.ARTIFACT_FOUND,
      error: null,
      endedAt: now,
    });
  }

  if (type === WAIT_EVENTS.SETTLE_ELAPSED) {
    if (state.status !== WAIT_STATUSES.WAITING || state.observedRunning) return state;
    return next({
      status: WAIT_STATUSES.ENDED_NO_ARTIFACT,
      reason: WAIT_END_REASONS.SETTLE_ELAPSED,
      endedAt: now,
    });
  }

  if (type === WAIT_EVENTS.CANCEL_WAIT) {
    if (!isActive) return state;
    return next({ status: WAIT_STATUSES.CANCELLED, reason: WAIT_END_REASONS.USER_CANCELLED, endedAt: now });
  }

  if (type === WAIT_EVENTS.TIMEOUT) {
    if (!isActive) return state;
    return next({ status: WAIT_STATUSES.TIMED_OUT, reason: WAIT_END_REASONS.TIMEOUT, endedAt: now });
  }

  // ERROR
  if (!isActive) return state;
  const reason = typeof event.reason === 'string' && event.reason.trim().length > 0 ? event.reason : WAIT_END_REASONS.ERROR;
  let message = null;
  if (typeof event.message === 'string' && event.message.trim().length > 0) message = event.message;
  else if (event.error instanceof Error) message = event.error.message || null;
  else if (typeof event.error === 'string' && event.error.trim().length > 0) message = event.error;
  return next({ status: WAIT_STATUSES.ERROR, reason, error: message, endedAt: now });
}

export function isWaitActive(state) {
  return ACTIVE_STATUSES.has(state?.status);
}

export function isWaitTerminal(state) {
  return TERMINAL_STATUSES.has(state?.status);
}

export function isWaitBusy(state) {
  return isWaitActive(state);
}

export function canCancelWait(state) {
  return isWaitActive(state);
}

// 提交任务/按钮是否可用：仅在未处于提交或等待时允许发起新请求。
export function canSubmitWait(state) {
  return state?.status === WAIT_STATUSES.IDLE || isWaitTerminal(state);
}

// 轮询会话新作品只在 waiting 期间进行。
export function shouldPollWait(state) {
  return state?.status === WAIT_STATUSES.WAITING;
}

// 控制器据此在进入 idle/switching/任意终态时清理计时器与订阅。
export function shouldStopWaitTimers(state) {
  return !isWaitActive(state);
}

// 等待态相关截止时间；提交被接受前返回 null。稳定窗口只在从未观察到 running=true 时生效。
export function waitDeadlines(state) {
  if (!state || state.submittedAt === null || state.submittedAt === undefined) return null;
  return Object.freeze({
    settleAt: state.submittedAt + state.settleWindowMs,
    timeoutAt: state.submittedAt + state.timeoutMs,
  });
}
