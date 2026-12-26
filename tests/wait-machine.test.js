import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WAIT_STATUSES as S,
  WAIT_EVENTS as E,
  WAIT_END_REASONS as R,
  DEFAULT_WAIT_OPTIONS,
  createWaitState,
  transition,
  isWaitActive,
  isWaitTerminal,
  isWaitBusy,
  canCancelWait,
  canSubmitWait,
  shouldPollWait,
  shouldStopWaitTimers,
  waitDeadlines,
} from '../src/shared/wait-machine.js';

const OPTS = { pollIntervalMs: 1000, settlePollCycles: 3, timeoutMs: 60000 };

// idle → submitting → waiting（submittedAt=1000，稳定窗口 3000，超时 60000）。
function waiting(extra = {}) {
  let state = createWaitState({ ...OPTS, ...extra });
  state = transition(state, { type: E.SUBMIT_STARTED }, { now: 100 });
  return transition(state, { type: E.SUBMIT_ACCEPTED }, { now: 1000 });
}

test('createWaitState 返回冻结的 idle 默认态与默认参数', () => {
  const state = createWaitState();
  assert.equal(state.status, S.IDLE);
  assert.equal(state.attempt, 0);
  assert.equal(state.observedRunning, false);
  assert.equal(state.artifactId, null);
  assert.equal(state.reason, null);
  assert.equal(state.error, null);
  assert.equal(state.submittedAt, null);
  assert.equal(state.endedAt, null);
  assert.equal(state.lastEvent, null);
  assert.equal(state.pollIntervalMs, DEFAULT_WAIT_OPTIONS.pollIntervalMs);
  assert.equal(state.settlePollCycles, DEFAULT_WAIT_OPTIONS.settlePollCycles);
  assert.equal(state.settleWindowMs, DEFAULT_WAIT_OPTIONS.pollIntervalMs * DEFAULT_WAIT_OPTIONS.settlePollCycles);
  assert.equal(state.settleWindowMs, 4500);
  assert.equal(state.timeoutMs, 600000);
  assert.ok(Object.isFrozen(state));
  assert.notEqual(createWaitState(), state);
});

test('createWaitState 支持自定义参数与显式 settleWindowMs', () => {
  const state = createWaitState({ ...OPTS });
  assert.equal(state.pollIntervalMs, 1000);
  assert.equal(state.settlePollCycles, 3);
  assert.equal(state.settleWindowMs, 3000);
  assert.equal(state.timeoutMs, 60000);
  const custom = createWaitState({ pollIntervalMs: 500, settlePollCycles: 2, settleWindowMs: 2500, timeoutMs: 9000 });
  assert.equal(custom.pollIntervalMs, 500);
  assert.equal(custom.settlePollCycles, 2);
  assert.equal(custom.settleWindowMs, 2500);
  assert.equal(custom.timeoutMs, 9000);
});

test('createWaitState 拒绝非法参数', () => {
  assert.throws(() => createWaitState(null), TypeError);
  assert.throws(() => createWaitState({ pollIntervalMs: 0 }), RangeError);
  assert.throws(() => createWaitState({ pollIntervalMs: -5 }), RangeError);
  assert.throws(() => createWaitState({ pollIntervalMs: NaN }), RangeError);
  assert.throws(() => createWaitState({ pollIntervalMs: Infinity }), RangeError);
  assert.throws(() => createWaitState({ settlePollCycles: 0 }), RangeError);
  assert.throws(() => createWaitState({ settlePollCycles: 1.5 }), RangeError);
  assert.throws(() => createWaitState({ timeoutMs: 0 }), RangeError);
  assert.throws(() => createWaitState({ timeoutMs: -1 }), RangeError);
  assert.throws(() => createWaitState({ settleWindowMs: 0 }), RangeError);
  assert.throws(() => createWaitState({ settleWindowMs: Infinity }), RangeError);
});

