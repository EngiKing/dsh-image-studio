// 浏览器端入口：注册工具卡片、右侧栏作品标签、样式与作品图点击拦截。
// 不导入任何 @deepseek-ai/* 运行时；唯一的裸导入是加载器提供的 react。
import * as React from 'react';
import { parseArtifactImageUrl, ARTIFACT_FENCE_LANGUAGE } from '../shared/manifest.js';
import { NS, zh, en } from './labels.js';
import { TAB_ID, TAB_KIND, ARTIFACT_RESOURCE_PATTERN, openArtifactPanel, isSameOriginImageSrc } from './pure.js';
import { STYLE_TEXT, STYLE_ATTR } from './styles.js';
import { createImageToolCard } from './toolview.js';
import { createArtifactTab } from './panel.js';
import { createImageStudioFence } from './fence.js';

export const inject = ['slots', 'locale', 'sessions', 'uiSession', 'sidebarRight', 'sidebarRightTabs'];

export function apply(ctx) {
  const t = ctx.locale.bind(NS);

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'image-studio: dictionaries');

  // 样式只注入一次；重复 apply 时若已有同样式节点则复用。
  ctx.effect(() => {
    if (typeof document === 'undefined' || !document.head) return undefined;
    const existing = typeof document.querySelector === 'function'
      ? document.querySelector(`style[${STYLE_ATTR}]`)
      : null;
    if (existing) return undefined;
    const style = document.createElement('style');
    style.setAttribute(STYLE_ATTR, '');
    style.textContent = STYLE_TEXT;
    document.head.appendChild(style);
    return () => {
      if (typeof style.remove === 'function') style.remove();
    };
  }, 'image-studio: styles');

  const ArtifactTab = createArtifactTab(ctx, t);
  const ImageToolCard = createImageToolCard(ctx, t);
  const ImageStudioFence = createImageStudioFence(ctx, t);
  function ArtifactTabTitle() {
    return React.createElement('span', { className: 'dsh-imgstudio-tab-title' }, t('tabTitle'));
  }

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    keepMounted: true,
    patterns: [ARTIFACT_RESOURCE_PATTERN],
    title: () => t('tabTitle'),
  }), 'image-studio: tab definition');

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TAB_ID,
    locale: NS,
  }, ArtifactTab)), 'image-studio: artifact tab');

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: TAB_ID,
    locale: NS,
  }, ArtifactTabTitle)), 'image-studio: artifact tab title');

  for (const toolName of ['generate_image', 'edit_image']) {
    ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview',
      key: toolName,
      locale: NS,
    }, ImageToolCard)), `image-studio: ${toolName} tool card`);
  }

  // 最终答复里的 image-studio-artifact 围栏渲染成可点击图片（DSH 普通 Markdown 图片不支持 /api/... 路径）。
  ctx.effect(() => ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register({
    name: 'conversation.chat.markdown.fence',
    key: ARTIFACT_FENCE_LANGUAGE,
    id: 'dsh-image-studio/fence/image-studio-artifact',
    locale: NS,
  }, ImageStudioFence)), 'image-studio: markdown fence');

  // 对话内（工具卡片、Markdown 内联图）点击本插件作品图 → 在右侧栏打开对应标签。
  // 只拦截左键、无修饰键、未被处理且位于面板之外的 <img>；其他图片与 blob:/data: 一律不碰。
  ctx.effect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
    const onClickCapture = (event) => {
      if (!event || event.defaultPrevented) return;
      if (event.button !== 0) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      const image = target && typeof target.closest === 'function' ? target.closest('img') : null;
      if (!image) return;
      if (typeof image.closest === 'function' && image.closest('[data-image-studio-panel]')) return;
      const src = image.currentSrc || image.src || '';
      let pageOrigin = null;
      try {
        pageOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : null;
      } catch {
        pageOrigin = null;
      }
      if (!isSameOriginImageSrc(src, pageOrigin)) return;
      const parsed = parseArtifactImageUrl(src);
      if (!parsed) return;
      event.preventDefault();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      openArtifactPanel(ctx, parsed.artifactId);
    };
    document.addEventListener('click', onClickCapture, true);
    return () => document.removeEventListener('click', onClickCapture, true);
  }, 'image-studio: click capture');
}
