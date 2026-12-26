// 右侧栏图片工作面板：加载作品详情、标注（点选/框选/圈选）、导出蒙版与标注预览、创建标注、
// 通过 session.prompt('queue') 让助手调用 edit_image，并在等待态轮询新作品、订阅 running、自动切版本。
import * as React from 'react';
import {
  computeImageDisplayRect, clientPointToNormalized, buildLocalGeometryFromNormalized,
} from '../shared/geometry.js';
import {
  WAIT_STATUSES, WAIT_EVENTS, DEFAULT_WAIT_OPTIONS,
  createWaitState, transition, isWaitBusy, canSubmitWait, shouldPollWait, waitDeadlines,
} from '../shared/wait-machine.js';
import { normalizeNormalizedSelection } from '../shared/normalize.js';
import {
  parseArtifactResourceAddress, describeSelection, selectionErrorText, buildEditRequest,
  buildRegenerateRequest, pickNewArtifact, modelLabelKey, errorMessage, truncateText,
} from './pure.js';
import { createStudioApi } from './api.js';
import { drawSelectionOverlay, readThemeColors } from './overlay.js';
import { exportMaskPngBase64, exportAnnotatedPngBase64 } from './export.js';

export function createArtifactTab(ctx, t) {
  return function ArtifactTab(props) {
    const { sessionId, useTabInfo } = props;
    const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : null;
    const contentId = tabInfo && tabInfo.tab && typeof tabInfo.tab.contentId === 'string' ? tabInfo.tab.contentId : '';
    const initialId = parseArtifactResourceAddress(contentId);

    const api = React.useMemo(() => createStudioApi({}), []);
    const [activeId, setActiveId] = React.useState(initialId);
    const activeIdRef = React.useRef(initialId);
    const [detail, setDetail] = React.useState(null);
    const [detailLoading, setDetailLoading] = React.useState(Boolean(initialId));
    const [detailError, setDetailError] = React.useState(null);
    const [reloadKey, setReloadKey] = React.useState(0);
    const [tool, setTool] = React.useState('point');
    const [selection, setSelection] = React.useState(null);
    const [draftPoints, setDraftPoints] = React.useState([]);
    const draftRef = React.useRef([]);
    const [hoverPoint, setHoverPoint] = React.useState(null);
    const [drag, setDrag] = React.useState(null);
    const dragRef = React.useRef(null);
    const [imageStatus, setImageStatus] = React.useState('loading');
    const [imageRetry, setImageRetry] = React.useState(0);
    const [keyCursor, setKeyCursor] = React.useState({ u: 0.5, v: 0.5 });
    const keyCursorRef = React.useRef({ u: 0.5, v: 0.5 });
    const [keyboardFocus, setKeyboardFocus] = React.useState(false);
    const [instruction, setInstruction] = React.useState('');
    const [notice, setNotice] = React.useState(null);
    const [waitState, setWaitState] = React.useState(() => createWaitState({ ...DEFAULT_WAIT_OPTIONS }));
    const waitRef = React.useRef(waitState);
    const baselineRef = React.useRef(new Set());
    const [layout, setLayout] = React.useState(() => ({
      width: 0,
      dpr: 1,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
    }));

    const stageRef = React.useRef(null);
    const canvasRef = React.useRef(null);
    const imageRef = React.useRef(null);

    const artifact = detail && detail.artifact && typeof detail.artifact === 'object' ? detail.artifact : null;
    const lineage = detail && Array.isArray(detail.lineage)
      ? detail.lineage.filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
      : [];
    const currentArtifactRef = React.useRef(null);
    currentArtifactRef.current = artifact;
    const lineageRef = React.useRef([]);
    lineageRef.current = lineage;

    const dispatchWait = React.useCallback((event) => {
      const next = transition(waitRef.current, event, { now: Date.now() });
      if (next !== waitRef.current) {
        waitRef.current = next;
        setWaitState(next);
      }
      return next;
    }, []);

    function resetAnnotationState() {
      setSelection(null);
      setDrag(null);
      dragRef.current = null;
      setDraftPoints([]);
      draftRef.current = [];
      setHoverPoint(null);
      setNotice(null);
    }

    function switchActiveArtifact(id, options = {}) {
      activeIdRef.current = id;
      setActiveId(id);
      setDetail(null);
      setDetailLoading(true);
      setDetailError(null);
      setImageStatus('loading');
      setImageRetry(0);
      resetAnnotationState();
      if (options.clearInstruction) setInstruction('');
    }

    // 同一个 tab 被导航到另一个资源地址时切换作品并重置本次等待。
    const lastContentIdRef = React.useRef(contentId);
    React.useEffect(() => {
      if (contentId === lastContentIdRef.current) return;
      lastContentIdRef.current = contentId;
      const parsed = parseArtifactResourceAddress(contentId);
      if (!parsed || parsed === activeIdRef.current) return;
      dispatchWait({ type: WAIT_EVENTS.RESET });
      switchActiveArtifact(parsed, { clearInstruction: true });
    }, [contentId]);

    // 按 activeId 拉取作品详情。
    React.useEffect(() => {
      if (!activeId) {
        setDetail(null);
        setDetailLoading(false);
        return undefined;
      }
      let cancelled = false;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      setDetailLoading(true);
      setDetailError(null);
      api.getArtifactDetail(activeId, controller ? { signal: controller.signal } : {})
        .then((data) => {
          if (cancelled) return;
          setDetail(data);
          setDetailLoading(false);
        })
        .catch((error) => {
          if (cancelled) return;
          if (error && error.name === 'AbortError') return;
          setDetailError(errorMessage(error));
          setDetailLoading(false);
        });
      return () => {
        cancelled = true;
        if (controller) controller.abort();
      };
    }, [activeId, reloadKey, api]);

    const hasArtifact = Boolean(artifact);
    React.useEffect(() => {
      const el = stageRef.current;
      if (!el) return undefined;
      const measure = () => {
        const rect = el.getBoundingClientRect();
        const next = {
          width: Math.max(0, Math.round(rect.width)),
          dpr: typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1,
          viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
        };
        setLayout((prev) => (prev.width === next.width && prev.dpr === next.dpr && prev.viewportHeight === next.viewportHeight ? prev : next));
      };
      measure();
      let observer = null;
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(measure);
        observer.observe(el);
      }
      if (typeof window !== 'undefined') window.addEventListener('resize', measure);
      return () => {
        if (observer) observer.disconnect();
        if (typeof window !== 'undefined') window.removeEventListener('resize', measure);
      };
    }, [hasArtifact, activeId]);

    const maxStageHeight = Math.max(180, Math.floor((layout.viewportHeight || 720) * 0.56));
    const naturalHeight = artifact && artifact.width > 0
      ? Math.round((layout.width || 320) * (artifact.height / artifact.width))
      : 320;
    const stageHeight = Math.max(120, Math.min(naturalHeight || 320, maxStageHeight));
    const hasLayout = layout.width > 0 && Boolean(artifact) && artifact.width > 0 && artifact.height > 0;
    const displayRectLocal = hasLayout
      ? computeImageDisplayRect({
          containerWidth: layout.width,
          containerHeight: stageHeight,
          containerLeft: 0,
          containerTop: 0,
          sourceWidth: artifact.width,
          sourceHeight: artifact.height,
        })
      : { left: 0, top: 0, width: layout.width, height: stageHeight, scale: 1 };

    const geometry = React.useMemo(() => {
      if (!artifact || !selection) return null;
      try {
        return buildLocalGeometryFromNormalized(selection, artifact.width, artifact.height);
      } catch {
        return null;
      }
    }, [selection, artifact]);

    // 重绘叠加层（选区高亮 + 实际虚线裁切框 + 进行中的框选/圈选草稿）。
    React.useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas || !artifact || !hasLayout) return;
      const dpr = layout.dpr || 1;
      const wantW = Math.max(1, Math.round(layout.width * dpr));
      const wantH = Math.max(1, Math.round(stageHeight * dpr));
      if (canvas.width !== wantW) canvas.width = wantW;
      if (canvas.height !== wantH) canvas.height = wantH;
      const c2d = canvas.getContext('2d');
      if (!c2d) return;
      drawSelectionOverlay(c2d, {
        dpr,
        displayRect: displayRectLocal,
        sourceWidth: artifact.width,
        sourceHeight: artifact.height,
        selection,
        drag,
        draftPoints,
        hoverPoint: hoverPoint || (keyboardFocus ? keyCursor : null),
        cursorPoint: keyboardFocus ? keyCursor : null,
        colors: readThemeColors(canvas),
      });
    }, [selection, drag, draftPoints, hoverPoint, keyboardFocus, keyCursor, layout.width, layout.dpr, stageHeight, artifact, hasLayout]);

    const checkNewArtifact = React.useCallback(async () => {
      try {
        const list = await api.listSessionArtifacts(sessionId, 100);
        const chosen = pickNewArtifact(list, {
          baselineIds: baselineRef.current,
          submittedAtMs: waitRef.current.submittedAt || 0,
          currentArtifact: currentArtifactRef.current,
        });
        if (chosen) {
          dispatchWait({ type: WAIT_EVENTS.ARTIFACT_FOUND, artifactId: chosen.id });
          return { ok: true, artifactId: chosen.id };
        }
        return { ok: true, artifactId: null };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }, [api, sessionId, dispatchWait]);

    // 等待态：轮询本会话提交后的新作品 + 订阅 session.running + 稳定窗口/超时定时器；结束或卸载即清理。
    React.useEffect(() => {
      if (waitState.status !== WAIT_STATUSES.WAITING) return undefined;
      let stopped = false;
      let sawRunningEnd = false;
      const boundSession = (() => {
        try {
          const binding = ctx.sessions && typeof ctx.sessions.binding === 'function' ? ctx.sessions.binding(sessionId) : null;
          return binding ? binding.session : null;
        } catch {
          return null;
        }
      })();
      let unsubscribe = null;
      const query = () => checkNewArtifact().then((result) => {
        if (stopped) return result;
        if (!result.ok) {
          setNotice({ kind: 'info', text: t('panelPollError') });
        } else {
          setNotice((prev) => (prev && prev.text === t('panelPollError') ? null : prev));
        }
        return result;
      });
      if (boundSession) {
        let snap = null;
        try {
          snap = typeof boundSession.getSnapshot === 'function' ? boundSession.getSnapshot() : null;
        } catch {
          snap = null;
        }
        if (snap && snap.running) dispatchWait({ type: WAIT_EVENTS.SESSION_RUNNING, running: true });
        if (typeof boundSession.subscribe === 'function') {
          unsubscribe = boundSession.subscribe(() => {
            if (stopped) return;
            let state = null;
            try {
              state = boundSession.getSnapshot();
            } catch {
              state = null;
            }
            if (!state) return;
            if (state.running) {
              dispatchWait({ type: WAIT_EVENTS.SESSION_RUNNING, running: true });
              return;
            }
            // 观察到 running 由 true→false：先做一次最终作品查询，再根据结果决定切换或“本轮未生成”。
            sawRunningEnd = true;
            query().then((result) => {
              if (stopped || !result.ok || result.artifactId) return;
              dispatchWait({ type: WAIT_EVENTS.SESSION_RUNNING, running: false });
            });
          });
        }
      }
      const interval = setInterval(() => {
        if (stopped) return;
        if (!shouldPollWait(waitRef.current)) return;
        query().then((result) => {
          if (stopped || !result.ok || result.artifactId) return;
          if (waitRef.current.status !== WAIT_STATUSES.WAITING) return;
          if (sawRunningEnd) {
            dispatchWait({ type: WAIT_EVENTS.SESSION_RUNNING, running: false });
            return;
          }
          const dl = waitDeadlines(waitRef.current);
          if (dl && !waitRef.current.observedRunning && Date.now() >= dl.settleAt) {
            dispatchWait({ type: WAIT_EVENTS.SETTLE_ELAPSED });
          }
        });
      }, waitState.pollIntervalMs);
      const deadlines = waitDeadlines(waitState);
      let settleTimer = null;
      let timeoutTimer = null;
      if (deadlines) {
        settleTimer = setTimeout(() => {
          if (stopped) return;
          query().then((result) => {
            if (stopped || !result.ok || result.artifactId) return;
            dispatchWait({ type: WAIT_EVENTS.SETTLE_ELAPSED });
          });
        }, Math.max(0, deadlines.settleAt - Date.now()));
        timeoutTimer = setTimeout(() => {
          if (stopped) return;
          query().then(() => {
            if (stopped) return;
            dispatchWait({ type: WAIT_EVENTS.TIMEOUT });
          });
        }, Math.max(0, deadlines.timeoutAt - Date.now()));
      }
      return () => {
        stopped = true;
        clearInterval(interval);
        if (settleTimer) clearTimeout(settleTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (typeof unsubscribe === 'function') unsubscribe();
      };
    }, [waitState.status, waitState.attempt, dispatchWait, checkNewArtifact, sessionId, ctx, t]);

    // 本轮结束但仍无新作品：1.2 秒后补一次最终查询（防止作品落盘略晚于 running=false）。
    React.useEffect(() => {
      if (waitState.status !== WAIT_STATUSES.ENDED_NO_ARTIFACT) return undefined;
      let cancelled = false;
      const timer = setTimeout(() => {
        if (!cancelled) checkNewArtifact();
      }, 1200);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [waitState.status, waitState.attempt, checkNewArtifact]);

    // 发现新作品：同面板自动切到新版本、清空选区与输入，并结束本次等待状态。
    React.useEffect(() => {
      if (waitState.status !== WAIT_STATUSES.SWITCHING || !waitState.artifactId) return;
      switchActiveArtifact(waitState.artifactId, { clearInstruction: true });
      setNotice({ kind: 'success', text: t('waitSwitched') });
      dispatchWait({ type: WAIT_EVENTS.RESET });
    }, [waitState.status, waitState.artifactId]);

    function rawPointFromEvent(event) {
      const stageEl = stageRef.current;
      if (!stageEl || !artifact) return { inside: false, point: null };
      const clientX = typeof event.clientX === 'number' ? event.clientX : NaN;
      const clientY = typeof event.clientY === 'number' ? event.clientY : NaN;
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return { inside: false, point: null };
      const rect = stageEl.getBoundingClientRect();
      const displayClientRect = {
        left: rect.left + displayRectLocal.left,
        top: rect.top + displayRectLocal.top,
        width: displayRectLocal.width,
        height: displayRectLocal.height,
      };
      if (displayClientRect.width <= 0 || displayClientRect.height <= 0) return { inside: false, point: null };
      const tolerance = 2;
      const inside = clientX >= displayClientRect.left - tolerance
        && clientX <= displayClientRect.left + displayClientRect.width + tolerance
        && clientY >= displayClientRect.top - tolerance
        && clientY <= displayClientRect.top + displayClientRect.height + tolerance;
      if (!inside) return { inside: false, point: null };
      try {
        return { inside: true, point: clientPointToNormalized({ clientX, clientY }, displayClientRect) };
      } catch {
        return { inside: false, point: null };
      }
    }

    // 拖拽进行中允许钳制到图像边缘：指针移出后仍在边缘继续扩展选区。
    function normalizedPointFromEvent(event) {
      const stageEl = stageRef.current;
      if (!stageEl || !artifact) return null;
      const rect = stageEl.getBoundingClientRect();
      const displayClientRect = {
        left: rect.left + displayRectLocal.left,
        top: rect.top + displayRectLocal.top,
        width: displayRectLocal.width,
        height: displayRectLocal.height,
      };
      if (displayClientRect.width <= 0 || displayClientRect.height <= 0) return null;
      try {
        return clientPointToNormalized({ clientX: event.clientX, clientY: event.clientY }, displayClientRect);
      } catch {
        return null;
      }
    }

    function applyCandidateSelection(candidate) {
      if (!artifact || imageStatus !== 'loaded') return false;
      try {
        const normalized = normalizeNormalizedSelection(candidate);
        buildLocalGeometryFromNormalized(normalized, artifact.width, artifact.height);
        setSelection(normalized);
        setDrag(null);
        dragRef.current = null;
        setDraftPoints([]);
        draftRef.current = [];
        setHoverPoint(null);
        setNotice(null);
        return true;
      } catch (error) {
        setNotice({ kind: 'info', text: selectionErrorText(t, error) });
        return false;
      }
    }

    function finishPolygon(points) {
      if (!Array.isArray(points) || points.length < 3) {
        setNotice({ kind: 'info', text: t('panelSelectionTooFew') });
        return false;
      }
      return applyCandidateSelection({ kind: 'polygon', points });
    }

    function handlePointerDown(event) {
      if (busy || !artifact || imageStatus !== 'loaded') return;
      if (typeof event.button === 'number' && event.button !== 0) return;
      if (tool === 'polygon') return;
      const raw = rawPointFromEvent(event);
      if (!raw || !raw.inside) return;
      const point = raw.point;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (tool === 'point') {
        applyCandidateSelection({ kind: 'point', point });
        return;
      }
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // 忽略指针捕获失败。
        }
      }
      const nextDrag = { anchor: point, current: point };
      dragRef.current = nextDrag;
      setDrag(nextDrag);
      setHoverPoint(null);
      setNotice(null);
    }

    function handlePointerMove(event) {
      if (busy || !artifact || imageStatus !== 'loaded') return;
      if (tool === 'rect' && dragRef.current) {
        const point = normalizedPointFromEvent(event);
        if (!point) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        const nextDrag = { anchor: dragRef.current.anchor, current: point };
        dragRef.current = nextDrag;
        setDrag(nextDrag);
      } else if (tool === 'polygon' && draftRef.current.length > 0) {
        const raw = rawPointFromEvent(event);
        setHoverPoint(raw && raw.inside ? raw.point : null);
      }
    }

    function handlePointerUp(event) {
      if (tool !== 'rect' || !dragRef.current) return;
      const current = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      const point = normalizedPointFromEvent(event) || current.current;
      if (typeof event.currentTarget.releasePointerCapture === 'function') {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // 忽略释放失败。
        }
      }
      const x0 = Math.min(current.anchor.u, point.u);
      const x1 = Math.max(current.anchor.u, point.u);
      const y0 = Math.min(current.anchor.v, point.v);
      const y1 = Math.max(current.anchor.v, point.v);
      if (x1 - x0 <= 0 || y1 - y0 <= 0) {
        setNotice({ kind: 'info', text: t('panelSelectionTooSmall') });
        return;
      }
      applyCandidateSelection({ kind: 'rect', rect: { x0, y0, x1, y1 } });
    }

    function handlePointerCancel() {
      dragRef.current = null;
      setDrag(null);
    }

    function handlePointerLeave() {
      if (tool === 'polygon') setHoverPoint(null);
    }

    function handleCanvasClick(event) {
      if (busy || !artifact || imageStatus !== 'loaded' || tool !== 'polygon') return;
      if (typeof event.button === 'number' && event.button !== 0) return;
      const raw = rawPointFromEvent(event);
      if (!raw || !raw.inside) return;
      const point = raw.point;
      if (event.detail >= 2) {
        finishPolygon(draftRef.current);
        return;
      }
      const next = [...draftRef.current, point];
      draftRef.current = next;
      setDraftPoints(next);
      setHoverPoint(point);
      setNotice(null);
    }

    function handleCanvasKeyDown(event) {
      if (event.key === 'Escape') {
        if (draftRef.current.length > 0) {
          draftRef.current = [];
          setDraftPoints([]);
          setHoverPoint(null);
          setNotice(null);
        } else if (selection) {
          setSelection(null);
          setNotice(null);
        }
        return;
      }
      const isArrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown';
      if (isArrow) {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        const delta = event.shiftKey ? 0.1 : 0.02;
        const cur = keyCursorRef.current || { u: 0.5, v: 0.5 };
        const clamp01 = (x) => Math.min(1, Math.max(0, Math.round(x * 1000) / 1000));
        const next = {
          u: clamp01(cur.u + (event.key === 'ArrowRight' ? delta : event.key === 'ArrowLeft' ? -delta : 0)),
          v: clamp01(cur.v + (event.key === 'ArrowDown' ? delta : event.key === 'ArrowUp' ? -delta : 0)),
        };
        keyCursorRef.current = next;
        setKeyCursor(next);
        if (tool === 'rect' && dragRef.current) {
          const nextDrag = { anchor: dragRef.current.anchor, current: next };
          dragRef.current = nextDrag;
          setDrag(nextDrag);
        }
        if (tool === 'polygon' && draftRef.current.length > 0) setHoverPoint(next);
        return;
      }
      if (busy || imageStatus !== 'loaded') return;
      const cursor = keyCursorRef.current || { u: 0.5, v: 0.5 };
      if (event.key === 'Enter' || event.key === ' ') {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (tool === 'point') {
          applyCandidateSelection({ kind: 'point', point: cursor });
        } else if (tool === 'rect') {
          if (!dragRef.current) {
            const nextDrag = { anchor: cursor, current: cursor };
            dragRef.current = nextDrag;
            setDrag(nextDrag);
            setNotice(null);
          } else {
            const anchor = dragRef.current.anchor;
            dragRef.current = null;
            setDrag(null);
            const x0 = Math.min(anchor.u, cursor.u);
            const x1 = Math.max(anchor.u, cursor.u);
            const y0 = Math.min(anchor.v, cursor.v);
            const y1 = Math.max(anchor.v, cursor.v);
            if (x1 - x0 <= 0 || y1 - y0 <= 0) {
              setNotice({ kind: 'info', text: t('panelSelectionTooSmall') });
            } else {
              applyCandidateSelection({ kind: 'rect', rect: { x0, y0, x1, y1 } });
            }
          }
        } else if (tool === 'polygon') {
          if (draftRef.current.length >= 3 && !event.shiftKey) {
            finishPolygon(draftRef.current);
          } else {
            const next = [...draftRef.current, cursor];
            draftRef.current = next;
            setDraftPoints(next);
            setHoverPoint(cursor);
            setNotice(null);
          }
        }
        return;
      }
      if (event.key === 'Backspace' && tool === 'polygon' && draftRef.current.length > 0) {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        const next = draftRef.current.slice(0, -1);
        draftRef.current = next;
        setDraftPoints(next);
        if (next.length === 0) setHoverPoint(null);
      }
    }

    function selectTool(nextTool) {
      if (busy || imageStatus !== 'loaded') return;
      setTool(nextTool);
      draftRef.current = [];
      setDraftPoints([]);
      dragRef.current = null;
      setDrag(null);
      setHoverPoint(null);
      setNotice(null);
    }

    function clearAnnotation() {
      if (busy || imageStatus !== 'loaded') return;
      resetAnnotationState();
    }

    function handlePickVersion(id) {
      if (busy || id === activeIdRef.current) return;
      switchActiveArtifact(id, { clearInstruction: false });
    }

    async function snapshotBaseline(currentArtifact, lineageList) {
      const ids = new Set();
      try {
        const list = await api.listSessionArtifacts(sessionId, 100);
        for (const item of list) {
          if (item && typeof item.id === 'string') ids.add(item.id);
        }
      } catch {
        // 列表暂不可用时退回到谱系内已知 ID。
      }
      for (const item of lineageList) {
        if (item && typeof item.id === 'string') ids.add(item.id);
      }
      if (currentArtifact && typeof currentArtifact.id === 'string') ids.add(currentArtifact.id);
      return ids;
    }

    async function handleSubmitEdit() {
      if (!artifact || busy) return;
      if (imageStatus !== 'loaded') {
        setNotice({ kind: 'error', text: t('panelImageLoadFailed') });
        return;
      }
      const currentWait = waitRef.current;
      if (!canSubmitWait(currentWait)) return;
      const text = instruction.trim();
      if (text.length === 0) {
        setNotice({ kind: 'info', text: t('panelErrorEmptyInstruction') });
        return;
      }
      let boundSession = null;
      try {
        const binding = ctx.sessions && typeof ctx.sessions.binding === 'function' ? ctx.sessions.binding(sessionId) : null;
        boundSession = binding ? binding.session : null;
      } catch {
        boundSession = null;
      }
      if (!boundSession || typeof boundSession.prompt !== 'function') {
        setNotice({ kind: 'error', text: t('panelErrorNoSession') });
        return;
      }
      setNotice(null);
      dispatchWait({ type: WAIT_EVENTS.SUBMIT_STARTED });
      const attempt = waitRef.current.attempt;
      const stillSubmitting = () => waitRef.current.status === WAIT_STATUSES.SUBMITTING && waitRef.current.attempt === attempt;

      baselineRef.current = await snapshotBaseline(artifact, lineageRef.current);
      if (!stillSubmitting()) return;

      const parts = [];
      const geo = geometry;
      try {
        if (selection) {
          if (!geo) throw new Error(t('panelSelectionInvalid'));
          const selectionText = describeSelection(t, geo);
          const payload = { sessionId, artifactId: artifact.id, kind: selection.kind, geometry: selection };
          if (selection.kind !== 'point') payload.maskPngBase64 = exportMaskPngBase64(artifact, selection);
          let annotatedBase64;
          try {
            annotatedBase64 = exportAnnotatedPngBase64(imageRef.current, artifact, selection, geo);
          } catch (error) {
            if (error && error.code === 'IMAGE_NOT_READY') throw new Error(t('panelErrorImageNotReady'));
            throw new Error(t('panelErrorExportFailed', { message: errorMessage(error) }));
          }
          payload.annotatedPngBase64 = annotatedBase64;
          const created = await api.createAnnotation(payload);
          if (!stillSubmitting()) return;
          const annotationId = created && typeof created.annotationId === 'string' ? created.annotationId : null;
          if (!annotationId) throw new Error(t('panelSelectionInvalid'));
          parts.push({
            type: 'text',
            text: buildEditRequest(t, {
              artifactId: artifact.id,
              version: artifact.version,
              annotationId,
              selectionText,
              instruction: text,
            }),
          });
          parts.push({ type: 'image', mediaType: 'image/png', data: annotatedBase64, name: 'annotation-preview.png' });
        } else {
          parts.push({
            type: 'text',
            text: buildEditRequest(t, {
              artifactId: artifact.id,
              version: artifact.version,
              annotationId: null,
              selectionText: '',
              instruction: text,
            }),
          });
        }
      } catch (error) {
        if (!stillSubmitting()) return;
        dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'prepare_failed', message: errorMessage(error) });
        return;
      }

      if (!stillSubmitting()) return;
      try {
        const res = await boundSession.prompt(parts, 'queue');
        if (!stillSubmitting()) return;
        if (!res || res.ok !== true) {
          const err = res && res.error ? res.error : null;
          const message = err ? (err.message || err.code || String(err)) : t('waitErrorGeneric');
          dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'submit_rejected', message });
          return;
        }
        dispatchWait({ type: WAIT_EVENTS.SUBMIT_ACCEPTED, now: Date.now() });
      } catch (error) {
        if (!stillSubmitting()) return;
        dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'submit_failed', message: errorMessage(error) });
      }
    }

    async function handleRegenerate() {
      if (!artifact || busy) return;
      if (imageStatus !== 'loaded') {
        setNotice({ kind: 'error', text: t('panelImageLoadFailed') });
        return;
      }
      const currentWait = waitRef.current;
      if (!canSubmitWait(currentWait)) return;
      let boundSession = null;
      try {
        const binding = ctx.sessions && typeof ctx.sessions.binding === 'function' ? ctx.sessions.binding(sessionId) : null;
        boundSession = binding ? binding.session : null;
      } catch {
        boundSession = null;
      }
      if (!boundSession || typeof boundSession.prompt !== 'function') {
        setNotice({ kind: 'error', text: t('panelErrorNoSession') });
        return;
      }
      setNotice(null);
      dispatchWait({ type: WAIT_EVENTS.SUBMIT_STARTED });
      const attempt = waitRef.current.attempt;
      const stillSubmitting = () => waitRef.current.status === WAIT_STATUSES.SUBMITTING && waitRef.current.attempt === attempt;
      baselineRef.current = await snapshotBaseline(artifact, lineageRef.current);
      if (!stillSubmitting()) return;
      const rootArtifact = lineageRef.current.find((item) => item.version === 1) || null;
      const promptSource = (typeof artifact.prompt === 'string' && artifact.prompt.trim().length > 0)
        ? artifact.prompt
        : (rootArtifact && typeof rootArtifact.prompt === 'string' && rootArtifact.prompt.trim().length > 0
            ? rootArtifact.prompt
            : (typeof artifact.instruction === 'string' ? artifact.instruction : ''));
      try {
        const res = await boundSession.prompt([{ type: 'text', text: buildRegenerateRequest(t, promptSource) }], 'queue');
        if (!stillSubmitting()) return;
        if (!res || res.ok !== true) {
          const err = res && res.error ? res.error : null;
          const message = err ? (err.message || err.code || String(err)) : t('waitErrorGeneric');
          dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'submit_rejected', message });
          return;
        }
        dispatchWait({ type: WAIT_EVENTS.SUBMIT_ACCEPTED, now: Date.now() });
      } catch (error) {
        if (!stillSubmitting()) return;
        dispatchWait({ type: WAIT_EVENTS.ERROR, reason: 'submit_failed', message: errorMessage(error) });
      }
    }

    function handleCancelWait() {
      dispatchWait({ type: WAIT_EVENTS.CANCEL_WAIT });
    }

    function handleDismissWait() {
      dispatchWait({ type: WAIT_EVENTS.RESET });
    }

    const h = React.createElement;
    const busy = isWaitBusy(waitState);
    const selectionText = geometry ? describeSelection(t, geometry) : null;
    const hasSelection = Boolean(selection);

    const header = h('div', { className: 'dsh-imgstudio-panel-header' },
      h('div', { className: 'dsh-imgstudio-panel-heading' },
        h('div', { className: 'dsh-imgstudio-panel-title-row' },
          h('h2', { className: 'dsh-imgstudio-panel-title' }, t('tabTitle')),
          artifact ? h('span', { className: 'dsh-imgstudio-badge' }, t('panelVersionLabel', { version: artifact.version })) : null,
        ),
        artifact ? h('div', { className: 'dsh-imgstudio-meta-line' },
          h('span', null, t(artifact.action === 'edit' ? 'panelEdited' : 'panelGenerated')),
          h('span', null, t(modelLabelKey(artifact.model))),
          h('span', null, `${artifact.width}×${artifact.height}`),
          h('span', null, t('panelSeed', { seed: artifact.seed })),
        ) : null,
        artifact ? h('div', {
          className: 'dsh-imgstudio-prompt',
          title: typeof (artifact.instruction || artifact.prompt) === 'string' ? (artifact.instruction || artifact.prompt) : '',
        }, truncateText(artifact.instruction || artifact.prompt || '', 160)) : null,
      ),
    );

    let body;
    if (!activeId) {
      body = h('div', { className: 'dsh-imgstudio-notice dsh-imgstudio-notice--error', role: 'alert' }, t('panelNoArtifact'));
    } else if (detailLoading && !artifact) {
      body = h('div', { className: 'dsh-imgstudio-status', role: 'status' }, t('panelLoading'));
    } else if (detailError && !artifact) {
      body = h('div', { className: 'dsh-imgstudio-error-box' },
        h('div', { className: 'dsh-imgstudio-notice dsh-imgstudio-notice--error', role: 'alert' }, t('panelLoadFailed', { message: detailError })),
        h('button', { type: 'button', className: 'dsh-imgstudio-btn', onClick: () => setReloadKey((value) => value + 1) }, t('panelRetry')),
      );
    } else if (!artifact) {
      body = h('div', { className: 'dsh-imgstudio-notice dsh-imgstudio-notice--error', role: 'alert' }, t('panelNoArtifact'));
    } else {
      const imageLoaded = imageStatus === 'loaded';
      const imageFailed = imageStatus === 'error';
      const retryImage = () => {
        setImageStatus('loading');
        setNotice(null);
        setImageRetry((value) => value + 1);
      };
      const toolButton = (id, labelKey) => h('button', {
        key: id,
        type: 'button',
        className: 'dsh-imgstudio-tool-btn',
        'aria-pressed': tool === id ? 'true' : 'false',
        disabled: busy || !imageLoaded,
        onClick: () => selectTool(id),
      }, t(labelKey));

      const stage = h('div', { className: 'dsh-imgstudio-stage', ref: stageRef, style: { height: `${stageHeight}px` } },
        imageFailed
          ? h('div', { className: 'dsh-imgstudio-stage-error', role: 'alert' },
              h('span', null, t('panelImageLoadFailed')),
              h('button', { type: 'button', className: 'dsh-imgstudio-btn dsh-imgstudio-btn--small', onClick: retryImage }, t('panelImageRetry')),
            )
          : [
              h('img', {
                key: `${artifact.id}:${imageRetry}`,
                ref: imageRef,
                className: 'dsh-imgstudio-stage-img',
                src: artifact.imageUrl,
                alt: truncateText(artifact.instruction || artifact.prompt || t('tabTitle'), 80),
                draggable: false,
                onLoad: () => {
                  setImageStatus('loaded');
                  setNotice((prev) => (prev && prev.kind === 'error' && prev.text === t('panelImageLoadFailed') ? null : prev));
                },
                onDragStart: (event) => { if (event && typeof event.preventDefault === 'function') event.preventDefault(); },
                onError: () => {
                  setImageStatus('error');
                  setNotice({ kind: 'error', text: t('panelImageLoadFailed') });
                },
              }),
              h('canvas', {
                key: 'canvas',
                ref: canvasRef,
                className: 'dsh-imgstudio-canvas',
                tabIndex: 0,
                'aria-label': t('panelCanvasLabel'),
                'aria-disabled': busy || !imageLoaded ? 'true' : 'false',
                onFocus: () => setKeyboardFocus(true),
                onBlur: () => { setKeyboardFocus(false); if (tool === 'polygon') setHoverPoint(null); },
                onPointerDown: handlePointerDown,
                onPointerMove: handlePointerMove,
                onPointerUp: handlePointerUp,
                onPointerCancel: handlePointerCancel,
                onPointerLeave: handlePointerLeave,
                onClick: handleCanvasClick,
                onKeyDown: handleCanvasKeyDown,
              }),
            ],
      );

      const toolHintKey = tool === 'point' ? 'panelToolHintPoint' : (tool === 'rect' ? 'panelToolHintRect' : 'panelToolHintPolygon');

      const toolbar = h('div', { className: 'dsh-imgstudio-toolbar', role: 'toolbar', 'aria-label': t('panelToolsLabel') },
        toolButton('point', 'panelToolPoint'),
        toolButton('rect', 'panelToolRect'),
        toolButton('polygon', 'panelToolPolygon'),
        h('button', {
          type: 'button',
          className: 'dsh-imgstudio-tool-btn',
          disabled: busy || !imageLoaded || (!hasSelection && draftPoints.length === 0),
          onClick: clearAnnotation,
        }, t('panelToolClear')),
        tool === 'polygon' && draftPoints.length >= 3
          ? h('button', {
              type: 'button',
              className: 'dsh-imgstudio-tool-btn',
              disabled: busy || !imageLoaded,
              onClick: () => finishPolygon(draftRef.current),
            }, t('panelSelectionClose'))
          : null,
      );

      const editor = h('div', { className: 'dsh-imgstudio-editor' },
        h('textarea', {
          className: 'dsh-imgstudio-textarea',
          'aria-label': t('panelInstructionLabel'),
          placeholder: t('panelInstructionPlaceholder'),
          rows: 3,
          value: instruction,
          readOnly: busy,
          title: busy ? t('panelBusyHint') : undefined,
          onChange: (event) => setInstruction(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !busy) {
              if (typeof event.preventDefault === 'function') event.preventDefault();
              handleSubmitEdit();
            }
          },
        }),
        h('div', { className: 'dsh-imgstudio-actions' },
          h('button', {
            type: 'button',
            className: 'dsh-imgstudio-btn dsh-imgstudio-btn--primary',
            disabled: busy || !imageLoaded || !canSubmitWait(waitState),
            title: busy ? t('panelBusyHint') : (!imageLoaded ? t('panelImageLoadFailed') : undefined),
            onClick: handleSubmitEdit,
          }, t('panelSubmitEdit')),
          h('button', {
            type: 'button',
            className: 'dsh-imgstudio-btn',
            disabled: busy || !imageLoaded || !canSubmitWait(waitState),
            title: busy ? t('panelBusyHint') : (!imageLoaded ? t('panelImageLoadFailed') : undefined),
            onClick: handleRegenerate,
          }, t('panelSubmitRegenerate')),
        ),
      );

      const versionsWrap = lineage.length > 0 ? h('div', { className: 'dsh-imgstudio-versions-wrap' },
        h('div', { className: 'dsh-imgstudio-section-label' }, t('panelVersions')),
        h('div', { className: 'dsh-imgstudio-versions', role: 'group', 'aria-label': t('panelVersions') },
          lineage.map((item) => h('button', {
            key: item.id,
            type: 'button',
            className: 'dsh-imgstudio-version',
            'aria-pressed': item.id === activeId ? 'true' : 'false',
            'aria-label': item.id === activeId
              ? t('panelActiveVersionLabel', { version: item.version })
              : t('panelVersionLabel', { version: item.version }),
            title: t('panelVersionLabel', { version: item.version }),
            disabled: busy,
            onClick: () => handlePickVersion(item.id),
          },
            h('img', { src: item.thumbUrl, alt: '', loading: 'lazy', decoding: 'async', draggable: false }),
            h('span', { className: 'dsh-imgstudio-version-tag', 'aria-hidden': 'true' }, t('panelVersionLabel', { version: item.version })),
          )),
        ),
      ) : null;

      body = h(React.Fragment, null,
        stage,
        h('div', { className: 'dsh-imgstudio-hint' }, t(toolHintKey)),
        h('div', { className: 'dsh-imgstudio-keyhint' }, t('panelKeyboardHint')),
        h('div', { className: 'dsh-imgstudio-selection-summary', 'aria-live': 'polite' }, hasSelection && selectionText ? selectionText : t('panelNoSelection')),
        toolbar,
        editor,
        versionsWrap,
      );
    }

    let waitBox = null;
    if (waitState.status !== WAIT_STATUSES.IDLE) {
      const status = waitState.status;
      let text = '';
      let showCancel = false;
      let showDismiss = false;
      let showBar = false;
      if (status === WAIT_STATUSES.SUBMITTING) {
        text = t('waitSubmitting');
        showBar = true;
        showCancel = true;
      } else if (status === WAIT_STATUSES.WAITING) {
        text = t('waitWaiting');
        showBar = true;
        showCancel = true;
      } else if (status === WAIT_STATUSES.SWITCHING) {
        text = t('waitSwitched');
      } else if (status === WAIT_STATUSES.CANCELLED) {
        text = t('waitCancelled');
        showDismiss = true;
      } else if (status === WAIT_STATUSES.ENDED_NO_ARTIFACT) {
        text = t('waitEndedNoArtifact');
        showDismiss = true;
      } else if (status === WAIT_STATUSES.TIMED_OUT) {
        text = t('waitTimedOut');
        showDismiss = true;
      } else if (status === WAIT_STATUSES.ERROR) {
        text = t('waitError', { message: waitState.error || t('waitErrorGeneric') });
        showDismiss = true;
      }
      const tone = status === WAIT_STATUSES.ERROR
        ? 'error'
        : (status === WAIT_STATUSES.SWITCHING
            ? 'success'
            : (status === WAIT_STATUSES.WAITING || status === WAIT_STATUSES.SUBMITTING ? 'busy' : 'info'));
      waitBox = h('div', {
        className: `dsh-imgstudio-wait dsh-imgstudio-wait--${tone}`,
        role: status === WAIT_STATUSES.ERROR ? 'alert' : 'status',
        'aria-live': 'polite',
        'data-wait-status': status,
      },
        h('div', { className: 'dsh-imgstudio-wait-row' },
          h('span', { className: 'dsh-imgstudio-wait-text' }, text),
          showCancel ? h('button', { type: 'button', className: 'dsh-imgstudio-btn dsh-imgstudio-btn--small', onClick: handleCancelWait, title: t('waitCancelHint'), 'aria-description': t('waitCancelHint') }, t('waitCancel')) : null,
          showDismiss ? h('button', { type: 'button', className: 'dsh-imgstudio-btn dsh-imgstudio-btn--small', onClick: handleDismissWait }, t('waitDismiss')) : null,
        ),
        showBar ? h('div', { className: 'dsh-imgstudio-progress' }, h('div', { className: 'dsh-imgstudio-progress-bar' })) : null,
      );
    }

    const noticeEl = notice
      ? h('div', {
          className: `dsh-imgstudio-notice dsh-imgstudio-notice--${notice.kind || 'info'}`,
          role: notice.kind === 'error' ? 'alert' : 'status',
        }, notice.text)
      : null;

    return h('div', {
      className: 'dsh-imgstudio-panel',
      'data-image-studio-panel': '1',
      'data-artifact-id': activeId || '',
    }, header, body, noticeEl, waitBox);
  };
}