test('idle → submitting → waiting：提交被接受后记录 submittedAt', () => {
  const idle = createWaitState(OPTS);
  const submitting = transition(idle, { type: E.SUBMIT_STARTED }, { now: 100 });
  assert.equal(submitting.status, S.SUBMITTING);
  assert.equal(submitting.attempt, 1);
  assert.equal(submitting.lastEvent, E.SUBMIT_STARTED);
  assert.equal(submitting.submittedAt, null);
  assert.equal(idle.status, S.IDLE, '原状态不可变');
  const accepted = transition(submitting, { type: E.SUBMIT_ACCEPTED }, { now: 1000 });
  assert.equal(accepted.status, S.WAITING);
  assert.equal(accepted.attempt, 1);
  assert.equal(accepted.submittedAt, 1000);
  assert.equal(accepted.endedAt, null);
  assert.equal(accepted.observedRunning, false);
  assert.equal(accepted.lastEvent, E.SUBMIT_ACCEPTED);
  assert.ok(Object.isFrozen(accepted));
  assert.equal(submitting.status, S.SUBMITTING);
});

test('正常回合：观察到 running=true 后再 false → endedNoArtifact(turn_ended)', () => {
  const w = waiting();
  const running = transition(w, { type: E.SESSION_RUNNING, running: true }, { now: 1500 });
  assert.equal(running.status, S.WAITING);
  assert.equal(running.observedRunning, true);
  assert.equal(running.lastEvent, E.SESSION_RUNNING);
  const ended = transition(running, { type: E.SESSION_RUNNING, running: false }, { now: 9000 });
  assert.equal(ended.status, S.ENDED_NO_ARTIFACT);
  assert.equal(ended.reason, R.TURN_ENDED);
  assert.equal(ended.endedAt, 9000);
  assert.equal(ended.observedRunning, true);
  assert.equal(ended.lastEvent, E.SESSION_RUNNING);
  assert.equal(running.status, S.WAITING, '原状态不可变');
});

test('等待中先发现新作品 → switching 并记录 artifactId', () => {
  const w = waiting();
  const found = transition(w, { type: E.ARTIFACT_FOUND, artifactId: 'art_new' }, { now: 5000 });
  assert.equal(found.status, S.SWITCHING);
  assert.equal(found.artifactId, 'art_new');
  assert.equal(found.reason, R.ARTIFACT_FOUND);
  assert.equal(found.error, null);
  assert.equal(found.endedAt, 5000);
  assert.equal(found.lastEvent, E.ARTIFACT_FOUND);
});

test('本轮结束（endedNoArtifact）后晚到的最终查询仍可切到新作品', () => {
  const w = waiting();
  const running = transition(w, { type: E.SESSION_RUNNING, running: true }, { now: 2000 });
  const ended = transition(running, { type: E.SESSION_RUNNING, running: false }, { now: 8000 });
  assert.equal(ended.status, S.ENDED_NO_ARTIFACT);
  const late = transition(ended, { type: E.ARTIFACT_FOUND, artifactId: 'art_late' }, { now: 8200 });
  assert.equal(late.status, S.SWITCHING);
  assert.equal(late.artifactId, 'art_late');
  assert.equal(late.reason, R.ARTIFACT_FOUND);
  assert.equal(late.endedAt, 8200);
});

test('从未观察到 running=true 时，初始 false 快照被忽略', () => {
  const w = waiting();
  const ignored = transition(w, { type: E.SESSION_RUNNING, running: false }, { now: 1200 });
  assert.equal(ignored, w, '不适用事件返回同一个 state 引用');
  assert.equal(ignored.status, S.WAITING);
  assert.equal(ignored.observedRunning, false);
  assert.equal(ignored.lastEvent, E.SUBMIT_ACCEPTED, '被忽略的事件不改变 lastEvent');
});

test('从未出现 running=true 时，稳定窗口到期 → endedNoArtifact(settle_elapsed)', () => {
  const w = waiting();
  const ended = transition(w, { type: E.SETTLE_ELAPSED }, { now: 4000 });
  assert.equal(ended.status, S.ENDED_NO_ARTIFACT);
  assert.equal(ended.reason, R.SETTLE_ELAPSED);
  assert.equal(ended.endedAt, 4000);
  assert.equal(ended.lastEvent, E.SETTLE_ELAPSED);
});

