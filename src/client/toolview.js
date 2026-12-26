// 对话内工具卡片：运行中显示工具名/提示词摘要/不定进度条/已用时间；成功显示图片与右侧预览提示；失败显示本地化原因。
import * as React from 'react';
import {
  readToolArgs, readArtifactMeta, firstImageAttachment, errorSummaryFromBlock,
  truncateText, modelLabelKey, openArtifactPanel,
} from './pure.js';

function ToolAttachmentImage({ loadImage, attachment, alt, onOpen, label }) {
  let peeked = null;
  if (typeof loadImage === 'function' && typeof loadImage.peek === 'function') {
    try {
      peeked = loadImage.peek(attachment) || null;
    } catch {
      peeked = null;
    }
  }
  const [url, setUrl] = React.useState(peeked);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    if (peeked) {
      setUrl(peeked);
      return undefined;
    }
    if (typeof loadImage !== 'function') {
      setFailed(true);
      return undefined;
    }
    Promise.resolve()
      .then(() => loadImage(attachment))
      .then((loaded) => {
        if (!cancelled) setUrl(loaded);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attachment, loadImage, peeked]);
  if (failed || !url) return null;
  return React.createElement(
    'button',
    { type: 'button', className: 'dsh-imgstudio-tool-figure', title: label, onClick: onOpen },
    React.createElement('img', { className: 'dsh-imgstudio-tool-img', src: url, alt, loading: 'lazy', draggable: false }),
  );
}

export function createImageToolCard(ctx, t) {
  return function ImageToolCard(props) {
    const { phase, block, callId, toolName, sessionId, loadImage } = props;
    const isEdit = toolName === 'edit_image';
    const isResult = phase === 'result';
    const [now, setNow] = React.useState(() => Date.now());

    React.useEffect(() => {
      if (isResult) return undefined;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    }, [isResult]);

    const args = readToolArgs(block);
    const promptText = isEdit
      ? (typeof args.instruction === 'string' ? args.instruction : '')
      : (typeof args.prompt === 'string' ? args.prompt : '');
    const rootProps = { className: 'dsh-imgstudio-tool', 'data-image-studio-tool': toolName, 'data-call-id': callId };

    if (!isResult) {
      const startedAt = block && typeof block.time === 'number' && Number.isFinite(block.time) ? block.time : now;
      const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
      const title = t(isEdit ? 'toolEditRunning' : 'toolGenerateRunning');
      return React.createElement(
        'div',
        rootProps,
        React.createElement(
          'div',
          { className: 'dsh-imgstudio-tool-head' },
          React.createElement('span', { className: 'dsh-imgstudio-tool-title' }, title),
          React.createElement('span', { className: 'dsh-imgstudio-tool-meta' }, t('toolElapsed', { seconds })),
        ),
        promptText ? React.createElement('div', { className: 'dsh-imgstudio-tool-prompt' }, truncateText(promptText, 160)) : null,
        React.createElement(
          'div',
          { className: 'dsh-imgstudio-progress', role: 'progressbar', 'aria-label': title },
          React.createElement('div', { className: 'dsh-imgstudio-progress-bar' }),
        ),
      );
    }

    if (block && block.isError) {
      const message = errorSummaryFromBlock(block) || t('toolFailedUnknown');
      return React.createElement(
        'div',
        {
          className: 'dsh-imgstudio-tool dsh-imgstudio-tool--error',
          'data-image-studio-tool': toolName,
          'data-call-id': callId,
          role: 'alert',
        },
        React.createElement('div', { className: 'dsh-imgstudio-tool-title' }, t('toolFailed')),
        React.createElement('div', { className: 'dsh-imgstudio-tool-error-text' }, truncateText(message, 500)),
      );
    }

    const meta = readArtifactMeta(block ? block.meta : null);
    const attachment = firstImageAttachment(block ? block.content : null);
    const imageUrl = meta && typeof meta.imageUrl === 'string' && meta.imageUrl.length > 0 ? meta.imageUrl : null;
    const artifactId = meta ? meta.artifactId : null;
    const alt = t(isEdit ? 'toolAltEdit' : 'toolAltGenerate', { version: meta && meta.version !== undefined ? meta.version : '' });
    const openHint = t('toolOpenHint');
    const onOpen = artifactId ? () => { openArtifactPanel(ctx, artifactId, sessionId); } : undefined;

    const head = React.createElement(
      'div',
      { className: 'dsh-imgstudio-tool-head' },
      React.createElement('span', { className: 'dsh-imgstudio-tool-title' }, t(isEdit ? 'toolEditDone' : 'toolGenerateDone')),
      meta
        ? React.createElement('span', { className: 'dsh-imgstudio-tool-meta' }, t('toolResultMeta', {
            model: t(modelLabelKey(meta.model)),
            width: meta.width,
            height: meta.height,
            version: meta.version,
          }))
        : null,
    );
    const promptLine = promptText ? React.createElement('div', { className: 'dsh-imgstudio-tool-prompt' }, truncateText(promptText, 160)) : null;

    let figure = null;
    if (imageUrl && artifactId) {
      figure = React.createElement(
        'button',
        { type: 'button', className: 'dsh-imgstudio-tool-figure', title: openHint, onClick: onOpen },
        React.createElement('img', { className: 'dsh-imgstudio-tool-img', src: imageUrl, alt, loading: 'lazy', draggable: false }),
      );
    } else if (attachment) {
      figure = React.createElement(ToolAttachmentImage, { loadImage, attachment, alt, onOpen, label: openHint });
    }
    if (!figure) {
      return React.createElement(
        'div',
        rootProps,
        head,
        promptLine,
        React.createElement('div', { className: 'dsh-imgstudio-tool-hint' }, t('toolNoImage')),
      );
    }
    return React.createElement(
      'div',
      rootProps,
      head,
      promptLine,
      figure,
      React.createElement('div', { className: 'dsh-imgstudio-tool-hint' }, openHint),
    );
  };
}