test('已观察到 running=true 后 SETTLE_ELAPSED 被忽略', () => {
  const running = transition(waiting(), { type: E.SESSION_RUNNING, running: true }, { now: 1500 });
  const after = transition(running, { type: E.SETTLE_ELAPSED }, { now: 9000 });
  assert.equal(after, running);
  assert.equal(after.status, S.WAITING);
});

test('重复的 SESSION_RUNNING(true) 不产生新状态', () => {
  const running = transition(waiting(), { type: E.SESSION_RUNNING, running: true }, { now: 1500 });
  assert.equal(transition(running, { type: E.SESSION_RUNNING, running: true }, { now: 1600 }), running);
});

test('endedNoArtifact 后忽略 SESSION_RUNNING 与 SETTLE_ELAPSED，重复 ARTIFACT_FOUND 被忽略', () => {
  const ended = transition(waiting(), { type: E.SETTLE_ELAPSED }, { now: 4000 });
  assert.equal(transition(ended, { type: E.SESSION_RUNNING, running: true }, { now: 4100 }), ended);
  assert.equal(transition(ended, { type: E.SESSION_RUNNING, running: false }, { now: 4100 }), ended);
  assert.equal(transition(ended, { type: E.SETTLE_ELAPSED }, { now: 4200 }), ended);
  const switching = transition(ended, { type: E.ARTIFACT_FOUND, artifactId: 'art_1' }, { now: 4300 });
  assert.equal(transition(switching, { type: E.ARTIFACT_FOUND, artifactId: 'art_2' }, { now: 4400 }), switching);
  assert.equal(switching.artifactId, 'art_1');
});

test('submitting 阶段忽略 SESSION_RUNNING/SETTLE_ELAPSED/ARTIFACT_FOUND', () => {
  const submitting = transition(createWaitState(OPTS), { type: E.SUBMIT_STARTED }, { now: 10 });
  assert.equal(transition(submitting, { type: E.SESSION_RUNNING, running: true }, { now: 20 }), submitting);
  assert.equal(transition(submitting, { type: E.SETTLE_ELAPSED }, { now: 30 }), submitting);
  assert.equal(transition(submitting, { type: E.ARTIFACT_FOUND, artifactId: 'art_x' }, { now: 35 }), submitting);
  assert.equal(submitting.status, S.SUBMITTING);
  assert.equal(submitting.artifactId, null);
  const accepted = transition(submitting, { type: E.SUBMIT_ACCEPTED }, { now: 40 });
  const found = transition(accepted, { type: E.ARTIFACT_FOUND, artifactId: 'art_x' }, { now: 50 });
  assert.equal(found.status, S.SWITCHING);
  assert.equal(found.artifactId, 'art_x');
});

test('CANCEL_WAIT：submitting 与 waiting 均进入 cancelled，终态/空闲忽略', () => {
  const submitting = transition(createWaitState(OPTS), { type: E.SUBMIT_STARTED }, { now: 10 });
  const cancelledSubmitting = transition(submitting, { type: E.CANCEL_WAIT }, { now: 20 });
  assert.equal(cancelledSubmitting.status, S.CANCELLED);
  assert.equal(cancelledSubmitting.reason, R.USER_CANCELLED);
  assert.equal(cancelledSubmitting.endedAt, 20);
  assert.equal(cancelledSubmitting.lastEvent, E.CANCEL_WAIT);

  const w = waiting();
  const running = transition(w, { type: E.SESSION_RUNNING, running: true }, { now: 1500 });
  const cancelled = transition(running, { type: E.CANCEL_WAIT }, { now: 2500 });
  assert.equal(cancelled.status, S.CANCELLED);
  assert.equal(cancelled.reason, R.USER_CANCELLED);
  assert.equal(cancelled.artifactId, null);
  assert.equal(cancelled.error, null);

  // 终态与空闲态不响应 CANCEL_WAIT
  for (const state of [createWaitState(OPTS), cancelled, transition(w, { type: E.TIMEOUT }, { now: 70000 }), transition(w, { type: E.ERROR, message: 'x' }, { now: 2000 }), transition(w, { type: E.ARTIFACT_FOUND, artifactId: 'art_1' }, { now: 2000 }), transition(w, { type: E.SETTLE_ELAPSED }, { now: 4000 })]) {
    assert.equal(transition(state, { type: E.CANCEL_WAIT }, { now: 99999 }), state);
  }
});

test('TIMEOUT：活动态进入 timedOut，其他状态忽略', () => {
  const w = waiting();
  const timedOut = transition(w, { type: E.TIMEOUT }, { now: 61000 });
  assert.equal(timedOut.status, S.TIMED_OUT);
  assert.equal(timedOut.reason, R.TIMEOUT);
  assert.equal(timedOut.endedAt, 61000);
  assert.equal(timedOut.lastEvent, E.TIMEOUT);

  const submitting = transition(createWaitState(OPTS), { type: E.SUBMIT_STARTED }, { now: 10 });
  assert.equal(transition(submitting, { type: E.TIMEOUT }, { now: 20 }).status, S.TIMED_OUT);

  const cancelled = transition(w, { type: E.CANCEL_WAIT }, { now: 2000 });
  assert.equal(transition(cancelled, { type: E.TIMEOUT }, { now: 61000 }), cancelled);
  assert.equal(transition(createWaitState(OPTS), { type: E.TIMEOUT }, { now: 61000 }).status, S.IDLE);
  assert.equal(transition(timedOut, { type: E.TIMEOUT }, { now: 90000 }), timedOut);
  assert.equal(transition(timedOut, { type: E.ARTIFACT_FOUND, artifactId: 'art_1' }, { now: 90000 }), timedOut);
  assert.equal(transition(timedOut, { type: E.CANCEL_WAIT }, { now: 90000 }), timedOut);
});

test('ERROR：提交被拒绝立即进入 error 并保留原因', () => {
  const submitting = transition(createWaitState(OPTS), { type: E.SUBMIT_STARTED }, { now: 10 });
  const rejected = transition(submitting, { type: E.ERROR, reason: 'submit_rejected', message: '会话正忙' }, { now: 30 });
  assert.equal(rejected.status, S.ERROR);
  assert.equal(rejected.reason, 'submit_rejected');
  assert.equal(rejected.error, '会话正忙');
  assert.equal(rejected.endedAt, 30);
  assert.equal(rejected.lastEvent, E.ERROR);
  assert.equal(submitting.status, S.SUBMITTING, '原状态不变');
});

test('ERROR：message / Error / 字符串 / 缺省原因 的取值规则', () => {
  const w = waiting();
  const fromError = transition(w, { type: E.ERROR, error: new Error('网络中断') }, { now: 2000 });
  assert.equal(fromError.status, S.ERROR);
  assert.equal(fromError.reason, R.ERROR);
  assert.equal(fromError.error, '网络中断');

  const fromString = transition(w, { type: E.ERROR, error: '直接字符串' }, { now: 2000 });
  assert.equal(fromString.reason, R.ERROR);
  assert.equal(fromString.error, '直接字符串');

  const messageWins = transition(w, { type: E.ERROR, message: '优先消息', error: new Error('次要') }, { now: 2000 });
  assert.equal(messageWins.error, '优先消息');

  const blankFallback = transition(w, { type: E.ERROR, message: '   ', reason: '  ', error: new Error('来自错误对象') }, { now: 2000 });
  assert.equal(blankFallback.reason, R.ERROR);
  assert.equal(blankFallback.error, '来自错误对象');

  const nothing = transition(w, { type: E.ERROR }, { now: 2000 });
  assert.equal(nothing.error, null);
  assert.equal(nothing.reason, R.ERROR);
  assert.equal(nothing.status, S.ERROR);
});

test('ERROR：非活动状态被忽略', () => {
  const w = waiting();
  const idle = createWaitState(OPTS);
  assert.equal(transition(idle, { type: E.ERROR, message: 'x' }, { now: 1 }), idle);
  for (const state of [
    transition(w, { type: E.CANCEL_WAIT }, { now: 2000 }),
    transition(w, { type: E.TIMEOUT }, { now: 2000 }),
    transition(w, { type: E.ERROR, message: '先错' }, { now: 2000 }),
    transition(w, { type: E.ARTIFACT_FOUND, artifactId: 'art_1' }, { now: 2000 }),
    transition(w, { type: E.SETTLE_ELAPSED }, { now: 2000 }),
  ]) {
    assert.equal(transition(state, { type: E.ERROR, message: '后错' }, { now: 3000 }), state);
  }
});

test('SUBMIT_ACCEPTED 只在 submitting 生效，其他状态忽略', () => {
  const idle = createWaitState(OPTS);
  assert.equal(transition(idle, { type: E.SUBMIT_ACCEPTED }, { now: 1 }), idle);
  const w = waiting();
  assert.equal(transition(w, { type: E.SUBMIT_ACCEPTED }, { now: 2000 }), w);
  assert.equal(w.submittedAt, 1000);
  const cancelled = transition(w, { type: E.CANCEL_WAIT }, { now: 2000 });
  assert.equal(transition(cancelled, { type: E.SUBMIT_ACCEPTED }, { now: 3000 }), cancelled);
});

test('SUBMIT_STARTED：活动状态忽略；从终态可重新发起并递增 attempt、清空旧结果', () => {
  let state = createWaitState(OPTS);
  state = transition(state, { type: E.SUBMIT_STARTED }, { now: 100 });
  assert.equal(transition(state, { type: E.SUBMIT_STARTED }, { now: 110 }), state);
  state = transition(state, { type: E.SUBMIT_ACCEPTED }, { now: 1000 });
  assert.equal(transition(state, { type: E.SUBMIT_STARTED }, { now: 1100 }), state);

  const switching = transition(state, { type: E.ARTIFACT_FOUND, artifactId: 'art_old' }, { now: 2000 });
  assert.equal(switching.attempt, 1);
  const restarted = transition(switching, { type: E.SUBMIT_STARTED }, { now: 3000 });
  assert.equal(restarted.status, S.SUBMITTING);
  assert.equal(restarted.attempt, 2);
  assert.equal(restarted.artifactId, null);
  assert.equal(restarted.reason, null);
  assert.equal(restarted.error, null);
  assert.equal(restarted.observedRunning, false);
  assert.equal(restarted.submittedAt, null);
  assert.equal(restarted.endedAt, null);
  assert.equal(restarted.lastEvent, E.SUBMIT_STARTED);
  assert.equal(restarted.settleWindowMs, 3000);
  assert.equal(switching.artifactId, 'art_old', '原状态不变');
});

test('RESET：任何状态回到 idle，attempt 递增并清空等待数据', () => {
  const idle = createWaitState(OPTS);
  const resetFromIdle = transition(idle, { type: E.RESET }, { now: 5 });
  assert.equal(resetFromIdle.status, S.IDLE);
  assert.equal(resetFromIdle.attempt, 1);
  assert.equal(resetFromIdle.lastEvent, E.RESET);

  const w = waiting();
  const running = transition(w, { type: E.SESSION_RUNNING, running: true }, { now: 1500 });
  const ended = transition(running, { type: E.ERROR, reason: 'boom', message: '坏了' }, { now: 2500 });
  const reset = transition(ended, { type: E.RESET }, { now: 3000 });
  assert.equal(reset.status, S.IDLE);
  assert.equal(reset.attempt, 2);
  assert.equal(reset.observedRunning, false);
  assert.equal(reset.artifactId, null);
  assert.equal(reset.reason, null);
  assert.equal(reset.error, null);
  assert.equal(reset.submittedAt, null);
  assert.equal(reset.endedAt, null);
  assert.equal(reset.lastEvent, E.RESET);
  assert.equal(reset.pollIntervalMs, 1000);
  assert.ok(Object.isFrozen(reset));
});

test('时钟：options.now 优先于 event.at，缺省用 Date.now', () => {
  const submitting = transition(createWaitState(OPTS), { type: E.SUBMIT_STARTED }, { now: 10 });
  const fromEventAt = transition(submitting, { type: E.SUBMIT_ACCEPTED, at: 2222 });
  assert.equal(fromEventAt.submittedAt, 2222);
  const fromOptions = transition(submitting, { type: E.SUBMIT_ACCEPTED, at: 2222 }, { now: 3333 });
  assert.equal(fromOptions.submittedAt, 3333);
  const before = Date.now();
  const fromClock = transition(submitting, { type: E.SUBMIT_ACCEPTED });
  const after = Date.now();
  assert.ok(fromClock.submittedAt >= before && fromClock.submittedAt <= after);
  assert.throws(() => transition(submitting, { type: E.SUBMIT_ACCEPTED, at: NaN }), RangeError);
  assert.throws(() => transition(submitting, { type: E.SUBMIT_ACCEPTED }, { now: Infinity }), RangeError);
  assert.throws(() => transition(submitting, { type: E.RESET }, { now: NaN }), RangeError);
});

test('非法 state / event / 载荷抛出明确错误', () => {
  const state = createWaitState(OPTS);
  assert.throws(() => transition(null, { type: E.RESET }), TypeError);
  assert.throws(() => transition({ status: 'bogus' }, { type: E.RESET }), TypeError);
  assert.throws(() => transition(state, null), RangeError);
  assert.throws(() => transition(state, { type: 'NOT_AN_EVENT' }), RangeError);
  assert.throws(() => transition(state, {}), RangeError);
  assert.throws(() => transition(state, 'SUBMIT_STARTED'), RangeError);

  const w = waiting();
  assert.throws(
    () => transition(w, { type: E.SESSION_RUNNING }),
    (err) => err instanceof TypeError && /running/.test(err.message),
  );
  assert.throws(() => transition(w, { type: E.SESSION_RUNNING, running: 1 }), TypeError);
  assert.throws(() => transition(state, { type: E.SESSION_RUNNING, running: 'yes' }), TypeError, '布尔校验先于状态判断');
  assert.throws(() => transition(w, { type: E.ARTIFACT_FOUND }), TypeError);
  assert.throws(() => transition(w, { type: E.ARTIFACT_FOUND, artifactId: '' }), TypeError);
  assert.throws(() => transition(w, { type: E.ARTIFACT_FOUND, artifactId: '   ' }), TypeError);
  assert.throws(() => transition(w, { type: E.ARTIFACT_FOUND, artifactId: 42 }), TypeError);
  // 即使当前状态不适用，非法载荷仍先抛错
  assert.throws(() => transition(state, { type: E.ARTIFACT_FOUND, artifactId: '' }), TypeError);
});

test('不适用事件返回同一个 state 引用，适用事件返回新冻结对象', () => {
  const w = waiting();
  const found = transition(w, { type: E.ARTIFACT_FOUND, artifactId: 'art_1' });
  assert.notEqual(found, w);
  assert.ok(Object.isFrozen(found));
  assert.equal(transition(found, { type: E.SESSION_RUNNING, running: true }), found);
  assert.equal(transition(found, { type: E.SESSION_RUNNING, running: false }), found);
  assert.equal(transition(found, { type: E.SETTLE_ELAPSED }), found);
  assert.equal(found.status, S.SWITCHING);
  assert.equal(Object.keys(found).length, Object.keys(w).length);
});

test('查询辅助函数覆盖全部状态', () => {
  const active = [S.SUBMITTING, S.WAITING];
  const terminal = [S.SWITCHING, S.ENDED_NO_ARTIFACT, S.CANCELLED, S.TIMED_OUT, S.ERROR];
  const all = [S.IDLE, ...active, ...terminal];
  for (const status of all) {
    const state = Object.freeze({ ...createWaitState(OPTS), status });
    const wantActive = active.includes(status);
    const wantTerminal = terminal.includes(status);
    assert.equal(isWaitActive(state), wantActive, `isWaitActive(${status})`);
    assert.equal(isWaitBusy(state), wantActive, `isWaitBusy(${status})`);
    assert.equal(canCancelWait(state), wantActive, `canCancelWait(${status})`);
    assert.equal(isWaitTerminal(state), wantTerminal, `isWaitTerminal(${status})`);
    assert.equal(canSubmitWait(state), status === S.IDLE || wantTerminal, `canSubmitWait(${status})`);
    assert.equal(shouldPollWait(state), status === S.WAITING, `shouldPollWait(${status})`);
    assert.equal(shouldStopWaitTimers(state), !wantActive, `shouldStopWaitTimers(${status})`);
  }
  assert.equal(isWaitActive(null), false);
  assert.equal(isWaitTerminal(undefined), false);
  assert.equal(isWaitBusy(null), false);
  assert.equal(canCancelWait(null), false);
  assert.equal(canSubmitWait(null), false);
  assert.equal(shouldPollWait(null), false);
  assert.equal(shouldStopWaitTimers(null), true);
});

test('waitDeadlines：提交被接受前为 null，接受后给出稳定窗口与超时截止时间', () => {
  const idle = createWaitState(OPTS);
  assert.equal(waitDeadlines(idle), null);
  assert.equal(waitDeadlines(null), null);
  const submitting = transition(idle, { type: E.SUBMIT_STARTED }, { now: 100 });
  assert.equal(waitDeadlines(submitting), null);

  const w = waiting();
  const deadlines = waitDeadlines(w);
  assert.deepEqual({ ...deadlines }, { settleAt: 4000, timeoutAt: 61000 });
  assert.ok(Object.isFrozen(deadlines));

  const custom = waiting({ pollIntervalMs: 700, settlePollCycles: 4, timeoutMs: 12345, settleWindowMs: 5000 });
  assert.deepEqual({ ...waitDeadlines(custom) }, { settleAt: 6000, timeoutAt: 13345 });

  const ended = transition(w, { type: E.SETTLE_ELAPSED }, { now: 4000 });
  assert.deepEqual({ ...waitDeadlines(ended) }, { settleAt: 4000, timeoutAt: 61000 });
});

test('完整场景：上一轮结束后重新提交，旧结果不串入新等待', () => {
  let state = createWaitState(OPTS);
  state = transition(state, { type: E.SUBMIT_STARTED }, { now: 100 });
  state = transition(state, { type: E.SUBMIT_ACCEPTED }, { now: 1000 });
  state = transition(state, { type: E.SESSION_RUNNING, running: true }, { now: 1200 });
  state = transition(state, { type: E.SESSION_RUNNING, running: false }, { now: 5000 });
  assert.equal(state.status, S.ENDED_NO_ARTIFACT);
  assert.equal(shouldStopWaitTimers(state), true);
  assert.equal(canSubmitWait(state), true);

  state = transition(state, { type: E.SUBMIT_STARTED }, { now: 6000 });
  assert.equal(state.attempt, 2);
  assert.equal(state.status, S.SUBMITTING);
  assert.equal(shouldStopWaitTimers(state), false);
  state = transition(state, { type: E.SUBMIT_ACCEPTED }, { now: 7000 });
  assert.equal(state.status, S.WAITING);
  assert.equal(state.submittedAt, 7000);
  assert.equal(shouldPollWait(state), true);
  assert.equal(state.observedRunning, false);
  // 旧 state 的 observedRunning 不影响新等待：初始 false 仍被忽略
  assert.equal(transition(state, { type: E.SESSION_RUNNING, running: false }, { now: 7100 }), state);
  // 新回合正常观察到 running
  state = transition(state, { type: E.SESSION_RUNNING, running: true }, { now: 7200 });
  assert.equal(state.observedRunning, true);
  state = transition(state, { type: E.ARTIFACT_FOUND, artifactId: 'art_v2' }, { now: 9000 });
  assert.equal(state.status, S.SWITCHING);
  assert.equal(state.artifactId, 'art_v2');
  assert.equal(state.attempt, 2);
  assert.equal(shouldStopWaitTimers(state), true);
  assert.equal(shouldPollWait(state), false);
  assert.equal(canSubmitWait(state), true);
});
